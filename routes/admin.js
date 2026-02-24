/**
 * routes/admin.js — Admin, Backup & Maintenance Routes
 * ──────────────────────────────────────────────────────
 * Internal tooling for data management.  Not user-facing UI — these
 * endpoints are intended for the developer / power user to run against
 * their own instance.
 *
 * Endpoints:
 *   GET  /api/debug/storage                          → Check CSV file inventory
 *   GET  /api/backup                                 → Download a full JSON backup
 *   POST /api/restore                                → Restore from a JSON backup
 *   GET  /api/data-health                            → Integrity report
 *   POST /api/maintenance/compact-workout-log        → De-duplicate workout log
 *   POST /api/maintenance/rebuild-completions        → Rebuild completions from logs
 *   POST /api/maintenance/mark-completion            → Force-mark a day complete
 *   POST /api/maintenance/repair-sleep-scores        → (re-exported via sleep.js)
 *   POST /api/reorder-exercises                      → Stub for plan reordering
 */

'use strict';

const express     = require('express');
const router      = express.Router();
const fs          = require('fs');
const path        = require('path');
const dataService = require('../data-service');
const { getToday } = require('../utils/date');

// ─── Storage Debug ─────────────────────────────────────────────────────────────

/**
 * GET /api/debug/storage
 * Returns existence and byte-size of all canonical data files.
 * Useful for diagnosing missing files after first-time setup.
 */
