/**
 * routes/body.js — Body Metrics & Vitals Routes
 * ───────────────────────────────────────────────
 * Tracks body composition (weight, body-fat, muscle mass) and health
 * vitals (blood pressure, resting heart rate).  Raw data lives in:
 *   data/body-composition.csv
 *   data/body-metrics.csv
 *   data/vitals.csv
 *
 * Endpoints:
 *   GET  /api/v2/body-composition         → Latest reading + 90-day history
 *   POST /api/body-metrics                → Log a body composition snapshot
 *   GET  /api/body-metrics/history        → Paginated history for charts
 *   GET  /api/vitals/history              → Blood pressure + HR time series
 *   GET  /api/v2/health-markers           → Aggregated vitals summary
 */

'use strict';

const express     = require('express');
const router      = express.Router();
const dataService = require('../data-service');
const { getTimestamp } = require('../utils/date');

// ─── Body Composition ─────────────────────────────────────────────────────────

/**
 * GET /api/v2/body-composition
 * Returns the single most-recent body composition entry plus up to 90
 * days of history (for the progress chart).
 */
router.get('/api/v2/body-composition', (req, res) => {
  try {
    const latest  = dataService.getLatestBodyComposition();
    const history = dataService.getBodyCompositionHistory(90);
    res.json({ latest, history });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Log Body Metrics ─────────────────────────────────────────────────────────

/**
 * POST /api/body-metrics
 * Log a body composition snapshot.
 *
 * Request body:
 *   weight      — kg (required)
 *   body_fat    — % (optional)
 *   muscle_mass — kg (optional)
 *   source      — "Scale" | "Caliper" | "DEXA" | … (optional)
 *   notes       — free text (optional)
 */
router.post('/api/body-metrics', (req, res) => {
  const { weight, body_fat, muscle_mass, source, notes } = req.body;
  const ts = getTimestamp();

  if (!weight) {
    return res.status(400).json({ error: 'weight is required' });
  }

  try {
    dataService.logBodyComposition({
      timestamp:   ts.timestamp,
      weight:      parseFloat(weight),
      body_fat:    body_fat    != null ? parseFloat(body_fat)    : '',
      muscle_mass: muscle_mass != null ? parseFloat(muscle_mass) : '',
      source:      source || 'Manual',
      notes:       notes  || '',
    });
    res.json({ success: true, message: 'Body metrics logged!' });
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to log body metrics' });
  }
});

/**
 * GET /api/body-metrics/history?days=90
 * Returns timestamped weight / body-fat readings for the chart.
 */
router.get('/api/body-metrics/history', (req, res) => {
  const days = Math.min(3650, parseInt(req.query.days, 10) || 90);
  try {
    const history = dataService.getBodyCompositionHistory(days);
    res.json({ history, count: history.length });
  } catch (err) {
    res.json({ history: [], count: 0 });
  }
});

// ─── Vitals ───────────────────────────────────────────────────────────────────

/**
 * GET /api/vitals/history?days=90
 * Returns a time series of blood pressure and resting heart rate readings.
 *
 * Each data point:
 *   { date, time, systolic, diastolic, heart_rate, notes }
 */
router.get('/api/vitals/history', (req, res) => {
  const days = Math.min(3650, parseInt(req.query.days, 10) || 90);
  try {
    const history = dataService.getVitalsHistory(days);

    const cleaned = (history || []).map(r => ({
      date:       String(r.Date      || r.date      || '').trim(),
      time:       String(r.Time      || r.time      || '').trim(),
      systolic:   parseFloat(r.Systolic   || r.systolic)   || null,
      diastolic:  parseFloat(r.Diastolic  || r.diastolic)  || null,
      heart_rate: parseFloat(r.Heart_Rate || r.heart_rate || r.Pulse || r.pulse) || null,
      notes:      String(r.Notes || r.notes || '').trim(),
    })).filter(r => r.date);

    res.json({ history: cleaned, count: cleaned.length });
  } catch (err) {
    res.json({ history: [], count: 0 });
  }
});

// ─── Health Markers Summary ───────────────────────────────────────────────────

/**
 * GET /api/v2/health-markers
 * Returns the latest values for each tracked health marker plus
 * their normal-range status.
 *
 * Aggregated from:
 *   - Latest body composition (weight, BMI estimate, body-fat)
 *   - Latest vitals (BP, HR)
 */
router.get('/api/v2/health-markers', (req, res) => {
  try {
    const body     = dataService.getLatestBodyComposition() || {};
    const vitals   = (dataService.getVitalsHistory(365) || []).slice(-1)[0] || {};

    // Classify BP reading
    const sys = parseFloat(vitals.Systolic   || vitals.systolic)  || null;
    const dia = parseFloat(vitals.Diastolic  || vitals.diastolic) || null;
    const hr  = parseFloat(vitals.Heart_Rate || vitals.heart_rate || vitals.Pulse || vitals.pulse) || null;

    const bpStatus = (!sys || !dia) ? 'unknown'
      : (sys < 120 && dia < 80)    ? 'optimal'
      : (sys < 130 && dia < 80)    ? 'elevated'
      : (sys < 140 || dia < 90)    ? 'high-1'
      :                               'high-2';

    res.json({
      weight:    parseFloat(body.Weight_kg || body.weight || body.Weight) || null,
      bodyFat:   parseFloat(body.Body_Fat_Pct || body.body_fat) || null,
      bp:        (sys && dia) ? { systolic: sys, diastolic: dia, status: bpStatus } : null,
      heartRate: hr,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
