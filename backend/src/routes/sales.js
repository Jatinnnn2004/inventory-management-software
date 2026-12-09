const express = require('express');
const { getDb } = require('../db/connection');
const { authenticate } = require('../middleware/auth');
const { normalizePhone } = require('../utils/phone');
const { round2, resolveGstRate, calculateGstBreakdown } = require('../utils/gst');
const { generateInvoicePDF } = require('../utils/invoicePdf');
const { getSettingsMap } = require('./settings');
const { requireRole, sanitizeProductForRole } = require('../middleware/auth');
const { whatsappService } = require('../services/whatsappService');
const { getVariantLotSummary, allocateLotsFIFO } = require('../utils/lots');

const router = express.Router();

// Hook set by WhatsApp service in Phase 4 so billing never waits on or fails due to WhatsApp
let onSaleCreatedHook = null;
function setOnSaleCreatedHook(fn) {
  onSaleCreatedHook = fn;
}

function nextInvoiceNo(db, billType = 'gst') {
  const today = new Date();
  const ymd = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(
    today.getDate()
  ).padStart(2, '0')}`;
  const kind = billType === 'estimate' ? 'EST' : 'INV';
  const prefix = `${kind}-${ymd}-`;
  const row = db
    .prepare(`SELECT invoice_no FROM sales WHERE invoice_no LIKE ? ORDER BY id DESC LIMIT 1`)
    .get(`${prefix}%`);
  const lastSeq = row ? parseInt(row.invoice_no.slice(prefix.length), 10) || 0 : 0;
  return `${prefix}${String(lastSeq + 1).padStart(4, '0')}`;
}

function getCommissionPctForType(employee, productTypeId) {
  if (!employee || employee.commission_type === 'none') return 0;
  if (employee.commission_type === 'per_type') {
    try {
      const rules = JSON.parse(employee.commission_rules_json || '{}');
      if (rules[String(productTypeId)] !== undefined) {
        return Number(rules[String(productTypeId)] || 0);
      }
    } catch {
      return Number(employee.commission_pct || 0);
    }
  }
  return Number(employee.commission_pct || 0);
}

// POS metadata (employees for salesperson dropdown)
router.get('/pos-meta', authenticate, (req, res) => {
  const db = getDb();
  const employees = db
    .prepare(
      `SELECT id, name, role_title, commission_type, commission_pct, commission_rules_json
       FROM employees WHERE is_active = 1 ORDER BY name ASC`
    )
    .all();
  res.json({ employees });
});

// Lookup customer by phone for store credit balance
router.get('/customer-lookup', authenticate, (req, res) => {
  const norm = normalizePhone(req.query.phone);
  if (!norm) return res.json({ customer: null, credit_balance: 0 });

  const db = getDb();
  const customer = db.prepare(`SELECT * FROM customers WHERE phone = ? AND deleted_at IS NULL`).get(norm);
  const creditRow = db.prepare(`SELECT balance FROM customer_credits WHERE phone = ?`).get(norm);
  const creditBalance = round2(creditRow ? creditRow.balance : customer?.credit_balance || 0);

  res.json({
    customer: customer || null,
    phone: norm,
    credit_balance: creditBalance,
  });
});

function executeSingleSale(db, { reqUser, body, settings }) {
  const b = body || {};
  const rawItems = Array.isArray(b.items) ? b.items : [];
  if (rawItems.length === 0) {
    throw Object.assign(new Error('Cart is empty'), { status: 400 });
  }

  const billType = b.bill_type === 'estimate' ? 'estimate' : 'gst';
  const billingState = b.billing_state === 'interstate' ? 'interstate' : 'local';
  const billDiscountType = ['none', 'percent', 'fixed'].includes(b.bill_discount_type)
    ? b.bill_discount_type
    : 'none';
  const billDiscountValue = Math.max(0, Number(b.bill_discount_value || 0));
  const paymentMode = ['cash', 'upi', 'card', 'split'].includes(b.payment_mode)
    ? b.payment_mode
    : 'cash';

  const customerName = String(b.customer_name || '').trim();
  const customerPhone = normalizePhone(b.customer_phone);
  const customerGstin = String(b.customer_gstin || '').trim().toUpperCase();
  const salespersonId = b.salesperson_id ? parseInt(b.salesperson_id, 10) : null;
  const useExchangeCredit = b.apply_exchange_credit !== false;
  const fromReturnId = b.from_return_id ? parseInt(b.from_return_id, 10) : null;

  const gstEnabled = settings.gst_enabled !== 'false';
  const perPieceEnabled = settings.unique_barcode_per_piece === 'true';
  const blockGstToEstimate = settings.block_gst_to_estimate !== 'false';
  const allowEstToGst = reqUser.role === 'admin' || settings.allow_staff_est_to_gst !== 'false';

  let salesperson = null;
  if (salespersonId) {
    salesperson = db
      .prepare(`SELECT * FROM employees WHERE id = ? AND is_active = 1 AND deleted_at IS NULL`)
      .get(salespersonId);
    if (!salesperson) {
      throw Object.assign(new Error('Selected salesperson not found'), { status: 400 });
    }
  }

  const preparedLines = [];
  let totalItems = 0;
  let totalMrp = 0;
  let itemDiscountTotal = 0;
  let subtotalAfterItemDisc = 0;
  let totalCost = 0;

  for (const item of rawItems) {
    const variantId = parseInt(item.variant_id, 10);
    const qty = parseInt(item.qty, 10);
    if (!Number.isInteger(variantId) || !Number.isInteger(qty) || qty <= 0) {
      throw Object.assign(new Error('Each cart item must have a valid variant_id and positive integer qty'), {
        status: 400,
      });
    }

    const variant = db
      .prepare(
        `SELECT pv.*, p.name AS product_name, p.product_type_id, p.gst_rate_override,
                pt.has_manufacturer_barcode, pt.default_gst_pct, pt.slab_enabled,
                pt.slab_threshold, pt.slab_below_gst, pt.slab_above_gst
         FROM product_variants pv
         JOIN products p ON p.id = pv.product_id
         JOIN product_types pt ON pt.id = p.product_type_id
         WHERE pv.id = ? AND pv.is_active = 1 AND p.is_active = 1 AND pv.deleted_at IS NULL AND p.deleted_at IS NULL`
      )
      .get(variantId);

    if (!variant) {
      throw Object.assign(new Error(`Product variant ${variantId} not found`), { status: 404 });
    }
    if (Number(variant.stock_qty) < qty) {
      throw Object.assign(
        new Error(
          `Insufficient stock for ${variant.product_name} (${[variant.size, variant.colour]
            .filter(Boolean)
            .join(' ') || variant.barcode}). Available: ${variant.stock_qty}`
        ),
        { status: 400 }
      );
    }

    const lotSum = getVariantLotSummary(db, variantId);
    const sourceBillType =
      item.lot_bill_type === 'estimate' || item.lot_bill_type === 'gst'
        ? item.lot_bill_type
        : lotSum.default_bill_type;

    if (sourceBillType === 'gst' && billType === 'estimate' && blockGstToEstimate) {
      throw Object.assign(
        new Error(`Cannot sell GST-purchased stock (${variant.product_name}) on an Estimated bill`),
        { status: 400 }
      );
    }
    if (sourceBillType === 'estimate' && billType === 'gst' && !allowEstToGst) {
      throw Object.assign(
        new Error(`Staff is not permitted to move Estimated stock (${variant.product_name}) onto a GST bill`),
        { status: 403 }
      );
    }

    const allowFallbackToOther =
      billType === 'gst' ? allowEstToGst : !blockGstToEstimate;
    const { allocations, totalAllocatedCost } = allocateLotsFIFO(db, {
      variant,
      qty,
      sourceBillType,
      allowFallbackToOther,
    });

    // Per-piece handling
    let pieceIds = Array.isArray(item.piece_ids) ? item.piece_ids.map((x) => parseInt(x, 10)) : [];
    if (perPieceEnabled && !variant.has_manufacturer_barcode) {
      if (pieceIds.length > 0) {
        if (pieceIds.length !== qty) {
          throw Object.assign(new Error('Piece count must match quantity'), { status: 400 });
        }
        for (const pid of pieceIds) {
          const pRow = db
            .prepare(`SELECT * FROM product_pieces WHERE id = ? AND variant_id = ?`)
            .get(pid, variantId);
          if (!pRow || pRow.status !== 'in_stock') {
            throw Object.assign(new Error(`Piece ID ${pid} is not available in stock`), { status: 400 });
          }
        }
      } else {
        const avail = db
          .prepare(
            `SELECT id FROM product_pieces WHERE variant_id = ? AND status = 'in_stock' ORDER BY id ASC LIMIT ?`
          )
          .all(variantId, qty);
        if (avail.length < qty) {
          throw Object.assign(new Error(`Not enough tracked pieces in stock for ${variant.product_name}`), {
            status: 400,
          });
        }
        pieceIds = avail.map((a) => a.id);
      }
    }

    const unitPrice = Number(variant.selling_price || 0);
    const mrp = Number(variant.mrp || unitPrice);
    const discType = ['none', 'percent', 'fixed'].includes(item.discount_type)
      ? item.discount_type
      : 'none';
    const discVal = Math.max(0, Number(item.discount_value || 0));

    let perPieceDisc = 0;
    if (discType === 'percent') {
      perPieceDisc = round2((unitPrice * Math.min(100, discVal)) / 100);
    } else if (discType === 'fixed') {
      perPieceDisc = round2(Math.min(unitPrice, discVal));
    }

    const itemDiscAmt = round2(perPieceDisc * qty);
    const lineTotal = round2(unitPrice * qty - itemDiscAmt);
    const lineAvgUnitCost = qty > 0 ? round2(totalAllocatedCost / qty) : Number(variant.cost_price || 0);

    totalItems += qty;
    totalMrp = round2(totalMrp + mrp * qty);
    itemDiscountTotal = round2(itemDiscountTotal + itemDiscAmt);
    subtotalAfterItemDisc = round2(subtotalAfterItemDisc + lineTotal);
    totalCost = round2(totalCost + totalAllocatedCost);

    preparedLines.push({
      variant,
      qty,
      pieceIds,
      mrp,
      unitPrice,
      discType,
      discVal,
      itemDiscAmt,
      lineTotal,
      sourceBillType,
      allocations,
      lineAvgUnitCost,
    });
  }

  let billDiscountAmount = 0;
  if (billDiscountType === 'percent') {
    billDiscountAmount = round2((subtotalAfterItemDisc * Math.min(100, billDiscountValue)) / 100);
  } else if (billDiscountType === 'fixed') {
    billDiscountAmount = round2(Math.min(subtotalAfterItemDisc, billDiscountValue));
  }

  let allocatedBillDisc = 0;
  let totalTaxable = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalIgst = 0;
  let totalGst = 0;
  let rawGrandTotal = 0;

  preparedLines.forEach((line, idx) => {
    let billShare = 0;
    if (billDiscountAmount > 0 && subtotalAfterItemDisc > 0) {
      if (idx === preparedLines.length - 1) {
        billShare = round2(billDiscountAmount - allocatedBillDisc);
      } else {
        billShare = round2((line.lineTotal / subtotalAfterItemDisc) * billDiscountAmount);
        allocatedBillDisc = round2(allocatedBillDisc + billShare);
      }
    }
    const netLineAmount = round2(Math.max(0, line.lineTotal - billShare));
    const effectiveUnitPrice = line.qty > 0 ? netLineAmount / line.qty : 0;

    const gstRate = resolveGstRate({
      gstEnabled,
      billType,
      productGstOverride: line.variant.gst_rate_override,
      productType: line.variant,
      unitDiscountedPrice: effectiveUnitPrice,
    });

    const gstInfo = calculateGstBreakdown({
      inclusiveAmount: netLineAmount,
      gstRate,
      billingState,
      billType,
      gstEnabled,
    });

    line.billDiscountShare = billShare;
    line.netLineAmount = netLineAmount;
    line.gstRate = gstInfo.gstRate;
    line.taxableValue = gstInfo.taxableValue;
    line.cgst = gstInfo.cgst;
    line.sgst = gstInfo.sgst;
    line.igst = gstInfo.igst;
    line.gstAmount = gstInfo.totalGst;

    totalTaxable = round2(totalTaxable + gstInfo.taxableValue);
    totalCgst = round2(totalCgst + gstInfo.cgst);
    totalSgst = round2(totalSgst + gstInfo.sgst);
    totalIgst = round2(totalIgst + gstInfo.igst);
    totalGst = round2(totalGst + gstInfo.totalGst);
    rawGrandTotal = round2(rawGrandTotal + netLineAmount);
  });

  const grandTotal = Math.round(rawGrandTotal);
  const roundOff = round2(grandTotal - rawGrandTotal);
  const totalDiscount = round2(itemDiscountTotal + billDiscountAmount);

  let customer = null;
  if (customerPhone) {
    customer = db.prepare(`SELECT * FROM customers WHERE phone = ? AND deleted_at IS NULL`).get(customerPhone);
    if (!customer) {
      const cInfo = db
        .prepare(`INSERT INTO customers (name, phone, gstin, state) VALUES (?, ?, ?, ?)`)
        .run(customerName || 'Customer', customerPhone, customerGstin, billingState);
      customer = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(cInfo.lastInsertRowid);
    } else {
      db.prepare(
        `UPDATE customers SET
          name = CASE WHEN ? != '' THEN ? ELSE name END,
          gstin = CASE WHEN ? != '' THEN ? ELSE gstin END,
          updated_at = datetime('now', 'localtime')
         WHERE id = ?`
      ).run(customerName, customerName, customerGstin, customerGstin, customer.id);
      customer = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(customer.id);
    }
  }

  let exchangeCreditUsed = 0;
  if (customerPhone && useExchangeCredit) {
    const creditRow = db.prepare(`SELECT balance FROM customer_credits WHERE phone = ?`).get(customerPhone);
    const availCredit = round2(creditRow ? creditRow.balance : customer?.credit_balance || 0);
    if (availCredit > 0) {
      exchangeCreditUsed = round2(Math.min(availCredit, grandTotal));
    }
  }

  const netPaid = round2(Math.max(0, grandTotal - exchangeCreditUsed));

  let splitCash = 0;
  let splitUpi = 0;
  let splitCard = 0;
  if (paymentMode === 'split') {
    splitCash = round2(b.split_cash || 0);
    splitUpi = round2(b.split_upi || 0);
    splitCard = round2(b.split_card || 0);
    if (Math.abs(round2(splitCash + splitUpi + splitCard) - netPaid) > 0.5) {
      throw Object.assign(
        new Error(`Split payment amounts must total ₹${netPaid.toFixed(2)}`),
        { status: 400 }
      );
    }
  } else if (paymentMode === 'cash') {
    splitCash = netPaid;
  } else if (paymentMode === 'upi') {
    splitUpi = netPaid;
  } else if (paymentMode === 'card') {
    splitCard = netPaid;
  }

  const invoiceNo = nextInvoiceNo(db, billType);
  const whatsappAutoSend = settings.whatsapp_auto_send !== 'false';
  const waStatus = customerPhone && whatsappAutoSend ? 'pending' : 'not_applicable';

  const saleInfo = db
    .prepare(
      `INSERT INTO sales (
        invoice_no, bill_type, customer_id, customer_name, customer_phone, customer_gstin,
        billing_state, salesperson_id, salesperson_name, total_items, total_mrp,
        item_discount_total, bill_discount_type, bill_discount_value, discount_amount,
        taxable_amount, cgst_amount, sgst_amount, igst_amount, total_gst,
        round_off, grand_total, exchange_credit_used,
        net_paid, payment_mode,
        split_cash, split_upi, split_card, total_cost, whatsapp_status, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      invoiceNo,
      billType,
      customer ? customer.id : null,
      customerName || (customer ? customer.name : 'Walk-in'),
      customerPhone,
      customerGstin,
      billingState,
      salesperson ? salesperson.id : null,
      salesperson ? salesperson.name : 'Admin (No Commission)',
      totalItems,
      totalMrp,
      itemDiscountTotal,
      billDiscountType,
      billDiscountValue,
      totalDiscount,
      totalTaxable,
      totalCgst,
      totalSgst,
      totalIgst,
      totalGst,
      roundOff,
      grandTotal,
      exchangeCreditUsed,
      netPaid,
      paymentMode,
      splitCash,
      splitUpi,
      splitCard,
      totalCost,
      waStatus,
      reqUser.id
    );

  const saleId = saleInfo.lastInsertRowid;

  const insertItem = db.prepare(`
    INSERT INTO sale_items (
      sale_id, product_id, variant_id, product_type_id, product_name, variant_label,
      size, colour, barcode, piece_ids_json, qty, cost_price, mrp, unit_price,
      discount_type, discount_value, item_discount_amount, line_total,
      bill_discount_share, net_line_amount, gst_rate, taxable_value,
      cgst_amount, sgst_amount, igst_amount, gst_amount, lot_bill_type
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertItemLot = db.prepare(`
    INSERT INTO sale_item_lots (
      sale_id, sale_item_id, lot_id, qty_allocated, qty_returned, unit_cost, bill_type
    ) VALUES (?, ?, ?, ?, 0, ?, ?)
  `);
  const insertMovement = db.prepare(`
    INSERT INTO stock_movements (
      product_id, variant_id, movement_type, qty_change, stock_before, stock_after,
      reason, reference_type, reference_id, created_by
    ) VALUES (?, ?, 'sale', ?, ?, ?, ?, 'sale', ?, ?)
  `);

  let totalCommission = 0;

  for (const line of preparedLines) {
    const v = line.variant;
    const itemRes = insertItem.run(
      saleId,
      v.product_id,
      v.id,
      v.product_type_id,
      v.product_name,
      v.variant_label,
      v.size,
      v.colour,
      v.barcode,
      JSON.stringify(line.pieceIds),
      line.qty,
      line.lineAvgUnitCost,
      line.mrp,
      line.unitPrice,
      line.discType,
      line.discVal,
      line.itemDiscAmt,
      line.lineTotal,
      line.billDiscountShare,
      line.netLineAmount,
      line.gstRate,
      line.taxableValue,
      line.cgst,
      line.sgst,
      line.igst,
      line.gstAmount,
      line.sourceBillType
    );
    const saleItemId = itemRes.lastInsertRowid;

    for (const alloc of line.allocations) {
      insertItemLot.run(
        saleId,
        saleItemId,
        alloc.lot_id,
        alloc.qty_allocated,
        alloc.unit_cost,
        alloc.bill_type
      );
    }

    const newStock = Number(v.stock_qty) - line.qty;
    db.prepare(
      `UPDATE product_variants SET stock_qty = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`
    ).run(newStock, v.id);

    insertMovement.run(
      v.product_id,
      v.id,
      -line.qty,
      v.stock_qty,
      newStock,
      `POS Sale ${invoiceNo}`,
      saleId,
      reqUser.id
    );

    if (line.pieceIds.length > 0) {
      const markPiece = db.prepare(
        `UPDATE product_pieces SET status = 'sold', sale_id = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`
      );
      for (const pid of line.pieceIds) markPiece.run(saleId, pid);
    }

    if (salesperson) {
      const pct = getCommissionPctForType(salesperson, v.product_type_id);
      if (pct > 0) {
        const lineComm = round2((line.netLineAmount * pct) / 100);
        totalCommission = round2(totalCommission + lineComm);
      }
    }
  }

  const newRuleFrom = settings.commission_new_rule_from || new Date().toISOString().slice(0, 10);
  const todayYmd = new Date().toISOString().slice(0, 10);
  const useLegacyPctCommission = todayYmd < newRuleFrom;

  if (useLegacyPctCommission && salesperson && totalCommission > 0) {
    const effectivePct =
      grandTotal > 0 ? round2((totalCommission / grandTotal) * 100) : salesperson.commission_pct;
    db.prepare(
      `INSERT INTO commissions (employee_id, sale_id, base_amount, commission_pct, commission_amount, entry_type)
       VALUES (?, ?, ?, ?, ?, 'sale')`
    ).run(salesperson.id, saleId, grandTotal, effectivePct, totalCommission);

    db.prepare(
      `INSERT INTO employee_transactions (employee_id, sale_id, type, amount, description)
       VALUES (?, ?, 'commission', ?, ?)`
    ).run(salesperson.id, saleId, totalCommission, `Commission on ${invoiceNo}`);
  }

  if (exchangeCreditUsed > 0 && customerPhone) {
    const creditRow = db.prepare(`SELECT balance FROM customer_credits WHERE phone = ?`).get(customerPhone);
    const currentBal = round2(creditRow ? creditRow.balance : customer?.credit_balance || 0);
    const newBal = round2(Math.max(0, currentBal - exchangeCreditUsed));

    db.prepare(
      `INSERT INTO customer_credits (phone, customer_name, balance, updated_at)
       VALUES (?, ?, ?, datetime('now', 'localtime'))
       ON CONFLICT(phone) DO UPDATE SET balance = excluded.balance, updated_at = datetime('now', 'localtime')`
    ).run(customerPhone, customerName || (customer ? customer.name : ''), newBal);

    if (customer) {
      db.prepare(`UPDATE customers SET credit_balance = ? WHERE id = ?`).run(newBal, customer.id);
    }

    db.prepare(
      `INSERT INTO store_credit_ledger (phone, change_amount, balance_after, entry_type, reference_type, reference_id, note, created_by)
       VALUES (?, ?, ?, 'sale_used', 'sale', ?, ?, ?)`
    ).run(customerPhone, -exchangeCreditUsed, newBal, saleId, `Used on ${invoiceNo}`, reqUser.id);

    if (fromReturnId) {
      db.prepare(
        `UPDATE sales_returns SET replacement_sale_id = ? WHERE id = ? AND replacement_sale_id IS NULL`
      ).run(saleId, fromReturnId);
    } else {
      const pendingReturn = db
        .prepare(
          `SELECT id FROM sales_returns WHERE customer_phone = ? AND refund_method = 'exchange' AND replacement_sale_id IS NULL ORDER BY id DESC LIMIT 1`
        )
        .get(customerPhone);
      if (pendingReturn) {
        db.prepare(`UPDATE sales_returns SET replacement_sale_id = ? WHERE id = ?`).run(
          saleId,
          pendingReturn.id
        );
      }
    }
  }

  if (customer) {
    db.prepare(
      `UPDATE customers SET
        total_spent = total_spent + ?,
        visit_count = visit_count + 1,
        updated_at = datetime('now', 'localtime')
       WHERE id = ?`
    ).run(netPaid, customer.id);
  }

  return db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId);
}

function dispatchSaleWhatsApp(sale) {
  if (sale && sale.whatsapp_status === 'pending' && typeof onSaleCreatedHook === 'function') {
    setImmediate(() => {
      try {
        onSaleCreatedHook(sale.id);
      } catch (e) {
        console.error('[WhatsApp Hook Error]', e);
      }
    });
  }
}

// Create POS Sale (single atomic DB transaction)
router.post('/', authenticate, (req, res) => {
  const db = getDb();
  const settings = getSettingsMap(db);
  const createdSale = db.transaction(() =>
    executeSingleSale(db, { reqUser: req.user, body: req.body, settings })
  )();
  dispatchSaleWhatsApp(createdSale);
  res.status(201).json({ sale: createdSale });
});

// Split Mixed-Cart Checkout (creates GST bill + Estimated bill inside ONE transaction)
router.post('/split-checkout', authenticate, (req, res) => {
  const b = req.body || {};
  const gstItems = Array.isArray(b.gst_items) ? b.gst_items : [];
  const estItems = Array.isArray(b.est_items) ? b.est_items : [];
  if (gstItems.length === 0 || estItems.length === 0) {
    return res.status(400).json({ error: 'Split checkout requires both GST items and Estimated items' });
  }

  const db = getDb();
  const settings = getSettingsMap(db);

  // Estimate group subtotals so fixed bill discount splits proportionally
  const calcSubtotal = (arr) => {
    let s = 0;
    for (const it of arr) {
      const v = db.prepare(`SELECT selling_price FROM product_variants WHERE id = ?`).get(parseInt(it.variant_id, 10));
      const p = Number(v?.selling_price || 0);
      const qty = Math.max(1, parseInt(it.qty || 1, 10));
      const dVal = Math.max(0, Number(it.discount_value || 0));
      let disc = 0;
      if (it.discount_type === 'percent') disc = round2((p * Math.min(100, dVal)) / 100);
      else if (it.discount_type === 'fixed') disc = round2(Math.min(p, dVal));
      s = round2(s + (p - disc) * qty);
    }
    return s;
  };

  const gstSub = calcSubtotal(gstItems);
  const estSub = calcSubtotal(estItems);
  const combinedSub = round2(gstSub + estSub);

  const billDiscType = ['none', 'percent', 'fixed'].includes(b.bill_discount_type) ? b.bill_discount_type : 'none';
  const billDiscVal = Math.max(0, Number(b.bill_discount_value || 0));
  let gstDiscVal = billDiscVal;
  let estDiscVal = billDiscVal;
  if (billDiscType === 'fixed' && combinedSub > 0) {
    gstDiscVal = round2((gstSub / combinedSub) * Math.min(combinedSub, billDiscVal));
    estDiscVal = round2(Math.min(combinedSub, billDiscVal) - gstDiscVal);
  }

  const sales = db.transaction(() => {
    const gstSale = executeSingleSale(db, {
      reqUser: req.user,
      settings,
      body: {
        ...b,
        bill_type: 'gst',
        items: gstItems.map((i) => ({ ...i, lot_bill_type: i.lot_bill_type || 'gst' })),
        bill_discount_type: billDiscType,
        bill_discount_value: gstDiscVal,
        payment_mode: b.gst_payment_mode || b.payment_mode || 'cash',
        split_cash: b.gst_split_cash ?? b.split_cash ?? 0,
        split_upi: b.gst_split_upi ?? b.split_upi ?? 0,
        split_card: b.gst_split_card ?? b.split_card ?? 0,
      },
    });
    const estSale = executeSingleSale(db, {
      reqUser: req.user,
      settings,
      body: {
        ...b,
        bill_type: 'estimate',
        items: estItems.map((i) => ({ ...i, lot_bill_type: i.lot_bill_type || 'estimate' })),
        bill_discount_type: billDiscType,
        bill_discount_value: estDiscVal,
        payment_mode: b.est_payment_mode || b.payment_mode || 'cash',
        split_cash: b.est_split_cash ?? b.split_cash ?? 0,
        split_upi: b.est_split_upi ?? b.split_upi ?? 0,
        split_card: b.est_split_card ?? b.split_card ?? 0,
      },
    });
    return [gstSale, estSale];
  })();

  for (const s of sales) dispatchSaleWhatsApp(s);
  res.status(201).json({ sales, sale: sales[0] });
});

router.get('/:id/invoice-pdf', authenticate, async (req, res, next) => {
  try {
    const saleId = parseInt(req.params.id, 10);
    await generateInvoicePDF(saleId, res);
  } catch (err) {
    next(err);
  }
});

// Sales History list (admin only)
router.get('/', authenticate, requireRole('admin'), (req, res) => {
  const { from, to, bill_type, whatsapp_status, payment_mode, search, deleted } = req.query;
  const showDeleted = deleted === '1';
  const db = getDb();

  let sql = `SELECT * FROM sales WHERE ${showDeleted ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'}`;
  const params = [];

  if (from) {
    sql += ` AND date(created_at) >= date(?)`;
    params.push(from);
  }
  if (to) {
    sql += ` AND date(created_at) <= date(?)`;
    params.push(to);
  }
  if (bill_type) {
    sql += ` AND bill_type = ?`;
    params.push(bill_type);
  }
  if (whatsapp_status) {
    sql += ` AND whatsapp_status = ?`;
    params.push(whatsapp_status);
  }
  if (payment_mode) {
    sql += ` AND payment_mode = ?`;
    params.push(payment_mode);
  }
  if (search) {
    const like = `%${String(search).trim().toLowerCase()}%`;
    sql += ` AND (LOWER(invoice_no) LIKE ? OR LOWER(customer_name) LIKE ? OR LOWER(customer_phone) LIKE ?)`;
    params.push(like, like, like);
  }

  sql += ` ORDER BY id DESC LIMIT 300`;
  const sales = db.prepare(sql).all(...params);
  res.json({ sales });
});

