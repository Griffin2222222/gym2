/**
 * routes/nutrition.js — Nutrition Tracking Routes
 * ─────────────────────────────────────────────────
 * All endpoints related to food logging, macro tracking, and nutrition
 * statistics.  Data is stored in `data/nutrition.csv`.
 *
 * Endpoints:
 *   POST /api/nutrition                 → Log a meal / daily macros
 *   GET  /api/nutrition-stats           → Last 7 days + weekly averages
 *   GET  /api/nutrition-breakdown       → Macro breakdown for pie chart
 */

'use strict';

const express     = require('express');
const router      = express.Router();
const dataService = require('../data-service');
const { getTimestamp } = require('../utils/date');

// ─── Log Nutrition ────────────────────────────────────────────────────────────

/**
 * POST /api/nutrition
 * Log a meal or daily macro total.
 *
 * Request body fields (all optional except at least one macro):
 *   date      — YYYY-MM-DD (defaults to today)
 *   calories  — kcal
 *   protein   — grams
 *   carbs     — grams
 *   fat       — grams
 *   fiber     — grams (optional)
 *   water     — ml (optional)
 *   alcohol   — grams (optional)
 *   notes     — free text (e.g. "chicken + rice")
 *   food      — short food label
 */
router.post('/api/nutrition', (req, res) => {
  const { date, calories, protein, carbs, fat, fiber, water, alcohol, notes, food } = req.body;
  const ts = getTimestamp();

  try {
    dataService.logNutrition({
      date:     date || ts.date,
      calories: calories ?? 0,
      protein:  protein  ?? 0,
      carbs:    carbs    ?? 0,
      fat:      fat      ?? 0,
      fiber:    fiber    || '',
      water:    water    || '',
      alcohol:  alcohol  || '0',
      notes:    notes    || '',
      food:     food     || '',
    });
    res.json({ success: true, message: 'Nutrition logged!' });
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to log nutrition' });
  }
});

// ─── Nutrition Stats ──────────────────────────────────────────────────────────

/**
 * GET /api/nutrition-stats
 * Returns the last 7 dated entries and a rolling weekly average.
 * Used by the Nutrition and Dashboard views.
 */
router.get('/api/nutrition-stats', (req, res) => {
  try {
    const weeklyAvg = dataService.getWeeklyNutritionAvg();

    // Return the 7 most-recent entries, newest first
    const entries = dataService.getNutrition(60)
      .slice(-7)
      .reverse()
      .map(r => ({
        date:     r.Date || '',
        calories: parseFloat(r.Calories_kcal) || 0,
        protein:  parseFloat(r.Protein_g)     || 0,
        carbs:    parseFloat(r.Carbs_g)        || 0,
        fat:      parseFloat(r.Fat_g)          || 0,
      }))
      .filter(e => e.date);

    res.json({
      entries,
      weeklyAvg: {
        calories:   weeklyAvg.calories,
        protein:    weeklyAvg.protein,
        carbs:      weeklyAvg.carbs,
        fat:        weeklyAvg.fat,
      },
      daysLogged: weeklyAvg.daysLogged,
    });
  } catch (err) {
    res.json({ entries: [], weeklyAvg: { calories: 0, protein: 0, carbs: 0, fat: 0 }, daysLogged: 0 });
  }
});

// ─── Nutrition Breakdown ──────────────────────────────────────────────────────

/**
 * GET /api/nutrition-breakdown?days=7
 * Returns average daily macro breakdown over the requested number of days.
 * Used by the macro pie chart.
 *
 * Response body:
 *   breakdown — { protein, carbs, fat, proteinCals, carbsCals, fatCals, totalCals }
 *   dailyData — keyed by date: { protein, carbs, fat }
 */
router.get('/api/nutrition-breakdown', (req, res) => {
  const nDays  = Math.max(1, parseInt(req.query.days, 10) || 7);
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - nDays);

  try {
    const all       = dataService.getNutrition(20_000) || [];
    const dailyData = {};

    all.forEach(r => {
      const date = String(r.Date || '').trim();
      if (!date || Number.isNaN(new Date(date).getTime())) return;
      if (new Date(date) < cutoff) return;

      if (!dailyData[date]) dailyData[date] = { protein: 0, carbs: 0, fat: 0 };
      dailyData[date].protein += parseFloat(r.Protein_g) || 0;
      dailyData[date].carbs   += parseFloat(r.Carbs_g)   || 0;
      dailyData[date].fat     += parseFloat(r.Fat_g)     || 0;
    });

    const dates    = Object.keys(dailyData);
    const dayCount = dates.length;

    // Average across days that actually have data
    const avg = {
      protein: dayCount > 0 ? Math.round(dates.reduce((s, d) => s + dailyData[d].protein, 0) / dayCount) : 0,
      carbs:   dayCount > 0 ? Math.round(dates.reduce((s, d) => s + dailyData[d].carbs,   0) / dayCount) : 0,
      fat:     dayCount > 0 ? Math.round(dates.reduce((s, d) => s + dailyData[d].fat,     0) / dayCount) : 0,
    };

    // Convert to calories (protein/carbs: 4 kcal/g, fat: 9 kcal/g)
    avg.proteinCals = avg.protein * 4;
    avg.carbsCals   = avg.carbs   * 4;
    avg.fatCals     = avg.fat     * 9;
    avg.totalCals   = avg.proteinCals + avg.carbsCals + avg.fatCals;

    res.json({ breakdown: avg, dailyData });
  } catch (err) {
    res.json({ breakdown: { protein: 0, carbs: 0, fat: 0 }, dailyData: {} });
  }
});

module.exports = router;
