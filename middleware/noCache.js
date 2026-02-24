/**
 * middleware/noCache.js — No-Cache Headers for API Routes
 * ─────────────────────────────────────────────────────────
 * Attaches HTTP cache-control headers to all `/api/*` responses so
 * browsers and PWA service workers never serve stale JSON.
 *
 * Without these headers, browsers may return cached API responses even
 * after new data is logged — causing progress charts and dashboard values
 * to appear "stuck".
 *
 * Usage (in server.js):
 *   const noCache = require('./middleware/noCache');
 *   app.use(noCache);
 */

'use strict';

/**
 * Express middleware that adds `no-store` cache-control headers to all
 * requests whose path starts with `/api/`.
 *
 * Static assets (HTML, CSS, JS, images) are intentionally excluded so the
 * browser can still cache them for fast page loads.
 *
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function noCache(req, res, next) {
  if (req.path && req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma',  'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
}

module.exports = noCache;
