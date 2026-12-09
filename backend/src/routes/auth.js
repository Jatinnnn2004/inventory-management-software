const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcrypt');
const { getDb } = require('../db/connection');
const { authenticate, requireRole, signUserToken } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { logAudit } = require('../utils/audit');
const { normalizePhone } = require('../utils/phone');
const { whatsappService } = require('../services/whatsappService');

const router = express.Router();

const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.LOGIN_RATE_LIMIT_MAX || 10),
  message: 'Too many login attempts. Please wait 15 minutes and try again.',
});
const adminVerifyRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many admin password attempts. Please wait and try again.',
});
const otpSendRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.OTP_SEND_RATE_LIMIT_MAX || 3),
  message: 'Maximum 3 OTP requests per hour reached. Please try again later or use a recovery code.',
});

// Track wrong recovery-code attempts per username (5 wrong attempts lock for 15 minutes)
const recoveryAttempts = new Map();

function generateRandomCode(bytes = 6) {
  return crypto
    .randomBytes(bytes)
    .toString('hex')
    .toUpperCase()
    .match(/.{1,4}/g)
    .join('-');
}

function generateTempPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#';
  let out = '';
  for (let i = 0; i < 10; i += 1) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

function getPublicUiSettings(db) {
  const rows = db
    .prepare(
      `SELECT key, value FROM settings WHERE key IN (
        'shop_name', 'auto_lock_minutes', 'allow_staff_returns_with_admin_pin',
        'gst_enabled', 'unique_barcode_per_piece',
        'staff_can_view_inventory', 'staff_can_add_inventory', 'staff_can_edit_inventory',
        'allow_staff_est_to_gst', 'block_gst_to_estimate', 'existing_stock_bill_type'
      )`
    )
    .all();
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return {
    shop_name: map.shop_name || 'KRISHNA COLLECTION',
    auto_lock_minutes: Number(map.auto_lock_minutes ?? 15),
    allow_staff_returns_with_admin_pin: map.allow_staff_returns_with_admin_pin === 'true',
    gst_enabled: map.gst_enabled !== 'false',
    unique_barcode_per_piece: map.unique_barcode_per_piece === 'true',
    staff_can_view_inventory: map.staff_can_view_inventory !== 'false',
    staff_can_add_inventory: map.staff_can_add_inventory !== 'false',
    staff_can_edit_inventory: map.staff_can_edit_inventory !== 'false',
    allow_staff_est_to_gst: map.allow_staff_est_to_gst !== 'false',
    block_gst_to_estimate: map.block_gst_to_estimate !== 'false',
    existing_stock_bill_type: map.existing_stock_bill_type === 'estimate' ? 'estimate' : 'gst',
  };
}

router.post('/login', loginRateLimiter, (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  const db = getDb();
  const user = db
    .prepare(`SELECT * FROM users WHERE username = ? AND deleted_at IS NULL`)
    .get(String(username).trim().toLowerCase());

  if (!user || !user.is_active) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }

  const valid = bcrypt.compareSync(String(password), user.password_hash);
  if (!valid) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }

  const token = signUserToken(user);
  const safeUser = {
    id: user.id,
    username: user.username,
    full_name: user.full_name,
    role: user.role,
    must_change_password: Boolean(user.must_change_password),
    employee_id: user.employee_id,
  };

  res.json({
    token,
    user: safeUser,
    config: getPublicUiSettings(db),
  });
});

router.get('/me', authenticate, (req, res) => {
  const db = getDb();
  res.json({
    user: {
      ...req.user,
      must_change_password: Boolean(req.user.must_change_password),
    },
    config: getPublicUiSettings(db),
  });
});

router.post('/change-password', authenticate, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Current password and new password are required' });
  }
  if (String(newPassword).length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }

  const db = getDb();
  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user.id);
  if (!user || !bcrypt.compareSync(String(currentPassword), user.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }

  const newHash = bcrypt.hashSync(String(newPassword), 10);
  db.prepare(
    `UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = datetime('now', 'localtime') WHERE id = ?`
  ).run(newHash, req.user.id);

  logAudit(db, {
    actor: req.user,
    action: 'change_password',
    entityType: 'user',
    entityId: req.user.id,
  });

  res.json({ message: 'Password updated successfully' });
});

router.post('/verify-admin', authenticate, adminVerifyRateLimiter, (req, res) => {
  const { password } = req.body || {};
  if (!password) {
    return res.status(400).json({ error: 'Admin password is required' });
  }
  const db = getDb();
  const admins = db
    .prepare(
      `SELECT id, username, password_hash FROM users WHERE role = 'admin' AND is_active = 1 AND deleted_at IS NULL`
    )
    .all();

  const matched = admins.find((a) => bcrypt.compareSync(String(password), a.password_hash));
  if (!matched) {
    return res.status(403).json({ error: 'Invalid admin password' });
  }
  res.json({ valid: true, adminId: matched.id, adminUsername: matched.username });
});

