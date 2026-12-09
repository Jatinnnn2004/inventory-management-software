const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { getDb } = require('../db/connection');

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim()) {
    return process.env.JWT_SECRET.trim();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET environment variable must be set in production');
  }
  return EPHEMERAL_FALLBACK_SECRET;
}

function signUserToken(user) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      role: user.role,
      token_version: Number(user.token_version || 1),
    },
    getJwtSecret(),
    { expiresIn: '24h' }
  );
}

function authenticate(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const queryToken = req.query && req.query.token ? String(req.query.token) : '';
  const token = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : queryToken;

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const payload = jwt.verify(token, getJwtSecret());
    const db = getDb();
    const user = db
      .prepare(
        `SELECT id, username, full_name, role, must_change_password, is_active, token_version, employee_id, deleted_at
         FROM users WHERE id = ?`
      )
      .get(payload.id);

    if (!user || !user.is_active || user.deleted_at) {
      return res.status(401).json({ error: 'User account inactive or not found' });
    }

    if (Number(payload.token_version || 1) !== Number(user.token_version || 1)) {
      return res.status(401).json({ error: 'Session invalidated after password reset. Please sign in again.' });
    }

    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session token' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Access denied: insufficient permissions' });
    }
    next();
  };
}

/**
 * Remove sensitive cost/profit/purchase/supplier fields when user is not an admin.
 */
function sanitizeProductForRole(record, role) {
  if (!record || role === 'admin') return record;
  const copy = { ...record };
  delete copy.cost_price;
  delete copy.total_cost;
  delete copy.profit;
  delete copy.unit_cost;
  delete copy.unit_cost_excl_gst;
  delete copy.supplier_name;
  delete copy.supplier_phone;
  delete copy.supplier_id;
  delete copy.purchase_no;
  if (Array.isArray(copy.variants)) {
    copy.variants = copy.variants.map((v) => {
      const vc = { ...v };
      delete vc.cost_price;
      delete vc.lots;
      return vc;
    });
  }
  return copy;
}

module.exports = {
  authenticate,
  requireRole,
  signUserToken,
  sanitizeProductForRole,
  getJwtSecret,
};
