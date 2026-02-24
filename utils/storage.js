/**
 * utils/storage.js — File System Helpers
 * ────────────────────────────────────────
 * Thin wrappers around `fs` that enforce the app's data-storage rules:
 *
 *   • Canonical data files always live under `data/` (never in the repo root)
 *   • Writes are atomic where possible (write temp → rename)
 *   • Before overwriting a file, a WAL log entry is appended for crash recovery
 *   • CSV header files are only written on first creation
 *
 * Import these instead of using `fs` directly in route handlers —
 * it keeps all storage policy in one place.
 *
 * Usage:
 *   const storage = require('./utils/storage');
 *   storage.ensureCSVHeader('sleep.csv', 'Date,Bedtime,...');
 *   storage.appendLine('sleep.csv', '2026-02-24,22:30,...');
 *   storage.readLines('sleep.csv');  // → string[]
 */

'use strict';

const fs   = require('fs');
const path = require('path');

const { DATA_DIR } = require('../config');
const cache        = require('../middleware/cache');

// ─── Internal Helpers ────────────────────────────────────────────────────────

/**
 * Resolve a bare filename (e.g. `'sleep.csv'`) to its canonical absolute path
 * under `data/`.  Also accepts a path that already starts with `data/`.
 *
 * @param {string} filename - Bare filename or relative path.
 * @returns {string} Absolute path under DATA_DIR.
 */
function resolveDataPath(filename) {
  const base = path.basename(filename);
  return path.join(DATA_DIR, base);
}

/**
 * Return the WAL directory path, creating it if it does not yet exist.
 *
 * @returns {string} Absolute path to `data/_wal/`.
 */
function getWALDir() {
  const dir = path.join(DATA_DIR, '_wal');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ─── Read ────────────────────────────────────────────────────────────────────

/**
 * Read the raw text content of a data file.
 * Returns an empty string if the file does not exist (never throws).
 *
 * @param {string} filename - Bare filename (e.g. `'sleep.csv'`).
 * @returns {string}
 */
function readRaw(filename) {
  try {
    const p = resolveDataPath(filename);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  } catch {
    return '';
  }
}

/**
 * Read a data file and split it into non-empty lines.
 * Returns an empty array if the file does not exist.
 *
 * @param {string} filename - Bare filename.
 * @returns {string[]}
 */
function readLines(filename) {
  return readRaw(filename).split('\n').filter(l => l.trim());
}

/**
 * Read a data file, using the in-memory cache to avoid redundant I/O.
 * Cache is keyed by filename with a 30-second TTL.
 *
 * @param {string} filename - Bare filename.
 * @returns {string}
 */
function readRawCached(filename) {
  const key    = `file:${filename}`;
  const cached = cache.get(key);
  if (cached !== null) return cached;

  const raw = readRaw(filename);
  cache.set(key, raw, 30_000);
  return raw;
}

// ─── Write ───────────────────────────────────────────────────────────────────

/**
 * Append a single line to a data file (creates the file if absent).
 * Invalidates the cache for this file after writing.
 *
 * @param {string} filename - Bare filename.
 * @param {string} line     - Line content (no trailing newline needed).
 */
function appendLine(filename, line) {
  const p = resolveDataPath(filename);
  fs.appendFileSync(p, line + '\n', 'utf8');
  cache.invalidate(filename);
}

/**
 * Atomically overwrite a data file.
 * Writes to a `.tmp` file first, then renames — this prevents partial writes
 * from corrupting the file if the process is killed mid-write.
 *
 * @param {string} filename - Bare filename.
 * @param {string} content  - Full new file content.
 */
function writeAtomic(filename, content) {
  const destPath = resolveDataPath(filename);
  const tmpPath  = destPath + '.tmp';

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, destPath);

  cache.invalidate(filename);
}

// ─── CSV Header Initialisation ───────────────────────────────────────────────

/**
 * Create a CSV file with the given header line if it does not already exist.
 * If the file exists but has no content, writes the header.
 * Safe to call on every startup — it is a no-op for existing files.
 *
 * @param {string} filename   - Bare filename (e.g. `'sleep.csv'`).
 * @param {string} headerLine - Comma-separated header row.
 */