// Search sales for Returns (accessible to admin, or staff when admin-pin return setting is on)
router.get('/search-for-return', authenticate, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const db = getDb();
  const settings = getSettingsMap(db);
  if (
    req.user.role !== 'admin' &&
    settings.allow_staff_returns_with_admin_pin !== 'true'
  ) {
    return res.status(403).json({ error: 'Access denied' });
  }

  let sql = `SELECT id, invoice_no, bill_type, customer_name, customer_phone, grand_total, total_mrp, discount_amount, net_paid, salesperson_id, salesperson_name, created_at FROM sales WHERE deleted_at IS NULL`;
  const params = [];
  if (q) {
    const like = `%${q}%`;
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 6) {
      sql += ` AND (LOWER(invoice_no) LIKE ? OR LOWER(customer_name) LIKE ? OR LOWER(customer_phone) LIKE ? OR customer_phone LIKE ?)`;
      params.push(like, like, like, `%${digits.slice(-10)}%`);
    } else {
      sql += ` AND (LOWER(invoice_no) LIKE ? OR LOWER(customer_name) LIKE ? OR LOWER(customer_phone) LIKE ?)`;
      params.push(like, like, like);
    }
  }
  sql += ` ORDER BY id DESC LIMIT 30`;
  const sales = db.prepare(sql).all(...params);
  res.json({ sales });
});