// Forgot Password (a): Request WhatsApp OTP for admin
router.post('/forgot/request-otp', otpSendRateLimiter, async (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  if (!username) {
    return res.status(400).json({ error: 'Username is required' });
  }

  const db = getDb();
  const adminPhoneRow = db.prepare(`SELECT value FROM settings WHERE key = 'admin_phone'`).get();
  const adminPhone = normalizePhone(adminPhoneRow?.value);
  const waStatus = whatsappService.getStatus();
  const waReady = waStatus.status === 'connected' || Boolean(whatsappService.customTransport);

  if (!waReady) {
    return res.status(503).json({
      error:
        'WhatsApp is not connected. Please connect WhatsApp first, use your one-time recovery code, or run npm run reset-admin.',
    });
  }
  if (!adminPhone) {
    return res.status(400).json({
      error:
        'Admin mobile number is not configured in Settings. Use a one-time recovery code or npm run reset-admin.',
    });
  }

  const genericMsg =
    'If an active admin account matches that username, a 6-digit OTP valid for 10 minutes has been sent to the registered admin WhatsApp number.';

  const user = db
    .prepare(
      `SELECT * FROM users WHERE username = ? AND role = 'admin' AND is_active = 1 AND deleted_at IS NULL`
    )
    .get(username);

  if (user) {
    const otp = String(crypto.randomInt(100000, 1000000));
    const otpHash = bcrypt.hashSync(otp, 10);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    db.prepare(
      `INSERT INTO password_reset_otps (user_id, otp_hash, expires_at) VALUES (?, ?, ?)`
    ).run(user.id, otpHash, expiresAt);

    try {
      await whatsappService.sendMessage({
        phone: adminPhone,
        text: `Krishna Collection Admin Password Reset OTP: ${otp}. Valid for 10 minutes. Do not share with anyone.`,
      });
    } catch (err) {
      return res.status(502).json({ error: `Failed to send WhatsApp OTP: ${err.message}` });
    }

    logAudit(db, {
      actor: { id: user.id, username: user.username, role: user.role },
      action: 'otp_requested',
      entityType: 'user',
      entityId: user.id,
      details: { method: 'whatsapp_otp' },
    });
  }

  res.json({ message: genericMsg });
});

// Forgot Password (a): Verify WhatsApp OTP & reset password
router.post('/forgot/verify-otp', (req, res) => {
  const { username, otp, newPassword } = req.body || {};
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!cleanUser || !otp || !newPassword) {
    return res.status(400).json({ error: 'Username, OTP, and new password are required' });
  }
  if (String(newPassword).length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }

  const db = getDb();
  const user = db
    .prepare(
      `SELECT * FROM users WHERE username = ? AND role = 'admin' AND is_active = 1 AND deleted_at IS NULL`
    )
    .get(cleanUser);

  if (!user) {
    return res.status(400).json({ error: 'Invalid or expired OTP' });
  }

  const latestOtp = db
    .prepare(
      `SELECT * FROM password_reset_otps WHERE user_id = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1`
    )
    .get(user.id);

  if (!latestOtp) {
    return res.status(400).json({ error: 'Invalid or expired OTP' });
  }

  if (latestOtp.locked_until && new Date(latestOtp.locked_until).getTime() > Date.now()) {
    return res.status(429).json({
      error: 'Too many wrong OTP attempts. Recovery locked for 15 minutes.',
    });
  }

  if (new Date(latestOtp.expires_at).getTime() <= Date.now()) {
    return res.status(400).json({ error: 'Invalid or expired OTP' });
  }

  const matches = bcrypt.compareSync(String(otp).trim(), latestOtp.otp_hash);
  if (!matches) {
    const nextAttempts = Number(latestOtp.attempts || 0) + 1;
    const lockedUntil =
      nextAttempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
    db.prepare(
      `UPDATE password_reset_otps SET attempts = ?, locked_until = ? WHERE id = ?`
    ).run(nextAttempts, lockedUntil, latestOtp.id);

    if (lockedUntil) {
      return res.status(429).json({
        error: 'Too many wrong OTP attempts. Recovery locked for 15 minutes.',
      });
    }
    return res.status(400).json({ error: 'Invalid or expired OTP' });
  }

  const newHash = bcrypt.hashSync(String(newPassword), 10);
  db.transaction(() => {
    db.prepare(
      `UPDATE password_reset_otps SET used_at = datetime('now', 'localtime') WHERE id = ?`
    ).run(latestOtp.id);
    db.prepare(
      `UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1, updated_at = datetime('now', 'localtime') WHERE id = ?`
    ).run(newHash, user.id);
    logAudit(db, {
      actor: { id: user.id, username: user.username, role: user.role },
      action: 'password_reset',
      entityType: 'user',
      entityId: user.id,
      details: { method: 'whatsapp_otp' },
    });
  })();

  res.json({ message: 'Password reset successfully. Please sign in with your new password.' });
});