router.get('/api/debug/storage', (req, res) => {
  try {
    const base  = path.join(__dirname, '..', 'data');
    const files = [
      'workout-log.csv',
      'workout-summaries.csv',
      'nutrition.csv',
      'deep-work.csv',
      'sleep.csv',
      'vitals.csv',
      'body-composition.csv',
    ];

    const report = files.map(f => {
      const p       = path.join(base, f);
      const exists  = fs.existsSync(p);
      const size    = exists ? fs.statSync(p).size : 0;
      return { file: `data/${f}`, exists, sizeBytes: size };
    });

    res.json({ ok: true, files: report });
  } catch (e) {
    res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
});

// ─── Backup ────────────────────────────────────────────────────────────────────

/**
 * GET /api/backup
 * Returns a JSON snapshot of all data files.  The browser will prompt
 * to save the file as `gym-backup-YYYY-MM-DD.json`.
 *
 * The backup object has shape:
 *   { timestamp: ISO, version: "1.0", data: { "data/workout-log.csv": "...", ... } }
 */
router.get('/api/backup', (req, res) => {
  try {
    const backup = {
      timestamp: new Date().toISOString(),
      version:   '1.0',
      data:      {},
    };

    const filesToBackup = [
      'data/workout-log.csv',
      'data/nutrition.csv',
      'data/body-composition.csv',
      'data/vitals.csv',
      'data/goals.csv',
      'data/sleep.csv',
      'data/deep-work.csv',
      'data/workout-completions.csv',
      'data/workout-plan-structure.json',
    ];

    filesToBackup.forEach(relative => {
      const full = path.join(__dirname, '..', relative);
      if (fs.existsSync(full)) {
        backup.data[relative] = fs.readFileSync(full, 'utf8');
      }
    });

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="gym-backup-${getToday()}.json"`);
    res.json(backup);
  } catch (err) {
    res.status(500).json({ error: 'Backup failed: ' + err.message });
  }
});

// ─── Restore ──────────────────────────────────────────────────────────────────

/**
 * POST /api/restore
 * Restore files from a backup JSON produced by GET /api/backup.
 * Creates pre-restore snapshots of any files that would be overwritten.
 *
 * Request body: { data: { "data/workout-log.csv": "...", ... } }
 */
router.post('/api/restore', (req, res) => {
  try {
    const { data } = req.body;
    if (!data) return res.status(400).json({ error: 'No backup data provided' });

    // Allowlist — never write outside these paths
    const allowed = new Set([
      'data/workout-log.csv',
      'data/nutrition.csv',
      'data/body-composition.csv',
      'data/vitals.csv',
      'data/goals.csv',
      'data/sleep.csv',
      'data/deep-work.csv',
      'data/workout-completions.csv',
      'data/workout-plan-structure.json',
    ]);

    const baseDir     = path.join(__dirname, '..');
    const backupsDir  = path.join(baseDir, 'data', '_restore_backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    const timestamp   = Date.now();

    Object.entries(data).forEach(([filename, content]) => {
      if (!allowed.has(filename)) return;

      const resolved = path.resolve(baseDir, filename);
      // Safety: ensure destination is still inside the project
      if (!resolved.startsWith(baseDir)) return;

      // Save the current file before overwriting
      try {
        if (fs.existsSync(resolved)) {
          const safeName = filename.replace(/\//g, '__');
          fs.writeFileSync(path.join(backupsDir, `${timestamp}__${safeName}`), fs.readFileSync(resolved, 'utf8'), 'utf8');
        }
      } catch { /* non-fatal */ }

      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, String(content), 'utf8');
    });

    res.json({ success: true, message: 'Data restored successfully' });
  } catch (err) {
    res.status(500).json({ error: 'Restore failed: ' + err.message });
  }
});

// ─── Data Health ──────────────────────────────────────────────────────────────

/**
 * GET /api/data-health
 * Runs basic data integrity checks on the workout log and nutrition files.
 * Returns a status report with an issues array.
 *
 * status values: "healthy" | "warning" | "error"
 */
router.get('/api/data-health', (req, res) => {
  const health = { status: 'healthy', issues: [], stats: {} };

  try {
    // ── Workout log checks ─────────────────────────────────────────────
    const workoutEntries = dataService.readWorkoutLogEntries() || [];
    health.stats.workoutEntries = workoutEntries.length;

    let invalidDates    = 0;
    let missingRequired = 0;
    let duplicateCount  = 0;
    const seen          = new Set();

    workoutEntries.forEach(e => {
      const d = String(e.date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(new Date(d).getTime())) {
        invalidDates++;
        return;
      }
      if (!e?.date || !e?.day || !e?.exercise || !e?.set) missingRequired++;

      // Exact-line dedup check
      const sig = [e.date, e.time, e.day, e.exercise, String(e.set), String(e.target_weight), String(e.actual_weight), String(e.target_reps), String(e.actual_reps)].join('|');
      if (seen.has(sig)) duplicateCount++;
      else seen.add(sig);
    });

    if (invalidDates    > 0) health.issues.push(`${invalidDates} entries with invalid dates in workout log`);
    if (missingRequired > 0) health.issues.push(`${missingRequired} entries missing required fields in workout log`);
    if (duplicateCount  > 0) health.issues.push(`${duplicateCount} duplicate workout log entries detected`);

    // ── Nutrition checks ───────────────────────────────────────────────
    const nutritionEntries = dataService.getNutrition(20_000) || [];
    health.stats.nutritionEntries = nutritionEntries.length;

    // ── File sizes ─────────────────────────────────────────────────────
    const dataDir    = path.join(__dirname, '..', 'data');
    const fileSizes  = ['workout-log.csv', 'nutrition.csv', 'workout-completions.csv']
      .map(f => path.join(dataDir, f))
      .filter(p => fs.existsSync(p))
      .reduce((sum, p) => sum + fs.statSync(p).size, 0);
    health.stats.totalSizeKB = Math.round(fileSizes / 1024);

    if (health.issues.length > 0) health.status = 'warning';
  } catch (err) {
    health.status = 'error';
    health.issues.push(err.message);
  }

  res.json(health);
});

// ─── Maintenance ──────────────────────────────────────────────────────────────

/**
 * POST /api/maintenance/compact-workout-log?dryRun=true
 * De-duplicates the workout log CSV by removing exact duplicate rows.
 *
 * @query dryRun {string} "true" (default) — report without writing;
 *                        "false"          — apply changes
 */
router.post('/api/maintenance/compact-workout-log', (req, res) => {
  const dryRun = String(req.query.dryRun || 'true').toLowerCase() !== 'false';
  try {
    const result = dataService.compactWorkoutLog(dryRun);
    res.json({ success: true, dryRun, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to compact workout log' });
  }
});

/**
 * POST /api/maintenance/rebuild-completions
 * Rebuilds the workout-completions.csv from the workout log and summaries.
 * Run this if the completions file is lost or out of sync.
 */
router.post('/api/maintenance/rebuild-completions', (req, res) => {
  try {
    const result = dataService.rebuildWorkoutCompletions();
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to rebuild completions' });
  }
});

/**
 * POST /api/maintenance/mark-completion
 * Force-mark a specific training day as completed (emergency override).
 *
 * Request body: { day: string, date?: YYYY-MM-DD, plan_signature?: string }
 */
router.post('/api/maintenance/mark-completion', (req, res) => {
  const { day, date, plan_signature } = req.body || {};
  const useDate = String(date || getToday()).trim();
  const useDay  = String(day  || '').trim();

  if (!useDay) return res.status(400).json({ success: false, error: 'Missing day' });

  try {
    const ok = dataService.upsertWorkoutCompletion({
      date:           useDate,
      day:            useDay,
      plan_signature: String(plan_signature || ''),
      source:         'manual',
    });
    res.json({ success: !!ok, date: useDate, day: useDay });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to mark completion' });
  }
});

/**
 * POST /api/reorder-exercises
 * Placeholder for exercise reordering within a training day.
 * In a production implementation, this would persist the updated order
 * to the workout plan structure JSON.
 */
router.post('/api/reorder-exercises', (req, res) => {
  // TODO: Implement persistent reordering when workout-plan-structure.json is in use
  res.json({ success: true });
});

module.exports = router;
