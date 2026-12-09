const express = require('express');
const { getDb } = require('../db/connection');
const { authenticate, requireRole } = require('../middleware/auth');
const {
  generateLabelsPdfBuffer,
  generateCalibrationPdfBuffer,
  checkLabelBarcodeFit,
  resolveLabelGeometry,
} = require('../utils/barcode');
const { getSettingsMap } = require('./settings');

const router = express.Router();

function resolveItemsForLabels(db, rawItems) {
  const resolved = [];
  const getVariant = db.prepare(`
    SELECT v.*, p.name AS product_name
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    WHERE v.id = ?
  `);

  for (const item of rawItems) {
    if (item.variant_id) {
      const v = getVariant.get(parseInt(item.variant_id, 10));
      if (!v) continue;
      resolved.push({
        barcode: v.barcode,
        name: v.product_name,
        size: v.size,
        colour: v.colour,
        mrp: v.mrp,
        selling_price: v.selling_price,
        copies: Math.max(1, parseInt(item.copies || 1, 10)),
      });
    } else if (item.barcode) {
      resolved.push({
        ...item,
        copies: Math.max(1, parseInt(item.copies || 1, 10)),
      });
    }
  }
  return resolved;
}

router.post('/validate', authenticate, (req, res) => {
  const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
  const db = getDb();
  const settingsMap = getSettingsMap(db);
  const resolved = resolveItemsForLabels(db, rawItems);
  const geometry = resolveLabelGeometry(settingsMap);

  const checks = resolved.map((it) => ({
    ...checkLabelBarcodeFit(it.barcode, settingsMap),
    name: it.name,
  }));
  const warnings = checks.filter((c) => !c.fits);

  res.json({ geometry, checks, warnings });
});

function requireLabelPermission(req, res, next) {
  if (req.user.role === 'admin') return next();
  const settings = getSettingsMap(getDb());
  if (settings.staff_can_add_inventory === 'false' && settings.staff_can_view_inventory === 'false') {
    return res.status(403).json({ error: 'Access denied' });
  }
  next();
}

router.post('/pdf', authenticate, requireLabelPermission, async (req, res, next) => {
  try {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    if (rawItems.length === 0) {
      return res.status(400).json({ error: 'Select at least one item to print labels' });
    }

    const overrides = req.body?.settings_override || {};
    for (const k of ['label_width_mm', 'label_height_mm', 'label_columns']) {
      if (overrides[k] !== undefined) {
        const val = Number(overrides[k]);
        if (!Number.isFinite(val) || val <= 0 || (k === 'label_columns' && val > 6)) {
          return res.status(400).json({ error: `Invalid label geometry for ${k}` });
        }
      }
    }

    const db = getDb();
    const settingsMap = { ...getSettingsMap(db), ...overrides };
    const resolvedItems = resolveItemsForLabels(db, rawItems);

    if (resolvedItems.length === 0) {
      return res.status(400).json({ error: 'No valid label items found' });
    }

    const warnings = resolvedItems
      .map((it) => checkLabelBarcodeFit(it.barcode, settingsMap))
      .filter((c) => !c.fits);
    if (warnings.length > 0 && req.body?.allow_oversized !== true) {
      res.setHeader('X-Barcode-Warnings', JSON.stringify(warnings.map((w) => w.warning)));
    }

    const pdfBuffer = await generateLabelsPdfBuffer(resolvedItems, settingsMap);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="barcode-labels.pdf"');
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
});

router.post('/calibration-pdf', authenticate, requireLabelPermission, async (req, res, next) => {
  try {
    const overrides = req.body?.settings_override || {};
    for (const k of ['label_width_mm', 'label_height_mm', 'label_columns']) {
      if (overrides[k] !== undefined) {
        const val = Number(overrides[k]);
        if (!Number.isFinite(val) || val <= 0 || (k === 'label_columns' && val > 6)) {
          return res.status(400).json({ error: `Invalid label geometry for ${k}` });
        }
      }
    }

    const db = getDb();
    const settingsMap = { ...getSettingsMap(db), ...overrides };
    const pdfBuffer = await generateCalibrationPdfBuffer(settingsMap);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="calibration-labels.pdf"');
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
