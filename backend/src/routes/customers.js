const express = require('express');
const { getDb } = require('../db/connection');
const { authenticate, requireRole } = require('../middleware/auth');
const { normalizePhone } = require('../utils/phone');
const { round2 } = require('../utils/gst');

const router = express.Router();

router.get('/', authenticate, requireRole('admin'), (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const showDeleted = req.query.deleted === '1';
  const db = getDb();

  let sql = `
    SELECT c.*, COALESCE(cc.balance, c.credit_balance) AS effective_credit_balance
    FROM customers c
    LEFT JOIN customer_credits cc ON cc.phone = c.phone
    WHERE ${showDeleted ? 'c.deleted_at IS NOT NULL' : 'c.deleted_at IS NULL'}
  `;
  const params = [];
  if (q) {
    const like = `%${q}%`;
    sql += ` WHERE LOWER(c.name) LIKE ? OR LOWER(c.phone) LIKE ?`;
    params.push(like, like);
  }
  sql += ` ORDER BY c.total_spent DESC, c.id DESC LIMIT 300`;
  const customers = db.prepare(sql).all(...params);
  res.json({ customers });
});

router.get('/:id', authenticate, requireRole('admin'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const db = getDb();
  const customer = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
  if (!customer) return res.status(404).json({ error: 'Customer not found' });

  const creditRow = db
    .prepare(`SELECT balance FROM customer_credits WHERE phone = ?`)
    .get(customer.phone);

  const sales = db
    .prepare(
      `SELECT id, invoice_no, bill_type, grand_total, net_paid, exchange_credit_used, payment_mode, created_at
       FROM sales WHERE (customer_id = ? OR customer_phone = ?) AND deleted_at IS NULL ORDER BY id DESC LIMIT 100`
    )
    .all(id, customer.phone);

  const creditLedger = db
    .prepare(`SELECT * FROM store_credit_ledger WHERE phone = ? ORDER BY id DESC LIMIT 100`)
    .all(customer.phone);

  res.json({
    customer: {
      ...customer,
      credit_balance: round2(creditRow ? creditRow.balance : customer.credit_balance),
    },
    sales,
    creditLedger,
  });
});

router.post('/:id/adjust-credit', authenticate, requireRole('admin'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const delta = round2(req.body?.amount_change || 0);
  const note = String(req.body?.note || 'Manual credit adjustment').trim();
  if (!delta) {
    return res.status(400).json({ error: 'Non-zero amount_change is required' });
  }
  const db = getDb();
  const customer = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
  if (!customer) return res.status(404).json({ error: 'Customer not found' });

  const row = db.prepare(`SELECT balance FROM customer_credits WHERE phone = ?`).get(customer.phone);
  const curBal = round2(row ? row.balance : customer.credit_balance);
  const newBal = round2(Math.max(0, curBal + delta));

  db.transaction(() => {
    db.prepare(
      `INSERT INTO customer_credits (phone, customer_name, balance, updated_at)
       VALUES (?, ?, ?, datetime('now', 'localtime'))
       ON CONFLICT(phone) DO UPDATE SET balance = excluded.balance, updated_at = datetime('now', 'localtime')`
    ).run(customer.phone, customer.name, newBal);
    db.prepare(`UPDATE customers SET credit_balance = ? WHERE id = ?`).run(newBal, id);
    db.prepare(
      `INSERT INTO store_credit_ledger (phone, change_amount, balance_after, entry_type, note, created_by)
       VALUES (?, ?, ?, 'manual_adjustment', ?, ?)`
    ).run(customer.phone, delta, newBal, note, req.user.id);
  })();

  res.json({ credit_balance: newBal });
});

module.exports = router;
