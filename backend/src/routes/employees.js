const express = require('express');
const { getDb } = require('../db/connection');
const { authenticate, requireRole } = require('../middleware/auth');
const { round2 } = require('../utils/gst');
const {
  getCommissionConfig,
  getPeriodKey,
  buildTargetCommissionReport,
} = require('../utils/commission');

const router = express.Router();

router.get('/', authenticate, requireRole('admin'), (req, res) => {
  const db = getDb();
  const showDeleted = req.query.deleted === '1';
  const employees = db
    .prepare(
      `SELECT * FROM employees WHERE ${showDeleted ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'} ORDER BY id ASC`
    )
    .all();

  const { config, currentPeriodKey, report } = buildTargetCommissionReport(db);
  const currentByEmp = new Map(
    report
      .filter((r) => r.period_key === currentPeriodKey)
      .map((r) => [r.employee_id, r])
  );

  const enriched = employees.map((emp) => ({
    ...emp,
    current_period: currentByEmp.get(emp.id) || null,
  }));

  res.json({ employees: enriched, commissionConfig: config, currentPeriodKey });
});

router.post('/', authenticate, requireRole('admin'), (req, res) => {
  const {
    name,
    phone = '',
    role_title = 'Salesperson',
    commission_type = 'percent_all',
    commission_pct = 0,
    commission_rules = {},
    target_amount_override = null,
    target_reward_override = null,
  } = req.body || {};

  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Employee name is required' });
  }
  if (!['none', 'percent_all', 'per_type'].includes(commission_type)) {
    return res.status(400).json({ error: 'Invalid commission_type' });
  }

  const db = getDb();
  const tAmt =
    target_amount_override !== '' && target_amount_override !== null && target_amount_override !== undefined
      ? Number(target_amount_override)
      : null;
  const tRew =
    target_reward_override !== '' && target_reward_override !== null && target_reward_override !== undefined
      ? Number(target_reward_override)
      : null;

  const info = db
    .prepare(
      `INSERT INTO employees (
        name, phone, role_title, commission_type, commission_pct, commission_rules_json,
        target_amount_override, target_reward_override, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
    )
    .run(
      String(name).trim(),
      String(phone).trim(),
      String(role_title).trim(),
      commission_type,
      Number(commission_pct || 0),
      JSON.stringify(commission_rules || {}),
      tAmt,
      tRew
    );

  const created = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(info.lastInsertRowid);
  res.status(201).json({ employee: created });
});

router.put('/:id', authenticate, requireRole('admin'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const db = getDb();
  const existing = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
  if (!existing) return res.status(404).json({ error: 'Employee not found' });

  const b = req.body || {};
  const tAmt =
    b.target_amount_override !== undefined
      ? b.target_amount_override === '' || b.target_amount_override === null
        ? null
        : Number(b.target_amount_override)
      : existing.target_amount_override;
  const tRew =
    b.target_reward_override !== undefined
      ? b.target_reward_override === '' || b.target_reward_override === null
        ? null
        : Number(b.target_reward_override)
      : existing.target_reward_override;

  db.prepare(
    `UPDATE employees SET
      name = ?,
      phone = ?,
      role_title = ?,
      commission_type = ?,
      commission_pct = ?,
      commission_rules_json = ?,
      target_amount_override = ?,
      target_reward_override = ?,
      is_active = ?,
      updated_at = datetime('now', 'localtime')
     WHERE id = ?`
  ).run(
    b.name !== undefined ? String(b.name).trim() : existing.name,
    b.phone !== undefined ? String(b.phone).trim() : existing.phone,
    b.role_title !== undefined ? String(b.role_title).trim() : existing.role_title,
    b.commission_type || existing.commission_type,
    b.commission_pct !== undefined ? Number(b.commission_pct) : existing.commission_pct,
    b.commission_rules !== undefined
      ? JSON.stringify(b.commission_rules)
      : existing.commission_rules_json,
    tAmt,
    tRew,
    b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active,
    id
  );

  const updated = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
  res.json({ employee: updated });
});

// Target-based Period Commission Report (Change 8)
router.get('/commission-report', authenticate, requireRole('admin'), (req, res) => {
  const { from, to, employee_id, period_type } = req.query;
  const db = getDb();
  const payload = buildTargetCommissionReport(db, {
    from,
    to,
    employeeId: employee_id,
    periodTypeOverride: period_type,
  });
  res.json(payload);
});

// Mark a period as Paid with date
router.post('/commission-periods/pay', authenticate, requireRole('admin'), (req, res) => {
  const { employee_id, period_key, period_type, paid_at } = req.body || {};
  const empId = parseInt(employee_id, 10);
  if (!Number.isInteger(empId) || !period_key) {
    return res.status(400).json({ error: 'employee_id and period_key are required' });
  }
  const db = getDb();
  const cfg = getCommissionConfig(db);
  const pType = ['daily', 'weekly', 'monthly'].includes(period_type) ? period_type : cfg.periodType;
  const payDate = paid_at || new Date().toISOString().slice(0, 10);

  const { report } = buildTargetCommissionReport(db, {
    employeeId: empId,
    periodTypeOverride: pType,
  });
  const row = report.find((r) => r.employee_id === empId && r.period_key === period_key);
  if (!row) {
    return res.status(404).json({ error: 'Period entry not found for employee' });
  }

  db.prepare(
    `INSERT INTO commission_periods (
      employee_id, period_key, period_type, net_sales, targets_reached,
      commission_earned, adjustments, net_payable, status, paid_at, paid_amount, paid_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?)
    ON CONFLICT(employee_id, period_key, period_type) DO UPDATE SET
      net_sales = excluded.net_sales,
      targets_reached = excluded.targets_reached,
      commission_earned = excluded.commission_earned,
      adjustments = excluded.adjustments,
      net_payable = excluded.net_payable,
      status = 'paid',
      paid_at = excluded.paid_at,
      paid_amount = excluded.net_payable,
      paid_by = excluded.paid_by`
  ).run(
    empId,
    period_key,
    pType,
    row.net_sales,
    row.targets_reached,
    row.commission_earned,
    row.adjustments,
    row.net_payable,
    payDate,
    row.net_payable,
    req.user.id
  );

  const saved = db
    .prepare(
      `SELECT * FROM commission_periods WHERE employee_id = ? AND period_key = ? AND period_type = ?`
    )
    .get(empId, period_key, pType);
  res.json({ period: saved });
});

router.get('/attendance', authenticate, requireRole('admin'), (req, res) => {
  const date = req.query.date || new Date().toISOString().slice(0, 10);
  const showDeleted = req.query.deleted === '1';
  const db = getDb();
  if (showDeleted) {
    const deletedRows = db
      .prepare(
        `SELECT ea.id AS attendance_id, ea.employee_id, e.name, ea.attendance_date, ea.status, ea.note, ea.deleted_at
         FROM employee_attendance ea
         JOIN employees e ON e.id = ea.employee_id
         WHERE ea.deleted_at IS NOT NULL
         ORDER BY ea.deleted_at DESC`
      )
      .all();
    return res.json({ date, attendance: deletedRows });
  }
  const rows = db
    .prepare(
      `SELECT ea.id AS attendance_id, e.id AS employee_id, e.name, e.role_title,
              COALESCE(ea.status, 'present') AS status,
              COALESCE(ea.note, '') AS note
       FROM employees e
       LEFT JOIN employee_attendance ea ON ea.employee_id = e.id AND ea.attendance_date = ? AND ea.deleted_at IS NULL
       WHERE e.is_active = 1 AND e.deleted_at IS NULL
       ORDER BY e.name ASC`
    )
    .all(date);
  res.json({ date, attendance: rows });
});

router.post('/attendance', authenticate, requireRole('admin'), (req, res) => {
  const { date, records = [] } = req.body || {};
  const attDate = date || new Date().toISOString().slice(0, 10);
  const db = getDb();
  const upsert = db.prepare(`
    INSERT INTO employee_attendance (employee_id, attendance_date, status, note)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(employee_id, attendance_date) DO UPDATE SET
      status = excluded.status,
      note = excluded.note,
      deleted_at = NULL
  `);
  db.transaction(() => {
    for (const r of records) {
      if (['present', 'absent', 'half_day', 'leave'].includes(r.status)) {
        upsert.run(r.employee_id, attDate, r.status, String(r.note || ''));
      }
    }
  })();
  res.json({ message: 'Attendance saved', date: attDate });
});

module.exports = router;
