/**
 * routes/workouts.js — Workout Tracking Routes
 * ──────────────────────────────────────────────
 * The most feature-rich module in the API.  Handles:
 *   - Serving the active workout plan from `data/workout-plan-structure.json`
 *   - Writing completed workout sets to `data/workout-log.csv`
 *   - Workout completion tracking via `data/workout-completions.csv`
 *   - Workout summaries (duration, difficulty) in `data/workout-summaries.csv`
 *   - Analytics: personal records, strength gains, muscle-group heatmap
 *
 * Endpoints:
 *   GET  /api/workout-plan/:day            → Template for a training day
 *   POST /api/log-workout                  → Log completed sets
 *   POST /api/workout-summary              → Log post-workout notes/stats
 *   GET  /api/workout-log?date=YYYY-MM-DD  → Sets logged on a specific day
 *   GET  /api/workout-history?days=N       → All sessions within a window
 *   GET  /api/latest-workout-session       → Most recent session (for resume)
 *   GET  /api/workout-sessions             → All sessions grouped by date+day
 *   GET  /api/strength-gains               → e1RM progression per exercise
 *   GET  /api/personal-records             → All-time bests per exercise
 *   GET  /api/pr-timeline/:exercise        → PR progression for one exercise
 *   GET  /api/muscle-heatmap?weeks=8       → Volume by muscle group and week
 */

'use strict';

const express     = require('express');
const router      = express.Router();
const fs          = require('fs');
const path        = require('path');
const dataService = require('../data-service');
const { getToday, formatDateInTimeZone, isoDateToUTCMillis } = require('../utils/date');
const { parseCSVLine } = require('../utils/csv');
const { APP_TIME_ZONE } = require('../config');

// ─── Internal Helpers ─────────────────────────────────────────────────────────

/** True if `unit` is a weight-based load unit that supports e1RM calculation. */
const isE1RMUnit = unit => ['kg', 'lb', 'kg/side', 'lb/side'].includes(unit);

/**
 * Load the JSON workout plan structure file.
 * Returns null if the file does not exist yet.
 * @returns {object|null}
 */
function loadWorkoutPlanStructure() {
  const candidates = [
    path.join(__dirname, '..', 'data',  'workout-plan-structure.json'),
    path.join(__dirname, '..', 'workout-plans.json'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
      catch { /* corrupt file — try next */ }
    }
  }
  return null;
}

/**
 * Expand a plan template (which may contain exercise groups) into a flat
 * array of exercise objects.
 * @param {Array} template
 * @returns {Array}
 */
function expandPlanExercises(template) {
  const out = [];
  (template || []).forEach(item => {
    if (item?.exercises) {
      // Group node — flatten child exercises
      (item.exercises || []).forEach(ex => out.push({ ...ex, group: item.name || '' }));
    } else {
      out.push(item);
    }
  });
  return out;
}

/**
 * Read the weekly-workout-tracker CSV, falling back to the canonical
 * data/ directory if it does not exist at the project root.
 * @returns {string}
 */
function readRawCSVPreferData(filename) {
  const cwd      = path.join(__dirname, '..', filename);
  const dataPath = path.join(__dirname, '..', 'data', filename);
  if (fs.existsSync(cwd))      return fs.readFileSync(cwd, 'utf8');
  if (fs.existsSync(dataPath)) return fs.readFileSync(dataPath, 'utf8');
  return '';
}

/**
 * Server-side date correction for workout log entries.
 * Corrects dates that are more than 2 days in the past (stale sessions
 * that were started but submitted much later) or in the future.
 * @param {string} dateStr
 * @returns {string}
 */
