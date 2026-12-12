const path = require('path');
const fs = require('fs');
const os = require('os');
const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const AdmZip = require('adm-zip');
const Database = require('better-sqlite3');
const { getDb, getDbPath, resetDbConnection } = require('../db/connection');
const { runMigrations } = require('../db/migrations');
const { authenticate, requireRole } = require('../middleware/auth');
const { generateNextBarcode, createPiecesForVariant } = require('../utils/barcode');
const { createBackupSnapshot, listBackups } = require('../utils/backup');
const { getUploadsDir } = require('../utils/appPaths');
const { getSettingsMap } = require('./settings');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

// Download import template per product type
router.get('/template', authenticate, requireRole('admin'), (req, res) => {
  const typeId = parseInt(req.query.type_id, 10);
  const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
  const db = getDb();
  const pt = db.prepare(`SELECT * FROM product_types WHERE id = ?`).get(typeId);
  if (!pt) return res.status(400).json({ error: 'Valid type_id is required' });

  let sampleRows = [];
  if (pt.has_variants) {
    // Undergarments template: one row per variant; same product_name grouped
    sampleRows = [
      {
        product_name: 'Comfort Cotton Bra',
        brand: 'Jockey',
        category: 'Bra',
        fabric: 'Cotton',
        hsn_code: '6212',
        size: '34B',
        colour: 'Black',
        barcode: '',
        cost: 300,
        mrp: 599,
        selling_price: 549,
        stock: 5,
        low_stock_alert: 3,
        gst_rate: '',
      },
      {
        product_name: 'Comfort Cotton Bra',
        brand: 'Jockey',
        category: 'Bra',
        fabric: 'Cotton',
        hsn_code: '6212',
        size: '34B',
        colour: 'Skin',
        barcode: '',
        cost: 300,
        mrp: 599,
        selling_price: 549,
        stock: 4,
        low_stock_alert: 3,
        gst_rate: '',
      },
    ];
  } else if (pt.has_manufacturer_barcode) {
    sampleRows = [
      {
        product_name: 'Lakme 9to5 Primer Matte',
        brand: 'Lakme',
        category: 'Lipstick',
        hsn_code: '3304',
        barcode: '8901030701234',
        cost: 280,
        mrp: 550,
        selling_price: 495,
        stock: 10,
        low_stock_alert: 4,
        batch_no: 'B101',
        expiry_date: '2028-06-30',
        gst_rate: '',
      },
    ];
  } else {
    sampleRows = [
      {
        product_name: 'Oxidised Pearl Jhumka',
        brand: 'Krishna',
        category: 'Earrings',
        hsn_code: '7117',
        barcode: '',
        cost: 120,
        mrp: 399,
        selling_price: 349,
        stock: 8,
        low_stock_alert: 3,
        gst_rate: '',
      },
    ];
  }

  const ws = XLSX.utils.json_to_sheet(sampleRows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, pt.name.slice(0, 31));

  if (format === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(ws);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${pt.slug}-import-template.csv"`);
    return res.send(csv);
  }
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', `attachment; filename="${pt.slug}-import-template.xlsx"`);
  res.send(buf);
});

