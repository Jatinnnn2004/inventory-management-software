const express = require('express');
const XLSX = require('xlsx');
const { getDb } = require('../db/connection');
const { authenticate, requireRole, sanitizeProductForRole } = require('../middleware/auth');
const { generateNextBarcode, createPiecesForVariant } = require('../utils/barcode');
const { createOpeningOrManualLot } = require('../utils/lots');
const { round2 } = require('../utils/gst');
const { logAudit } = require('../utils/audit');
const { getSettingsMap } = require('./settings');

const router = express.Router();

function requireInventoryAddPermission(req, res, next) {
  if (req.user.role === 'admin') return next();
  const settings = getSettingsMap(getDb());
  if (settings.staff_can_add_inventory === 'false') {
    return res.status(403).json({ error: 'Staff permission disabled: staff_can_add_inventory' });
  }
  next();
}

function nextPurchaseNo(db) {
  const today = new Date();
  const ymd = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(
    today.getDate()
  ).padStart(2, '0')}`;
  const prefix = `PUR-${ymd}-`;
  const row = db
    .prepare(`SELECT purchase_no FROM purchases WHERE purchase_no LIKE ? ORDER BY id DESC LIMIT 1`)
    .get(`${prefix}%`);
  const lastSeq = row ? parseInt(row.purchase_no.slice(prefix.length), 10) || 0 : 0;
  return `${prefix}${String(lastSeq + 1).padStart(4, '0')}`;
}

function buildVariantLabel(size, colour) {
  return [String(size || '').trim(), String(colour || '').trim()].filter(Boolean).join(' | ');
}

function resolveOrCreateSupplier(db, { supplierId, supplierName, supplierPhone = '', gstin = '', address = '' }) {
  if (supplierId) {
    const byId = db.prepare(`SELECT * FROM suppliers WHERE id = ? AND deleted_at IS NULL`).get(parseInt(supplierId, 10));
    if (byId) return byId;
  }
  const cleanName = String(supplierName || '').trim();
  if (!cleanName) return null;
  const existing = db
    .prepare(`SELECT * FROM suppliers WHERE LOWER(name) = LOWER(?) AND deleted_at IS NULL`)
    .get(cleanName);
  if (existing) {
    if (supplierPhone && !existing.phone) {
      db.prepare(`UPDATE suppliers SET phone = ? WHERE id = ?`).run(String(supplierPhone).trim(), existing.id);
    }
    return existing;
  }
  const info = db
    .prepare(`INSERT INTO suppliers (name, phone, gstin, address) VALUES (?, ?, ?, ?)`)
    .run(cleanName, String(supplierPhone || '').trim(), String(gstin || '').trim(), String(address || '').trim());
  return db.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(info.lastInsertRowid);
}

// List suppliers (Admin only)
router.get('/suppliers', authenticate, requireRole('admin'), (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim().toLowerCase();
  const showDeleted = req.query.deleted === '1';
  let sql = `SELECT * FROM suppliers WHERE ${showDeleted ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'}`;
  const params = [];
  if (q) {
    sql += ` AND (LOWER(name) LIKE ? OR LOWER(phone) LIKE ?)`;
    params.push(`%${q}%`, `%${q}%`);
  }
  sql += ` ORDER BY name ASC`;
  res.json({ suppliers: db.prepare(sql).all(...params) });
});

// Quick-add supplier (Admin only)
router.post('/suppliers', authenticate, requireRole('admin'), (req, res) => {
  const { name, phone = '', gstin = '', address = '' } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Supplier name is required' });
  }
  const db = getDb();
  const existing = db
    .prepare(`SELECT * FROM suppliers WHERE LOWER(name) = LOWER(?) AND deleted_at IS NULL`)
    .get(String(name).trim());
  if (existing) {
    return res.status(409).json({ error: 'Supplier already exists', supplier: existing });
  }
  const info = db
    .prepare(`INSERT INTO suppliers (name, phone, gstin, address) VALUES (?, ?, ?, ?)`)
    .run(String(name).trim(), String(phone).trim(), String(gstin).trim(), String(address).trim());
  const supplier = db.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(info.lastInsertRowid);
  res.status(201).json({ supplier });
});

