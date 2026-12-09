const { round2 } = require('./gst');

function getDefaultBillTypeSetting(db) {
  const row = db
    .prepare(`SELECT value FROM settings WHERE key = 'existing_stock_bill_type'`)
    .get();
  return row && row.value === 'estimate' ? 'estimate' : 'gst';
}

function getVariantLotSummary(db, variantId) {
  const lots = db
    .prepare(
      `SELECT id, bill_type, qty_in, qty_remaining, unit_cost, purchase_date, purchase_id, purchase_item_id, is_opening
       FROM stock_lots
       WHERE variant_id = ? AND qty_remaining > 0 AND deleted_at IS NULL
       ORDER BY purchase_date ASC, id ASC`
    )
    .all(variantId);

  let gstStock = 0;
  let estStock = 0;
  for (const l of lots) {
    if (l.bill_type === 'estimate') estStock += Number(l.qty_remaining || 0);
    else gstStock += Number(l.qty_remaining || 0);
  }

  const defaultBillType =
    lots.length > 0
      ? lots[0].bill_type === 'estimate'
        ? 'estimate'
        : 'gst'
      : getDefaultBillTypeSetting(db);

  return {
    gst_stock: gstStock,
    est_stock: estStock,
    total_lot_stock: gstStock + estStock,
    default_bill_type: defaultBillType,
    has_both_lots: gstStock > 0 && estStock > 0,
    lots,
  };
}

