/**
 * routes/focus.js — Deep Work & Brain Training Routes
 * ─────────────────────────────────────────────────────
 * Tracks focused work sessions and puzzle/brain-training activity.
 * Data lives in `data/deep-work.csv` and `data/brain-training.csv`.
 *
 * Endpoints:
 *   POST /api/deep-work                  → Log a deep work session
 *   GET  /api/focus-progress             → Aggregated stats (weekly, monthly)
 *   POST /api/brain-training             → Log a brain training session
 *   GET  /api/brain-training/progress    → Rating trends + game history
 */

'use strict';

const express     = require('express');
const router      = express.Router();
const dataService = require('../data-service');
const { getTimestamp, getToday } = require('../utils/date');

// ─── Deep Work ────────────────────────────────────────────────────────────────

/**
 * POST /api/deep-work
 * Log a focused work session.
 *
 * Request body:
 *   project  — name / tag for the session (required)
 *   duration — minutes focused (required)
 *   quality  — 1-5 subjective quality rating (optional)
 *   notes    — free text (optional)
 *   date     — YYYY-MM-DD (optional, defaults to today)
 */
router.post('/api/deep-work', (req, res) => {
  const { project, duration, quality, notes, date } = req.body;
  const ts = getTimestamp();

  if (!project || !duration) {
    return res.status(400).json({ error: 'project and duration are required' });
  }

  try {
    dataService.logDeepWork({
      date:      date     || ts.date,
      time:      ts.time,
      project:   String(project).trim(),
      duration:  parseFloat(duration),
      quality:   quality != null ? parseInt(quality, 10) : '',
      notes:     notes   || '',
    });
    res.json({ success: true, message: 'Deep work session logged!' });
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to log deep work session' });
  }
});

// ─── Focus Progress ───────────────────────────────────────────────────────────

/**
 * GET /api/focus-progress?days=30
 * Returns aggregated focus / deep-work statistics.
 *
 * Response includes:
 *   totalMinutes   — total focus time over the period
 *   avgDailyMins   — average focus time per day with at least one session
 *   topProject     — most-focused project
 *   byProject      — hours per project, sorted descending
 *   daily          — per-day totals for the chart
 *   streak         — current consecutive-day streak
 */
router.get('/api/focus-progress', (req, res) => {
  const days   = Math.min(365, parseInt(req.query.days, 10) || 30);
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  try {
    const sessions = (dataService.getDeepWorkHistory({ start: cutoffStr, end: getToday() }) || [])
      .filter(s => {
        const d = String(s.date || '').trim();
        return d >= cutoffStr;
      });

    // Aggregate by project
    const projectTotals = {};
    const dailyTotals   = {};
    let   totalMinutes  = 0;

    sessions.forEach(s => {
      const project = (s.project || 'Unlabeled').trim() || 'Unlabeled';
      const mins    = parseFloat(s.duration) || 0;
      const date    = String(s.date || '').trim();

      totalMinutes += mins;
      projectTotals[project] = (projectTotals[project] || 0) + mins;
      dailyTotals[date]      = (dailyTotals[date]      || 0) + mins;
    });

    const activeDays = Object.keys(dailyTotals).length;
    const byProject  = Object.entries(projectTotals)
      .map(([name, minutes]) => ({ name, minutes, hours: Math.round(minutes / 6) / 10 }))
      .sort((a, b) => b.minutes - a.minutes);

    // Calculate streak
    let streak      = 0;
    let currentDate = new Date();
    currentDate.setHours(0, 0, 0, 0);
    while (true) {
      const d = currentDate.toISOString().split('T')[0];
      if (dailyTotals[d]) {
        streak++;
        currentDate.setDate(currentDate.getDate() - 1);
      } else {
        break;
      }
    }

    res.json({
      totalMinutes,
      totalHours:    Math.round(totalMinutes / 6) / 10,
      avgDailyMins:  activeDays ? Math.round(totalMinutes / activeDays) : 0,
      activeDays,
      topProject:    byProject[0]?.name || null,
      byProject,
      daily:         dailyTotals,
      streak,
    });
  } catch (err) {
    res.json({ totalMinutes: 0, totalHours: 0, avgDailyMins: 0, activeDays: 0, byProject: [], daily: {}, streak: 0 });
  }
});

