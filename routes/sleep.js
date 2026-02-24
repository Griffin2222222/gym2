/**
 * routes/sleep.js — Sleep Tracking Routes
 * ─────────────────────────────────────────
 * Full sleep-tracking functionality: logging, score computation, trend
 * history, and intelligent insights.  Data lives in `data/sleep.csv`.
 *
 * Endpoints:
 *   POST /api/sleep                          → Log a sleep record
 *   GET  /api/sleep?days=30                  → History + averages + streak
 *   GET  /api/sleep/insight?date=YYYY-MM-DD  → Full score breakdown for one night
 *   GET  /api/sleep/history?days=30          → Simplified time series for charts
 *   POST /api/maintenance/repair-sleep-scores → Back-fill missing scores/durations
 *
 * Score Algorithm (0–100):
 *   Duration    50 pts — how close to the recommended nightly hours
 *   Bedtime     20 pts — optimal window is 21:00–23:00
 *   Consistency 20 pts — standard deviation of bedtime over last 7 nights
 *   Recovery    10 pts — bonus when a hard training day preceded the night
 */

'use strict';

const express     = require('express');
const router      = express.Router();
const dataService = require('../data-service');
const { getToday, formatDateInTimeZone, shiftISODate } = require('../utils/date');
const { APP_TIME_ZONE } = require('../config');

// ─── Internal Helpers ─────────────────────────────────────────────────────────

/**
 * Parse "HH:MM" into total minutes from midnight.
 * Returns NaN for any invalid input.
 * @param {string} timeStr
 * @returns {number}
 */
function parseTimeToMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string' || !timeStr.includes(':')) return NaN;
  const [h, m] = timeStr.split(':').map(v => parseInt(v, 10));
  if (!Number.isFinite(h) || !Number.isFinite(m)) return NaN;
  if (h < 0 || h > 23 || m < 0 || m > 59) return NaN;
  return h * 60 + m;
}

/**
 * Compute the recommended nightly sleep hours for a given date.
 * Returns 7.5h as a baseline, extends by 0.5h if the user trained the
 * previous day, and by a further 0.25h if they were in a caloric deficit.
 *
 * @param {string} dateISO — YYYY-MM-DD of the wake date
 * @returns {{ recommendedHours: number, trained: boolean, calorieRatio: number|null }}
 */
function computeSleepRecommendation(dateISO) {
  const prevDate = shiftISODate(dateISO, -1);
  let recommended  = 7.5;
  let trained      = false;
  let calorieRatio = null;

  try {
    const summaries = dataService.readWorkoutSummaries?.() || [];
    trained = summaries.some(s => String(s.date || '').trim() === prevDate);
    if (trained) recommended += 0.5;
  } catch { /* non-fatal */ }

  try {
    const nutrition = dataService.getNutritionByDate?.(prevDate) || null;
    const weekly    = dataService.getWeeklyNutritionAvg?.() || null;
    if (nutrition && weekly && weekly.calories > 0) {
      const dayCals = parseFloat(nutrition.Calories_kcal || nutrition.calories || 0) || 0;
      calorieRatio  = dayCals / weekly.calories;
      if (calorieRatio < 0.8) recommended += 0.25; // extra recovery when under-fueled
    }
  } catch { /* non-fatal */ }

  return {
    recommendedHours: Math.round(recommended * 10) / 10,
    trained,
    calorieRatio,
  };
}

/**
 * Compute a composite 0–100 sleep score from the given inputs.
 *
 * @param {{ dateISO: string, bedtime: string, wakeTime: string, durationHours: number }}
 * @returns {{ score: number, recommendedHours: number, breakdown: object }}
 */