function parseAndValidateRows(db, buffer, productType, { autoGenerateBarcodes = true }) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rawRows = XLSX.utils.sheet_to_json(sheet, { defval: '' });

  const parsed = [];
  const errors = [];

  rawRows.forEach((raw, idx) => {
    const rowNum = idx + 2;
    const productName = String(raw.product_name || raw.name || '').trim();
    const barcode = String(raw.barcode || '').trim();
    const cost = Number(raw.cost ?? raw.cost_price ?? 0);
    const sellingPrice = Number(raw.selling_price ?? raw.price ?? 0);
    const mrp = Number(raw.mrp || sellingPrice || 0);
    const stock = parseInt(raw.stock ?? raw.stock_qty ?? 0, 10);
    const size = String(raw.size || '').trim();
    const colour = String(raw.colour || raw.color || '').trim();
    const rowErrors = [];

    if (!productName) rowErrors.push('Missing product_name');
    if (!Number.isFinite(sellingPrice) || sellingPrice < 0) rowErrors.push('Invalid selling_price');
    if (!Number.isInteger(stock) || stock < 0) rowErrors.push('Stock must be a non-negative integer');
    if (productType.has_manufacturer_barcode && !barcode) {
      rowErrors.push(`Barcode required for ${productType.name}`);
    }
    if (!productType.has_manufacturer_barcode && !barcode && !autoGenerateBarcodes) {
      rowErrors.push('Barcode missing (enable auto-generate barcodes or provide one)');
    }
    if (productType.has_variants && !size && !colour) {
      rowErrors.push('Size or colour recommended/required for undergarment variants');
    }

    const existingVariant = barcode
      ? db.prepare(`SELECT id, product_id, stock_qty FROM product_variants WHERE barcode = ?`).get(barcode)
      : null;

    if (rowErrors.length > 0) {
      errors.push({ row: rowNum, product_name: productName, errors: rowErrors });
    }

    parsed.push({
      row: rowNum,
      product_name: productName,
      brand: String(raw.brand || '').trim(),
      category: String(raw.category || '').trim(),
      fabric: String(raw.fabric || '').trim(),
      hsn_code: String(raw.hsn_code || raw.hsn || '').trim(),
      size,
      colour,
      barcode,
      cost_price: Number.isFinite(cost) ? cost : 0,
      mrp: Number.isFinite(mrp) ? mrp : sellingPrice,
      selling_price: Number.isFinite(sellingPrice) ? sellingPrice : 0,
      stock_qty: Number.isInteger(stock) ? stock : 0,
      low_stock_alert: parseInt(raw.low_stock_alert || '5', 10) || 5,
      batch_no: String(raw.batch_no || '').trim(),
      expiry_date: String(raw.expiry_date || '').trim(),
      gst_rate_override: raw.gst_rate !== '' && raw.gst_rate !== undefined ? Number(raw.gst_rate) : null,
      is_duplicate: Boolean(existingVariant),
      existing_variant_id: existingVariant ? existingVariant.id : null,
      valid: rowErrors.length === 0,
      errors: rowErrors,
    });
  });

  return { parsed, errors };
}

router.post('/products/preview', authenticate, requireRole('admin'), upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Excel/CSV file is required' });
  const typeId = parseInt(req.body?.type_id, 10);
  const autoGen = req.body?.auto_generate_barcodes !== 'false';
  const db = getDb();
  const pt = db.prepare(`SELECT * FROM product_types WHERE id = ?`).get(typeId);
  if (!pt) return res.status(400).json({ error: 'Valid type_id is required' });

  const { parsed, errors } = parseAndValidateRows(db, req.file.buffer, pt, {
    autoGenerateBarcodes: autoGen,
  });

  res.json({
    total_rows: parsed.length,
    valid_rows: parsed.filter((r) => r.valid).length,
    duplicate_rows: parsed.filter((r) => r.is_duplicate).length,
    error_count: errors.length,
    rows: parsed,
    errors,
  });
});