function correctStaleDate(dateStr) {
  const todayISO = formatDateInTimeZone(new Date(), APP_TIME_ZONE);
  if (!todayISO || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;

  const todayMs = new Date(`${todayISO}T12:00:00Z`).getTime();
  const dateMs  = new Date(`${dateStr}T12:00:00Z`).getTime();
  const diff    = Math.round((todayMs - dateMs) / 86_400_000);

  if (diff > 2) {
    console.warn(`[log-workout] Correcting stale date ${dateStr} → ${todayISO} (${diff}d old)`);
    return todayISO;
  }
  if (diff < 0) {
    console.warn(`[log-workout] Correcting future date ${dateStr} → ${todayISO}`);
    return todayISO;
  }
  return dateStr;
}

// ─── Workout Plan ─────────────────────────────────────────────────────────────

/**
 * GET /api/workout-plan/:day
 * Returns the exercise template for the given training day name.
 * Reads from the JSON plan structure first, then falls back to the
 * legacy weekly-workout-tracker CSV.
 */
router.get('/api/workout-plan/:day', (req, res) => {
  const day  = decodeURIComponent(req.params.day);
  const plan = loadWorkoutPlanStructure();

  if (plan) {
    const activeId = plan?.active?.cycle_id;
    const cycle    = plan.cycles.find(c => c.id === activeId) || plan.cycles[0];
    const weekId   = plan?.active?.week_id || '';

    // Week-level override takes priority over cycle template
    let template = null;
    if (weekId && Array.isArray(plan.weeks)) {
      const week = plan.weeks.find(w => w?.id === weekId);
      if (week?.days && Array.isArray(week.days[day])) {
        template = week.days[day];
      }
    }
    if (!template && cycle?.templates && Array.isArray(cycle.templates[day])) {
      template = cycle.templates[day];
    }

    if (Array.isArray(template)) {
      return res.json({
        exercises: expandPlanExercises(template),
        plan: { cycle_id: cycle?.id || '', week_id: weekId || '' },
      });
    }
  }

  // ── Legacy CSV fallback ───────────────────────────────────────────────────
  const csv   = readRawCSVPreferData('weekly-workout-tracker.csv');
  const lines = csv.split(/\r?\n/).filter(l => l.trim());
  if (lines.length <= 1) return res.json({ exercises: [] });

  const headers  = parseCSVLine(lines[0]);
  const idx      = Object.fromEntries(headers.map((h, i) => [h, i]));
  const exercises = lines.slice(1)
    .map(line => parseCSVLine(line))
    .map(parts => {
      if ((parts[idx.Day] || '').trim() !== day) return null;
      return {
        exercise:      parts[idx.Exercise]         || '',
        muscle_group:  parts[idx.Muscle_Group]     || '',
        set:           parts[idx.Set_Number]        || '',
        target_reps:   parts[idx.Target_Reps]       || '',
        target_weight: parts[idx.Target_Weight_kg]  || '',
        notes:         idx.Notes !== undefined ? (parts[idx.Notes] || '') : '',
      };
    })
    .filter(ex => ex?.exercise);

  res.json({ exercises });
});

// ─── Log Workout ──────────────────────────────────────────────────────────────

/**
 * POST /api/log-workout
 * Write one or more completed exercise sets to the workout log.
 *
 * Request body: { entries: WorkoutEntry[] }
 *
 * WorkoutEntry fields:
 *   date           — YYYY-MM-DD (required)
 *   time           — HH:MM (optional)
 *   day            — training day name, e.g. "Push A" (required)
 *   exercise       — exercise name (required)
 *   set            — set number string (required)
 *   muscle_group   — e.g. "Chest" (optional)
 *   actual_weight  — weight lifted (optional)
 *   actual_reps    — reps completed (optional)
 *   completed      — boolean (optional)
 *   notes          — free text; "replaced with X" triggers auto-substitution
 */
router.post('/api/log-workout', (req, res) => {
  const { entries } = req.body;

  if (!Array.isArray(entries))    return res.status(400).json({ success: false, error: 'entries must be an array' });
  if (entries.length === 0)       return res.status(400).json({ success: false, error: 'entries cannot be empty' });
  if (entries.length > 1500)      return res.status(413).json({ success: false, error: 'Too many entries in one request (max 1500)' });

  const isSafeId = s => typeof s === 'string' && s.length >= 6 && s.length <= 80 && /^[a-zA-Z0-9:_\-\.]+$/.test(s);
  const clamp    = (v, n) => { const s = (v ?? '').toString(); return s.length > n ? s.slice(0, n) : s; };

  const errors    = [];
  const sanitized = entries.map((raw, i) => {
    const e = raw || {};

    let date          = clamp(e.date, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) date = correctStaleDate(date);

    const time         = clamp(e.time || '', 5);
    const day          = clamp(e.day, 80);
    const exercise     = clamp(e.exercise, 120);
    const muscle_group = clamp(e.muscle_group || '', 80);
    const set          = clamp(e.set, 8);
    const workout_id   = clamp(e.workout_id   || '', 80);
    const entry_id     = clamp(e.entry_id     || '', 80);
    const plan_sig     = clamp(e.plan_signature || '', 400);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date))                    errors.push(`entries[${i}].date must be YYYY-MM-DD`);
    if (time && !/^\d{1,2}:\d{2}$/.test(time))                errors.push(`entries[${i}].time must be HH:MM or empty`);
    if (!day)                                                   errors.push(`entries[${i}].day is required`);
    if (!exercise)                                              errors.push(`entries[${i}].exercise is required`);
    if (!set)                                                   errors.push(`entries[${i}].set is required`);
    if (workout_id && !isSafeId(workout_id))                   errors.push(`entries[${i}].workout_id invalid`);
    if (entry_id   && !isSafeId(entry_id))                     errors.push(`entries[${i}].entry_id invalid`);

    return {
      date, time, day, exercise, muscle_group, set,
      workout_id, entry_id, plan_signature: plan_sig,
      target_weight: clamp(e.target_weight || '', 40),
      actual_weight: clamp(e.actual_weight || '', 40),
      target_reps:   clamp(e.target_reps   || '', 20),
      actual_reps:   clamp(e.actual_reps   || '', 20),
      completed:  e.completed  === true || e.completed  === 'true',
      is_custom:  e.is_custom  === true || e.is_custom  === 'true',
      notes: clamp((e.notes || '').toString().replace(/[\r\n]+/g, ' ').replace(/,/g, ';'), 1000),
    };
  });

  if (errors.length) {
    return res.status(400).json({ success: false, error: 'Invalid workout entries', details: errors.slice(0, 15) });
  }

  // ── Exercise substitution detection ─────────────────────────────────────
  // When a set's notes begin with "replaced with …" / "switched to …" etc.,
  // auto-rename the exercise and parse the set data from the note text.
  const SUBST_RE = /^(?:replace[ds]?|switch(?:ed)?|swap(?:ped)?|changed?\s+to|sub(?:bed)?)\s+(?:with|to|for)?\s*/i;

  const exerciseGroups = new Map();
  for (const entry of sanitized) {
    const note = entry.notes || '';
    if (!SUBST_RE.test(note)) continue;
    const key = `${entry.date}|${entry.exercise}`;
    if (!exerciseGroups.has(key)) exerciseGroups.set(key, { note, entries: [] });
    exerciseGroups.get(key).entries.push(entry);
  }

  for (const { note, entries: group } of exerciseGroups.values()) {
    const rest         = note.replace(SUBST_RE, '').trim();
    const weightStart  = rest.search(/\d+\s*(?:kg|lbs?|plates?|each\s+side|x\s+\d)/i);
    const exerciseName = weightStart > 0 ? rest.slice(0, weightStart).trim().replace(/[.\-;:]+$/, '') : (weightStart < 0 ? rest : '');
    const setDataStr   = weightStart >= 0 ? rest.slice(Math.max(0, weightStart)) : '';
    const setSets      = [];
    const setPattern   = /(\d+(?:\.\d+)?)\s*(?:kg|lbs?|plates?)?\s*(?:each\s+side|either\s+side)?\s*x\s*(\d+)/gi;
    let sm;
    while ((sm = setPattern.exec(setDataStr)) !== null) setSets.push({ weight: sm[1], reps: sm[2] });

    const originalName = group[0]?.exercise;
    group.sort((a, b) => parseInt(a.set) - parseInt(b.set));
    group.forEach((entry, i) => {
      if (exerciseName) { entry.exercise = exerciseName; entry.notes = `[Substituted from: ${originalName}] ${entry.notes}`; }
      if (setSets[i])   { if (setSets[i].weight) entry.actual_weight = setSets[i].weight + 'kg'; if (setSets[i].reps) entry.actual_reps = setSets[i].reps; entry.completed = true; }
    });
  }

  const result       = dataService.appendWorkoutLogEntries(sanitized) || {};
  const writtenCount = result.written ?? sanitized.length;

  // Register completions authoritatively
  try {
    const combos = new Set();
    for (const e of sanitized) {
      if (e?.date && e?.day) combos.add(`${e.date}||${e.day}||${String(e.plan_signature || '')}`);
    }
    for (const key of combos) {
      const [date, day, sig] = key.split('||');
      dataService.upsertWorkoutCompletion({ date, day, plan_signature: sig, source: 'api' });
    }
  } catch { /* non-fatal */ }

  res.json({
    success:         true,
    message:         `${writtenCount} sets logged`,
    written:         writtenCount,
    skippedExisting: result.skippedExisting ?? 0,
    skippedIncoming: result.skippedIncoming ?? 0,
    invalid:         result.invalid ?? 0,
  });
});