function computeSleepScore({ dateISO, bedtime, wakeTime, durationHours }) {
  const duration     = Number.isFinite(durationHours) ? durationHours : 0;
  const recommendation = computeSleepRecommendation(dateISO);
  const recommended  = recommendation.recommendedHours;

  // ── Duration score (50 pts max) ──────────────────────────────────────────
  let durationScore;
  const diff = Math.abs(duration - recommended);
  if      (diff <= 0.5) durationScore = 50;
  else if (diff <= 1.0) durationScore = 40;
  else if (diff <= 1.5) durationScore = 30;
  else if (diff <= 2.5) durationScore = 20;
  else                  durationScore = 10;

  // ── Bedtime score (20 pts max) — optimal 21:00–23:00 ────────────────────
  let bedtimeScore = 10;
  const bedMinutes = parseTimeToMinutes(bedtime);
  if (Number.isFinite(bedMinutes)) {
    const bedHour = Math.floor(bedMinutes / 60);
    if      (bedHour >= 21 && bedHour <= 23) bedtimeScore = 20;
    else if (bedHour >= 20 || bedHour === 0) bedtimeScore = 15;
    else if (bedHour >= 1  && bedHour <= 2)  bedtimeScore = 10;
    else                                     bedtimeScore = 5;
  }

  // ── Consistency score (20 pts max) ──────────────────────────────────────
  let consistencyScore = 10;
  try {
    const recent   = dataService.getSleepHistory?.(7) || [];
    const bedTimes = recent
      .map(r => parseTimeToMinutes(r.Bedtime))
      .filter(n => Number.isFinite(n));
    if (bedTimes.length >= 3) {
      const avg    = bedTimes.reduce((s, v) => s + v, 0) / bedTimes.length;
      const stdDev = Math.sqrt(bedTimes.reduce((s, v) => s + Math.pow(v - avg, 2), 0) / bedTimes.length);
      if      (stdDev <= 30) consistencyScore = 20;
      else if (stdDev <= 60) consistencyScore = 15;
      else if (stdDev <= 90) consistencyScore = 10;
      else                   consistencyScore = 5;
    }
  } catch { /* non-fatal */ }

  // ── Recovery bonus (10 pts max) ──────────────────────────────────────────
  let recoveryScore = 5;
  try {
    const prevDate  = shiftISODate(dateISO, -1);
    const summaries = dataService.readWorkoutSummaries?.() || [];
    if (summaries.some(s => String(s.date || '').trim() === prevDate)) {
      recoveryScore = Math.min(10, recoveryScore + 3);
    }
  } catch { /* non-fatal */ }

  const score = Math.min(100, Math.max(0, Math.round(durationScore + bedtimeScore + consistencyScore + recoveryScore)));

  return {
    score,
    recommendedHours: recommended,
    breakdown: {
      durationScore,
      bedtimeScore,
      consistencyScore,
      recoveryScore,
      durationHours:     duration,
      recommendedHours:  recommended,
      trainedPriorDay:   recommendation.trained,
      calorieRatio:      recommendation.calorieRatio,
    },
  };
}

// ─── Log Sleep ────────────────────────────────────────────────────────────────

/**
 * POST /api/sleep
 * Log a sleep record.  Duration and score are computed server-side.
 *
 * Request body:
 *   bedtime    — HH:MM (required)
 *   wake_time  — HH:MM (required)
 *   date       — YYYY-MM-DD (optional, defaults to today)
 *   notes      — free text (optional)
 */
router.post('/api/sleep', (req, res) => {
  const { date, bedtime, wake_time, notes } = req.body;
  const sleepDate = date || getToday();

  if (!bedtime || !wake_time || !String(bedtime).includes(':') || !String(wake_time).includes(':')) {
    return res.status(400).json({ error: 'bedtime and wake_time must be in HH:MM format' });
  }

  // Calculate duration in hours
  const bedParts  = String(bedtime).split(':').map(Number);
  const wakeParts = String(wake_time).split(':').map(Number);
  let bedMinutes  = bedParts[0]  * 60 + bedParts[1];
  let wakeMinutes = wakeParts[0] * 60 + wakeParts[1];
  if (bedMinutes > wakeMinutes) wakeMinutes += 24 * 60; // crosses midnight
  const durationHours = Math.round(((wakeMinutes - bedMinutes) / 60) * 10) / 10;

  const { score, recommendedHours } = computeSleepScore({
    dateISO:     sleepDate,
    bedtime,
    wakeTime:    wake_time,
    durationHours,
  });

  try {
    dataService.logSleep({
      date:           sleepDate,
      bedtime,
      wake_time,
      duration_hours: durationHours,
      score,
      notes:          notes || '',
    });
    res.json({ success: true, message: 'Sleep logged!', duration: durationHours, score, recommendedHours });
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to log sleep' });
  }
});

