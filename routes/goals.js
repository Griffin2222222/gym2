/**
 * routes/goals.js — Goals Routes
 * ────────────────────────────────
 * CRUD for user-defined fitness goals (weight target, weekly gym frequency,
 * daily calorie target, etc.).  Data lives in `data/goals.csv`.
 *
 * Endpoints:
 *   GET  /api/v2/goals         → Return all goals
 *   POST /api/v2/goals         → Upsert a goal
 *   DELETE /api/v2/goals/:id   → Remove a goal
 */

'use strict';

const express     = require('express');
const router      = express.Router();
const dataService = require('../data-service');
const { getToday } = require('../utils/date');

// ─── List Goals ───────────────────────────────────────────────────────────────

/**
 * GET /api/v2/goals
 * Returns all tracked goals, sorted with in-progress goals first.
 */
router.get('/api/v2/goals', (req, res) => {
  try {
    const goals = dataService.getGoals() || [];
    res.json({ goals });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Upsert Goal ──────────────────────────────────────────────────────────────

/**
 * POST /api/v2/goals
 * Create or update a goal.  If a goal with the same category already
 * exists, that record is updated; otherwise a new row is appended.
 *
 * Request body:
 *   category    — e.g. "Weight", "Body Fat", "Gym Frequency" (required)
 *   target      — numeric target value (required)
 *   unit        — e.g. "kg", "%", "days/week" (optional)
 *   deadline    — YYYY-MM-DD (optional)
 *   notes       — free text (optional)
 */
router.post('/api/v2/goals', (req, res) => {
  const { category, target, unit, deadline, notes } = req.body;

  if (!category || target == null) {
    return res.status(400).json({ error: 'category and target are required' });
  }

  try {
    dataService.upsertGoal({
      date:     getToday(),
      category: String(category).trim(),
      target:   String(target),
      unit:     unit    || '',
      deadline: deadline || '',
      notes:    notes   || '',
    });
    res.json({ success: true, message: 'Goal saved!' });
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to save goal' });
  }
});

// ─── Delete Goal ──────────────────────────────────────────────────────────────

/**
 * DELETE /api/v2/goals/:id
 * Soft-delete a goal by its ID (row index or category slug).
 */
router.delete('/api/v2/goals/:id', (req, res) => {
  try {
    dataService.deleteGoal(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
