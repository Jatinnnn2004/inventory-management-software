const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const { getDb } = require('../db/connection');
const { authenticate, requireRole } = require('../middleware/auth');
const { getUploadsDir, readRuntimeConfig, writeRuntimeConfig } = require('../utils/appPaths');

const router = express.Router();

const logoStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = getUploadsDir();
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '.png').toLowerCase();
    cb(null, `shop-logo-${Date.now()}${ext}`);
  },
});

const uploadLogo = multer({
  storage: logoStorage,
  limits: { fileSize: 3 * 1024 * 1024 },
});

function getSettingsMap(db = getDb()) {
  const rows = db.prepare(`SELECT key, value FROM settings`).all();
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return map;
}

// Accessible to both admin and staff for POS / labels / UI config
router.get('/public', authenticate, (req, res) => {
  const db = getDb();
  const settings = getSettingsMap(db);
  const productTypes = db
    .prepare(`SELECT * FROM product_types WHERE is_active = 1 ORDER BY sort_order ASC, id ASC`)
    .all();

  res.json({
    settings: {
      shop_name: settings.shop_name,
      shop_sub_heading: settings.shop_sub_heading,
      shop_address_line1: settings.shop_address_line1,
      shop_address_line2: settings.shop_address_line2,
      shop_phone: settings.shop_phone,
      shop_gstin: settings.shop_gstin,
      shop_instagram: settings.shop_instagram,
      shop_logo_path: settings.shop_logo_path,
      bill_footer_text: settings.bill_footer_text,
      gst_enabled: settings.gst_enabled !== 'false',
      unique_barcode_per_piece: settings.unique_barcode_per_piece === 'true',
      auto_lock_minutes: Number(settings.auto_lock_minutes ?? 15),
      allow_staff_returns_with_admin_pin:
        settings.allow_staff_returns_with_admin_pin === 'true',
      staff_can_view_inventory: settings.staff_can_view_inventory !== 'false',
      staff_can_add_inventory: settings.staff_can_add_inventory !== 'false',
      staff_can_edit_inventory: settings.staff_can_edit_inventory !== 'false',
      existing_stock_bill_type: settings.existing_stock_bill_type === 'estimate' ? 'estimate' : 'gst',
      allow_staff_est_to_gst: settings.allow_staff_est_to_gst !== 'false',
      block_gst_to_estimate: settings.block_gst_to_estimate !== 'false',
      whatsapp_auto_send: settings.whatsapp_auto_send !== 'false',
      label_width_mm: Number(settings.label_width_mm ?? 35),
      label_height_mm: Number(settings.label_height_mm ?? 15),
      label_columns: Number(settings.label_columns ?? 2),
      label_gap_mm: Number(settings.label_gap_mm ?? 3),
      label_vertical_gap_mm: Number(settings.label_vertical_gap_mm ?? 3),
      label_margin_left_mm: Number(settings.label_margin_left_mm ?? 1),
      label_margin_right_mm: Number(
        settings.label_margin_right_mm !== undefined &&
          settings.label_margin_right_mm !== null &&
          settings.label_margin_right_mm !== ''
          ? settings.label_margin_right_mm
          : settings.label_margin_left_mm ?? 1
      ),
      label_margin_top_mm: Number(settings.label_margin_top_mm ?? 0.5),
      label_dpi: Number(settings.label_dpi ?? 203),
      label_paper_width_mm: Number(
        Number(settings.label_margin_left_mm ?? 1) +
          Number(settings.label_columns ?? 2) * Number(settings.label_width_mm ?? 35) +
          Math.max(0, Number(settings.label_columns ?? 2) - 1) * Number(settings.label_gap_mm ?? 3) +
          Number(
            settings.label_margin_right_mm !== undefined &&
              settings.label_margin_right_mm !== null &&
              settings.label_margin_right_mm !== ''
              ? settings.label_margin_right_mm
              : settings.label_margin_left_mm ?? 1
          )
      ),
      label_show_shop_name: settings.label_show_shop_name === 'true',
      label_show_product_name: settings.label_show_product_name !== 'false',
      label_show_size_colour: settings.label_show_size_colour !== 'false',
      label_show_barcode_number: settings.label_show_barcode_number !== 'false',
      label_show_price: settings.label_show_price !== 'false',
      generated_barcode_format:
        settings.generated_barcode_format === 'prefixed' ? 'prefixed' : 'numeric',
    },
    productTypes,
  });
});

// Admin full settings
router.get('/', authenticate, requireRole('admin'), (req, res) => {
  const db = getDb();
  const settings = getSettingsMap(db);
  const productTypes = db
    .prepare(`SELECT * FROM product_types ORDER BY sort_order ASC, id ASC`)
    .all();
  res.json({ settings, productTypes });
});

function getLanIpv4Addresses() {
  const ifaces = os.networkInterfaces();
  const addrs = [];
  for (const name of Object.keys(ifaces)) {
    for (const net of ifaces[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        addrs.push(net.address);
      }
    }
  }
  return addrs;
}