function createOpeningOrManualLot(
  db,
  {
    productId,
    variantId,
    billType,
    qty,
    unitCost = 0,
    purchaseId = null,
    purchaseItemId = null,
    purchaseDate = null,
    isOpening = 0,
  }
) {
  const q = Math.max(0, parseInt(qty, 10) || 0);
  if (q <= 0) return null;
  const bt = billType === 'estimate' ? 'estimate' : 'gst';
  const pDate = purchaseDate || new Date().toISOString().slice(0, 10);
  const info = db
    .prepare(
      `INSERT INTO stock_lots (
        product_id, variant_id, purchase_id, purchase_item_id, bill_type,
        qty_in, qty_remaining, unit_cost, purchase_date, is_opening
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      productId,
      variantId,
      purchaseId,
      purchaseItemId,
      bt,
      q,
      q,
      round2(Number(unitCost || 0)),
      pDate,
      isOpening ? 1 : 0
    );
  return info.lastInsertRowid;
}

/**
 * Ensures any positive stock_qty on product_variants that lacks backing stock_lots
 * gets a synthetic opening lot so FIFO deduction is always consistent.
 */
function ensureOpeningLotGap(db, variant) {
  const sumRow = db
    .prepare(
      `SELECT COALESCE(SUM(qty_remaining), 0) AS total
       FROM stock_lots WHERE variant_id = ? AND deleted_at IS NULL`
    )
    .get(variant.id);
  const lotTotal = Number(sumRow?.total || 0);
  const diff = Number(variant.stock_qty || 0) - lotTotal;
  if (diff > 0) {
    createOpeningOrManualLot(db, {
      productId: variant.product_id,
      variantId: variant.id,
      billType: getDefaultBillTypeSetting(db),
      qty: diff,
      unitCost: Number(variant.cost_price || 0),
      isOpening: 1,
    });
  }
}

/**
 * Deduct `qty` FIFO from `stock_lots` preferring `sourceBillType`, then optionally fallback.
 */
function allocateLotsFIFO(
  db,
  { variant, qty, sourceBillType, allowFallbackToOther = false }
) {
  ensureOpeningLotGap(db, variant);
  const allOpenLots = db
    .prepare(
      `SELECT * FROM stock_lots
       WHERE variant_id = ? AND qty_remaining > 0 AND deleted_at IS NULL
       ORDER BY purchase_date ASC, id ASC`
    )
    .all(variant.id);

  const primaryLots = allOpenLots.filter((l) => l.bill_type === sourceBillType);
  const secondaryLots = allowFallbackToOther
    ? allOpenLots.filter((l) => l.bill_type !== sourceBillType)
    : [];
  const orderedLots = [...primaryLots, ...secondaryLots];

  const allocations = [];
  let remaining = qty;

  for (const lot of orderedLots) {
    if (remaining <= 0) break;
    const take = Math.min(Number(lot.qty_remaining || 0), remaining);
    if (take <= 0) continue;

    db.prepare(`UPDATE stock_lots SET qty_remaining = qty_remaining - ? WHERE id = ?`).run(
      take,
      lot.id
    );
    allocations.push({
      lot_id: lot.id,
      qty_allocated: take,
      unit_cost: Number(lot.unit_cost || 0),
      bill_type: lot.bill_type,
    });
    remaining -= take;
  }

  if (remaining > 0) {
    throw Object.assign(
      new Error(
        `Insufficient ${sourceBillType === 'estimate' ? 'Estimated' : 'GST'} lot stock for ${
          variant.product_name || 'item'
        }`
      ),
      { status: 400 }
    );
  }

  const totalAllocatedCost = round2(
    allocations.reduce((s, a) => s + a.qty_allocated * a.unit_cost, 0)
  );
  return { allocations, totalAllocatedCost };
}

/**
 * Restore `qtyToRestore` back to the exact lots in `sale_item_lots`.
 * If `decrementReturnedCount` is true (e.g., on Return creation), tracks `qty_returned`.
 */
function restoreAllocatedLots(db, saleItemId, qtyToRestore, { trackReturn = true } = {}) {
  let remaining = Math.max(0, parseInt(qtyToRestore, 10) || 0);
  if (remaining <= 0) return;

  const rows = db
    .prepare(
      `SELECT * FROM sale_item_lots WHERE sale_item_id = ? ORDER BY id DESC`
    )
    .all(saleItemId);

  for (const r of rows) {
    if (remaining <= 0) break;
    const restorable = trackReturn
      ? Math.max(0, Number(r.qty_allocated) - Number(r.qty_returned || 0))
      : Number(r.qty_allocated);
    if (restorable <= 0) continue;
    const restoreQty = Math.min(restorable, remaining);
    db.prepare(`UPDATE stock_lots SET qty_remaining = qty_remaining + ? WHERE id = ?`).run(
      restoreQty,
      r.lot_id
    );
    if (trackReturn) {
      db.prepare(`UPDATE sale_item_lots SET qty_returned = qty_returned + ? WHERE id = ?`).run(
        restoreQty,
        r.id
      );
    }
    remaining -= restoreQty;
  }
}

/**
 * Undo an earlier return's lot restoration (when deleting a return).
 */
function unrestoreAllocatedLots(db, saleItemId, qtyToDeduct) {
  let remaining = Math.max(0, parseInt(qtyToDeduct, 10) || 0);
  if (remaining <= 0) return;

  const rows = db
    .prepare(`SELECT * FROM sale_item_lots WHERE sale_item_id = ? ORDER BY id ASC`)
    .all(saleItemId);

  for (const r of rows) {
    if (remaining <= 0) break;
    const returned = Number(r.qty_returned || 0);
    if (returned <= 0) continue;
    const take = Math.min(returned, remaining);
    db.prepare(
      `UPDATE stock_lots SET qty_remaining = MAX(0, qty_remaining - ?) WHERE id = ?`
    ).run(take, r.id);
    db.prepare(`UPDATE sale_item_lots SET qty_returned = MAX(0, qty_returned - ?) WHERE id = ?`).run(
      take,
      r.id
    );
    remaining -= take;
  }
}

module.exports = {
  getDefaultBillTypeSetting,
  getVariantLotSummary,
  createOpeningOrManualLot,
  ensureOpeningLotGap,
  allocateLotsFIFO,
  restoreAllocatedLots,
  unrestoreAllocatedLots,
};
