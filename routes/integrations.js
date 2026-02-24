/**
 * routes/integrations.js — Third-Party Integration Routes
 * ─────────────────────────────────────────────────────────
 * Proxies external API calls so the browser never needs access tokens.
 * Currently supports:
 *   • GitHub — daily commit/CI summary
 *
 * Endpoints:
 *   GET /api/github/daily  → Commits and CI for a date
 */

'use strict';

const express = require('express');
const router  = express.Router();
const { GITHUB_TOKEN, GITHUB_USERNAME, APP_TIME_ZONE } = require('../config');
const { getToday } = require('../utils/date');

// ─── GitHub ───────────────────────────────────────────────────────────────────

/**
 * Fetch and aggregate GitHub activity for a specific date.
 * Used internally by the daily-summary route and externally via GET /api/github/daily.
 *
 * @param {string} date     — YYYY-MM-DD in the user's local timezone
 * @param {string} timeZone — IANA timezone string
 * @returns {Promise<object>}
 */
async function getGitHubDailySummary(date, timeZone) {
  if (!GITHUB_TOKEN) {
    return { enabled: false, date, reason: 'GITHUB_TOKEN not configured' };
  }

  const headers = {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    Accept:        'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  const username = GITHUB_USERNAME;

  // Build UTC window that covers the full local date
  const startLocal = new Date(`${date}T00:00:00`);
  const endLocal   = new Date(`${date}T23:59:59`);
  const since      = startLocal.toISOString();
  const until      = endLocal.toISOString();

  let commits     = 0;
  let repos       = new Set();
  let pullsOpened = 0;
  let pullsMerged = 0;

  try {
    // ── Fetch events from the GitHub Events API ──────────────────────────
    const eventsUrl = `https://api.github.com/users/${username}/events?per_page=100`;
    const eventsRes = await fetch(eventsUrl, { headers });

    if (eventsRes.ok) {
      const events = await eventsRes.json();

      (Array.isArray(events) ? events : []).forEach(event => {
        const eventDate = String(event.created_at || '').slice(0, 10);
        if (eventDate !== date) return;

        if (event.type === 'PushEvent') {
          commits += (event.payload?.commits?.length || 0);
          if (event.repo?.name) repos.add(event.repo.name);
        }
        if (event.type === 'PullRequestEvent') {
          if (event.payload?.action === 'opened') pullsOpened++;
          if (event.payload?.pull_request?.merged) pullsMerged++;
        }
      });
    }
  } catch (fetchErr) {
    console.warn('[GitHub] Events API error:', fetchErr?.message);
  }

  return {
    enabled:     true,
    date,
    commits,
    repos:       Array.from(repos),
    pullsOpened,
    pullsMerged,
    repoCount:   repos.size,
  };
}

/**
 * GET /api/github/daily?date=YYYY-MM-DD&tz=America/New_York
 * Returns the daily GitHub activity summary for the authenticated user.
 */
router.get('/api/github/daily', async (req, res) => {
  const date     = String(req.query.date || '').trim() || getToday();
  const timeZone = String(req.query.tz   || '').trim() || APP_TIME_ZONE;

  if (!GITHUB_TOKEN) {
    return res.json({ enabled: false, date, error: 'GITHUB_TOKEN not configured' });
  }

  try {
    const summary = await getGitHubDailySummary(date, timeZone);
    res.json(summary);
  } catch (err) {
    res.json({ enabled: Boolean(GITHUB_TOKEN), date, error: err?.message || 'GitHub sync failed' });
  }
});

module.exports = router;
module.exports.getGitHubDailySummary = getGitHubDailySummary;