function validateSettingsPayload(updates) {
  const numChecks = [
    ['label_width_mm', 10, 200, 'Label width must be between 10 and 200 mm'],
    ['label_height_mm', 8, 200, 'Label height must be between 8 and 200 mm'],
    ['label_columns', 1, 6, 'Label columns must be between 1 and 6'],
    ['label_gap_mm', 0, 50, 'Label horizontal gap must be between 0 and 50 mm'],
    ['label_vertical_gap_mm', 0, 50, 'Label vertical gap must be between 0 and 50 mm'],
    ['label_margin_left_mm', 0, 50, 'Label left offset must be >= 0'],
    ['label_margin_right_mm', 0, 200, 'Label right blank space must be between 0 and 200 mm'],
    ['label_margin_top_mm', 0, 50, 'Label top offset must be >= 0'],
  ];
  for (const [k, min, max, msg] of numChecks) {
    if (updates[k] !== undefined) {
      const n = Number(updates[k]);
      if (!Number.isFinite(n) || n < min || n > max) return msg;
    }
  }
  if (updates.label_dpi !== undefined && ![203, 300, 600].includes(Number(updates.label_dpi))) {
    return 'Label printer DPI must be 203, 300, or 600';
  }
  if (updates.shop_name !== undefined && !String(updates.shop_name).trim()) {
    return 'Shop name cannot be empty on bill header';
  }
  if (updates.bill_footer_text !== undefined && String(updates.bill_footer_text).length > 500) {
    return 'Bill footer template is too long (max 500 characters)';
  }
  return null;
}

function configureWindowsFirewall(port, enable) {
  if (process.platform !== 'win32') return;
  const ruleName = 'Krishna Collection POS';
  try {
    if (enable) {
      execFile(
        'netsh',
        [
          'advfirewall',
          'firewall',
          'add',
          'rule',
          `name=${ruleName}`,
          'dir=in',
          'action=allow',
          'protocol=TCP',
          `localport=${port}`,
          'profile=private',
        ],
        () => {}
      );
    } else {
      execFile('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${ruleName}`], () => {});
    }
  } catch {
    // ignore firewall permission errors
  }
}

router.get('/network', authenticate, requireRole('admin'), async (req, res) => {
  const db = getDb();
  const settings = getSettingsMap(db);
  const cfg = readRuntimeConfig() || {};
  const port = Number(process.env.PORT || cfg.port || 5050);
  const allowLan = settings.allow_lan_access === 'true' || Boolean(cfg.allowLan);
  const ips = getLanIpv4Addresses();
  const urls = ips.map((ip) => `http://${ip}:${port}`);
  const qrDataUrls = {};
  for (const url of urls) {
    try {
      qrDataUrls[url] = await QRCode.toDataURL(url, { width: 180, margin: 1 });
    } catch {
      qrDataUrls[url] = '';
    }
  }
  res.json({
    allowLan,
    host: allowLan ? '0.0.0.0' : '127.0.0.1',
    port,
    localUrl: `http://localhost:${port}`,
    lanUrls: urls,
    qrDataUrls,
  });
});

router.put('/', authenticate, requireRole('admin'), (req, res) => {
  const updates = req.body?.settings || req.body || {};
  const validationErr = validateSettingsPayload(updates);
  if (validationErr) {
    return res.status(400).json({ error: validationErr });
  }

  const db = getDb();
  const upsert = db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (?, ?, datetime('now', 'localtime'))
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = datetime('now', 'localtime')
  `);

  const tx = db.transaction((entries) => {
    for (const [key, val] of entries) {
      upsert.run(key, val === null || val === undefined ? '' : String(val));
    }
  });
  tx(Object.entries(updates));

  if (updates.allow_lan_access !== undefined) {
    const allowLan = String(updates.allow_lan_access) === 'true';
    const cfg = readRuntimeConfig() || {};
    const port = Number(process.env.PORT || cfg.port || 5050);
    if (fs.existsSync(path.dirname(require('../utils/appPaths').getConfigJsonPath()))) {
      try {
        writeRuntimeConfig({ allowLan });
      } catch {
        // ignore if config file not enabled
      }
    }
    configureWindowsFirewall(port, allowLan);
  }

  res.json({ settings: getSettingsMap(db) });
});

router.post('/logo', authenticate, requireRole('admin'), uploadLogo.single('logo'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Logo image file is required' });
  }
  const logoPath = `/uploads/${req.file.filename}`;
  const db = getDb();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('shop_logo_path', ?, datetime('now', 'localtime'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now', 'localtime')`
  ).run(logoPath);

  res.json({ shop_logo_path: logoPath });
});

