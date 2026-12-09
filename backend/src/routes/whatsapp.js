const express = require('express');
const { getDb } = require('../db/connection');
const { authenticate, requireRole } = require('../middleware/auth');
const { whatsappService } = require('../services/whatsappService');
const { getSettingsMap } = require('./settings');

const router = express.Router();

// Accessible to both Admin and Staff
router.get('/status', authenticate, (req, res) => {
  const db = getDb();
  const settings = getSettingsMap(db);
  const logs = db
    .prepare(
      `SELECT wl.*, s.invoice_no
       FROM whatsapp_log wl
       LEFT JOIN sales s ON s.id = wl.sale_id
       ORDER BY wl.id DESC LIMIT 30`
    )
    .all();

  res.json({
    connection: whatsappService.getStatus(),
    config: {
      whatsapp_auto_send: settings.whatsapp_auto_send !== 'false',
      whatsapp_template: settings.whatsapp_template || '',
      whatsapp_return_template: settings.whatsapp_return_template || '',
    },
    logs,
  });
});

router.post('/connect', authenticate, async (req, res) => {
  const state = await whatsappService.init();
  res.json({ connection: state });
});

router.post('/reconnect', authenticate, async (req, res) => {
  const state = await whatsappService.reconnect();
  res.json({ connection: state });
});

router.post('/logout', authenticate, async (req, res) => {
  const state = await whatsappService.logout();
  res.json({ connection: state });
});

router.post('/test', authenticate, async (req, res) => {
  const { phone, message } = req.body || {};
  if (!phone) {
    return res.status(400).json({ error: 'Phone number is required' });
  }
  const db = getDb();
  const settings = getSettingsMap(db);
  const text =
    message ||
    `Test message from ${settings.shop_name || 'KRISHNA COLLECTION'} POS.`;
  try {
    const result = await whatsappService.sendMessage({ phone, text });
    res.json({ ok: true, result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/config', authenticate, requireRole('admin'), (req, res) => {
  const { whatsapp_auto_send, whatsapp_template, whatsapp_return_template } = req.body || {};
  const db = getDb();
  const upsert = db.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now', 'localtime'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now', 'localtime')
  `);
  if (whatsapp_auto_send !== undefined) {
    upsert.run('whatsapp_auto_send', whatsapp_auto_send ? 'true' : 'false');
  }
  if (whatsapp_template !== undefined) {
    upsert.run('whatsapp_template', String(whatsapp_template));
  }
  if (whatsapp_return_template !== undefined) {
    upsert.run('whatsapp_return_template', String(whatsapp_return_template));
  }
  res.json({ message: 'WhatsApp settings updated' });
});

module.exports = router;