// ─── Brain Training ───────────────────────────────────────────────────────────

/**
 * POST /api/brain-training
 * Log a brain training / puzzle session result.
 *
 * Request body:
 *   game_type  — e.g. "Chess", "Sudoku", "Lumosity" (required)
 *   rating     — numeric rating or score (optional)
 *   duration   — minutes spent (optional)
 *   result     — "win" | "loss" | "draw" | "completed" (optional)
 *   notes      — free text (optional)
 */
router.post('/api/brain-training', (req, res) => {
  const { game_type, rating, duration, result, notes } = req.body;
  const ts = getTimestamp();

  if (!game_type) {
    return res.status(400).json({ error: 'game_type is required' });
  }

  try {
    dataService.logBrainTraining({
      date:      ts.date,
      time:      ts.time,
      game_type: String(game_type).trim(),
      rating:    rating != null ? parseFloat(rating) : '',
      duration:  duration != null ? parseFloat(duration) : '',
      result:    result  || '',
      notes:     notes   || '',
    });
    res.json({ success: true, message: 'Brain training session logged!' });
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to log brain training' });
  }
});

/**
 * GET /api/brain-training/progress?days=30&game_type=Chess
 * Returns rating trends and aggregate stats for brain training.
 *
 * Optional query params:
 *   days      — lookback window (default 30)
 *   game_type — filter to a specific game type
 */
router.get('/api/brain-training/progress', (req, res) => {
  const days     = Math.min(365, parseInt(req.query.days, 10) || 30);
  const gameType = req.query.game_type || null;

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  try {
    let sessions = (dataService.getBrainTrainingHistory({ start: cutoffStr, end: getToday() }) || [])
      .filter(s => String(s.date || '').trim() >= cutoffStr);

    if (gameType) {
      sessions = sessions.filter(s => String(s.game_type || '').trim().toLowerCase() === gameType.toLowerCase());
    }

    // Build rating timeline
    const ratingTimeline = sessions
      .filter(s => s.rating && !Number.isNaN(parseFloat(s.rating)))
      .map(s => ({ date: String(s.date || '').trim(), rating: parseFloat(s.rating), game_type: (s.game_type || '').trim() }))
      .sort((a, b) => a.date.localeCompare(b.date));

    // Individual game type breakdown
    const byGameType = {};
    sessions.forEach(s => {
      const g = (s.game_type || 'Unknown').trim() || 'Unknown';
      if (!byGameType[g]) byGameType[g] = { sessions: 0, wins: 0, losses: 0, draws: 0, totalRating: 0, ratingCount: 0 };
      byGameType[g].sessions++;
      if (s.result === 'win')  byGameType[g].wins++;
      if (s.result === 'loss') byGameType[g].losses++;
      if (s.result === 'draw') byGameType[g].draws++;
      if (s.rating) { byGameType[g].totalRating += parseFloat(s.rating) || 0; byGameType[g].ratingCount++; }
    });

    // Flatten and compute averages
    const byGameTypeSummary = Object.entries(byGameType).map(([name, d]) => ({
      name,
      sessions:   d.sessions,
      wins:       d.wins,
      losses:     d.losses,
      draws:      d.draws,
      avgRating:  d.ratingCount > 0 ? Math.round(d.totalRating / d.ratingCount) : null,
    }));

    res.json({
      totalSessions: sessions.length,
      ratingTimeline,
      byGameType: byGameTypeSummary,
    });
  } catch (err) {
    res.json({ totalSessions: 0, ratingTimeline: [], byGameType: [] });
  }
});

module.exports = router;