// Forgot Password (b): Admin generates one-time recovery code in Settings (requires current password)
router.post('/recovery-code/generate', authenticate, requireRole('admin'), (req, res) => {
  const { currentPassword } = req.body || {};
  if (!currentPassword) {
    return res.status(400).json({ error: 'Current admin password is required' });
  }

  const db = getDb();
  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user.id);
  if (!user || !bcrypt.compareSync(String(currentPassword), user.password_hash)) {
    return res.status(403).json({ error: 'Current admin password is incorrect' });
  }

  const code = `KC-${generateRandomCode(6)}`;
  const hash = bcrypt.hashSync(code, 10);

  db.transaction(() => {
    db.prepare(
      `UPDATE admin_recovery_codes SET used_at = datetime('now', 'localtime') WHERE user_id = ? AND used_at IS NULL`
    ).run(user.id);
    db.prepare(`INSERT INTO admin_recovery_codes (user_id, code_hash) VALUES (?, ?)`).run(
      user.id,
      hash
    );
    logAudit(db, {
      actor: req.user,
      action: 'recovery_code_generated',
      entityType: 'user',
      entityId: user.id,
    });
  })();

  res.json({
    recoveryCode: code,
    message: 'Save or download this recovery code now. It will not be shown again.',
  });
});

// Forgot Password (b): Redeem one-time recovery code, reset password, issue a fresh code
router.post('/forgot/use-recovery-code', (req, res) => {
  const { username, recoveryCode, newPassword } = req.body || {};
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!cleanUser || !recoveryCode || !newPassword) {
    return res.status(400).json({ error: 'Username, recovery code, and new password are required' });
  }
  if (String(newPassword).length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }

  const state = recoveryAttempts.get(cleanUser) || { count: 0, lockedUntil: 0 };
  if (state.lockedUntil > Date.now()) {
    return res.status(429).json({
      error: 'Too many failed recovery attempts. Locked for 15 minutes.',
    });
  }

  const db = getDb();
  const user = db
    .prepare(
      `SELECT * FROM users WHERE username = ? AND role = 'admin' AND is_active = 1 AND deleted_at IS NULL`
    )
    .get(cleanUser);

  if (!user) {
    state.count += 1;
    if (state.count >= 5) state.lockedUntil = Date.now() + 15 * 60 * 1000;
    recoveryAttempts.set(cleanUser, state);
    return res.status(400).json({ error: 'Invalid or already used recovery code' });
  }

  const activeCode = db
    .prepare(
      `SELECT * FROM admin_recovery_codes WHERE user_id = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1`
    )
    .get(user.id);

  if (!activeCode || !bcrypt.compareSync(String(recoveryCode).trim(), activeCode.code_hash)) {
    state.count += 1;
    if (state.count >= 5) {
      state.lockedUntil = Date.now() + 15 * 60 * 1000;
      recoveryAttempts.set(cleanUser, state);
      return res.status(429).json({
        error: 'Too many failed recovery attempts. Locked for 15 minutes.',
      });
    }
    recoveryAttempts.set(cleanUser, state);
    return res.status(400).json({ error: 'Invalid or already used recovery code' });
  }

  recoveryAttempts.delete(cleanUser);
  const newHash = bcrypt.hashSync(String(newPassword), 10);
  const replacementCode = `KC-${generateRandomCode(6)}`;
  const replacementHash = bcrypt.hashSync(replacementCode, 10);

  db.transaction(() => {
    db.prepare(
      `UPDATE admin_recovery_codes SET used_at = datetime('now', 'localtime') WHERE id = ?`
    ).run(activeCode.id);
    db.prepare(`INSERT INTO admin_recovery_codes (user_id, code_hash) VALUES (?, ?)`).run(
      user.id,
      replacementHash
    );
    db.prepare(
      `UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1, updated_at = datetime('now', 'localtime') WHERE id = ?`
    ).run(newHash, user.id);
    logAudit(db, {
      actor: { id: user.id, username: user.username, role: user.role },
      action: 'password_reset',
      entityType: 'user',
      entityId: user.id,
      details: { method: 'recovery_code' },
    });
  })();

  res.json({
    message: 'Password reset successfully. A new one-time recovery code has been issued.',
    newRecoveryCode: replacementCode,
  });
});

