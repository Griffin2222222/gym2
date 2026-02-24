/**
 * utils/asyncHandler.js — Express Async Wrapper
 * ────────────────────────────────────────────────
 * Wraps an async route handler so that rejected promises are forwarded
 * to Express's error middleware via next(err) instead of hanging forever.
 *
 * Usage:
 *   const wrap = require('../utils/asyncHandler');
 *   router.get('/api/thing', wrap(async (req, res) => { ... }));
 */

'use strict';

/**
 * @param {Function} fn  An async (req, res, next) => {} route handler
 * @returns {Function}   A standard Express middleware that catches rejections
 */
const asyncHandler = fn => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

module.exports = asyncHandler;