// Purchases ledger with filters (Admin only)
router.get('/', authenticate, requireRole('admin'), (req, res) => {
  const db = getDb();
  const { from, to, supplier_name, bill_type, deleted } = req.query;
  const showDeleted = deleted === '1';

  let sql = `
    SELECT p.*, u.full_name AS created_by_name,
           (SELECT COUNT(*) FROM purchase_items pi WHERE pi.purchase_id = p.id) AS item_lines,
           (SELECT COALESCE(SUM(pi.qty), 0) FROM purchase_items pi WHERE pi.purchase_id = p.id) AS total_qty
    FROM purchases p
    LEFT JOIN users u ON u.id = p.created_by
    WHERE ${showDeleted ? 'p.deleted_at IS NOT NULL' : 'p.deleted_at IS NULL'}
  `;
  const params = [];
  if (from) {
    sql += ` AND date(p.purchase_date) >= date(?)`;
    params.push(from);
  }
  if (to) {
    sql += ` AND date(p.purchase_date) <= date(?)`;
    params.push(to);
  }
  if (supplier_name && String(supplier_name).trim()) {
    sql += ` AND LOWER(p.supplier_name) LIKE ?`;
    params.push(`%${String(supplier_name).trim().toLowerCase()}%`);
  }
  if (bill_type && ['gst', 'estimate'].includes(bill_type)) {
    sql += ` AND p.bill_type = ?`;
    params.push(bill_type);
  }
  sql += ` ORDER BY p.id DESC LIMIT 300`;

  const purchases = db.prepare(sql).all(...params);
  res.json({ purchases });
});

// Export purchases ledger to Excel/CSV (Admin only)
router.get('/export', authenticate, requireRole('admin'), (req, res) => {
  const db = getDb();
  const { from, to, supplier_name, bill_type, format = 'xlsx' } = req.query;
  let sql = `
    SELECT p.purchase_no, p.purchase_date, p.supplier_name, p.supplier_phone,
           p.supplier_invoice_no, p.bill_type, p.payment_status, p.amount_paid,
           p.payment_mode, p.total_amount, p.notes
    FROM purchases p
    WHERE p.deleted_at IS NULL
  `;
  const params = [];
  if (from) {
    sql += ` AND date(p.purchase_date) >= date(?)`;
    params.push(from);
  }
  if (to) {
    sql += ` AND date(p.purchase_date) <= date(?)`;
    params.push(to);
  }
  if (supplier_name && String(supplier_name).trim()) {
    sql += ` AND LOWER(p.supplier_name) LIKE ?`;
    params.push(`%${String(supplier_name).trim().toLowerCase()}%`);
  }
  if (bill_type && ['gst', 'estimate'].includes(bill_type)) {
    sql += ` AND p.bill_type = ?`;
    params.push(bill_type);
  }
  sql += ` ORDER BY p.id DESC`;

  const rows = db.prepare(sql).all(...params);
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Purchases');

  if (format === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(ws);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="purchases-ledger.csv"');
    return res.send(csv);
  }
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="purchases-ledger.xlsx"');
  res.send(buf);
});

router.get('/:id', authenticate, requireRole('admin'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const db = getDb();
  const purchase = db.prepare(`SELECT * FROM purchases WHERE id = ?`).get(id);
  if (!purchase) return res.status(404).json({ error: 'Purchase not found' });
  const items = db
    .prepare(
      `SELECT pi.*, p.name AS product_name, pv.size, pv.colour, pv.barcode,
              COALESCE((SELECT sl.qty_remaining FROM stock_lots sl WHERE sl.purchase_item_id = pi.id LIMIT 1), 0) AS lot_remaining
       FROM purchase_items pi
       JOIN products p ON p.id = pi.product_id
       JOIN product_variants pv ON pv.id = pi.variant_id
       WHERE pi.purchase_id = ?`
    )
    .all(id);
  res.json({ purchase, items });
});

