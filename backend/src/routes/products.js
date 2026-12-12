const path = require('path');
const fs = require('fs');
const express = require('express');
const multer = require('multer');
const { getDb } = require('../db/connection');
const { authenticate, requireRole, sanitizeProductForRole } = require('../middleware/auth');
const { generateNextBarcode, createPiecesForVariant } = require('../utils/barcode');
const { resolveGstRate } = require('../utils/gst');
const { getSettingsMap } = require('./settings');
const {
  getDefaultBillTypeSetting,
  getVariantLotSummary,
  createOpeningOrManualLot,
  allocateLotsFIFO,
} = require('../utils/lots');
const { getUploadsDir } = require('../utils/appPaths');

const router = express.Router();

const productUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(getUploadsDir(), 'products');
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || '.png').toLowerCase();
      cb(null, `prod-${Date.now()}-${Math.round(Math.random() * 1e5)}${ext}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
});

function buildVariantLabel(size, colour) {
  return [String(size || '').trim(), String(colour || '').trim()].filter(Boolean).join(' | ');
}

function hydrateProducts(db, products, role) {
  if (!products.length) return [];
  const ids = products.map((p) => p.id);
  const placeholders = ids.map(() => '?').join(',');
  const variants = db
    .prepare(
      `SELECT * FROM product_variants WHERE product_id IN (${placeholders}) AND is_active = 1 ORDER BY id ASC`
    )
    .all(...ids);

  const byProduct = new Map();
  for (const v of variants) {
    const lotSum = getVariantLotSummary(db, v.id);
    const enrichedVar = {
      ...v,
      gst_stock: lotSum.gst_stock,
      est_stock: lotSum.est_stock,
      default_bill_type: lotSum.default_bill_type,
      has_both_lots: lotSum.has_both_lots,
    };
    if (!byProduct.has(v.product_id)) byProduct.set(v.product_id, []);
    byProduct.get(v.product_id).push(enrichedVar);
  }

  return products.map((p) => {
    const pVariants = byProduct.get(p.id) || [];
    const totalStock = pVariants.reduce((sum, v) => sum + Number(v.stock_qty || 0), 0);
    const enriched = {
      ...p,
      total_stock: totalStock,
      variants: pVariants,
    };
    return sanitizeProductForRole(enriched, role);
  });
}

// POS lookup by variant barcode OR piece_barcode (accessible to staff & admin; cost_price stripped for staff)
router.get('/lookup', authenticate, (req, res) => {
  const code = String(req.query.barcode || '').trim();
  if (!code) {
    return res.status(400).json({ error: 'Barcode is required' });
  }

  const db = getDb();
  const settings = getSettingsMap(db);
  const gstEnabled = settings.gst_enabled !== 'false';
  const perPieceEnabled = settings.unique_barcode_per_piece === 'true';

  // First check piece barcode
  let piece = db
    .prepare(`SELECT * FROM product_pieces WHERE piece_barcode = ?`)
    .get(code);
  let variant = null;

  if (piece) {
    if (piece.status !== 'in_stock') {
      return res.status(400).json({
        error: `Piece ${code} is not in stock (status: ${piece.status})`,
      });
    }
    variant = db
      .prepare(`SELECT * FROM product_variants WHERE id = ? AND is_active = 1`)
      .get(piece.variant_id);
  } else {
    variant = db
      .prepare(`SELECT * FROM product_variants WHERE barcode = ? AND is_active = 1`)
      .get(code);
  }

  if (!variant) {
    return res.status(404).json({ error: `No active product found for barcode: ${code}` });
  }

  const product = db
    .prepare(`SELECT * FROM products WHERE id = ? AND is_active = 1`)
    .get(variant.product_id);
  if (!product) {
    return res.status(404).json({ error: 'Product is inactive or deleted' });
  }

  const productType = db
    .prepare(`SELECT * FROM product_types WHERE id = ?`)
    .get(product.product_type_id);

  // If per-piece tracking is ON for generated-barcode product and user scanned the variant barcode directly,
  // auto-pick an available in_stock piece or tell POS if none left.
  if (perPieceEnabled && !productType.has_manufacturer_barcode && !piece) {
    piece = db
      .prepare(
        `SELECT * FROM product_pieces WHERE variant_id = ? AND status = 'in_stock' ORDER BY id ASC LIMIT 1`
      )
      .get(variant.id);
  }

  const unitPrice = Number(variant.selling_price || product.selling_price || 0);
  const gstRate = resolveGstRate({
    gstEnabled,
    billType: 'gst',
    productGstOverride: product.gst_rate_override,
    productType,
    unitDiscountedPrice: unitPrice,
  });

  const lotSum = getVariantLotSummary(db, variant.id);
  const enrichedVariant = {
    ...variant,
    gst_stock: lotSum.gst_stock,
    est_stock: lotSum.est_stock,
    default_bill_type: lotSum.default_bill_type,
    has_both_lots: lotSum.has_both_lots,
  };

  const payload = {
    product: sanitizeProductForRole(product, req.user.role),
    variant: sanitizeProductForRole(enrichedVariant, req.user.role),
    productType,
    piece: piece || null,
    gst_rate: gstRate,
  };

  res.json(payload);
});

// POS product search / browse (accessible to staff & admin; cost_price stripped for staff)
router.get('/pos-search', authenticate, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const typeId = req.query.type_id ? parseInt(req.query.type_id, 10) : null;
  const db = getDb();
  const settings = getSettingsMap(db);
  const gstEnabled = settings.gst_enabled !== 'false';

  let sql = `
    SELECT v.*,
           p.name AS product_name, p.brand, p.category, p.fabric, p.item_code, p.hsn_code,
           p.product_type_id, p.gst_rate_override, p.image_path,
           pt.name AS type_name, pt.slug AS type_slug, pt.has_manufacturer_barcode,
           pt.has_variants, pt.default_gst_pct, pt.slab_enabled, pt.slab_threshold,
           pt.slab_below_gst, pt.slab_above_gst, pt.return_policy, pt.return_window_days
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    JOIN product_types pt ON pt.id = p.product_type_id
    WHERE v.is_active = 1 AND p.is_active = 1 AND pt.is_active = 1
  `;
  const params = [];
  if (typeId) {
    sql += ` AND p.product_type_id = ?`;
    params.push(typeId);
  }
  if (q) {
    sql += ` AND (LOWER(p.name) LIKE ? OR LOWER(p.brand) LIKE ? OR LOWER(p.category) LIKE ? OR LOWER(v.barcode) LIKE ? OR LOWER(v.size) LIKE ? OR LOWER(v.colour) LIKE ?)`;
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like);
  }
  sql += ` ORDER BY p.name ASC, v.id ASC LIMIT 120`;

  const rows = db.prepare(sql).all(...params);
  const items = rows.map((r) => {
    const gstRate = resolveGstRate({
      gstEnabled,
      billType: 'gst',
      productGstOverride: r.gst_rate_override,
      productType: r,
      unitDiscountedPrice: r.selling_price,
    });
    const lotSum = getVariantLotSummary(db, r.id);
    const clean = sanitizeProductForRole(r, req.user.role);
    clean.gst_rate = gstRate;
    clean.gst_stock = lotSum.gst_stock;
    clean.est_stock = lotSum.est_stock;
    clean.default_bill_type = lotSum.default_bill_type;
    clean.has_both_lots = lotSum.has_both_lots;
    return clean;
  });

  res.json({ items });
});

function requireInventoryPermission(settingKey) {
  return (req, res, next) => {
    if (req.user.role === 'admin') return next();
    const settings = getSettingsMap(getDb());
    if (settings[settingKey] === 'false') {
      return res.status(403).json({ error: `Staff permission disabled: ${settingKey}` });
    }
    next();
  };
}

// Inventory listing (admin full, staff without cost_price when permitted)
router.get('/', authenticate, requireInventoryPermission('staff_can_view_inventory'), (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim().toLowerCase();
  const typeId = req.query.type_id ? parseInt(req.query.type_id, 10) : null;
  const includeInactive = req.query.include_inactive === '1';
  const showDeleted = req.user.role === 'admin' && req.query.deleted === '1';

  let sql = `
    SELECT p.*, pt.name AS type_name, pt.slug AS type_slug,
           pt.has_manufacturer_barcode, pt.has_variants, pt.barcode_prefix,
           pt.default_gst_pct, pt.slab_enabled, pt.slab_threshold, pt.slab_below_gst, pt.slab_above_gst
    FROM products p
    JOIN product_types pt ON pt.id = p.product_type_id
    WHERE ${showDeleted ? 'p.deleted_at IS NOT NULL' : 'p.deleted_at IS NULL'}
  `;
  const params = [];
  if (!includeInactive && !showDeleted) {
    sql += ` AND p.is_active = 1`;
  }
  if (typeId) {
    sql += ` AND p.product_type_id = ?`;
    params.push(typeId);
  }
  if (q) {
    sql += ` AND (
      LOWER(p.name) LIKE ? OR LOWER(p.brand) LIKE ? OR LOWER(p.category) LIKE ? OR LOWER(p.item_code) LIKE ? OR LOWER(p.hsn_code) LIKE ?
      OR EXISTS (SELECT 1 FROM product_variants pv WHERE pv.product_id = p.id AND (LOWER(pv.barcode) LIKE ? OR LOWER(pv.size) LIKE ? OR LOWER(pv.colour) LIKE ?))
    )`;
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like, like, like);
  }
  sql += ` ORDER BY p.id DESC`;

  const products = db.prepare(sql).all(...params);
  res.json({ products: hydrateProducts(db, products, req.user.role) });
});

// Low-stock variant list (cost stripped for staff)
router.get('/low-stock', authenticate, requireInventoryPermission('staff_can_view_inventory'), (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT v.*, p.name AS product_name, p.brand, p.category, pt.name AS type_name
       FROM product_variants v
       JOIN products p ON p.id = v.product_id
       JOIN product_types pt ON pt.id = p.product_type_id
       WHERE v.is_active = 1 AND p.is_active = 1 AND v.deleted_at IS NULL AND p.deleted_at IS NULL AND v.stock_qty <= v.low_stock_alert
       ORDER BY v.stock_qty ASC, p.name ASC`
    )
    .all();
  res.json({ items: rows.map((r) => sanitizeProductForRole(r, req.user.role)) });
});