router.post('/products/commit', authenticate, requireRole('admin'), upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Excel/CSV file is required' });
  const typeId = parseInt(req.body?.type_id, 10);
  const duplicateMode = req.body?.duplicate_mode === 'update' ? 'update' : 'skip';
  const autoGen = req.body?.auto_generate_barcodes !== 'false';

  const db = getDb();
  const pt = db.prepare(`SELECT * FROM product_types WHERE id = ?`).get(typeId);
  if (!pt) return res.status(400).json({ error: 'Valid type_id is required' });

  const { parsed, errors } = parseAndValidateRows(db, req.file.buffer, pt, {
    autoGenerateBarcodes: autoGen,
  });
  if (errors.length > 0) {
    return res.status(400).json({ error: 'Fix validation errors before importing', errors });
  }

  const settings = getSettingsMap(db);
  const perPieceEnabled = settings.unique_barcode_per_piece === 'true';

  const summary = db.transaction(() => {
    let createdProducts = 0;
    let createdVariants = 0;
    let updatedVariants = 0;
    let skipped = 0;

    // Group rows by product_name (case-insensitive) for multi-variant undergarment imports
    const productCache = new Map();

    for (const r of parsed) {
      if (r.is_duplicate) {
        if (duplicateMode === 'skip') {
          skipped += 1;
          continue;
        }
        const existingVar = db
          .prepare(`SELECT * FROM product_variants WHERE id = ?`)
          .get(r.existing_variant_id);
        const newStock = Number(existingVar.stock_qty) + r.stock_qty;
        db.prepare(
          `UPDATE product_variants SET
            cost_price = ?, mrp = ?, selling_price = ?, stock_qty = ?, low_stock_alert = ?,
            updated_at = datetime('now', 'localtime')
           WHERE id = ?`
        ).run(r.cost_price, r.mrp, r.selling_price, newStock, r.low_stock_alert, existingVar.id);

        if (r.stock_qty > 0) {
          db.prepare(
            `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, created_by)
             VALUES (?, ?, 'import', ?, ?, ?, 'Bulk import stock update', ?)`
          ).run(existingVar.product_id, existingVar.id, r.stock_qty, existingVar.stock_qty, newStock, req.user.id);
        }
        updatedVariants += 1;
        continue;
      }

      const groupKey = r.product_name.toLowerCase();
      let productId = productCache.get(groupKey);
      if (!productId) {
        // Also check DB if product of same type & name exists when importing variants
        if (pt.has_variants) {
          const existingProd = db
            .prepare(`SELECT id FROM products WHERE product_type_id = ? AND LOWER(name) = ? AND is_active = 1`)
            .get(pt.id, groupKey);
          if (existingProd) productId = existingProd.id;
        }
      }

      if (!productId) {
        const pInfo = db
          .prepare(
            `INSERT INTO products (
              product_type_id, name, brand, category, fabric, hsn_code, cost_price, mrp, selling_price, gst_rate_override, low_stock_alert, is_active
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
          )
          .run(
            pt.id,
            r.product_name,
            r.brand,
            r.category,
            r.fabric,
            r.hsn_code,
            r.cost_price,
            r.mrp,
            r.selling_price,
            r.gst_rate_override,
            r.low_stock_alert
          );
        productId = pInfo.lastInsertRowid;
        createdProducts += 1;
      }
      productCache.set(groupKey, productId);

      const finalBarcode = r.barcode || generateNextBarcode(db, pt.barcode_prefix);
      const label = [r.size, r.colour].filter(Boolean).join(' | ');
      const vInfo = db
        .prepare(
          `INSERT INTO product_variants (
            product_id, size, colour, variant_label, barcode,
            cost_price, mrp, selling_price, stock_qty, low_stock_alert, batch_no, expiry_date, is_active
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
        )
        .run(
          productId,
          r.size,
          r.colour,
          label,
          finalBarcode,
          r.cost_price,
          r.mrp,
          r.selling_price,
          r.stock_qty,
          r.low_stock_alert,
          r.batch_no,
          r.expiry_date
        );
      createdVariants += 1;

      if (r.stock_qty > 0) {
        db.prepare(
          `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
           VALUES (?, ?, 'import', ?, 0, ?, 'Bulk import opening stock', 'product', ?, ?)`
        ).run(productId, vInfo.lastInsertRowid, r.stock_qty, r.stock_qty, productId, req.user.id);

        if (perPieceEnabled && !pt.has_manufacturer_barcode) {
          createPiecesForVariant(db, {
            productId,
            variantId: vInfo.lastInsertRowid,
            baseBarcode: finalBarcode,
            qty: r.stock_qty,
          });
        }
      }
    }

    return { createdProducts, createdVariants, updatedVariants, skipped };
  })();

  res.status(201).json({ summary });
});

// Export entities (products, sales, inventory, customers, employees) to Excel/CSV
router.get('/export/:entity', authenticate, requireRole('admin'), (req, res) => {
  const { entity } = req.params;
  const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
  const db = getDb();

  let rows = [];
  if (entity === 'products' || entity === 'inventory') {
    rows = db
      .prepare(
        `SELECT p.id AS product_id, p.name AS product_name, pt.name AS type, p.brand, p.category, p.fabric, p.hsn_code,
                pv.size, pv.colour, pv.barcode, pv.cost_price, pv.mrp, pv.selling_price,
                pv.stock_qty, pv.low_stock_alert, pv.batch_no, pv.expiry_date
         FROM product_variants pv
         JOIN products p ON p.id = pv.product_id
         JOIN product_types pt ON pt.id = p.product_type_id
         WHERE pv.is_active = 1 AND p.is_active = 1
         ORDER BY p.id DESC, pv.id ASC`
      )
      .all();
  } else if (entity === 'sales') {
    rows = db.prepare(`SELECT * FROM sales ORDER BY id DESC`).all();
  } else if (entity === 'customers') {
    rows = db.prepare(`SELECT * FROM customers ORDER BY id DESC`).all();
  } else if (entity === 'employees') {
    rows = db.prepare(`SELECT * FROM employees ORDER BY id ASC`).all();
  } else {
    return res.status(400).json({ error: `Unsupported export entity: ${entity}` });
  }

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, entity);

  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${entity}.csv"`);
    return res.send(XLSX.utils.sheet_to_csv(ws));
  }
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', `attachment; filename="${entity}.xlsx"`);
  res.send(buf);
});

