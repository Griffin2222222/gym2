/**
 * middleware/cache.js — In-Memory TTL Cache
 * ────────────────────────────────────────────
 * A lightweight key-value cache with per-entry time-to-live (TTL).
 * Used to avoid re-reading the same CSV files on every HTTP request
 * while keeping data fresh enough for interactive use.
 *
 * Usage:
 *   const cache = require('./middleware/cache');
 *   cache.set('key', value);          // store with default TTL
 *   cache.set('key', value, 10000);   // store with custom TTL (ms)
 *   const v = cache.get('key');       // null when missing/expired
 *   cache.invalidate('partial-key');  // bust all keys containing substring
 *   cache.clear();                    // wipe everything
 *
 * Architecture note:
 *   This module exports a singleton instance, so all route handlers share
 *   the same cache without any extra wiring.
 */

'use strict';

/** Default TTL for cached entries: 60 seconds. */
const DEFAULT_TTL_MS = 60_000;

/**
 * Simple in-memory TTL cache.
 * Not suitable for multi-process deployments — each process has its own
 * cache.  For multi-process use, swap this for Redis or similar.
 */
const cache = {
  /** @type {Record<string, unknown>} Stored values keyed by cache key. */
  _data: {},

  /** @type {Record<string, number>} Timestamp (ms) when each entry was written. */
  _timestamps: {},

  /**
   * Retrieve a cached value.
   * Returns `null` if the key is absent or the entry has expired.
   *
   * @param {string} key - Cache key.
   * @returns {unknown|null}
   */
  get(key) {
    const ts = this._timestamps[key];
    if (ts === undefined) return null;

    const age = Date.now() - ts;
    if (age >= DEFAULT_TTL_MS) {
      // Entry is expired — remove it to free memory
      delete this._data[key];
      delete this._timestamps[key];
      return null;
    }

    return this._data[key] ?? null;
  },

  /**
   * Store a value in the cache.
   *
   * @param {string}  key    - Cache key.
   * @param {unknown} value  - Value to store.
   * @param {number}  [ttl]  - Optional TTL in milliseconds (defaults to DEFAULT_TTL_MS).
   */
  set(key, value, ttl = DEFAULT_TTL_MS) {
    this._data[key]       = value;
    this._timestamps[key] = Date.now();

    // Schedule automatic eviction so stale entries don't accumulate in memory
    setTimeout(() => {
      if (this._timestamps[key] && Date.now() - this._timestamps[key] >= ttl) {
        delete this._data[key];
        delete this._timestamps[key];
      }
    }, ttl).unref(); // .unref() prevents the timer from keeping Node alive
  },

  /**
   * Invalidate (delete) all cache entries whose key contains `pattern`.
   * Useful for busting all entries related to a specific data file after a write.
   *
   * @param {string} pattern - Substring to match against cache keys.
   */
  invalidate(pattern) {
    for (const key of Object.keys(this._data)) {
      if (key.includes(pattern)) {
        delete this._data[key];
        delete this._timestamps[key];
      }
    }
  },

  /**
   * Clear all entries from the cache.
   */
  clear() {
    this._data       = {};
    this._timestamps = {};
  },
};

module.exports = cache;