// Upload product image
router.post(
  '/upload-image',
  authenticate,
  requireInventoryPermission('staff_can_add_inventory'),
  productUpload.single('image'),
  (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: 'Image file is required' });
    }
    res.json({ image_path: `/uploads/products/${req.file.filename}` });
  }
);

// Create product (+ single default variant or multiple undergarment variants)
router.post('/', authenticate, requireInventoryPermission('staff_can_add_inventory'), (req, res) => {
  const b = req.body || {};
  const isAdmin = req.user.role === 'admin';
  const db = getDb();

  const productTypeId = parseInt(b.product_type_id, 10);
  const productType = db.prepare(`SELECT * FROM product_types WHERE id = ?`).get(productTypeId);
  if (!productType) {
    return res.status(400).json({ error: 'Valid product_type_id is required' });
  }
  if (!b.name || !String(b.name).trim()) {
    return res.status(400).json({ error: 'Product name is required' });
  }

  const settings = getSettingsMap(db);
  const perPieceEnabled = settings.unique_barcode_per_piece === 'true';

  const baseCost = b.cost_price === undefined || b.cost_price === '' ? 0 : Number(b.cost_price);
  const baseSelling =
    b.selling_price === undefined || b.selling_price === ''
      ? Number(b.mrp || 0)
      : Number(b.selling_price);
  const baseMrp =
    b.mrp === undefined || b.mrp === '' ? baseSelling : Number(b.mrp);

  if (!Number.isFinite(baseCost) || baseCost < 0) {
    return res.status(400).json({ error: 'Cost price must be a non-negative number' });
  }
  if (!Number.isFinite(baseMrp) || baseMrp < 0) {
    return res.status(400).json({ error: 'MRP must be a non-negative number' });
  }
  if (!Number.isFinite(baseSelling) || baseSelling < 0) {
    return res.status(400).json({ error: 'Selling price must be a non-negative number' });
  }
  if (baseMrp > 0 && baseSelling > baseMrp) {
    return res.status(400).json({ error: 'Selling price cannot be greater than MRP' });
  }

  const baseAlert = parseInt(b.low_stock_alert ?? 5, 10);
  const gstOverride =
    b.gst_rate_override !== undefined &&
    b.gst_rate_override !== null &&
    b.gst_rate_override !== ''
      ? Number(b.gst_rate_override)
      : null;

  // Build variants list
  let variantsInput = Array.isArray(b.variants) ? b.variants : null;
  if (!variantsInput || variantsInput.length === 0) {
    const rawStock = b.stock_qty === undefined || b.stock_qty === '' ? 0 : b.stock_qty;
    const parsedStock = Number(rawStock);
    if (!Number.isInteger(parsedStock) || parsedStock < 0) {
      return res.status(400).json({ error: 'Stock quantity must be a non-negative integer' });
    }
    variantsInput = [
      {
        size: b.size || '',
        colour: b.colour || '',
        sku: b.sku || '',
        barcode: b.barcode || '',
        cost_price: baseCost,
        mrp: baseMrp,
        selling_price: baseSelling,
        stock_qty: parsedStock,
        low_stock_alert: baseAlert,
        batch_no: b.batch_no || '',
        expiry_date: b.expiry_date || '',
      },
    ];
  } else {
    for (const v of variantsInput) {
      const vCost = v.cost_price === undefined || v.cost_price === '' ? baseCost : Number(v.cost_price);
      const vSell =
        v.selling_price === undefined || v.selling_price === ''
          ? baseSelling
          : Number(v.selling_price);
      const vMrp = v.mrp === undefined || v.mrp === '' ? baseMrp : Number(v.mrp);
      const vStock = Number(v.stock_qty === undefined || v.stock_qty === '' ? 0 : v.stock_qty);
      if (!Number.isFinite(vCost) || vCost < 0 || !Number.isFinite(vSell) || vSell < 0 || !Number.isFinite(vMrp) || vMrp < 0) {
        return res.status(400).json({ error: 'Variant prices must be non-negative numbers' });
      }
      if (vMrp > 0 && vSell > vMrp) {
        return res.status(400).json({ error: 'Variant selling price cannot be greater than MRP' });
      }
      if (!Number.isInteger(vStock) || vStock < 0) {
        return res.status(400).json({ error: 'Variant stock quantity must be a non-negative integer' });
      }
    }
  }

  // Validate supplied barcodes (required for manufacturer-barcode types, optional for generated types)
  const seenBarcodes = new Set();
  for (const v of variantsInput) {
    const cleanCode = v.barcode ? String(v.barcode).trim() : '';
    if (productType.has_manufacturer_barcode && !cleanCode) {
      return res
        .status(400)
        .json({ error: `Barcode is required for ${productType.name}` });
    }
    if (cleanCode) {
      if (seenBarcodes.has(cleanCode)) {
        return res
          .status(409)
          .json({ error: `Duplicate barcode "${cleanCode}" in product variants` });
      }
      seenBarcodes.add(cleanCode);
      const existingBarcode = db
        .prepare(`SELECT id FROM product_variants WHERE barcode = ?`)
        .get(cleanCode);
      if (existingBarcode) {
        return res
          .status(409)
          .json({ error: `Barcode ${cleanCode} already exists in inventory` });
      }
    }
  }

  const tx = db.transaction(() => {
    const prodInfo = db
      .prepare(
        `INSERT INTO products (
          product_type_id, name, brand, category, fabric, item_code, hsn_code, description,
          image_path, cost_price, mrp, selling_price, gst_rate_override, low_stock_alert, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .run(
        productTypeId,
        String(b.name).trim(),
        String(b.brand || '').trim(),
        String(b.category || '').trim(),
        String(b.fabric || '').trim(),
        String(b.item_code || '').trim(),
        String(b.hsn_code || '').trim(),
        String(b.description || '').trim(),
        String(b.image_path || '').trim(),
        baseCost,
        baseMrp,
        baseSelling,
        gstOverride,
        Number.isFinite(baseAlert) ? baseAlert : 5
      );

    const productId = prodInfo.lastInsertRowid;
    const insertVar = db.prepare(`
      INSERT INTO product_variants (
        product_id, size, colour, variant_label, sku, barcode,
        cost_price, mrp, selling_price, stock_qty, low_stock_alert, batch_no, expiry_date, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    const insertMov = db.prepare(`
      INSERT INTO stock_movements (
        product_id, variant_id, movement_type, qty_change, stock_before, stock_after,
        reason, reference_type, reference_id, created_by
      ) VALUES (?, ?, 'opening', ?, 0, ?, 'Opening stock on product creation', 'product', ?, ?)
    `);

    const createdVariants = [];
    for (const v of variantsInput) {
      const cleanBarcode =
        v.barcode && String(v.barcode).trim()
          ? String(v.barcode).trim()
          : generateNextBarcode(db, productType.barcode_prefix);

      const qty = Math.max(0, parseInt(v.stock_qty ?? 0, 10) || 0);
      const size = String(v.size || '').trim();
      const colour = String(v.colour || '').trim();
      const label = buildVariantLabel(size, colour);

      const vInfo = insertVar.run(
        productId,
        size,
        colour,
        label,
        String(v.sku || '').trim(),
        cleanBarcode,
        Number(v.cost_price ?? baseCost),
        Number(v.mrp ?? baseMrp),
        Number(v.selling_price ?? baseSelling),
        qty,
        parseInt(v.low_stock_alert ?? baseAlert, 10) || 5,
        String(v.batch_no || '').trim(),
        String(v.expiry_date || '').trim()
      );
      const variantId = vInfo.lastInsertRowid;

      if (qty > 0) {
        insertMov.run(productId, variantId, qty, qty, productId, req.user.id);
        createOpeningOrManualLot(db, {
          productId,
          variantId,
          billType: b.bill_type === 'estimate' ? 'estimate' : getDefaultBillTypeSetting(db),
          qty,
          unitCost: Number(v.cost_price ?? baseCost),
          isOpening: 1,
        });
        if (perPieceEnabled && !productType.has_manufacturer_barcode) {
          createPiecesForVariant(db, {
            productId,
            variantId,
            baseBarcode: cleanBarcode,
            qty,
          });
        }
      }

      createdVariants.push(
        db.prepare(`SELECT * FROM product_variants WHERE id = ?`).get(variantId)
      );
    }

    const product = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
    return { ...product, variants: createdVariants };
  });

  const created = tx();
  res.status(201).json({ product: sanitizeProductForRole(created, req.user.role) });
});

// Update product & optionally add/update variants
router.put('/:id', authenticate, requireInventoryPermission('staff_can_edit_inventory'), (req, res) => {
  const productId = parseInt(req.params.id, 10);
  const db = getDb();
  const existing = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
  if (!existing) {
    return res.status(404).json({ error: 'Product not found' });
  }

  const b = req.body || {};
  const isAdmin = req.user.role === 'admin';
  const productType = db
    .prepare(`SELECT * FROM product_types WHERE id = ?`)
    .get(b.product_type_id ? parseInt(b.product_type_id, 10) : existing.product_type_id);
  const settings = getSettingsMap(db);
  const perPieceEnabled = settings.unique_barcode_per_piece === 'true';

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE products SET
        product_type_id = ?,
        name = ?,
        brand = ?,
        category = ?,
        fabric = ?,
        item_code = ?,
        hsn_code = ?,
        description = ?,
        image_path = ?,
        cost_price = ?,
        mrp = ?,
        selling_price = ?,
        gst_rate_override = ?,
        low_stock_alert = ?,
        is_active = ?,
        updated_at = datetime('now', 'localtime')
       WHERE id = ?`
    ).run(
      productType.id,
      b.name !== undefined ? String(b.name).trim() : existing.name,
      b.brand !== undefined ? String(b.brand).trim() : existing.brand,
      b.category !== undefined ? String(b.category).trim() : existing.category,
      b.fabric !== undefined ? String(b.fabric).trim() : existing.fabric,
      b.item_code !== undefined ? String(b.item_code).trim() : existing.item_code,
      b.hsn_code !== undefined ? String(b.hsn_code).trim() : existing.hsn_code,
      b.description !== undefined ? String(b.description).trim() : existing.description,
      b.image_path !== undefined ? String(b.image_path).trim() : existing.image_path,
      isAdmin && b.cost_price !== undefined ? Number(b.cost_price) : existing.cost_price,
      b.mrp !== undefined ? Number(b.mrp) : existing.mrp,
      b.selling_price !== undefined ? Number(b.selling_price) : existing.selling_price,
      b.gst_rate_override !== undefined
        ? b.gst_rate_override === '' || b.gst_rate_override === null
          ? null
          : Number(b.gst_rate_override)
        : existing.gst_rate_override,
      b.low_stock_alert !== undefined
        ? parseInt(b.low_stock_alert, 10)
        : existing.low_stock_alert,
      b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active,
      productId
    );

    if (Array.isArray(b.variants)) {
      for (const v of b.variants) {
        if (v.id) {
          const ev = db
            .prepare(`SELECT * FROM product_variants WHERE id = ? AND product_id = ?`)
            .get(v.id, productId);
          if (!ev) continue;
          const size = v.size !== undefined ? String(v.size).trim() : ev.size;
          const colour = v.colour !== undefined ? String(v.colour).trim() : ev.colour;
          const nextBarcode =
            v.barcode !== undefined && String(v.barcode).trim()
              ? String(v.barcode).trim()
              : ev.barcode;
          if (nextBarcode !== ev.barcode) {
            const clash = db
              .prepare(`SELECT id FROM product_variants WHERE barcode = ? AND id != ?`)
              .get(nextBarcode, ev.id);
            if (clash) {
              throw Object.assign(new Error(`Barcode ${nextBarcode} already exists in inventory`), {
                status: 409,
              });
            }
          }
          db.prepare(
            `UPDATE product_variants SET
              size = ?, colour = ?, variant_label = ?, sku = ?, barcode = ?,
              cost_price = ?, mrp = ?, selling_price = ?, low_stock_alert = ?,
              batch_no = ?, expiry_date = ?, is_active = ?,
              updated_at = datetime('now', 'localtime')
             WHERE id = ?`
          ).run(
            size,
            colour,
            buildVariantLabel(size, colour),
            v.sku !== undefined ? String(v.sku).trim() : ev.sku,
            nextBarcode,
            isAdmin && v.cost_price !== undefined ? Number(v.cost_price) : ev.cost_price,
            v.mrp !== undefined ? Number(v.mrp) : ev.mrp,
            v.selling_price !== undefined ? Number(v.selling_price) : ev.selling_price,
            v.low_stock_alert !== undefined
              ? parseInt(v.low_stock_alert, 10)
              : ev.low_stock_alert,
            v.batch_no !== undefined ? String(v.batch_no).trim() : ev.batch_no,
            v.expiry_date !== undefined ? String(v.expiry_date).trim() : ev.expiry_date,
            v.is_active !== undefined ? (v.is_active ? 1 : 0) : ev.is_active,
            ev.id
          );
        } else {
          // New variant added during edit
          const suppliedBarcode = v.barcode ? String(v.barcode).trim() : '';
          if (suppliedBarcode) {
            const clash = db
              .prepare(`SELECT id FROM product_variants WHERE barcode = ?`)
              .get(suppliedBarcode);
            if (clash) {
              throw Object.assign(new Error(`Barcode ${suppliedBarcode} already exists in inventory`), {
                status: 409,
              });
            }
          }
          const barcode =
            suppliedBarcode || generateNextBarcode(db, productType.barcode_prefix);
          const qty = Math.max(0, parseInt(v.stock_qty ?? 0, 10) || 0);
          const size = String(v.size || '').trim();
          const colour = String(v.colour || '').trim();
          const vInfo = db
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
              Number(v.cost_price ?? (b.cost_price ?? existing.cost_price)),
              Number(v.mrp ?? (b.mrp ?? existing.mrp)),
              Number(v.selling_price ?? (b.selling_price ?? existing.selling_price)),
              qty,
              parseInt(v.low_stock_alert ?? existing.low_stock_alert, 10) || 5,
              String(v.batch_no || '').trim(),
              String(v.expiry_date || '').trim()
            );

          if (qty > 0) {
            db.prepare(
              `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
               VALUES (?, ?, 'opening', ?, 0, ?, 'New variant added', 'product', ?, ?)`
            ).run(productId, vInfo.lastInsertRowid, qty, qty, productId, req.user.id);

            createOpeningOrManualLot(db, {
              productId,
              variantId: vInfo.lastInsertRowid,
              billType: b.bill_type === 'estimate' ? 'estimate' : getDefaultBillTypeSetting(db),
              qty,
              unitCost: Number(v.cost_price ?? (b.cost_price ?? existing.cost_price)),
              isOpening: 1,
            });

            if (perPieceEnabled && !productType.has_manufacturer_barcode) {
              createPiecesForVariant(db, {
                productId,
                variantId: vInfo.lastInsertRowid,
                baseBarcode: barcode,
                qty,
              });
            }
          }
        }
      }
    }
  });

  tx();
  const updated = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
  res.json({ product: hydrateProducts(db, [updated], req.user.role)[0] });
});

// Stock adjustment for a specific variant (all stock changes go through stock_movements)
router.post('/variants/:variantId/stock-adjust', authenticate, requireInventoryPermission('staff_can_add_inventory'), (req, res) => {
  const variantId = parseInt(req.params.variantId, 10);
  const qtyChange = parseInt(req.body?.qty_change, 10);
  const reason = String(req.body?.reason || '').trim();

  if (!Number.isInteger(qtyChange) || qtyChange === 0) {
    return res.status(400).json({ error: 'Non-zero integer qty_change is required' });
  }
  if (!reason) {
    return res.status(400).json({ error: 'Reason for stock adjustment is required' });
  }

  const db = getDb();
  const variant = db.prepare(`SELECT * FROM product_variants WHERE id = ?`).get(variantId);
  if (!variant) {
    return res.status(404).json({ error: 'Product variant not found' });
  }

  const product = db.prepare(`SELECT * FROM products WHERE id = ?`).get(variant.product_id);
  const productType = db.prepare(`SELECT * FROM product_types WHERE id = ?`).get(product.product_type_id);
  const settings = getSettingsMap(db);
  const perPieceEnabled = settings.unique_barcode_per_piece === 'true';

  const newQty = Number(variant.stock_qty) + qtyChange;
  if (newQty < 0) {
    return res.status(400).json({ error: 'Insufficient stock for negative adjustment' });
  }

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE product_variants SET stock_qty = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`
    ).run(newQty, variantId);

    db.prepare(
      `INSERT INTO stock_movements (
        product_id, variant_id, movement_type, qty_change, stock_before, stock_after,
        reason, reference_type, reference_id, created_by
      ) VALUES (?, ?, 'adjustment', ?, ?, ?, ?, 'variant', ?, ?)`
    ).run(
      variant.product_id,
      variantId,
      qtyChange,
      variant.stock_qty,
      newQty,
      reason,
      variantId,
      req.user.id
    );

    if (qtyChange > 0) {
      createOpeningOrManualLot(db, {
        productId: variant.product_id,
        variantId,
        billType: req.body?.bill_type === 'estimate' ? 'estimate' : getDefaultBillTypeSetting(db),
        qty: qtyChange,
        unitCost: Number(req.body?.cost_price ?? variant.cost_price ?? 0),
        isOpening: 1,
      });
    } else if (qtyChange < 0) {
      allocateLotsFIFO(db, {
        variant: { ...variant, product_name: product.name },
        qty: Math.abs(qtyChange),
        sourceBillType: getDefaultBillTypeSetting(db),
        allowFallbackToOther: true,
      });
    }

    if (qtyChange > 0 && perPieceEnabled && !productType.has_manufacturer_barcode) {
      createPiecesForVariant(db, {
        productId: variant.product_id,
        variantId,
        baseBarcode: variant.barcode,
        qty: qtyChange,
      });
    }
  });

  tx();
  const updated = db.prepare(`SELECT * FROM product_variants WHERE id = ?`).get(variantId);
  res.json({ variant: sanitizeProductForRole(updated, req.user.role) });
});

