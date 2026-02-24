/**
 * utils/AppError.js — Application Error Class
 * ──────────────────────────────────────────────
 * Throw one of these from any route or service to bubble a clean,
 * status-coded error all the way up to the global error handler.
 *
 * Usage:
 *   throw new AppError('Weight must be between 20–400 kg', 400);
 *   throw AppError.notFound('Goal not found');
 *   throw AppError.badRequest('Missing required field: category');
 */

'use strict';

class AppError extends Error {
  /**
   * @param {string} message  Human-readable error message
   * @param {number} statusCode  HTTP status code (default: 500)
   */
  constructor(message, statusCode = 500) {
    super(message);
    this.name       = 'AppError';
    this.statusCode = statusCode;
    Error.captureStackTrace(this, this.constructor);
  }

  static badRequest(msg)  { return new AppError(msg, 400); }
  static notFound(msg)    { return new AppError(msg || 'Not found', 404); }
  static internal(msg)    { return new AppError(msg || 'Internal server error', 500); }
}

module.exports = AppError;