// Sale details (items + previous returned qty per sale_item)
router.get('/:id', authenticate, (req, res) => {
  const saleId = parseInt(req.params.id, 10);
  const db = getDb();
  const settings = getSettingsMap(db);
  if (
    req.user.role !== 'admin' &&
    settings.allow_staff_returns_with_admin_pin !== 'true'
  ) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const sale = db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId);
  if (!sale) return res.status(404).json({ error: 'Sale not found' });

  const items = db
    .prepare(
      `SELECT si.*,
              pt.return_policy, pt.return_window_days, pt.name AS type_name,
              COALESCE((SELECT SUM(sr.qty) FROM sales_returns sr WHERE sr.sale_item_id = si.id), 0) AS already_returned_qty
       FROM sale_items si
       JOIN product_types pt ON pt.id = si.product_type_id
       WHERE si.sale_id = ?
       ORDER BY si.id ASC`
    )
    .all(saleId);

  const safeSale = sanitizeProductForRole(sale, req.user.role);
  const safeItems = items.map((it) => sanitizeProductForRole(it, req.user.role));

  res.json({ sale: safeSale, items: safeItems });
});

// Resend invoice PDF on WhatsApp (optionally to a different number)
router.post('/:id/resend-whatsapp', authenticate, requireRole('admin'), async (req, res) => {
  const saleId = parseInt(req.params.id, 10);
  const phone = req.body?.phone || null;
  const result = await whatsappService.deliverSaleInvoiceNow(saleId, phone);
  if (!result.ok) {
    return res.status(400).json({ error: result.error || 'Failed to send WhatsApp message' });
  }
  const db = getDb();
  const sale = db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId);
  res.json({ ok: true, sale });
});

