/**
 * utils/csv.js — CSV Parsing & Serialisation Helpers
 * ────────────────────────────────────────────────────
 * Low-level functions for working with CSV text.  These are used by the
 * data-service and route handlers — keep them pure (no file I/O) so they
 * are easy to test in isolation.
 *
 * CSV handling notes:
 *   - Values are quoted when they contain commas or newlines (RFC 4180).
 *   - Double-quotes inside a value are escaped as `""`.
 *   - Strings are trimmed on parse; leading/trailing whitespace is removed.
 *
 * Usage:
 *   const { parseCSVLine, stringifyCSVValue, buildCSVRow } = require('./utils/csv');
 */

'use strict';

// ─── Parsing ─────────────────────────────────────────────────────────────────

/**
 * Parse a single CSV line into an array of field strings.
 *
 * Correctly handles:
 *  - Quoted fields containing commas: `"a,b"` → `['a,b']`
 *  - Escaped internal quotes: `"she said ""hi"""` → `["she said "hi""]`
 *
 * @param {string} line - Raw CSV line (no trailing newline needed).
 * @returns {string[]} Array of trimmed field values.
 */
function parseCSVLine(line) {
  const out      = [];
  let   cur      = '';
  let   inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (ch === '"') {
      // Doubled quote inside a quoted field → literal double-quote character
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        // Toggle quoted mode
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
      continue;
    }

    cur += ch;
  }

  // Push the final field (no trailing comma in valid CSV)
  out.push(cur.trim());
  return out;
}

/**
 * Serialise a single value for inclusion in a CSV line.
 *
 * - `null` / `undefined` → empty string
 * - Values containing commas or newlines are wrapped in double-quotes
 * - Internal double-quotes are escaped as `""`
 *
 * @param {unknown} val - Value to serialise.
 * @returns {string} CSV-safe representation.
 */
function stringifyCSVValue(val) {
  if (val === undefined || val === null) return '';

  const s = String(val);

  if (s.includes('"')) {
    // Must quote and escape internal quotes
    return `"${s.replace(/"/g, '""')}"`;
  }

  if (s.includes(',') || s.includes('\n') || s.includes('\r')) {
    return `"${s}"`;
  }

  return s;
}

// ─── Building ─────────────────────────────────────────────────────────────────

/**
 * Build a CSV line from an ordered array of values.
 * Each value is passed through `stringifyCSVValue`.
 *
 * @param {unknown[]} values - Array of field values in column order.
 * @returns {string} A single CSV line (no trailing newline).
 */
function buildCSVRow(values) {
  return values.map(stringifyCSVValue).join(',');
}

/**
 * Build a CSV line from a headers array and a record object.
 * Headers define the column order; missing keys produce empty fields.
 *
 * @param {string[]}                headers - Ordered list of column names.
 * @param {Record<string, unknown>} record  - Object with field values.
 * @returns {string} A single CSV line (no trailing newline).
 */
function buildCSVRowFromRecord(headers, record) {
  return buildCSVRow(headers.map(h => record[h] ?? ''));
}

// ─── Validation ───────────────────────────────────────────────────────────────

/**
 * Return `true` if `val` is a valid ISO date string (`YYYY-MM-DD`).
 *
 * @param {unknown} val
 * @returns {boolean}
 */
function isISODate(val) {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val);
}

/**
 * Return `true` if `val` matches `HH:MM` (24-hour time).
 *
 * @param {unknown} val
 * @returns {boolean}
 */
function isHHMM(val) {
  return typeof val === 'string' && /^\d{1,2}:\d{2}$/.test(val);
}

// ─── Sanitisation ─────────────────────────────────────────────────────────────

/**
 * Clamp a value to a maximum length.
 * Converts to string first, then slices.
 *
 * @param {unknown} val    - Input value.
 * @param {number}  maxLen - Maximum allowed length.
 * @returns {string}
 */
function clampString(val, maxLen) {
  const s = (val ?? '').toString();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/**
 * Sanitise free-text for safe storage in a CSV cell.
 *  - Collapses newlines to spaces (prevents row-splitting)
 *  - Trims whitespace
 *  - Applies length cap
 *
 * @param {unknown} val    - Input value.
 * @param {number}  [maxLen=2000] - Maximum allowed length.
 * @returns {string}
 */
function sanitizeText(val, maxLen = 2000) {
  const s = (val ?? '').toString().replace(/[\r\n]+/g, ' ').trim();
  return clampString(s, maxLen);
}

// ─── Exports ─────────────────────────────────────────────────────────────────

module.exports = {
  parseCSVLine,
  stringifyCSVValue,
  buildCSVRow,
  buildCSVRowFromRecord,
  isISODate,
  isHHMM,
  clampString,
  sanitizeText,
};