// Merged Inventory + Purchase creation endpoint (Change 4)
// Admin gets full supplier/purchase response; staff may create/add stock with write-only cost and gets cost-free sanitized response.
router.post('/merged', authenticate, requireInventoryAddPermission, (req, res) => {
  const b = req.body || {};
  const isAdmin = req.user.role === 'admin';
  const billType = b.bill_type === 'estimate' ? 'estimate' : b.bill_type === 'gst' ? 'gst' : null;
  if (!billType) {
    return res.status(400).json({ error: 'Purchase bill_type (gst or estimate) is required' });
  }

  const lines = Array.isArray(b.lines) ? b.lines : [];
  if (lines.length === 0) {
    return res.status(400).json({ error: 'At least one item line is required' });
  }

  const supplierName = isAdmin
    ? String(b.supplier_name || '').trim() || 'Direct Supplier'
    : String(b.supplier_name || 'Counter Entry').trim();
  const supplierPhone = isAdmin ? String(b.supplier_phone || '').trim() : '';
  const supplierInvoiceNo = String(b.supplier_invoice_no || '').trim();
  const purchaseDate = b.purchase_date || new Date().toISOString().slice(0, 10);
  const paymentStatus = ['paid', 'partial', 'unpaid'].includes(b.payment_status) ? b.payment_status : 'paid';
  const paymentMode = String(b.payment_mode || 'cash').trim();
  const notes = String(b.notes || '').trim();

  const db = getDb();
  const settings = getSettingsMap(db);
  const perPieceEnabled = settings.unique_barcode_per_piece === 'true';

  const tx = db.transaction(() => {
    const supplier = resolveOrCreateSupplier(db, {
      supplierId: isAdmin ? b.supplier_id : null,
      supplierName,
      supplierPhone,
    });

    const purchaseNo = nextPurchaseNo(db);
    const pInfo = db
      .prepare(
        `INSERT INTO purchases (
          purchase_no, supplier_id, supplier_name, supplier_phone, supplier_invoice_no,
          purchase_date, bill_type, payment_status, amount_paid, payment_mode, total_amount, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        purchaseNo,
        supplier ? supplier.id : null,
        supplier ? supplier.name : supplierName,
        supplierPhone,
        supplierInvoiceNo,
        purchaseDate,
        billType,
        paymentStatus,
        0,
        paymentMode,
        notes,
        req.user.id
      );

    const purchaseId = pInfo.lastInsertRowid;
    let totalPurchaseAmount = 0;
    const touchedProducts = [];
    const labelItems = [];

    const insertPI = db.prepare(
      `INSERT INTO purchase_items (
        purchase_id, product_id, variant_id, qty, cost_price, line_total,
        cost_includes_gst, gst_rate, unit_cost_excl_gst, mrp, selling_price
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertMov = db.prepare(
      `INSERT INTO stock_movements (
        product_id, variant_id, movement_type, qty_change, stock_before, stock_after,
        reason, reference_type, reference_id, created_by
      ) VALUES (?, ?, 'purchase', ?, ?, ?, ?, 'purchase', ?, ?)`
    );

    for (const line of lines) {
      const costInput = Math.max(0, Number(line.cost_price ?? 0));
      const costIncludesGst = Boolean(line.cost_includes_gst);
      const purchaseGstRate = Math.max(0, Number(line.purchase_gst_rate ?? line.gst_rate ?? 0));
      const unitCostExclGst =
        costIncludesGst && purchaseGstRate > 0
          ? round2(costInput / (1 + purchaseGstRate / 100))
          : round2(costInput);

      // Existing variant restock
      if (line.variant_id) {
        const variantId = parseInt(line.variant_id, 10);
        const qty = parseInt(line.qty, 10);
        if (!Number.isInteger(qty) || qty <= 0) {
          throw Object.assign(new Error('Quantity must be a positive integer'), { status: 400 });
        }
        const variant = db
          .prepare(
            `SELECT pv.*, p.product_type_id, p.name AS product_name, pt.has_manufacturer_barcode
             FROM product_variants pv
             JOIN products p ON p.id = pv.product_id
             JOIN product_types pt ON pt.id = p.product_type_id
             WHERE pv.id = ? AND pv.deleted_at IS NULL`
          )
          .get(variantId);
        if (!variant) {
          throw Object.assign(new Error(`Variant ${variantId} not found`), { status: 404 });
        }

        const mrp = line.mrp !== undefined && line.mrp !== '' ? Number(line.mrp) : Number(variant.mrp);
        const sellingPrice =
          line.selling_price !== undefined && line.selling_price !== ''
            ? Number(line.selling_price)
            : Number(variant.selling_price);
        if (mrp > 0 && sellingPrice > mrp) {
          throw Object.assign(new Error(`Selling price cannot exceed MRP for ${variant.product_name}`), { status: 400 });
        }

        const lineTotal = round2(costInput * qty);
        totalPurchaseAmount = round2(totalPurchaseAmount + lineTotal);

        const piInfo = insertPI.run(
          purchaseId,
          variant.product_id,
          variant.id,
          qty,
          costInput,
          lineTotal,
          costIncludesGst ? 1 : 0,
          purchaseGstRate,
          unitCostExclGst,
          mrp,
          sellingPrice
        );

        createOpeningOrManualLot(db, {
          productId: variant.product_id,
          variantId: variant.id,
          billType,
          qty,
          unitCost: unitCostExclGst,
          purchaseId,
          purchaseItemId: piInfo.lastInsertRowid,
          purchaseDate,
          isOpening: 0,
        });

        const newStock = Number(variant.stock_qty) + qty;
        db.prepare(
          `UPDATE product_variants SET
            stock_qty = ?,
            cost_price = ?,
            mrp = ?,
            selling_price = ?,
            updated_at = datetime('now', 'localtime')
           WHERE id = ?`
        ).run(
          newStock,
          unitCostExclGst > 0 ? unitCostExclGst : variant.cost_price,
          mrp,
          sellingPrice,
          variant.id
        );

        insertMov.run(
          variant.product_id,
          variant.id,
          qty,
          variant.stock_qty,
          newStock,
          `Purchase ${purchaseNo} (${billType.toUpperCase()})`,
          purchaseId,
          req.user.id
        );

        if (perPieceEnabled && !variant.has_manufacturer_barcode) {
          createPiecesForVariant(db, {
            productId: variant.product_id,
            variantId: variant.id,
            baseBarcode: variant.barcode,
            qty,
          });
        }

        labelItems.push({
          variant_id: variant.id,
          barcode: variant.barcode,
          name: variant.product_name,
          size: variant.size,
          colour: variant.colour,
          mrp,
          selling_price: sellingPrice,
          copies: qty,
        });
        touchedProducts.push(variant.product_id);
        continue;
      }

      // New product (+ optional multi-variant undergarments grid)
      const productTypeId = parseInt(line.product_type_id, 10);
      const productType = db.prepare(`SELECT * FROM product_types WHERE id = ?`).get(productTypeId);
      if (!productType) {
        throw Object.assign(new Error('Valid product_type_id is required for new product line'), { status: 400 });
      }
      if (!line.name || !String(line.name).trim()) {
        throw Object.assign(new Error('Product name is required'), { status: 400 });
      }

      const baseSelling =
        line.selling_price !== undefined && line.selling_price !== ''
          ? Number(line.selling_price)
          : Number(line.mrp || 0);
      const baseMrp =
        line.mrp !== undefined && line.mrp !== '' ? Number(line.mrp) : baseSelling;
      if (!Number.isFinite(baseMrp) || baseMrp < 0 || !Number.isFinite(baseSelling) || baseSelling < 0) {
        throw Object.assign(new Error('Prices must be non-negative'), { status: 400 });
      }
      if (baseMrp > 0 && baseSelling > baseMrp) {
        throw Object.assign(new Error('Selling price cannot be greater than MRP'), { status: 400 });
      }

      const variantsInput =
        Array.isArray(line.variants) && line.variants.length > 0
          ? line.variants
          : [
              {
                size: line.size || '',
                colour: line.colour || '',
                barcode: line.barcode || '',
                qty: line.qty ?? line.stock_qty ?? 0,
                cost_price: costInput,
                mrp: baseMrp,
                selling_price: baseSelling,
                low_stock_alert: line.low_stock_alert ?? 5,
                batch_no: line.batch_no || '',
                expiry_date: line.expiry_date || '',
              },
            ];

      const seenBarcodes = new Set();
      for (const v of variantsInput) {
        const cleanCode = v.barcode ? String(v.barcode).trim() : '';
        if (productType.has_manufacturer_barcode && !cleanCode) {
          throw Object.assign(new Error(`Barcode is required for ${productType.name}`), { status: 400 });
        }
        if (cleanCode) {
          if (seenBarcodes.has(cleanCode)) {
            throw Object.assign(new Error(`Duplicate barcode "${cleanCode}" in product variants`), { status: 409 });
          }
          seenBarcodes.add(cleanCode);
          const dup = db
            .prepare(`SELECT id FROM product_variants WHERE barcode = ?`)
            .get(cleanCode);
          if (dup) {
            throw Object.assign(new Error(`Barcode ${cleanCode} already exists in inventory`), { status: 409 });
          }
        }
      }

      const pRes = db
        .prepare(
          `INSERT INTO products (
            product_type_id, name, brand, category, fabric, item_code, hsn_code, description,
            image_path, cost_price, mrp, selling_price, gst_rate_override, low_stock_alert, is_active
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
        )
        .run(
          productTypeId,
          String(line.name).trim(),
          String(line.brand || '').trim(),
          String(line.category || '').trim(),
          String(line.fabric || '').trim(),
          String(line.item_code || '').trim(),
          String(line.hsn_code || '').trim(),
          String(line.description || '').trim(),
          String(line.image_path || '').trim(),
          unitCostExclGst,
          baseMrp,
          baseSelling,
          line.gst_rate_override !== undefined && line.gst_rate_override !== ''
            ? Number(line.gst_rate_override)
            : null,
          parseInt(line.low_stock_alert ?? 5, 10) || 5
        );
      const productId = pRes.lastInsertRowid;
      touchedProducts.push(productId);

      for (const v of variantsInput) {
        const qty = parseInt(v.qty ?? v.stock_qty ?? 0, 10);
        if (!Number.isInteger(qty) || qty < 0) {
          throw Object.assign(new Error('Variant quantity must be a non-negative integer'), { status: 400 });
        }
        const vCostIn = v.cost_price !== undefined && v.cost_price !== '' ? Number(v.cost_price) : costInput;
        const vUnitCostExcl =
          costIncludesGst && purchaseGstRate > 0
            ? round2(vCostIn / (1 + purchaseGstRate / 100))
            : round2(vCostIn);
        const vMrp = v.mrp !== undefined && v.mrp !== '' ? Number(v.mrp) : baseMrp;
        const vSell = v.selling_price !== undefined && v.selling_price !== '' ? Number(v.selling_price) : baseSelling;
        if (vMrp > 0 && vSell > vMrp) {
          throw Object.assign(new Error('Variant selling price cannot be greater than MRP'), { status: 400 });
        }

        const barcode =
          v.barcode && String(v.barcode).trim()
            ? String(v.barcode).trim()
            : generateNextBarcode(db, productType.barcode_prefix);
        const size = String(v.size || '').trim();
        const colour = String(v.colour || '').trim();

        const vRes = db
          .prepare(
            `INSERT INTO product_variants (
              product_id, size, colour, variant_label, sku, barcode,
              cost_price, mrp, selling_price, stock_qty, low_stock_alert, batch_no, expiry_date, is_active
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
          )
          .run(
            productId,
            size,
            colour,
            buildVariantLabel(size, colour),
            String(v.sku || '').trim(),
            barcode,
            vUnitCostExcl,
            vMrp,
            vSell,
            qty,
            parseInt(v.low_stock_alert ?? line.low_stock_alert ?? 5, 10) || 5,
            String(v.batch_no || '').trim(),
            String(v.expiry_date || '').trim()
          );
        const variantId = vRes.lastInsertRowid;

        if (qty > 0) {
          const lineTotal = round2(vCostIn * qty);
          totalPurchaseAmount = round2(totalPurchaseAmount + lineTotal);

          const piInfo = insertPI.run(
            purchaseId,
            productId,
            variantId,
            qty,
            vCostIn,
            lineTotal,
            costIncludesGst ? 1 : 0,
            purchaseGstRate,
            vUnitCostExcl,
            vMrp,
            vSell
          );

          createOpeningOrManualLot(db, {
            productId,
            variantId,
            billType,
            qty,
            unitCost: vUnitCostExcl,
            purchaseId,
            purchaseItemId: piInfo.lastInsertRowid,
            purchaseDate,
            isOpening: 0,
          });

          insertMov.run(
            productId,
            variantId,
            qty,
            0,
            qty,
            `Purchase ${purchaseNo} (${billType.toUpperCase()})`,
            purchaseId,
            req.user.id
          );

          if (perPieceEnabled && !productType.has_manufacturer_barcode) {
            createPiecesForVariant(db, {
              productId,
              variantId,
              baseBarcode: barcode,
              qty,
            });
          }
        }

        labelItems.push({
          variant_id: variantId,
          barcode,
          name: String(line.name).trim(),
          size,
          colour,
          mrp: vMrp,
          selling_price: vSell,
          copies: Math.max(1, qty),
        });
      }
    }

    const paidAmount =
      paymentStatus === 'paid'
        ? totalPurchaseAmount
        : paymentStatus === 'unpaid'
        ? 0
        : round2(Math.min(totalPurchaseAmount, Math.max(0, Number(b.amount_paid || 0))));

    db.prepare(`UPDATE purchases SET total_amount = ?, amount_paid = ? WHERE id = ?`).run(
      totalPurchaseAmount,
      paidAmount,
      purchaseId
    );

    logAudit(db, {
      actor: req.user,
      action: 'merged_purchase_created',
      entityType: 'purchase',
      entityId: purchaseId,
      details: { purchase_no: purchaseNo, bill_type: billType, lines: lines.length },
    });

    return {
      purchase: db.prepare(`SELECT * FROM purchases WHERE id = ?`).get(purchaseId),
      productIds: Array.from(new Set(touchedProducts)),
      labelItems,
    };
  });

  const out = tx();
  const prods = out.productIds.map((pid) => {
    const p = db.prepare(`SELECT * FROM products WHERE id = ?`).get(pid);
    const vs = db.prepare(`SELECT * FROM product_variants WHERE product_id = ? AND is_active = 1`).all(pid);
    return sanitizeProductForRole({ ...p, variants: vs }, req.user.role);
  });

  if (!isAdmin) {
    return res.status(201).json({
      message: 'Stock saved successfully',
      products: prods,
      label_items: out.labelItems,
    });
  }

  res.status(201).json({
    purchase: out.purchase,
    products: prods,
    label_items: out.labelItems,
  });
});

// Direct purchase entry (Admin ledger form / API compatibility)
router.post('/', authenticate, requireRole('admin'), (req, res) => {
  const {
    supplier_id = null,
    supplier_name,
    supplier_phone = '',
    supplier_invoice_no = '',
    purchase_date,
    bill_type = 'gst',
    payment_status = 'paid',
    amount_paid,
    payment_mode = 'cash',
    notes = '',
    items = [],
  } = req.body || {};

  if (!supplier_name || !String(supplier_name).trim()) {
    return res.status(400).json({ error: 'Supplier name is required' });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'At least one purchase item is required' });
  }
  const cleanBillType = bill_type === 'estimate' ? 'estimate' : 'gst';

  const db = getDb();
  const settings = getSettingsMap(db);
  const perPieceEnabled = settings.unique_barcode_per_piece === 'true';

  const tx = db.transaction(() => {
    const supplier = resolveOrCreateSupplier(db, {
      supplierId: supplier_id,
      supplierName: supplier_name,
      supplierPhone: supplier_phone,
    });
    const purchaseNo = nextPurchaseNo(db);
    const pDate = purchase_date || new Date().toISOString().slice(0, 10);
    let totalAmount = 0;

    const validatedLines = [];
    for (const line of items) {
      const variantId = parseInt(line.variant_id, 10);
      const qty = parseInt(line.qty, 10);
      const cost = Number(line.cost_price ?? 0);
      const costIncludesGst = Boolean(line.cost_includes_gst);
      const gstRate = Math.max(0, Number(line.gst_rate ?? line.purchase_gst_rate ?? 0));
      const unitCostExcl =
        costIncludesGst && gstRate > 0 ? round2(cost / (1 + gstRate / 100)) : round2(cost);
      if (!Number.isInteger(qty) || qty <= 0) {
        throw Object.assign(new Error('Purchase item qty must be a positive integer'), { status: 400 });
      }
      const variant = db
        .prepare(
          `SELECT pv.*, p.product_type_id, pt.has_manufacturer_barcode
           FROM product_variants pv
           JOIN products p ON p.id = pv.product_id
           JOIN product_types pt ON pt.id = p.product_type_id
           WHERE pv.id = ?`
        )
        .get(variantId);
      if (!variant) {
        throw Object.assign(new Error(`Variant ${variantId} not found`), { status: 404 });
      }
      const lineTotal = round2(qty * cost);
      totalAmount = round2(totalAmount + lineTotal);
      validatedLines.push({ variant, qty, cost, costIncludesGst, gstRate, unitCostExcl, lineTotal });
    }

    const paidAmt =
      payment_status === 'paid'
        ? totalAmount
        : payment_status === 'unpaid'
        ? 0
        : round2(Math.min(totalAmount, Math.max(0, Number(amount_paid || 0))));

    const pInfo = db
      .prepare(
        `INSERT INTO purchases (
          purchase_no, supplier_id, supplier_name, supplier_phone, supplier_invoice_no,
          purchase_date, bill_type, payment_status, amount_paid, payment_mode, total_amount, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        purchaseNo,
        supplier ? supplier.id : null,
        supplier ? supplier.name : String(supplier_name).trim(),
        String(supplier_phone).trim(),
        String(supplier_invoice_no).trim(),
        pDate,
        cleanBillType,
        ['paid', 'partial', 'unpaid'].includes(payment_status) ? payment_status : 'paid',
        paidAmt,
        String(payment_mode || 'cash').trim(),
        totalAmount,
        String(notes).trim(),
        req.user.id
      );

    const purchaseId = pInfo.lastInsertRowid;
    const insertItem = db.prepare(
      `INSERT INTO purchase_items (
        purchase_id, product_id, variant_id, qty, cost_price, line_total,
        cost_includes_gst, gst_rate, unit_cost_excl_gst, mrp, selling_price
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const line of validatedLines) {
      const { variant, qty, cost, costIncludesGst, gstRate, unitCostExcl, lineTotal } = line;
      const piInfo = insertItem.run(
        purchaseId,
        variant.product_id,
        variant.id,
        qty,
        cost,
        lineTotal,
        costIncludesGst ? 1 : 0,
        gstRate,
        unitCostExcl,
        variant.mrp,
        variant.selling_price
      );

      createOpeningOrManualLot(db, {
        productId: variant.product_id,
        variantId: variant.id,
        billType: cleanBillType,
        qty,
        unitCost: unitCostExcl,
        purchaseId,
        purchaseItemId: piInfo.lastInsertRowid,
        purchaseDate: pDate,
        isOpening: 0,
      });

      const newStock = Number(variant.stock_qty) + qty;
      db.prepare(
        `UPDATE product_variants SET stock_qty = ?, cost_price = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`
      ).run(newStock, unitCostExcl > 0 ? unitCostExcl : variant.cost_price, variant.id);

      db.prepare(
        `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
         VALUES (?, ?, 'purchase', ?, ?, ?, ?, 'purchase', ?, ?)`
      ).run(
        variant.product_id,
        variant.id,
        qty,
        variant.stock_qty,
        newStock,
        `Purchase ${purchaseNo} (${cleanBillType.toUpperCase()})`,
        purchaseId,
        req.user.id
      );

      if (perPieceEnabled && !variant.has_manufacturer_barcode) {
        createPiecesForVariant(db, {
          productId: variant.product_id,
          variantId: variant.id,
          baseBarcode: variant.barcode,
          qty,
        });
      }
    }

    return db.prepare(`SELECT * FROM purchases WHERE id = ?`).get(purchaseId);
  });

  const created = tx();
  res.status(201).json({ purchase: created });
});

module.exports = router;