function ensureCSVHeader(filename, headerLine) {
  const p = resolveDataPath(filename);
  fs.mkdirSync(path.dirname(p), { recursive: true });

  if (!fs.existsSync(p)) {
    fs.writeFileSync(p, headerLine + '\n', 'utf8');
    return;
  }

  const content   = fs.readFileSync(p, 'utf8');
  const firstLine = (content.split('\n')[0] || '').trim();
  if (!firstLine) {
    fs.writeFileSync(p, headerLine + '\n' + content, 'utf8');
  }
}

// ─── WAL (Write-Ahead Log) ───────────────────────────────────────────────────

/**
 * Append one or more data lines to the WAL for `filename`.
 * The WAL guards against data loss during crashes: on startup, any rows
 * present in the WAL but absent from the main CSV are replayed automatically
 * (see the WAL integrity check in server.js).
 *
 * @param {string}   filename - Bare CSV filename (e.g. `'workout-log.csv'`).
 * @param {string[]} lines    - Data rows to append to the WAL.
 */
function appendWAL(filename, lines) {
  if (!lines || lines.length === 0) return;

  try {
    const walPath = path.join(getWALDir(), `${filename}.wal`);
    const session = `# session ${new Date().toISOString()}\n`;

    // Only write the session header when starting a new session
    const walExists = fs.existsSync(walPath);
    fs.appendFileSync(walPath, (!walExists ? session : '') + lines.join('\n') + '\n', 'utf8');
  } catch (e) {
    // WAL failures should never block the main write
    console.warn('[WAL] append failed:', e?.message || e);
  }
}

/**
 * Verify WAL integrity by replaying any rows that are in the WAL but missing
 * from the main CSV.  Called once on startup.
 *
 * Uses two-tier deduplication:
 *  1. Exact line match
 *  2. Composite key match (first 6 CSV fields: date, time, day, exercise, group, set)
 *
 * After recovery, rotates the WAL to keep only the last 200 lines.
 */
function verifyWALIntegrity() {
  const walDir = path.join(DATA_DIR, '_wal');
  if (!fs.existsSync(walDir)) return;

  const walFiles = fs.readdirSync(walDir).filter(f => f.endsWith('.wal'));

  for (const walFile of walFiles) {
    const csvName = walFile.replace('.wal', '');
    const csvPath = path.join(DATA_DIR, csvName);
    const walPath = path.join(walDir, walFile);

    if (!fs.existsSync(csvPath)) continue;

    try {
      const csvContent  = fs.readFileSync(csvPath, 'utf8');
      const csvRawLines = csvContent.split('\n').map(l => l.trim()).filter(Boolean);

      // Build exact-match and composite-key sets for fast dedup
      const csvExact = new Set(csvRawLines);
      const csvKeys  = new Set(csvRawLines.map(l => l.split(',').slice(0, 6).join(',')));

      const walContent    = fs.readFileSync(walPath, 'utf8');
      const allWalLines   = walContent.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));

      const missing = allWalLines.filter(l => {
        if (csvExact.has(l)) return false;
        const key = l.split(',').slice(0, 6).join(',');
        return !csvKeys.has(key);
      });

      if (missing.length > 0) {
        const toAdd = [...new Set(missing)];
        console.warn(`[WAL-recovery] ${csvName}: replaying ${toAdd.length} missing row(s)`);
        const needsNewline = csvContent.length > 0 && !csvContent.endsWith('\n');
        const tmpPath      = csvPath + '.wal-recover.tmp';
        fs.writeFileSync(tmpPath, csvContent + (needsNewline ? '\n' : '') + toAdd.join('\n') + '\n', 'utf8');
        fs.renameSync(tmpPath, csvPath);
      }

      // Rotate WAL — keep last 200 lines for forensics
      const walLines = walContent.split('\n');
      fs.writeFileSync(walPath, walLines.slice(-200).join('\n') + '\n', 'utf8');
    } catch (e) {
      console.warn(`[WAL-recovery] Error checking ${csvName}:`, e?.message || e);
    }
  }

  console.log('[startup] WAL integrity check complete');
}

// ─── Exports ─────────────────────────────────────────────────────────────────

module.exports = {
  resolveDataPath,
  readRaw,
  readLines,
  readRawCached,
  appendLine,
  writeAtomic,
  ensureCSVHeader,
  appendWAL,
  verifyWALIntegrity,
};