// Retry all failed WhatsApp sends
router.post('/retry-failed-whatsapp', authenticate, requireRole('admin'), async (req, res) => {
  const results = await whatsappService.retryAllFailed();
  res.json({ results });
});

// Convert Estimated bill to GST bill
router.post('/:id/convert-to-gst', authenticate, requireRole('admin'), (req, res) => {
  const saleId = parseInt(req.params.id, 10);
  const db = getDb();
  const sale = db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId);
  if (!sale) return res.status(404).json({ error: 'Sale not found' });
  if (sale.bill_type === 'gst') {
    return res.status(400).json({ error: 'This bill is already a GST invoice' });
  }

  const settings = getSettingsMap(db);
  const gstEnabled = settings.gst_enabled !== 'false';
  const items = db
    .prepare(
      `SELECT si.*, p.gst_rate_override, pt.slab_enabled, pt.slab_threshold, pt.slab_below_gst, pt.slab_above_gst, pt.default_gst_pct
       FROM sale_items si
       JOIN products p ON p.id = si.product_id
       JOIN product_types pt ON pt.id = si.product_type_id
       WHERE si.sale_id = ?`
    )
    .all(saleId);

  const tx = db.transaction(() => {
    let totalTaxable = 0;
    let totalCgst = 0;
    let totalSgst = 0;
    let totalIgst = 0;
    let totalGst = 0;

    for (const it of items) {
      const unitEff = it.qty > 0 ? it.net_line_amount / it.qty : 0;
      const rate = resolveGstRate({
        gstEnabled,
        billType: 'gst',
        productGstOverride: it.gst_rate_override,
        productType: it,
        unitDiscountedPrice: unitEff,
      });
      const br = calculateGstBreakdown({
        inclusiveAmount: it.net_line_amount,
        gstRate: rate,
        billingState: sale.billing_state || 'local',
        billType: 'gst',
        gstEnabled,
      });

      db.prepare(
        `UPDATE sale_items SET gst_rate = ?, taxable_value = ?, cgst_amount = ?, sgst_amount = ?, igst_amount = ?, gst_amount = ? WHERE id = ?`
      ).run(br.gstRate, br.taxableValue, br.cgst, br.sgst, br.igst, br.totalGst, it.id);

      totalTaxable = round2(totalTaxable + br.taxableValue);
      totalCgst = round2(totalCgst + br.cgst);
      totalSgst = round2(totalSgst + br.sgst);
      totalIgst = round2(totalIgst + br.igst);
      totalGst = round2(totalGst + br.totalGst);
    }

    const newInvoiceNo = nextInvoiceNo(db, 'gst');
    db.prepare(
      `UPDATE sales SET invoice_no = ?, bill_type = 'gst', taxable_amount = ?, cgst_amount = ?, sgst_amount = ?, igst_amount = ?, total_gst = ? WHERE id = ?`
    ).run(newInvoiceNo, totalTaxable, totalCgst, totalSgst, totalIgst, totalGst, saleId);

    return db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId);
  });

  res.json({ sale: tx() });
});

module.exports = {
  router,
  setOnSaleCreatedHook,
};
