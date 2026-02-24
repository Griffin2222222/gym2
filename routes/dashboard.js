/**
 * routes/dashboard.js — Dashboard & History Routes
 * ─────────────────────────────────────────────────
 * Provides high-level "read everything at once" endpoints used by the
 * app's Dashboard and Progress views.  These endpoints aggregate data
 * from multiple domains (body, nutrition, workouts, sleep, GitHub) into
 * compact summary objects so the frontend can render a full dashboard
 * with a single fetch.
 *
 * Endpoints:
 *   GET  /api/v2/dashboard         → All key metrics in one response
 *   GET  /api/v2/history/:metric   → Up to 365 days of any single metric
 *   GET  /api/history/:metric      → Legacy: same as above (for backwards compat)
 *   GET  /api/daily-summary        → Full day roll-up (sleep + gym + nutrition + focus)
 *   POST /api/batch                → Log multiple data types in a single request
 */

'use strict';

const express     = require('express');
const router      = express.Router();
const dataService = require('../data-service');
const { getToday, getTimestamp, formatDateInTimeZone } = require('../utils/date');
const { GITHUB_TOKEN, APP_TIME_ZONE } = require('../config');

// GitHub daily summary helper — imported lazily to avoid circular deps
let _getGitHubDailySummary;
function getGitHubDailySummary(date, tz) {
  if (!_getGitHubDailySummary) {
    _getGitHubDailySummary = require('../routes/integrations').getGitHubDailySummary;
  }
  return _getGitHubDailySummary(date, tz);
}

// ─── Dashboard ───────────────────────────────────────────────────────────────

/**
 * GET /api/v2/dashboard
 * Returns a compact summary of all key health and fitness metrics.
 * Used by the dashboard view for its overview cards.
 */