// One-click SQLite database backup (.db or ?bundle=zip)
router.get('/backup', authenticate, requireRole('admin'), async (req, res, next) => {
  const tmpFile = path.join(os.tmpdir(), `kc-backup-${Date.now()}.db`);
  try {
    const db = getDb();
    if (req.query.bundle === 'zip') {
      const snap = await createBackupSnapshot(db, { reason: 'download', actor: req.user });
      const data = fs.readFileSync(snap.filePath);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${snap.fileName}"`);
      return res.send(data);
    }
    await db.backup(tmpFile);
    const data = fs.readFileSync(tmpFile);
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="krishna-collection-backup-${stamp}.db"`);
    res.send(data);
  } catch (err) {
    next(err);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

// Trigger full backup snapshot (DB + uploads -> backups/, keep 30, copy to optional second folder)
router.post('/backup-now', authenticate, requireRole('admin'), async (req, res, next) => {
  try {
    const db = getDb();
    const snapshot = await createBackupSnapshot(db, {
      reason: String(req.body?.reason || 'manual'),
      actor: req.user,
    });
    res.json({ snapshot, backups: listBackups() });
  } catch (err) {
    next(err);
  }
});

router.get('/backups', authenticate, requireRole('admin'), (req, res) => {
  res.json({ backups: listBackups() });
});

// One-click SQLite database restore (accepts .db or full .zip backup bundle)
router.post('/restore', authenticate, requireRole('admin'), upload.single('backup'), (req, res, next) => {
  if (!req.file) return res.status(400).json({ error: 'Backup .db or .zip file is required' });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-restore-'));
  const tmpValidate = path.join(tmpDir, 'restore.db');
  const isZip = req.file.buffer.subarray(0, 2).toString('utf8') === 'PK';
  let zipInstance = null;

  try {
    if (isZip) {
      try {
        zipInstance = new AdmZip(req.file.buffer);
      } catch {
        return res.status(400).json({ error: 'Uploaded ZIP archive is corrupted' });
      }
      const dbEntry = zipInstance
        .getEntries()
        .find((e) => !e.isDirectory && path.basename(e.entryName) === 'krishna_collection.db');
      if (!dbEntry) {
        return res.status(400).json({ error: 'Backup ZIP does not contain krishna_collection.db' });
      }
      fs.writeFileSync(tmpValidate, dbEntry.getData());
    } else {
      const magic = req.file.buffer.subarray(0, 16).toString('utf8');
      if (!magic.startsWith('SQLite format 3')) {
        return res.status(400).json({ error: 'Uploaded file is not a valid SQLite database or backup ZIP file' });
      }
      fs.writeFileSync(tmpValidate, req.file.buffer);
    }

    let tables = [];
    try {
      const checkDb = new Database(tmpValidate, { readonly: true });
      tables = checkDb
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'settings', 'products', 'product_variants', 'sales')`
        )
        .all();
      checkDb.close();
    } catch {
      return res.status(400).json({ error: 'Uploaded SQLite file is corrupted or unreadable' });
    }
    if (tables.length < 5) {
      return res.status(400).json({ error: 'Uploaded file is not a valid Krishna Collection database backup' });
    }

    const activePath = getDbPath();
    if (activePath === ':memory:') {
      return res.status(400).json({ error: 'Cannot restore over in-memory database' });
    }

    resetDbConnection();
    fs.copyFileSync(tmpValidate, activePath);
    if (fs.existsSync(`${activePath}-wal`)) fs.unlinkSync(`${activePath}-wal`);
    if (fs.existsSync(`${activePath}-shm`)) fs.unlinkSync(`${activePath}-shm`);

    // If ZIP includes uploads/, restore those files too
    if (zipInstance) {
      const uploadsDir = getUploadsDir();
      fs.mkdirSync(uploadsDir, { recursive: true });
      for (const entry of zipInstance.getEntries()) {
        if (entry.isDirectory) continue;
        const norm = entry.entryName.replace(/\\/g, '/');
        if (norm.startsWith('uploads/')) {
          const rel = norm.slice('uploads/'.length);
          if (!rel || rel.includes('..')) continue;
          const dest = path.join(uploadsDir, rel);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, entry.getData());
        }
      }
    }

    runMigrations(getDb());
    res.json({ message: 'Database restored successfully', restartRecommended: true });
  } catch (err) {
    next(err);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

module.exports = router;
