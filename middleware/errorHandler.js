/**
 * middleware/errorHandler.js — Global Express Error Handler
 * ──────────────────────────────────────────────────────────
 * Catches any error that reaches Express's error pipeline (thrown in sync
 * handlers, passed via next(err), or caught by asyncHandler).
 *
 * Returns a consistent JSON shape:
 *   { error: 'Human-readable message' }
 *
 * Logs the full stack in development, keeps it terse in production.
 *
 * Mount AFTER all routes:
 *   app.use(errorHandler);
 */

'use strict';

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  const statusCode = err.statusCode || 500;
  const message    = err.message    || 'Internal server error';

  // Always log server errors; skip expected 4xx in production
  if (statusCode >= 500 || process.env.NODE_ENV !== 'production') {
    console.error(`[${req.method} ${req.originalUrl}] ${statusCode} — ${message}`);
    if (statusCode >= 500) console.error(err.stack);
  }

  res.status(statusCode).json({ error: message });
}

module.exports = errorHandler;
