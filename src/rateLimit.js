/**
 * Creates a lightweight fixed-window per-IP rate limiting Express middleware.
 *
 * @param {object} [options]
 * @param {number} [options.windowMs=60000]
 * @param {number} [options.max=60]
 * @returns {import("express").RequestHandler}
 */
function createRateLimiter({ windowMs = 60_000, max = 60 } = {}) {
  const buckets = new Map();

  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const key = req.ip || req.socket?.remoteAddress || "unknown";
    let bucket = buckets.get(key);

    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    const resetSeconds = Math.ceil((bucket.resetAt - now) / 1000);

    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.max(1, resetSeconds)));

    if (bucket.count > max) {
      res.status(429).json({
        error: "Too many requests. Please wait before searching again.",
      });
      return;
    }

    // Opportunistic cleanup so stale IP buckets don't accumulate unboundedly.
    if (buckets.size > 1000) {
      for (const [ip, entry] of buckets.entries()) {
        if (now >= entry.resetAt) {
          buckets.delete(ip);
        }
      }
    }

    next();
  };
}

module.exports = { createRateLimiter };