// ─── Workout Summary ──────────────────────────────────────────────────────────

/**
 * POST /api/workout-summary
 * Log post-workout notes: difficulty, duration, exercises, PRs hit.
 * Also upserts a completion record so the calendar view reflects the session.
 */
router.post('/api/workout-summary', (req, res) => {
  const { date, day, difficulty, difficulty_rating, notes, stats, start_time, end_time, exercises, total_sets, total_prs } = req.body;
  const ts = getToday();

  let workoutDate = date || ts;

  // Correct stale dates
  const todayISO = formatDateInTimeZone(new Date(), APP_TIME_ZONE);
  if (todayISO && /^\d{4}-\d{2}-\d{2}$/.test(workoutDate)) {
    const diff = Math.round((new Date(`${todayISO}T12:00:00Z`) - new Date(`${workoutDate}T12:00:00Z`)) / 86_400_000);
    if (diff > 2 || diff < 0) {
      console.warn(`[workout-summary] Correcting date ${workoutDate} → ${todayISO} (${diff}d diff)`);
      workoutDate = todayISO;
    }
  }

  const dayVal         = day || stats?.day || '';
  const exerciseList   = exercises || (stats?.exercises ? `${stats.exercises} exercises` : '');
  const setsCount      = total_sets || stats?.sets || 0;
  const prsCount       = total_prs  || 0;
  const difficultyVal  = difficulty_rating || difficulty || '';
  const now            = new Date().toTimeString().slice(0, 5);

  try {
    dataService.appendWorkoutSummary({
      date:       workoutDate,
      start_time: start_time || now,
      end_time:   end_time   || now,
      day:        dayVal,
      exercises:  exerciseList,
      total_sets: setsCount,
      difficulty: difficultyVal,
      total_prs:  prsCount,
      notes:      notes || '',
    });

    if (workoutDate && dayVal) {
      try {
        dataService.upsertWorkoutCompletion({ date: workoutDate, day: dayVal, plan_signature: '', source: 'summary' });
      } catch { /* non-fatal */ }
    }

    res.json({ success: true, message: 'Workout summary saved!' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Workout Log / History ────────────────────────────────────────────────────

/**
 * GET /api/workout-log?date=YYYY-MM-DD
 * Returns all sets logged on a given date, enriched with plan display data.
 */
router.get('/api/workout-log', (req, res) => {
  const date = req.query.date || getToday();
  try {
    const entries = dataService.getWorkoutsByDate(date) || [];
    res.json({ date, entries });
  } catch (err) {
    res.json({ date, entries: [] });
  }
});

/**
 * GET /api/workout-history?days=30
 * Returns all workout log entries within a rolling time window, grouped
 * by date for use in calendar and progress views.
 */
router.get('/api/workout-history', (req, res) => {
  const days = parseInt(req.query.days, 10) || 30;
  try {
    const all     = dataService.readWorkoutLogEntries();
    const cutoff  = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    const cutStr  = cutoff.toISOString().split('T')[0];
    const entries = all.filter(e => (e.date || '') >= cutStr);
    res.json({ entries, count: entries.length });
  } catch (err) {
    res.json({ entries: [], count: 0 });
  }
});

/**
 * GET /api/latest-workout-session
 * Returns the most recent workout session (all sets for the latest date+time
 * combination).  Used by the frontend to resume an in-progress session.
 */
router.get('/api/latest-workout-session', (req, res) => {
  try {
    const all = dataService.readWorkoutLogEntries();
    if (!all.length) return res.json({ date: null, time: null, entries: [] });

    const latest = all[all.length - 1];
    const sessionEntries = all
      .filter(e => e.date === latest.date && (e.time || '') === (latest.time || ''))
      .map(e => ({
        exercise:     e.exercise      || '',
        set:          e.set           || '',
        actual_weight:e.actual_weight || '',
        actual_reps:  e.actual_reps   || '',
        completed:    !!e.completed,
        load_unit:    e.load_unit     || '',
        load_display: e.load_display  || '',
      }));

    res.json({ date: latest.date, time: latest.time, entries: sessionEntries });
  } catch (err) {
    res.json({ date: null, time: null, entries: [] });
  }
});

/**
 * GET /api/workout-sessions
 * Returns all logged sessions grouped by date+day, enriched with set counts,
 * exercise lists, and a flag indicating whether the session is "completed".
 */
router.get('/api/workout-sessions', (req, res) => {
  try {
    const entries     = dataService.readWorkoutLogEntries();
    const summaries   = dataService.readWorkoutSummaries() || [];
    const completions = dataService.readWorkoutCompletions?.() || [];

    // Build per-exercise all-time PRs for "PR hit this session" detection
    const exercisePRs = {};
    for (const e of entries) {
      if (!e?.exercise) continue;
      const eid   = e.exercise.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9\-]/g, '');
      const weight = Number.isFinite(e.actual_load_value) ? e.actual_load_value : (parseFloat(e.actual_weight) || 0);
      const reps   = parseFloat(e.actual_reps) || 0;
      if (!(e.completed || (weight > 0 && reps > 0)) || weight <= 0) continue;

      if (!exercisePRs[eid] || weight > exercisePRs[eid].bestWeight) {
        exercisePRs[eid] = { bestWeight: weight, bestReps: reps, unit: e.load_unit || '', date: e.date, exerciseName: e.exercise };
      }
    }

    const completionSet = new Set(completions.map(c => c?.date && c?.day ? `${c.date}__${c.day}` : null).filter(Boolean));

    // Group by date+day
    const sessionMap = {};
    for (const e of entries) {
      if (!e?.date || !e?.day) continue;
      const key = `${e.date}__${e.day}`;
      if (!sessionMap[key]) {
        sessionMap[key] = { date: e.date, time: e.time || '', day: e.day, exercises: {}, totalSets: 0, completedSets: 0 };
      }
      const s = sessionMap[key];
      s.totalSets++;
      if (e.completed) s.completedSets++;
      if (!s.exercises[e.exercise]) {
        s.exercises[e.exercise] = { name: e.exercise, muscle_group: e.muscle_group || '', sets: [] };
      }
      s.exercises[e.exercise].sets.push({
        set:           e.set,
        target_weight: e.target_weight || '',
        actual_weight: e.actual_weight || '',
        target_reps:   e.target_reps   || '',
        actual_reps:   e.actual_reps   || '',
        completed:     !!e.completed,
        load_unit:     e.load_unit   || '',
        load_display:  e.load_display || '',
        notes:         e.notes        || '',
      });
    }

    const summaryMap = Object.fromEntries(summaries.filter(s => s?.date && s?.day).map(s => [`${s.date}__${s.day}`, s]));

    const sessions = Object.values(sessionMap).map(s => {
      const key       = `${s.date}__${s.day}`;
      const summary   = summaryMap[key];
      const completed = completionSet.has(key) || (s.completedSets > 0 && s.completedSets >= s.totalSets * 0.5);
      return {
        sessionId:       key.replace(/__/g, '_'),
        date:            s.date,
        time:            s.time,
        day:             s.day,
        exercises:       Object.values(s.exercises),
        exerciseList:    Object.keys(s.exercises),
        totalSets:       s.totalSets,
        completedSets:   s.completedSets,
        completed,
        durationMinutes: summary?.duration_minutes || null,
      };
    });

    sessions.sort((a, b) => `${b.date}T${b.time || '00:00'}`.localeCompare(`${a.date}T${a.time || '00:00'}`));

    res.json({ sessions, exercisePRs });
  } catch (err) {
    console.error('Error fetching workout sessions:', err);
    res.json({ sessions: [], exercisePRs: {} });
  }
});

// ─── Analytics ────────────────────────────────────────────────────────────────

/**
 * GET /api/strength-gains
 * Calculates the rate at which the user's estimated 1-rep max (e1RM) has
 * improved for each weighted exercise using the Brzycki formula.
 *
 * Response includes the overall weighted-average gain per week and an
 * estimated "days until doubled strength" extrapolation.
 */
router.get('/api/strength-gains', (req, res) => {
  try {
    const entries = dataService.readWorkoutLogEntries();

    // Build e1RM history keyed by "exercise__unit"
    const exerciseHistory = {};
    entries.forEach(e => {
      if (!isE1RMUnit(e.load_unit || '')) return;
      const weight = Number.isFinite(e.actual_load_value) ? e.actual_load_value : (parseFloat(e.actual_weight) || 0);
      const reps   = parseFloat(e.actual_reps) || 0;
      if (!(e.completed || (weight > 0 && reps > 0))) return;
      if (!e.exercise || weight <= 0 || !e.date) return;

      const e1rm = (reps > 0 && reps < 37) ? weight * (36 / (37 - reps)) : weight;
      const key  = `${e.exercise}__${e.load_unit}`;
      if (!exerciseHistory[key]) exerciseHistory[key] = [];
      exerciseHistory[key].push({ date: e.date, e1rm, weight, reps, unit: e.load_unit, exercise: e.exercise });
    });

    const exerciseGains = [];

    Object.values(exerciseHistory).forEach(history => {
      if (history.length < 3) return;
      history.sort((a, b) => a.date.localeCompare(b.date));

      // Track PR progression only
      const prProgression = [];
      let currentPR = 0;
      history.forEach(entry => {
        if (entry.e1rm > currentPR) { currentPR = entry.e1rm; prProgression.push({ date: entry.date, e1rm: entry.e1rm }); }
      });
      if (prProgression.length < 2) return;

      const firstPR   = prProgression[0];
      const lastPR    = prProgression[prProgression.length - 1];
      const firstMs   = isoDateToUTCMillis(firstPR.date);
      const lastMs    = isoDateToUTCMillis(lastPR.date);
      const daysBetween = (Number.isFinite(firstMs) && Number.isFinite(lastMs)) ? Math.ceil((lastMs - firstMs) / 86_400_000) : 0;
      if (daysBetween < 7) return;

      const percentGain = ((lastPR.e1rm - firstPR.e1rm) / firstPR.e1rm) * 100;
      const gainPerWeek = (percentGain / daysBetween) * 7;

      exerciseGains.push({
        exercise:   history[0].exercise,
        unit:       history[0].unit,
        firstPR:    Math.round(firstPR.e1rm  * 10) / 10,
        lastPR:     Math.round(lastPR.e1rm   * 10) / 10,
        totalGain:  Math.round(percentGain   * 10) / 10,
        gainPerWeek: Math.round(gainPerWeek  * 100) / 100,
        days:       daysBetween,
        prCount:    prProgression.length,
      });
    });

    if (!exerciseGains.length) {
      return res.json({ overallGainPerWeek: 0, daysToDouble: null, exercises: [], message: 'Not enough data yet. Keep training!' });
    }

    const totalWeight    = exerciseGains.reduce((s, e) => s + e.prCount, 0);
    const weightedAvg    = exerciseGains.reduce((s, e) => s + e.gainPerWeek * e.prCount, 0) / totalWeight;
    const daysToDouble   = weightedAvg > 0 ? Math.round((100 / weightedAvg) * 7) : null;

    exerciseGains.sort((a, b) => b.totalGain - a.totalGain);

    res.json({
      overallGainPerWeek:    Math.round(weightedAvg * 100) / 100,
      daysToDouble,
      exercises:             exerciseGains.slice(0, 10),
      totalExercisesTracked: exerciseGains.length,
      message: weightedAvg > 0
        ? `You're getting ${Math.abs(weightedAvg).toFixed(2)}% stronger every week!`
        : 'Keep training to see your progress!',
    });
  } catch (err) {
    console.error('Strength gains error:', err);
    res.json({ overallGainPerWeek: 0, exercises: [], message: 'Error calculating gains' });
  }
});

/**
 * GET /api/personal-records
 * Returns the all-time best weight, reps, and estimated 1RM for every
 * exercise that has at least one completed set.  Sorted newest-first by
 * the date of the PR so the most recent achievements appear at the top.
 */
router.get('/api/personal-records', (req, res) => {
  try {
    const entries = dataService.readWorkoutLogEntries();
    const prs     = {};

    // Prefer the most recently used unit per exercise for consistent comparisons
    const preferredUnit = new Map();
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e?.exercise && (e.load_unit || '') && !preferredUnit.has(e.exercise)) {
        preferredUnit.set(e.exercise, e.load_unit);
      }
    }

    entries.forEach(e => {
      const unit  = e.load_unit || '';
      const pUnit = preferredUnit.get(e.exercise) || '';
      if (pUnit && unit && unit !== pUnit) return; // Skip unit mismatches

      const weight = Number.isFinite(e.actual_load_value) ? e.actual_load_value : (parseFloat(e.actual_weight) || 0);
      const reps   = parseFloat(e.actual_reps) || 0;
      if (!(e.completed || (weight > 0 && reps > 0))) return;
      if (!e.exercise || weight <= 0 || !e.date) return;

      const e1rm = isE1RMUnit(unit) ? (reps > 0 && reps < 37 ? weight * (36 / (37 - reps)) : weight) : null;
      const score = Number.isFinite(e1rm) ? e1rm : weight;
      const prev  = prs[e.exercise];
      const prevScore = prev ? (Number.isFinite(prev.e1rm) ? prev.e1rm : prev.weight) : -Infinity;

      if (!prev || score > prevScore) {
        prs[e.exercise] = {
          exercise: e.exercise,
          unit,
          weight,
          reps,
          e1rm:          Number.isFinite(e1rm) ? Math.round(e1rm * 10) / 10 : null,
          date:          e.date,
          dateFormatted: new Date(e.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
        };
      }
    });

    res.json({ prs: Object.values(prs).sort((a, b) => b.date.localeCompare(a.date)) });
  } catch (err) {
    res.json({ prs: [] });
  }
});

/**
 * GET /api/pr-timeline/:exercise?unit=kg
 * Returns the PR progression timeline for a single exercise — useful for
 * rendering a "strength curve" chart for a specific lift.
 */
router.get('/api/pr-timeline/:exercise', (req, res) => {
  const exercise     = decodeURIComponent(req.params.exercise);
  const requestedUnit = String(req.query.unit || '');

  try {
    const entries = dataService.readWorkoutLogEntries({ exercise });

    const preferredUnit = requestedUnit || (() => {
      for (let i = entries.length - 1; i >= 0; i--) {
        const u = entries[i]?.load_unit || '';
        if (u) return u;
      }
      return '';
    })();

    const timeline = [];
    let currentPR  = 0;

    entries
      .map(e => ({
        date:   e.date,
        unit:   e.load_unit || '',
        weight: Number.isFinite(e.actual_load_value) ? e.actual_load_value : (parseFloat(e.actual_weight) || 0),
        reps:   parseFloat(e.actual_reps) || 0,
      }))
      .filter(e => e.weight > 0 && e.reps > 0 && e.date && (!preferredUnit || e.unit === preferredUnit))
      .sort((a, b) => a.date.localeCompare(b.date))
      .forEach(entry => {
        const score = isE1RMUnit(entry.unit)
          ? (entry.reps > 0 && entry.reps < 37 ? entry.weight * (36 / (37 - entry.reps)) : entry.weight)
          : entry.weight;
        if (score > currentPR) {
          currentPR = score;
          timeline.push({ date: entry.date, weight: entry.weight, reps: entry.reps, unit: entry.unit, e1rm: isE1RMUnit(entry.unit) ? Math.round(score * 10) / 10 : null });
        }
      });

    res.json({ timeline });
  } catch (err) {
    res.json({ timeline: [] });
  }
});

/**
 * GET /api/muscle-heatmap?weeks=8
 * Returns a grid of total training volume (weight × reps) broken down by
 * muscle group and calendar week.  Used to render the muscle-group heatmap.
 */
router.get('/api/muscle-heatmap', (req, res) => {
  const weeksNum  = Math.max(1, Math.min(52, parseInt(req.query.weeks, 10) || 8));
  const DAY_MS    = 86_400_000;

  try {
    const entries = dataService.readWorkoutLogEntries();

    // Build stable week-start keys (Sunday-based)
    const now               = new Date();
    const utcMidnightMs     = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const currentWeekStartMs = utcMidnightMs - (now.getUTCDay() * DAY_MS);
    const earliestWeekStartMs = currentWeekStartMs - ((weeksNum - 1) * 7 * DAY_MS);

    const weeksList = Array.from({ length: weeksNum }, (_, i) =>
      new Date(earliestWeekStartMs + i * 7 * DAY_MS).toISOString().split('T')[0]
    );

    const heatmap      = {};
    const muscleGroups = new Set();

    weeksList.forEach(wk => { heatmap[wk] = {}; });

    entries.forEach(e => {
      const dtMs   = isoDateToUTCMillis(e.date);
      const weight = Number.isFinite(e.actual_load_value) ? e.actual_load_value : (parseFloat(e.actual_weight) || 0);
      const reps   = parseFloat(e.actual_reps) || 0;
      const mg     = e.muscle_group;

      if (!mg || !Number.isFinite(dtMs) || dtMs < earliestWeekStartMs) return;
      if (!(e.completed || (weight > 0 && reps > 0))) return;
      if (weight <= 0 || reps <= 0) return;

      muscleGroups.add(mg);

      const dt          = new Date(dtMs);
      const weekStartMs = dtMs - dt.getUTCDay() * DAY_MS;
      const weekKey     = new Date(weekStartMs).toISOString().split('T')[0];
      if (!heatmap[weekKey]) return;

      heatmap[weekKey][mg] = (heatmap[weekKey][mg] || 0) + weight * reps;
    });

    res.json({ heatmap, muscleGroups: Array.from(muscleGroups).sort(), weeks: weeksList });
  } catch (err) {
    res.json({ heatmap: {}, muscleGroups: [], weeks: [] });
  }
});

module.exports = router;