// Users CRUD (Admin only)
router.get('/users', authenticate, requireRole('admin'), (req, res) => {
  const db = getDb();
  const showDeleted = req.query.deleted === '1';
  const users = db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.role, u.must_change_password, u.is_active, u.employee_id, u.deleted_at, u.created_at,
              e.name AS employee_name
       FROM users u
       LEFT JOIN employees e ON e.id = u.employee_id
       WHERE ${showDeleted ? 'u.deleted_at IS NOT NULL' : 'u.deleted_at IS NULL'}
       ORDER BY u.id ASC`
    )
    .all();
  res.json({ users });
});

router.post('/users', authenticate, requireRole('admin'), (req, res) => {
  const { username, password, full_name, role, employee_id } = req.body || {};
  if (!username || !password || !full_name) {
    return res.status(400).json({ error: 'Username, full name, and password are required' });
  }
  if (!['admin', 'staff'].includes(role)) {
    return res.status(400).json({ error: 'Role must be admin or staff' });
  }
  if (String(password).length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  const db = getDb();
  const cleanUsername = String(username).trim().toLowerCase();
  const existing = db.prepare(`SELECT id FROM users WHERE username = ?`).get(cleanUsername);
  if (existing) {
    return res.status(409).json({ error: 'Username already exists' });
  }

  const hash = bcrypt.hashSync(String(password), 10);
  const info = db
    .prepare(
      `INSERT INTO users (username, password_hash, full_name, role, must_change_password, is_active, employee_id)
       VALUES (?, ?, ?, ?, 0, 1, ?)`
    )
    .run(cleanUsername, hash, String(full_name).trim(), role, employee_id || null);

  const created = db
    .prepare(
      `SELECT id, username, full_name, role, must_change_password, is_active, employee_id, created_at FROM users WHERE id = ?`
    )
    .get(info.lastInsertRowid);

  res.status(201).json({ user: created });
});

router.put('/users/:id', authenticate, requireRole('admin'), (req, res) => {
  const userId = parseInt(req.params.id, 10);
  const { full_name, role, is_active, password, employee_id, must_change_password } = req.body || {};

  const db = getDb();
  const existing = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  if (!existing) {
    return res.status(404).json({ error: 'User not found' });
  }

  if (role && !['admin', 'staff'].includes(role)) {
    return res.status(400).json({ error: 'Role must be admin or staff' });
  }

  if (existing.id === req.user.id && is_active === false) {
    return res.status(400).json({ error: 'Cannot deactivate your own account' });
  }

  let passwordHash = existing.password_hash;
  let tokenVersion = Number(existing.token_version || 1);
  if (password) {
    if (String(password).length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }
    passwordHash = bcrypt.hashSync(String(password), 10);
    tokenVersion += 1;
  }

  db.prepare(
    `UPDATE users SET
      full_name = ?,
      role = ?,
      is_active = ?,
      password_hash = ?,
      token_version = ?,
      employee_id = ?,
      must_change_password = ?,
      updated_at = datetime('now', 'localtime')
     WHERE id = ?`
  ).run(
    full_name !== undefined ? String(full_name).trim() : existing.full_name,
    role || existing.role,
    is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active,
    passwordHash,
    tokenVersion,
    employee_id !== undefined ? employee_id || null : existing.employee_id,
    must_change_password !== undefined
      ? must_change_password
        ? 1
        : 0
      : existing.must_change_password,
    userId
  );

  const updated = db
    .prepare(
      `SELECT id, username, full_name, role, must_change_password, is_active, employee_id, created_at FROM users WHERE id = ?`
    )
    .get(userId);

  res.json({ user: updated });
});

// Admin generates one-time temp password for a user (forces password change on next login)
router.post('/users/:id/reset-password', authenticate, requireRole('admin'), (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (userId === req.user.id) {
    return res.status(400).json({
      error: 'Cannot reset your own currently logged-in account with a temporary password. Use Change Password instead.',
    });
  }
  const db = getDb();
  const target = db.prepare(`SELECT * FROM users WHERE id = ? AND deleted_at IS NULL`).get(userId);
  if (!target) {
    return res.status(404).json({ error: 'User not found' });
  }

  const tempPassword = generateTempPassword();
  const hash = bcrypt.hashSync(tempPassword, 10);

  db.transaction(() => {
    db.prepare(
      `UPDATE users SET password_hash = ?, must_change_password = 1, token_version = token_version + 1, updated_at = datetime('now', 'localtime') WHERE id = ?`
    ).run(hash, userId);

    logAudit(db, {
      actor: req.user,
      action: 'admin_reset_user_password',
      entityType: 'user',
      entityId: userId,
      details: { targetUsername: target.username },
    });
  })();

  res.json({
    tempPassword,
    username: target.username,
    message: 'Temporary password generated. User will be forced to change it on next login.',
  });
});

module.exports = router;
