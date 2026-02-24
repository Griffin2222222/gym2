/**
 * routes/bloodwork.js — Blood Work Routes
 * ─────────────────────────────────────────
 * Endpoints for viewing and trending lab test results.
 * Data lives in `data/bloodwork.csv`.
 *
 * Endpoints:
 *   GET /api/v2/bloodwork               → Latest results + full history
 *   GET /api/v2/bloodwork/:category     → Results filtered by category
 *   GET /api/bloodwork/trends           → Time-series data for graphing
 *
 * Data categories (common):
 *   CBC, Lipids, Hormones, Liver, Kidney
 */

'use strict';

const express     = require('express');
const router      = express.Router();
const dataService = require('../data-service');

// ─── Latest & Full History ────────────────────────────────────────────────────

/**
 * GET /api/v2/bloodwork
 * Returns the most recent result for each test code plus the full history.
 */
router.get('/api/v2/bloodwork', (req, res) => {
  try {
    const latest = dataService.getLatestBloodwork();
    const all    = dataService.getBloodwork();
    res.json({ latest, all });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/v2/bloodwork/:category
 * Returns all bloodwork results filtered to a specific category.
 *
 * @param {string} category — e.g. 'Lipids', 'CBC', 'Hormones'
 */
router.get('/api/v2/bloodwork/:category', (req, res) => {
  try {
    const data = dataService.getBloodworkByCategory(req.params.category);
    res.json({ data });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Trends (Time-Series for Charts) ─────────────────────────────────────────

/**
 * GET /api/bloodwork/trends
 * Returns test history grouped by test code, suitable for rendering
 * trend line charts.
 *
 * Response body:
 *   tests      — keyed by Test_Code: { name, category, unit, refLow, refHigh, history[] }
 *   categories — sorted list of unique category names
 *   testCount  — number of distinct tests found
 */
router.get('/api/bloodwork/trends', (req, res) => {
  try {
    const rows = dataService.getBloodwork() || [];
    if (!rows.length) return res.json({ tests: {}, categories: [], testCount: 0 });

    const tests      = {};
    const categories = new Set();

    rows.forEach(r => {
      const timestamp = String(r.Timestamp   || '').trim();
      const testCode  = String(r.Test_Code   || '').trim();
      const testName  = String(r.Test_Name   || '').trim();
      const category  = String(r.Category    || '').trim();
      const result    = parseFloat(r.Result);
      const unit      = String(r.Unit        || '').trim();

      if (!testCode || Number.isNaN(result)) return;

      // Support both column naming conventions for reference ranges
      const refLowRaw  = r.Reference_Low  ?? r.Ref_Low;
      const refHighRaw = r.Reference_High ?? r.Ref_High;
      const refLow     = (refLowRaw  != null && refLowRaw  !== '') ? (parseFloat(refLowRaw)  || null) : null;
      const refHigh    = (refHighRaw != null && refHighRaw !== '') ? (parseFloat(refHighRaw) || null) : null;

      categories.add(category);

      if (!tests[testCode]) {
        tests[testCode] = { name: testName, category, unit, refLow, refHigh, history: [] };
      }

      tests[testCode].history.push({
        date:  timestamp.includes('T') ? timestamp.split('T')[0] : timestamp,
        value: result,
      });
    });

    // Sort each test's history chronologically for correct chart rendering
    Object.values(tests).forEach(test => {
      test.history.sort((a, b) => a.date.localeCompare(b.date));
    });

    res.json({
      tests,
      categories: Array.from(categories).sort(),
      testCount:  Object.keys(tests).length,
    });
  } catch (err) {
    console.error('Bloodwork trends error:', err);
    res.json({ tests: {}, categories: [], testCount: 0 });
  }
});

module.exports = router;