// ─── Sleep History ────────────────────────────────────────────────────────────

/**
 * GET /api/sleep?days=30
 * Returns sleep entries with computed scores, rolling averages, and a
 * consecutive-night logging streak.
 */
router.get('/api/sleep', (req, res) => {
  const days = parseInt(req.query.days, 10) || 30;

  try {
    const history = dataService.getSleepHistory(days) || [];

    const entries = history
      .map((r, idx) => ({
        date:      r.Date,
        bedtime:   r.Bedtime    || '',
        wake_time: r.Wake_Time  || '',
        duration:  parseFloat(r.Duration_Hours) || 0,
        score:     parseInt(r.Sleep_Score, 10)  || 0,
        notes:     r.Notes || '',
        _rowIndex: idx,
      }))
      .filter(e => e.date);

    // Back-fill missing scores in-memory (does not write to CSV)
    entries.forEach(e => {
      if (!e.score || e.score <= 0) {
        const computed = computeSleepScore({ dateISO: e.date, bedtime: e.bedtime, wakeTime: e.wake_time, durationHours: e.duration });
        e.score              = computed.score;
        e.recommendedHours   = computed.recommendedHours;
      } else {
        e.recommendedHours   = computeSleepRecommendation(e.date).recommendedHours;
      }
    });

    // Newest first
    entries.sort((a, b) => {
      const d = b.date.localeCompare(a.date);
      return d !== 0 ? d : (b._rowIndex || 0) - (a._rowIndex || 0);
    });

    const avgDuration = entries.length > 0
      ? Math.round((entries.reduce((s, e) => s + e.duration, 0) / entries.length) * 10) / 10
      : 0;
    const avgScore = entries.length > 0
      ? Math.round(entries.reduce((s, e) => s + e.score, 0) / entries.length)
      : 0;

    // Calculate consecutive streak
    let streak = 0;
    const base = new Date();
    for (let i = 0; i < entries.length; i++) {
      const expected = new Date(base);
      expected.setDate(expected.getDate() - i);
      const expectedStr = formatDateInTimeZone(expected, APP_TIME_ZONE);
      if (String(entries[i].date || '').trim() === expectedStr) streak++;
      else break;
    }

    res.json({
      entries,
      averages:         { duration: avgDuration, score: avgScore },
      recommendedHours: entries.length ? entries[0].recommendedHours : computeSleepRecommendation(getToday()).recommendedHours,
      streak,
      total:            entries.length,
    });
  } catch (err) {
    res.json({ entries: [], averages: { duration: 0, score: 0 }, streak: 0, total: 0 });
  }
});

// ─── Sleep Insight ────────────────────────────────────────────────────────────

/**
 * GET /api/sleep/insight?date=YYYY-MM-DD
 * Returns the full score breakdown and guidance for a specific night.
 */
router.get('/api/sleep/insight', (req, res) => {
  const date = String(req.query.date || '').trim();
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ success: false, error: 'date must be YYYY-MM-DD' });
  }

  try {
    const { rows } = dataService.readCSV('sleep.csv');
    const matches  = rows.filter(r => String(r.Date || '').trim() === date);
    if (!matches.length) return res.status(404).json({ error: 'No sleep entry found for that date' });

    const row      = matches[matches.length - 1];
    const bedtime  = String(row.Bedtime   || '').trim();
    const wakeTime = String(row.Wake_Time || '').trim();
    let   duration = parseFloat(row.Duration_Hours);

    // Back-fill duration from times if missing
    if (!Number.isFinite(duration) || duration <= 0) {
      const bedM  = parseTimeToMinutes(bedtime);
      const wakeM = parseTimeToMinutes(wakeTime);
      if (Number.isFinite(bedM) && Number.isFinite(wakeM)) {
        let endM = wakeM;
        if (bedM > wakeM) endM += 24 * 60;
        duration = Math.round(((endM - bedM) / 60) * 10) / 10;
      } else {
        duration = 0;
      }
    }

    const computed = computeSleepScore({ dateISO: date, bedtime, wakeTime, durationHours: duration });

    res.json({
      success:          true,
      date,
      bedtime,
      wakeTime,
      durationHours:    duration,
      score:            computed.score,
      recommendedHours: computed.recommendedHours,
      breakdown:        computed.breakdown,
      guidance: {
        duration:    'Most adults perform best with 7–9 hours; align with your training load.',
        consistency: 'Stable bed/wake times support circadian rhythm and daytime performance.',
        bedtime:     'Earlier bedtimes (21:00–23:00) are associated with better sleep quality.',
        recovery:    'Hard training and low fuel increase recovery needs — prioritise sleep duration.',
      },
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e?.message || 'Failed to compute insight' });
  }
});