router.get('/:id/movements', authenticate, requireInventoryPermission('staff_can_view_inventory'), (req, res) => {
  const productId = parseInt(req.params.id, 10);
  const db = getDb();
  const movements = db
    .prepare(
      `SELECT sm.*, pv.size, pv.colour, pv.barcode, u.full_name AS user_name
       FROM stock_movements sm
       JOIN product_variants pv ON pv.id = sm.variant_id
       LEFT JOIN users u ON u.id = sm.created_by
       WHERE sm.product_id = ?
       ORDER BY sm.id DESC LIMIT 200`
    )
    .all(productId);
  res.json({ movements });
});

router.get('/:id/purchases', authenticate, requireRole('admin'), (req, res) => {
  const productId = parseInt(req.params.id, 10);
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT pi.*, pur.purchase_no, pur.supplier_name, pur.supplier_phone, pur.supplier_invoice_no,
              pur.purchase_date, pur.bill_type, pur.payment_status, pur.amount_paid,
              pv.size, pv.colour, pv.barcode,
              COALESCE((SELECT sl.qty_remaining FROM stock_lots sl WHERE sl.purchase_item_id = pi.id LIMIT 1), 0) AS lot_remaining
       FROM purchase_items pi
       JOIN purchases pur ON pur.id = pi.purchase_id
       JOIN product_variants pv ON pv.id = pi.variant_id
       WHERE pi.product_id = ? AND pur.deleted_at IS NULL
       ORDER BY pur.purchase_date DESC, pi.id DESC`
    )
    .all(productId);
  const lots = db
    .prepare(
      `SELECT sl.*, pv.size, pv.colour, pv.barcode
       FROM stock_lots sl
       JOIN product_variants pv ON pv.id = sl.variant_id
       WHERE sl.product_id = ? AND sl.deleted_at IS NULL
       ORDER BY sl.purchase_date ASC, sl.id ASC`
    )
    .all(productId);
  res.json({ purchases: rows, lots });
});

router.delete('/:id', authenticate, requireRole('admin'), (req, res) => {
  const productId = parseInt(req.params.id, 10);
  const db = getDb();
  const existing = db.prepare(`SELECT id FROM products WHERE id = ?`).get(productId);
  if (!existing) {
    return res.status(404).json({ error: 'Product not found' });
  }
  db.transaction(() => {
    db.prepare(
      `UPDATE products SET is_active = 0, updated_at = datetime('now', 'localtime') WHERE id = ?`
    ).run(productId);
    db.prepare(
      `UPDATE product_variants SET is_active = 0, updated_at = datetime('now', 'localtime') WHERE product_id = ?`
    ).run(productId);
  })();
  res.json({ message: 'Product deactivated' });
});

module.exports = router;
