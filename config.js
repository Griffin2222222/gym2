/**
 * config.js — Central Configuration & Environment
 * ─────────────────────────────────────────────────
 * All environment variables are read exactly once here and exported as named
 * constants. Import this module instead of touching `process.env` directly
 * anywhere else in the codebase — it keeps secret-handling in one place and
 * makes it trivially easy to add new env vars or change defaults.
 *
 * Setup:
 *   1. Copy `.env.example` to `.env`
 *   2. Fill in your API key(s)
 *   3. Start the server — config.js loads `.env` automatically in dev
 *
 * Variables:
 *   OPENAI_API_KEY   — Required for AI chat (OpenAI)
 *   OPENAI_MODEL     — Optional model override  (default: gpt-4o-mini)
 *   ANTHROPIC_API_KEY — Required for Claude provider
 *   GEMINI_API_KEY   — Required for Gemini provider
 *   AI_PROVIDER      — Which provider to use: openai | claude | gemini
 *   GITHUB_TOKEN     — Optional; enables GitHub daily-activity summary
 *   GITHUB_USERNAME  — Optional fallback if /user API is unavailable
 *   APP_TIME_ZONE    — IANA timezone string (default: Australia/Sydney)
 *   PORT             — HTTP port (default: 3000)
 */

'use strict';

const fs   = require('fs');
const path = require('path');

// ─── Load .env (development only) ────────────────────────────────────────────
// Reads a plain KEY=VALUE file; never overwrites values that are already set
// in the environment (so CI / production env vars always win).
(function loadDotEnv() {
  try {
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return;

    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;

      const key = trimmed.slice(0, eq).trim();
      if (!key) continue;

      // Strip surrounding quotes from the value
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }

      // Only set if not already present (existing env always takes priority)
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  } catch {
    // .env is optional — silently ignore parse failures
  }
})();

// ─── AI Providers ────────────────────────────────────────────────────────────

/**
 * Which AI provider to use.
 * Accepted values: 'openai' | 'claude' | 'gemini'
 * @type {string}
 */
const AI_PROVIDER = process.env.AI_PROVIDER || 'openai';

/**
 * OpenAI API key.  Supports several common alias spellings so existing
 * `.env` files keep working without changes.
 * @type {string}
 */
const OPENAI_API_KEY =
  process.env.OPENAI_API_KEY   ||
  process.env.OPENAI_KEY       ||
  process.env.OPENAI_APIKEY    ||
  process.env.OPENAI_SECRET_KEY ||
  '';

/** OpenAI model to use (e.g. 'gpt-4o', 'gpt-4o-mini'). @type {string} */
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';

/** Anthropic Claude API key. @type {string} */
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';

/** Claude model identifier. @type {string} */
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-3-5-sonnet-20241022';

/** Google Gemini API key. @type {string} */
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';

/** Gemini model identifier. @type {string} */
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-1.5-flash';

// ─── Integrations (optional) ─────────────────────────────────────────────────

/**
 * GitHub Personal Access Token.
 * When set, the `/api/github/daily` endpoint becomes available.
 * Requires `repo` and `read:user` scopes.
 * @type {string}
 */
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || process.env.GITHUB_PAT || '';

/**
 * GitHub username — used as a fallback if the /user API call fails.
 * @type {string}
 */
const GITHUB_USERNAME = process.env.GITHUB_USERNAME || '';

// ─── Server ───────────────────────────────────────────────────────────────────

/**
 * HTTP port the server listens on.
 * Hardcoded to 3000 by default so the URL stays stable for phone access.
 * Override with the PORT env var if needed.
 * @type {number}
 */
const PORT = parseInt(process.env.PORT || '3000', 10) || 3000;

// ─── App-wide Defaults ────────────────────────────────────────────────────────

/**
 * IANA timezone used for "today" calculations and date display.
 * All dates logged by the app are resolved relative to this timezone.
 * Change this to your local timezone (e.g. 'America/New_York').
 * @type {string}
 */
const APP_TIME_ZONE = process.env.APP_TIME_ZONE || 'Australia/Sydney';

/**
 * Absolute path to the canonical data directory.
 * All CSV and JSON data files live here.  Never read/write data files
 * from the repo root — always use this constant.
 * @type {string}
 */
const DATA_DIR = path.join(__dirname, 'data');

// ─── Exports ─────────────────────────────────────────────────────────────────

module.exports = {
  AI_PROVIDER,
  OPENAI_API_KEY,
  OPENAI_MODEL,
  ANTHROPIC_API_KEY,
  CLAUDE_MODEL,
  GEMINI_API_KEY,
  GEMINI_MODEL,
  GITHUB_TOKEN,
  GITHUB_USERNAME,
  PORT,
  APP_TIME_ZONE,
  DATA_DIR,
};