// ─── Sleep History (Chart Data) ───────────────────────────────────────────────

/**
 * GET /api/sleep/history?days=30
 * Returns a simplified chronological time series for rendering charts.
 * Each data point: { date, duration, score, bedtime, wake_time }
 */
router.get('/api/sleep/history', (req, res) => {
  const days = parseInt(req.query.days, 10) || 30;

  try {
    const history = dataService.getSleepHistory(days) || [];
    const data    = history
      .map(r => ({
        date:      r.Date,
        duration:  parseFloat(r.Duration_Hours) || 0,
        score:     parseInt(r.Sleep_Score, 10)  || 0,
        bedtime:   r.Bedtime   || '',
        wake_time: r.Wake_Time || '',
      }))
      .filter(e => e.date)
      .sort((a, b) => a.date.localeCompare(b.date));

    // Back-fill missing scores in-memory
    data.forEach(e => {
      if (!e.score || e.score <= 0) {
        e.score = computeSleepScore({ dateISO: e.date, bedtime: e.bedtime, wakeTime: e.wake_time, durationHours: e.duration }).score;
      }
    });

    res.json({ data: data.slice(-days) });
  } catch (err) {
    res.json({ data: [] });
  }
});

// ─── Maintenance: Repair Sleep Scores ────────────────────────────────────────

/**
 * POST /api/maintenance/repair-sleep-scores
 * Back-fills missing or zero sleep scores and missing Duration_Hours values
 * by recalculating them from bedtime/wake_time.  Writes changes to the CSV.
 */
router.post('/api/maintenance/repair-sleep-scores', (req, res) => {
  try {
    const { headers, rows } = dataService.readCSV('sleep.csv');
    if (!headers.length) return res.json({ success: true, updated: 0 });

    let updated = 0;

    const fixed = rows.map(r => {
      const dateISO = String(r.Date    || '').trim();
      const bedtime = String(r.Bedtime || '').trim();
      const wake    = String(r.Wake_Time || '').trim();

      // Fill missing duration
      let duration = parseFloat(r.Duration_Hours);
      if (!Number.isFinite(duration) || duration <= 0) {
        const bedM  = parseTimeToMinutes(bedtime);
        const wakeM = parseTimeToMinutes(wake);
        if (Number.isFinite(bedM) && Number.isFinite(wakeM)) {
          let endM = wakeM;
          if (bedM > wakeM) endM += 24 * 60;
          duration            = Math.round(((endM - bedM) / 60) * 10) / 10;
          r.Duration_Hours    = duration;
          updated++;
        }
      }

      // Fill missing or zero score
      const existingScore = parseInt(r.Sleep_Score, 10) || 0;
      if (!existingScore || existingScore <= 0) {
        const computed  = computeSleepScore({
          dateISO:      dateISO || getToday(),
          bedtime,
          wakeTime:     wake,
          durationHours: Number.isFinite(duration) ? duration : 0,
        });
        r.Sleep_Score = computed.score;
        updated++;
      }

      return r;
    });

    dataService.writeCSV('sleep.csv', headers, fixed);
    res.json({ success: true, updated });
  } catch (e) {
    res.status(500).json({ success: false, error: e?.message || 'Failed to repair sleep scores' });
  }
});

module.exports = router;
