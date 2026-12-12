const express = require('express');
const XLSX = require('xlsx');
const { getDb } = require('../db/connection');
const { authenticate, requireRole } = require('../middleware/auth');
const { round2 } = require('../utils/gst');
const { logAudit } = require('../utils/audit');

const router = express.Router();
router.use(authenticate, requireRole('admin'));

const VALID_MODES = new Set(['cash', 'upi', 'bank', 'card', 'other']);

function buildExpenseQuery({ from, to, category, q, deleted }) {
  const showDeleted = deleted === '1';
  let sql = `SELECT * FROM expenses WHERE ${showDeleted ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'}`;
  const params = [];

  if (from) {
    sql += ` AND date(expense_date) >= date(?)`;
    params.push(from);
  }
  if (to) {
    sql += ` AND date(expense_date) <= date(?)`;
    params.push(to);
  }
  if (category) {
    sql += ` AND LOWER(category) = LOWER(?)`;
    params.push(String(category).trim());
  }
  if (q && String(q).trim()) {
    const like = `%${String(q).trim().toLowerCase()}%`;
    sql += ` AND (LOWER(title) LIKE ? OR LOWER(category) LIKE ? OR LOWER(paid_to) LIKE ? OR LOWER(notes) LIKE ?)`;
    params.push(like, like, like, like);
  }
  sql += ` ORDER BY date(expense_date) DESC, id DESC`;
  return { sql, params };
}

router.get('/', (req, res) => {
  const db = getDb();
  const { sql, params } = buildExpenseQuery(req.query);
  const expenses = db.prepare(sql).all(...params);

  let totalAmount = 0;
  let cashTotal = 0;
  let nonCashTotal = 0;
  const byCatMap = new Map();

  for (const ex of expenses) {
    const amt = Number(ex.amount || 0);
    totalAmount += amt;
    if (ex.payment_mode === 'cash') cashTotal += amt;
    else nonCashTotal += amt;
    const cat = ex.category || 'General';
    byCatMap.set(cat, round2((byCatMap.get(cat) || 0) + amt));
  }

  const categories = db
    .prepare(`SELECT DISTINCT category FROM expenses WHERE deleted_at IS NULL AND TRIM(category) != '' ORDER BY category ASC`)
    .all()
    .map((r) => r.category);

  res.json({
    expenses,
    categories,
    summary: {
      count: expenses.length,
      total_amount: round2(totalAmount),
      cash_total: round2(cashTotal),
      non_cash_total: round2(nonCashTotal),
      by_category: Array.from(byCatMap.entries()).map(([category, amount]) => ({ category, amount })),
    },
  });
});

router.get('/export', (req, res) => {
  const db = getDb();
  const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
  const { sql, params } = buildExpenseQuery(req.query);
  const rows = db.prepare(sql).all(...params).map((r) => ({
    id: r.id,
    expense_date: r.expense_date,
    category: r.category,
    title: r.title,
    paid_to: r.paid_to,
    payment_mode: r.payment_mode,
    amount: r.amount,
    notes: r.notes,
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Expenses');
  if (format === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(ws);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="expenses.csv"');
    return res.send(csv);
  }
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="expenses.xlsx"');
  res.send(buf);
});

router.post('/', (req, res) => {
  const b = req.body || {};
  const title = String(b.title || '').trim();
  const category = String(b.category || 'General').trim() || 'General';
  const amount = Number(b.amount);
  const expenseDate = String(b.expense_date || new Date().toISOString().slice(0, 10)).trim();
  const paymentMode = VALID_MODES.has(String(b.payment_mode || '').toLowerCase())
    ? String(b.payment_mode).toLowerCase()
    : 'cash';
  const paidTo = String(b.paid_to || '').trim();
  const notes = String(b.notes || '').trim();

  if (!title) return res.status(400).json({ error: 'Expense title / description is required' });
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Amount must be greater than 0' });
  }

  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO expenses (expense_date, category, title, amount, payment_mode, paid_to, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(expenseDate, category, title, round2(amount), paymentMode, paidTo, notes, req.user.id);

  const created = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(info.lastInsertRowid);
  logAudit(db, {
    actor: req.user,
    action: 'create',
    entityType: 'expense',
    entityId: created.id,
    details: { title, category, amount: created.amount, expense_date: expenseDate },
  });

  res.status(201).json({ expense: created });
});

router.put('/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const db = getDb();
  const existing = db.prepare(`SELECT * FROM expenses WHERE id = ? AND deleted_at IS NULL`).get(id);
  if (!existing) return res.status(404).json({ error: 'Expense not found' });

  const b = req.body || {};
  const title = b.title !== undefined ? String(b.title).trim() : existing.title;
  const category = b.category !== undefined ? String(b.category).trim() || 'General' : existing.category;
  const amount = b.amount !== undefined ? Number(b.amount) : Number(existing.amount);
  const expenseDate = b.expense_date !== undefined ? String(b.expense_date).trim() : existing.expense_date;
  const paymentMode =
    b.payment_mode !== undefined && VALID_MODES.has(String(b.payment_mode).toLowerCase())
      ? String(b.payment_mode).toLowerCase()
      : existing.payment_mode;
  const paidTo = b.paid_to !== undefined ? String(b.paid_to).trim() : existing.paid_to;
  const notes = b.notes !== undefined ? String(b.notes).trim() : existing.notes;

  if (!title) return res.status(400).json({ error: 'Expense title / description is required' });
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Amount must be greater than 0' });
  }

  db.prepare(
    `UPDATE expenses SET
      expense_date = ?, category = ?, title = ?, amount = ?, payment_mode = ?, paid_to = ?, notes = ?,
      updated_at = datetime('now', 'localtime')
     WHERE id = ?`
  ).run(expenseDate, category, title, round2(amount), paymentMode, paidTo, notes, id);

  const updated = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(id);
  logAudit(db, {
    actor: req.user,
    action: 'update',
    entityType: 'expense',
    entityId: id,
    details: { title, category, amount: updated.amount },
  });

  res.json({ expense: updated });
});

router.delete('/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const db = getDb();
  const existing = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(id);
  if (!existing) return res.status(404).json({ error: 'Expense not found' });

  if (req.query.permanent === '1' && existing.deleted_at) {
    db.prepare(`DELETE FROM expenses WHERE id = ?`).run(id);
    logAudit(db, { actor: req.user, action: 'purge', entityType: 'expense', entityId: id });
    return res.json({ message: 'Expense permanently deleted' });
  }

  db.prepare(`UPDATE expenses SET deleted_at = datetime('now', 'localtime'), deleted_by = ? WHERE id = ?`).run(
    req.user.id,
    id
  );
  logAudit(db, {
    actor: req.user,
    action: 'delete',
    entityType: 'expense',
    entityId: id,
    details: { title: existing.title, amount: existing.amount },
  });
  res.json({ message: 'Expense moved to trash' });
});

router.post('/:id/restore', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const db = getDb();
  const existing = db.prepare(`SELECT * FROM expenses WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
  if (!existing) return res.status(404).json({ error: 'Deleted expense not found' });

  db.prepare(`UPDATE expenses SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
  logAudit(db, { actor: req.user, action: 'restore', entityType: 'expense', entityId: id });
  res.json({ message: 'Expense restored' });
});

module.exports = router;
