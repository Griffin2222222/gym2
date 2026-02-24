/**
 * middleware/canonicalizeHost.js — Localhost Redirect
 * ──────────────────────────────────────────────────────
 * Redirects requests arriving on `127.0.0.1` to `localhost`.
 *
 * Why this matters:
 *   Browsers treat `127.0.0.1` and `localhost` as separate origins.
 *   Because the frontend stores workout state in `localStorage`, opening
 *   the app on both origins causes data to appear "missing" — the user
 *   clicks "Start Workout" and sees none of their saved progress.
 *
 *   This middleware forces all loopback requests onto `localhost` so
 *   the origin is always consistent.
 *
 * Usage (in server.js):
 *   const canonicalizeHost = require('./middleware/canonicalizeHost');
 *   app.use(canonicalizeHost);
 */

'use strict';

/**
 * Express middleware that issues a 307 redirect when a request arrives
 * on `127.0.0.1` or `::1` (IPv6 loopback).
 *
 * A 307 (Temporary Redirect) is used instead of 302 so that the original
 * HTTP method and body are preserved — important for POST requests.
 *
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function canonicalizeHost(req, res, next) {
  try {
    const hostname   = String(req.hostname    || '');
    const hostHeader = String(req.headers.host || '');

    const isLoopbackIp = hostname === '127.0.0.1' || hostname === '::1';
    const isLocalhost  = hostname === 'localhost' || hostHeader.startsWith('localhost');

    if (isLoopbackIp && !isLocalhost) {
      // Preserve the port from the Host header if present
      const port       = hostHeader.includes(':') ? hostHeader.split(':').slice(1).join(':') : '';
      const targetHost = port ? `localhost:${port}` : 'localhost';

      return res.redirect(307, `${req.protocol}://${targetHost}${req.originalUrl}`);
    }
  } catch {
    // Never break a request due to redirect logic
  }

  next();
}

module.exports = canonicalizeHost;