router.get('/api/v2/dashboard', (req, res) => {
  try {
    const summary = dataService.getDashboardSummary();
    res.json(summary);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Metric History ───────────────────────────────────────────────────────────

/**
 * GET /api/v2/history/:metric?days=365
 * Returns time-series data for any tracked metric over the requested window.
 *
 * Supported metric names: weight, body_fat, calories, protein, heart_rate,
 * sleep_duration, sleep_score, and anything supported by data-service.
 */
router.get('/api/v2/history/:metric', (req, res) => {
  const { metric } = req.params;
  const days       = parseInt(req.query.days, 10) || 365;

  try {
    const data = dataService.getMetricHistory(metric, days);
    res.json({
      metric,
      data,
      count:       data.length,
      lastUpdated: data.length > 0 ? data[data.length - 1].date : null,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/history/:metric?days=30
 * Legacy alias for `/api/v2/history/:metric`.  Kept for backwards
 * compatibility with older frontend code.  Returns data in the legacy
 * `{ metric, data, lastUpdated }` shape.
 */
router.get('/api/history/:metric', (req, res) => {
  const metric = req.params.metric;
  const days   = parseInt(req.query.days, 10) || 30;

  try {
    // Map any legacy alias names to the canonical metric identifiers
    const mappedMetric = metric === 'pulse' ? 'heart_rate' : metric;
    let data = dataService.getMetricHistory(mappedMetric, days) || [];

    // Normalise to legacy shape { date, time?, value }
    data = data.map(p => ({
      date:  p.date,
      time:  p.timestamp?.includes('T') ? p.timestamp.split('T')[1].slice(0, 5) : (p.time || ''),
      value: p.value,
    }));

    const last = data[data.length - 1];
    res.json({
      metric,
      data,
      lastUpdated: last ? `${last.date}${last.time ? ' ' + last.time : ''}` : null,
    });
  } catch (err) {
    res.json({ metric, data: [], lastUpdated: null });
  }
});

// ─── Daily Summary ────────────────────────────────────────────────────────────

/**
 * GET /api/daily-summary?date=YYYY-MM-DD&includeGithub=true
 * Returns a complete picture of a single day:
 *   sleep  — bedtime, wake, duration, score
 *   focus  — deep-work minutes + top projects
 *   gym    — sets completed, exercises hit
 *   nutrition — calories and macros
 *   github — commits and CI status (optional, requires GITHUB_TOKEN)
 */
router.get('/api/daily-summary', async (req, res) => {
  const date           = String(req.query.date || '').trim() || getToday();
  const timeZone       = String(req.query.tz   || '').trim() || APP_TIME_ZONE;
  const includeGithub  = String(req.query.includeGithub || '').toLowerCase() === 'true';

  try {
    // ── Sleep ──────────────────────────────────────────────────────────────
    let sleep = null;
    try {
      const rows = (dataService.getSleepHistory(3650) || []).filter(r => String(r.Date || '').trim() === date);
      if (rows.length) {
        const duration   = rows.reduce((sum, r) => sum + (parseFloat(r.Duration_Hours) || 0), 0);
        const scored     = rows.map(r => parseInt(r.Sleep_Score, 10)).filter(n => Number.isFinite(n));
        const score      = scored.length ? Math.round(scored.reduce((a, b) => a + b, 0) / scored.length) : 0;
        const bedtime    = rows.map(r => (r.Bedtime || '').trim()).filter(Boolean).sort()[0] || '';
        const wake_time  = rows.map(r => (r.Wake_Time || '').trim()).filter(Boolean).sort().pop() || '';
        sleep = { date, bedtime, wake_time, duration: duration || 0, score, notes: rows[rows.length - 1]?.Notes || '' };
      }
    } catch { /* leave null */ }

    // ── Focus (deep work) ─────────────────────────────────────────────────
    let focusMinutes  = 0;
    let focusProjects = [];
    try {
      const sessions = (dataService.getDeepWorkHistory({ start: date, end: date }) || [])
        .filter(s => String(s.date || '').trim() === date);
      focusMinutes = sessions.reduce((sum, s) => sum + (parseFloat(s.duration) || 0), 0);
      const byProject = {};
      sessions.forEach(s => {
        const k = (s.project || 'Unlabeled').trim() || 'Unlabeled';
        byProject[k] = (byProject[k] || 0) + (parseFloat(s.duration) || 0);
      });
      focusProjects = Object.entries(byProject)
        .map(([project, minutes]) => ({ project, minutes }))
        .sort((a, b) => b.minutes - a.minutes)
        .slice(0, 5);
    } catch { /* leave defaults */ }

    // ── Gym ───────────────────────────────────────────────────────────────
    let gym = { didGym: false, sets: 0, exercises: 0 };
    try {
      const workouts  = dataService.getWorkoutsByDate(date) || [];
      const exercises = new Set(workouts.map(w => w?.Exercise).filter(Boolean));
      gym = { didGym: workouts.length > 0, sets: workouts.length, exercises: exercises.size };
    } catch { /* leave defaults */ }

    // ── Workout notes ─────────────────────────────────────────────────────
    let workoutSummaries = [];
    try {
      workoutSummaries = (dataService.readWorkoutSummaries({ start: date, end: date }) || [])
        .filter(s => s.date === date)
        .map(s => ({ day: s.day || '', notes: s.notes || '', difficulty: s.difficulty || '', duration_minutes: s.duration_minutes }))
        .slice(0, 4);
    } catch { /* ignore */ }

    // ── Nutrition ──────────────────────────────────────────────────────────
    let nutrition = { logged: false, calories: 0, protein: 0, carbs: 0, fat: 0 };
    try {
      const entries = dataService.getNutritionByDate(date) || [];
      const totals  = entries.reduce((acc, r) => {
        acc.calories += parseFloat(r.Calories_kcal) || 0;
        acc.protein  += parseFloat(r.Protein_g)     || 0;
        acc.carbs    += parseFloat(r.Carbs_g)        || 0;
        acc.fat      += parseFloat(r.Fat_g)          || 0;
        return acc;
      }, { calories: 0, protein: 0, carbs: 0, fat: 0 });
      nutrition = {
        logged:   entries.length > 0,
        calories: Math.round(totals.calories),
        protein:  Math.round(totals.protein),
        carbs:    Math.round(totals.carbs),
        fat:      Math.round(totals.fat),
      };
    } catch { /* leave defaults */ }

    // ── GitHub (optional) ─────────────────────────────────────────────────
    let github = { enabled: false, date };
    if (includeGithub && GITHUB_TOKEN) {
      try {
        github = await getGitHubDailySummary(date, timeZone);
      } catch (e) {
        github = { enabled: true, date, error: e?.message || 'GitHub sync failed' };
      }
    }

    res.json({
      date,
      sleep,
      focus: { minutes: focusMinutes, hours: focusMinutes / 60, projects: focusProjects },
      gym,
      workoutSummaries,
      nutrition,
      github,
    });
  } catch (err) {
    res.status(500).json({ date, error: err?.message || 'Failed to build daily summary' });
  }
});

// ─── Batch Write ──────────────────────────────────────────────────────────────

/**
 * POST /api/batch
 * Log multiple data points in a single HTTP request.
 * Reduces round-trips when multiple metrics are entered at once.
 *
 * Request body:
 *   {
 *     "operations": [
 *       { "type": "weight",    "value": 82.5 },
 *       { "type": "nutrition", "calories": 2500, "protein": 160, "carbs": 250, "fat": 80 },
 *       { "type": "sleep",     "bedtime": "22:30", "wake_time": "06:30" },
 *       { "type": "vitals",    "systolic": 120, "diastolic": 80, "heart_rate": 62 }
 *     ]
 *   }
 */
router.post('/api/batch', (req, res) => {
  const { operations } = req.body;

  if (!Array.isArray(operations)) {
    return res.status(400).json({ error: 'operations must be an array' });
  }

  const ts      = getTimestamp();
  const results = [];

  operations.forEach((op, index) => {
    try {
      switch (op.type) {

        case 'weight':
          dataService.logBodyComposition({ timestamp: ts.timestamp, weight: op.value, source: 'Batch API', notes: '' });
          results.push({ index, success: true, type: 'weight' });
          break;

        case 'nutrition':
          dataService.logNutrition({
            date:     op.date || ts.date,
            calories: op.calories || 0,
            protein:  op.protein  || 0,
            carbs:    op.carbs    || 0,
            fat:      op.fat      || 0,
            fiber:    op.fiber    || '',
            water:    op.water    || '',
            alcohol:  op.alcohol  || '0',
            notes:    op.notes    || '',
          });
          results.push({ index, success: true, type: 'nutrition' });
          break;

        case 'vitals':
          dataService.logVitals({
            timestamp:  ts.timestamp,
            systolic:   op.systolic   || '',
            diastolic:  op.diastolic  || '',
            pulse:      op.pulse      || '',
            heart_rate: op.heart_rate || op.hr || '',
            source:     'Batch API',
            notes:      op.notes || '',
          });
          results.push({ index, success: true, type: 'vitals' });
          break;

        case 'workout':
          dataService.appendWorkoutLogEntries([{
            date:          ts.date,
            time:          ts.time,
            day:           op.day           || '',
            exercise:      op.exercise,
            muscle_group:  op.muscle_group  || '',
            set:           op.set           || 1,
            target_weight: op.target_weight || '',
            actual_weight: op.weight        || 0,
            target_reps:   op.target_reps   || '',
            actual_reps:   op.reps          || 0,
            completed:     !!op.completed,
            is_custom:     false,
            notes:         '',
          }]);
          results.push({ index, success: true, type: 'workout' });
          break;

        case 'sleep': {
          if (!op.bedtime || !op.wake_time) {
            results.push({ index, success: false, type: 'sleep', error: 'bedtime and wake_time required' });
            break;
          }
          const [bh, bm]       = String(op.bedtime).split(':').map(Number);
          const [wh, wm]       = String(op.wake_time).split(':').map(Number);
          let bedMins           = bh * 60 + bm;
          let wakeMins          = wh * 60 + wm;
          if (bedMins > wakeMins) wakeMins += 1440;
          const durationHours   = Math.round(((wakeMins - bedMins) / 60) * 10) / 10;
          let score             = (durationHours >= 7 && durationHours <= 9) ? 50 : (durationHours >= 6 ? 35 : 20);
          score += (bh >= 21 && bh <= 23) ? 30 : (bh >= 20 || bh === 0) ? 20 : 10;
          score += 15;
          score  = Math.min(100, score);
          dataService.logSleep({ date: op.date || ts.date, bedtime: op.bedtime, wake_time: op.wake_time, duration_hours: durationHours, score, notes: op.notes || '' });
          results.push({ index, success: true, type: 'sleep', duration: durationHours, score });
          break;
        }

        default:
          results.push({ index, success: false, error: `Unknown operation type: ${op.type}` });
      }
    } catch (err) {
      results.push({ index, success: false, error: err.message });
    }
  });

  res.json({
    success: results.filter(r => r.success).length,
    failed:  results.filter(r => !r.success).length,
    results,
  });
});

module.exports = router;
