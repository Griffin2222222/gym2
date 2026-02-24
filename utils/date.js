/**
 * utils/date.js — Timezone-Aware Date & Time Helpers
 * ────────────────────────────────────────────────────
 * All dates in this app are relative to the configured APP_TIME_ZONE
 * (see config.js).  Using `new Date().toISOString()` would return UTC
 * and produce the wrong date for users in timezones east of London.
 *
 * These helpers use the Intl API (built into Node 12+) so no extra
 * dependencies are required.
 *
 * Usage:
 *   const { getToday, getTimestamp, formatDateInTimeZone } = require('./utils/date');
 *   const today = getToday();                   // '2026-02-24'
 *   const { date, time, timestamp } = getTimestamp();
 */

'use strict';

const { APP_TIME_ZONE } = require('../config');

// ─── Core Formatters ─────────────────────────────────────────────────────────

/**
 * Format a Date (or date-parseable value) as `YYYY-MM-DD` in the app timezone.
 *
 * @param {Date|string|number} [input=new Date()] - Date to format.
 * @param {string} [timeZone=APP_TIME_ZONE]        - IANA timezone string.
 * @returns {string} ISO date string, or `''` on failure.
 */
function formatDateInTimeZone(input = new Date(), timeZone = APP_TIME_ZONE) {
  try {
    const d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return '';

    // en-CA locale produces YYYY-MM-DD ordering without any manipulation
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year:  'numeric',
      month: '2-digit',
      day:   '2-digit',
    }).format(d);
  } catch {
    return '';
  }
}

/**
 * Format a Date as `HH:MM:SS` in the app timezone.
 *
 * @param {Date|string|number} [input=new Date()] - Date to format.
 * @param {string} [timeZone=APP_TIME_ZONE]        - IANA timezone string.
 * @returns {string} Time string in `HH:MM:SS` format, or `''` on failure.
 */
function formatTimeInTimeZone(input = new Date(), timeZone = APP_TIME_ZONE) {
  try {
    const d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return '';

    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour:   '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(d);

    const get = (type) => parts.find(p => p.type === type)?.value || '';
    const hh  = get('hour');
    const mm  = get('minute');
    const ss  = get('second');

    if (!hh || !mm) return '';
    return `${hh}:${mm}:${ss || '00'}`;
  } catch {
    return '';
  }
}

// ─── Convenience Helpers ─────────────────────────────────────────────────────

/**
 * Return today's date string in `YYYY-MM-DD` format (app timezone).
 *
 * @returns {string} e.g. `'2026-02-24'`
 */
function getToday() {
  return formatDateInTimeZone(new Date(), APP_TIME_ZONE);
}

/**
 * Return the current time as `HH:MM` (24-hour, system clock).
 * Used when the timezone-aware format is unnecessary.
 *
 * @returns {string} e.g. `'14:32'`
 */
function getCurrentTime() {
  return new Date().toTimeString().slice(0, 5);
}

/**
 * Build a full timestamp object for the current moment.
 * All three fields are consistent with the configured APP_TIME_ZONE.
 *
 * @returns {{ timestamp: string, date: string, time: string }}
 *   - `timestamp` — ISO-8601 without timezone suffix: `'2026-02-24T14:32:00'`
 *   - `date`      — `'2026-02-24'`
 *   - `time`      — `'14:32'`
 */
function getTimestamp() {
  const now  = new Date();
  const date = formatDateInTimeZone(now, APP_TIME_ZONE);
  const time = formatTimeInTimeZone(now, APP_TIME_ZONE) || `${now.toTimeString().slice(0, 5)}:00`;

  return {
    timestamp: date && time ? `${date}T${time}` : now.toISOString().replace('Z', '').split('.')[0],
    date:      date || formatDateInTimeZone(now, APP_TIME_ZONE),
    time:      (time || '').slice(0, 5),
  };
}

/**
 * Shift an ISO date string by `deltaDays` days.
 *
 * @param {string} isoDate   - Date in `YYYY-MM-DD` format.
 * @param {number} deltaDays - Positive = future, negative = past.
 * @returns {string} Shifted date in `YYYY-MM-DD` format, or `''` on error.
 */
function shiftISODate(isoDate, deltaDays) {
  const base = String(isoDate || '').trim();
  if (!base) return '';

  const d = new Date(`${base}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';

  d.setDate(d.getDate() + (parseInt(deltaDays, 10) || 0));

  const y   = d.getFullYear();
  const m   = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Return the UTC millisecond epoch for an ISO date string.
 * Useful for date arithmetic without timezone complexity.
 *
 * @param {string} dateStr - Date in `YYYY-MM-DD` format.
 * @returns {number} Epoch ms, or `NaN` if the input is invalid.
 */
function isoDateToUTCMillis(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return NaN;

  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return NaN;

  return Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
}

// ─── Exports ─────────────────────────────────────────────────────────────────

module.exports = {
  formatDateInTimeZone,
  formatTimeInTimeZone,
  getToday,
  getCurrentTime,
  getTimestamp,
  shiftISODate,
  isoDateToUTCMillis,
};
