/**
 * Simple dependency-free sliding-window rate limiter for auth endpoints.
 */
function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 15, message = 'Too many attempts, please try again later.' } = {}) {
  const hits = new Map();

  const middleware = (req, res, next) => {
    if (process.env.DISABLE_RATE_LIMIT === 'true') {
      return next();
    }
    const key = `${req.ip || 'local'}:${String(req.body?.username || '').trim().toLowerCase()}`;
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((ts) => now - ts < windowMs);

    if (recent.length >= max) {
      const retryAfterSec = Math.ceil((recent[0] + windowMs - now) / 1000);
      res.setHeader('Retry-After', String(Math.max(1, retryAfterSec)));
      return res.status(429).json({ error: message });
    }

    recent.push(now);
    hits.set(key, recent);
    next();
  };

  middleware.reset = () => hits.clear();
  return middleware;
}

module.exports = { createRateLimiter };