// Product Types management
router.get('/product-types', authenticate, (req, res) => {
  const db = getDb();
  const includeInactive = req.user.role === 'admin' && req.query.all === '1';
  const showDeleted = req.user.role === 'admin' && req.query.deleted === '1';
  const rows = db
    .prepare(
      showDeleted
        ? `SELECT * FROM product_types WHERE deleted_at IS NOT NULL ORDER BY sort_order ASC, id ASC`
        : includeInactive
        ? `SELECT * FROM product_types WHERE deleted_at IS NULL ORDER BY sort_order ASC, id ASC`
        : `SELECT * FROM product_types WHERE is_active = 1 AND deleted_at IS NULL ORDER BY sort_order ASC, id ASC`
    )
    .all();
  res.json({ productTypes: rows });
});

router.post('/product-types', authenticate, requireRole('admin'), (req, res) => {
  const {
    name,
    has_manufacturer_barcode = false,
    has_variants = false,
    barcode_prefix = 'KP',
    default_gst_pct = 5,
    slab_enabled = false,
    slab_threshold = 2500,
    slab_below_gst = 5,
    slab_above_gst = 18,
    return_policy = 'allowed',
    return_window_days = 3,
  } = req.body || {};

  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Product type name is required' });
  }
  if (!['allowed', 'exchange_only', 'no_return'].includes(return_policy)) {
    return res.status(400).json({ error: 'Invalid return policy' });
  }

  const cleanName = String(name).trim();
  const slug = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  const db = getDb();
  const dup = db
    .prepare(`SELECT id FROM product_types WHERE LOWER(name) = LOWER(?) OR slug = ?`)
    .get(cleanName, slug);
  if (dup) {
    return res.status(409).json({ error: 'Product type already exists' });
  }

  const maxSort = db.prepare(`SELECT COALESCE(MAX(sort_order), 0) AS m FROM product_types`).get().m;
  const info = db
    .prepare(
      `INSERT INTO product_types (
        name, slug, has_manufacturer_barcode, has_variants, barcode_prefix,
        default_gst_pct, slab_enabled, slab_threshold, slab_below_gst, slab_above_gst,
        return_policy, return_window_days, is_active, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    )
    .run(
      cleanName,
      slug || `type-${Date.now()}`,
      has_manufacturer_barcode ? 1 : 0,
      has_variants ? 1 : 0,
      String(barcode_prefix || 'KP').toUpperCase().slice(0, 4),
      Number(default_gst_pct ?? 5),
      slab_enabled ? 1 : 0,
      Number(slab_threshold ?? 2500),
      Number(slab_below_gst ?? 5),
      Number(slab_above_gst ?? 18),
      return_policy,
      parseInt(return_window_days ?? 3, 10),
      maxSort + 1
    );

  const created = db.prepare(`SELECT * FROM product_types WHERE id = ?`).get(info.lastInsertRowid);
  res.status(201).json({ productType: created });
});

router.put('/product-types/:id', authenticate, requireRole('admin'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const db = getDb();
  const existing = db.prepare(`SELECT * FROM product_types WHERE id = ?`).get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Product type not found' });
  }

  const b = req.body || {};
  const returnPolicy = b.return_policy || existing.return_policy;
  if (!['allowed', 'exchange_only', 'no_return'].includes(returnPolicy)) {
    return res.status(400).json({ error: 'Invalid return policy' });
  }

  db.prepare(
    `UPDATE product_types SET
      name = ?,
      has_manufacturer_barcode = ?,
      has_variants = ?,
      barcode_prefix = ?,
      default_gst_pct = ?,
      slab_enabled = ?,
      slab_threshold = ?,
      slab_below_gst = ?,
      slab_above_gst = ?,
      return_policy = ?,
      return_window_days = ?,
      is_active = ?
     WHERE id = ?`
  ).run(
    b.name !== undefined ? String(b.name).trim() : existing.name,
    b.has_manufacturer_barcode !== undefined
      ? b.has_manufacturer_barcode
        ? 1
        : 0
      : existing.has_manufacturer_barcode,
    b.has_variants !== undefined ? (b.has_variants ? 1 : 0) : existing.has_variants,
    b.barcode_prefix !== undefined
      ? String(b.barcode_prefix).toUpperCase().slice(0, 4)
      : existing.barcode_prefix,
    b.default_gst_pct !== undefined ? Number(b.default_gst_pct) : existing.default_gst_pct,
    b.slab_enabled !== undefined ? (b.slab_enabled ? 1 : 0) : existing.slab_enabled,
    b.slab_threshold !== undefined ? Number(b.slab_threshold) : existing.slab_threshold,
    b.slab_below_gst !== undefined ? Number(b.slab_below_gst) : existing.slab_below_gst,
    b.slab_above_gst !== undefined ? Number(b.slab_above_gst) : existing.slab_above_gst,
    returnPolicy,
    b.return_window_days !== undefined
      ? parseInt(b.return_window_days, 10)
      : existing.return_window_days,
    b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active,
    id
  );

  const updated = db.prepare(`SELECT * FROM product_types WHERE id = ?`).get(id);
  res.json({ productType: updated });
});

module.exports = {
  router,
  getSettingsMap,
};
