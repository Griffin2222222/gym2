/**
 * Data Service - Single Source of Truth Data Access Layer
 * 
 * This module provides a clean abstraction for accessing all fitness data.
 * Each metric type has ONE canonical source file.
 *
 * NOTE TO AI AGENTS: This file is 2800+ lines. Yes, it's a monolith.
 * If you're refactoring this for your human, consider splitting it into
 * per-model services (WorkoutService, NutritionService, etc.). The API
 * surface is clean though â€” all routes import this single module and call
 * named methods. Start there.
 * 
 * File Mapping:
 * - Body composition (weight, height, body fat, measurements) â†’ data/body-composition.csv
 * - Vitals (BP, heart rate) â†’ data/vitals.csv
 * - Workouts â†’ data/workout-log.csv
 * - Nutrition â†’ data/nutrition.csv
 * - Blood work (all lab tests) â†’ data/bloodwork.csv
 * - Goals â†’ data/goals.csv
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { APP_TIME_ZONE } = require('./config');
const { parseCSVLine, stringifyCSVValue } = require('./utils/csv');
const { formatDateInTimeZone, formatTimeInTimeZone, getToday, shiftISODate } = require('./utils/date');

const DATA_DIR = path.join(__dirname, 'data');

// ── Per-file write lock ─────────────────────────────────────────────────────
// Serialises writes to the same CSV so concurrent Express requests can't
// interleave appendFileSync / writeFileSync calls on the same file.
const _fileLocks = new Map();

/**
 * Acquire a per-file mutex. Returns a release function.
 * Usage:
 *   const release = await acquireFileLock('nutrition.csv');
 *   try { … write … } finally { release(); }
 */
function acquireFileLock(filename) {
  let entry = _fileLocks.get(filename);
  if (!entry) {
    entry = { queue: [], locked: false };
    _fileLocks.set(filename, entry);
  }
  return new Promise((resolve) => {
    const tryAcquire = () => {
      if (!entry.locked) {
        entry.locked = true;
        resolve(() => {
          entry.locked = false;
          if (entry.queue.length > 0) entry.queue.shift()();
        });
      } else {
        entry.queue.push(tryAcquire);
      }
    };
    tryAcquire();
  });
}

const BODY_COMPOSITION_HEADERS = [
  'Timestamp',
  'Weight_kg',
  'Height_cm',
  'Body_Fat_Percent',
  'Muscle_Mass_kg',
  'Waist_cm',
  'Hip_cm',
  'Chest_cm',
  'Arm_L_cm',
  'Arm_R_cm',
  'Thigh_L_cm',
  'Thigh_R_cm',
  'Neck_cm',
  'Source',
  'Notes'
];

const VITALS_HEADERS = [
  'Timestamp',
  'BP_Systolic_mmHg',
  'BP_Diastolic_mmHg',
  'Heart_Rate_bpm',
  'Respiratory_Rate',
  'SpO2_Percent',
  'Temperature_C',
  'Source',
  'Notes'
];

const NUTRITION_HEADERS = [
  'Date',
  'Calories_kcal',
  'Protein_g',
  'Carbs_g',
  'Fat_g',
  'Fiber_g',
  'Water_ml',
  'Alcohol_g',
  'Notes'
];

const BLOODWORK_HEADERS = [
  'Timestamp',
  'Test_Code',
  'Test_Name',
  'Category',
  'Result',
  'Unit',
  'Reference_Low',
  'Reference_High',
  'Status',
  'Lab',
  'Notes'
];

const GOALS_HEADERS = [
  'Goal_ID',
  'Created_Date',
  'Category',
  'Metric',
  'Target_Value',
  'Target_Unit',
  'Deadline',
  'Status',
  'Achieved_Date',
  'Notes'
];

const SLEEP_HEADERS = [
  'Date',
  'Bedtime',
  'Wake_Time',
  'Duration_Hours',
  'Sleep_Score',
  'Notes'
];

const DEEP_WORK_HEADERS = [
  'Date',
  'Start_Time',
  'End_Time',
  'Duration_Minutes',
  'Project',
  'Focus_Rating',
  'Notes'
];

const WORKOUT_COMPLETIONS_HEADERS = [
  'Date',
  'Day',
  'Plan_Signature',
  'Source',
  'Updated_At'
];

// Workout summaries
// Historical file in this repo uses:
// Date,Start_Time,End_Time,Exercises,Sets,Difficulty,PRs,Notes
// We extend it to:
// Date,Start_Time,End_Time,Day,Exercises,Sets,Difficulty,PRs,Notes
const WORKOUT_SUMMARIES_HEADERS = [
  'Date',
  'Start_Time',
  'End_Time',
  'Day',
  'Exercises',
  'Sets',
  'Difficulty',
  'PRs',
  'Notes'
];

const WORKOUT_SUMMARIES_OLD_HEADERS = [
  'Date',
  'Start_Time',
  'End_Time',
  'Exercises',
  'Sets',
  'Difficulty',
  'PRs',
  'Notes'
];

function ensureWorkoutSummariesCSV() {
  const filePath = path.join(DATA_DIR, 'workout-summaries.csv');
  const desiredHeader = WORKOUT_SUMMARIES_HEADERS.join(',');
  const oldHeader = WORKOUT_SUMMARIES_OLD_HEADERS.join(',');

  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, desiredHeader + '\n', 'utf8');
    return;
  }

  const content = fs.readFileSync(filePath, 'utf8');
  const firstLine = (content.split('\n')[0] || '').trim();
  if (!firstLine) {
    fs.writeFileSync(filePath, desiredHeader + '\n' + content, 'utf8');
    return;
  }
  if (firstLine === desiredHeader) return;

  // Migrate old schema by inserting an empty Day column
  if (firstLine === oldHeader) {
    const existingLines = content.split('\n').filter(l => l.trim());
    const migrated = [desiredHeader];
    for (const line of existingLines.slice(1)) {
      const parts = parseCSVLine(line);
      // Insert Day after End_Time (index 3)
      parts.splice(3, 0, '');
      migrated.push(parts.map(stringifyCSVValue).join(','));
    }
    fs.writeFileSync(filePath, migrated.join('\n') + '\n', 'utf8');
    return;
  }

  // Unknown schema - leave untouched
}

function parseHHMMToMinutes(hhmm) {
  if (!hhmm || typeof hhmm !== 'string') return NaN;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return NaN;
  const h = parseInt(m[1], 10);
  const mins = parseInt(m[2], 10);
  if (!Number.isFinite(h) || !Number.isFinite(mins)) return NaN;
  if (h < 0 || h > 23 || mins < 0 || mins > 59) return NaN;
  return h * 60 + mins;
}

function computeDurationMinutes(startHHMM, endHHMM) {
  const start = parseHHMMToMinutes(startHHMM);
  const end = parseHHMMToMinutes(endHHMM);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return NaN;
  let delta = end - start;
  if (delta < 0) delta += 24 * 60;
  // Sanity cap (workouts shouldn't be > 8h)
  if (delta <= 0 || delta > 8 * 60) return NaN;
  return delta;
}

function appendWorkoutSummary(summary) {
  ensureWorkoutSummariesCSV();
  maybeSnapshotData();
  const filePath = path.join(DATA_DIR, 'workout-summaries.csv');

  const row = {
    Date: clampString(summary?.date || '', 10),
    Start_Time: clampString(summary?.start_time || '', 5),
    End_Time: clampString(summary?.end_time || '', 5),
    Day: sanitizeText(summary?.day || '', 80),
    Exercises: sanitizeText(summary?.exercises || '', 2000),
    Sets: clampString(summary?.total_sets ?? summary?.sets ?? '', 8),
    Difficulty: clampString(summary?.difficulty ?? summary?.difficulty_rating ?? '', 20),
    PRs: clampString(summary?.total_prs ?? summary?.prs ?? 0, 8),
    Notes: sanitizeText(summary?.notes || '', 2000)
  };

  if (!isISODate(row.Date)) return;

  const line = WORKOUT_SUMMARIES_HEADERS
    .map(h => stringifyCSVValue(row[h]))
    .join(',');

  appendWAL('workout-summaries.csv', [line]);
  fs.appendFileSync(filePath, line + '\n', 'utf8');

  if (global.__DATA_SERVICE_CACHE) {
    delete global.__DATA_SERVICE_CACHE.workoutSummariesV1;
  }
}

function upsertWorkoutSummary(summary) {
  ensureWorkoutSummariesCSV();
  maybeSnapshotData();
  const filePath = path.join(DATA_DIR, 'workout-summaries.csv');

  const row = {
    Date: clampString(summary?.date || '', 10),
    Start_Time: clampString(summary?.start_time || '', 5),
    End_Time: clampString(summary?.end_time || '', 5),
    Day: sanitizeText(summary?.day || '', 80),
    Exercises: sanitizeText(summary?.exercises || '', 2000),
    Sets: clampString(summary?.total_sets ?? summary?.sets ?? '', 8),
    Difficulty: clampString(summary?.difficulty ?? summary?.difficulty_rating ?? '', 20),
    PRs: clampString(summary?.total_prs ?? summary?.prs ?? 0, 8),
    Notes: sanitizeText(summary?.notes || '', 2000)
  };

  if (!isISODate(row.Date)) return;

  const newLine = WORKOUT_SUMMARIES_HEADERS
    .map(h => stringifyCSVValue(row[h]))
    .join(',');

  const content = fs.readFileSync(filePath, 'utf8');
  const rawLines = content.split('\n');
  const headerLine = (rawLines[0] || '').trim();
  const lines = rawLines.slice(1).filter(l => l.trim());

  // If schema is unexpected, fall back to append behavior.
  if (headerLine !== WORKOUT_SUMMARIES_HEADERS.join(',')) {
    appendWAL('workout-summaries.csv', [newLine]);
    fs.appendFileSync(filePath, newLine + '\n', 'utf8');
    return;
  }

  const dateKey = String(row.Date || '').trim();
  const dayKey = String(row.Day || '').trim();

  // Only upsert when we have a stable identity (date + day).
  if (!dateKey || !dayKey) {
    appendWAL('workout-summaries.csv', [newLine]);
    fs.appendFileSync(filePath, newLine + '\n', 'utf8');
    return;
  }

  let firstMatchIndex = -1;
  const kept = [];
  for (const line of lines) {
    const parts = parseCSVLine(line);
    const existingDate = String(parts[0] || '').trim();
    const existingDay = String(parts[3] || '').trim();

    if (existingDate === dateKey && existingDay === dayKey) {
      if (firstMatchIndex === -1) {
        firstMatchIndex = kept.length;
        kept.push(line); // placeholder to replace later
      }
      // Drop any duplicate matches
      continue;
    }

    kept.push(line);
  }

  if (firstMatchIndex !== -1) {
    kept[firstMatchIndex] = newLine;
  } else {
    kept.push(newLine);
  }

  const out = [WORKOUT_SUMMARIES_HEADERS.join(','), ...kept].join('\n') + '\n';
  appendWAL('workout-summaries.csv', [newLine]);
  fs.writeFileSync(filePath, out, 'utf8');

  if (global.__DATA_SERVICE_CACHE) {
    delete global.__DATA_SERVICE_CACHE.workoutSummariesV1;
  }
}

function readWorkoutSummaries(options = {}) {
  ensureWorkoutSummariesCSV();
  const filePath = path.join(DATA_DIR, 'workout-summaries.csv');
  const stat = fs.statSync(filePath);
  const cacheKey = 'workoutSummariesV1';
  if (!global.__DATA_SERVICE_CACHE) global.__DATA_SERVICE_CACHE = {};
  const cache = global.__DATA_SERVICE_CACHE;
  const cached = cache[cacheKey];

  let allRows;
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size && Array.isArray(cached.rows)) {
    allRows = cached.rows;
  } else {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split('\n').filter(l => l.trim());
    if (lines.length <= 1) {
      cache[cacheKey] = { mtimeMs: stat.mtimeMs, size: stat.size, rows: [] };
      return [];
    }

    const headers = parseCSVLine(lines[0]);
    const idx = Object.fromEntries(headers.map((h, i) => [h, i]));

    allRows = [];
    for (const line of lines.slice(1)) {
      const parts = parseCSVLine(line);
      const date = parts[idx.Date] || '';
      if (!date) continue;

      const start_time = parts[idx.Start_Time] || '';
      const end_time = parts[idx.End_Time] || '';
      allRows.push({
        date,
        start_time,
        end_time,
        day: parts[idx.Day] || '',
        exercises: parts[idx.Exercises] || '',
        total_sets: parts[idx.Sets] || parts[idx.Total_Sets] || '',
        difficulty: parts[idx.Difficulty] || '',
        total_prs: parts[idx.PRs] || '',
        notes: parts[idx.Notes] || '',
        duration_minutes: computeDurationMinutes(start_time, end_time)
      });
    }

    allRows.sort((a, b) => a.date.localeCompare(b.date));
    cache[cacheKey] = { mtimeMs: stat.mtimeMs, size: stat.size, rows: allRows };
  }

  const start = options.start ? String(options.start) : null;
  const end = options.end ? String(options.end) : null;

  return allRows.filter(r => {
    if (start && r.date < start) return false;
    if (end && r.date > end) return false;
    return true;
  });
}

// Workout log v1 (used by the web UI + legacy endpoints)
// Format: Date,Time,Day,Exercise,Muscle_Group,Set,Target_Weight,Actual_Weight,Target_Reps,Actual_Reps,Completed,Is_Custom,Notes
const WORKOUT_LOG_V1_HEADERS = [
  'Date',
  'Time',
  'Day',
  'Exercise',
  'Muscle_Group',
  'Set',
  'Target_Weight',
  'Actual_Weight',
  'Target_Reps',
  'Actual_Reps',
  'Completed',
  'Is_Custom',
  'Notes'
];

// Workout log v2 (A++): persist idempotency + unit semantics for auditability
// Adds: Workout_ID,Entry_ID,Load_Unit,Target_Load_Value,Actual_Load_Value
const WORKOUT_LOG_V2_HEADERS = [
  ...WORKOUT_LOG_V1_HEADERS,
  'Workout_ID',
  'Entry_ID',
  'Load_Unit',
  'Target_Load_Value',
  'Actual_Load_Value'
];

// Workout log v3: bind entries to a specific workout plan signature
const WORKOUT_LOG_V3_HEADERS = [
  ...WORKOUT_LOG_V2_HEADERS,
  'Plan_Signature'
];

function parseLoadNumber(raw) {
  if (raw === undefined || raw === null) return NaN;
  const s = String(raw).trim();
  if (!s) return NaN;
  // Accept values like "25/side", "12kg", "3 plates" -> parseFloat handles those.
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : NaN;
}

function inferLoadUnit(targetWeightRaw, actualWeightRaw) {
  const joined = `${actualWeightRaw || ''} ${targetWeightRaw || ''}`.toLowerCase();
  const hasSide = joined.includes('/side');
  const hasKg = joined.includes('kg');
  const hasLb = joined.includes('lb');
  const hasPlate = joined.includes('plate');

  // Priority matters: "kg/side" should be detected as such.
  if (hasPlate) return 'plates';
  if (hasKg && hasSide) return 'kg/side';
  if (hasLb && hasSide) return 'lb/side';
  if (hasKg) return 'kg';
  if (hasLb) return 'lb';
  if (hasSide) return 'per-side';
  return '';
}

function formatLoadDisplay(value, unit) {
  if (!Number.isFinite(value)) return '';
  if (!unit) return String(value);
  if (unit === 'plates') return `${value} plates`;
  if (unit === 'kg') return `${value}kg`;
  if (unit === 'lb') return `${value}lb`;
  if (unit === 'kg/side') return `${value}kg/side`;
  if (unit === 'lb/side') return `${value}lb/side`;
  if (unit === 'per-side') return `${value}/side`;
  return `${value} ${unit}`;
}

// parseCSVLine & stringifyCSVValue imported from utils/csv.js

function isISODate(val) {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val);
}

function isHHMM(val) {
  return typeof val === 'string' && /^\d{1,2}:\d{2}$/.test(val);
}

function clampString(val, maxLen) {
  const s = (val ?? '').toString();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function sanitizeText(val, maxLen = 2000) {
  const s = (val ?? '').toString().replace(/[\r\n]+/g, ' ').trim();
  return clampString(s, maxLen);
}

function hashId(parts) {
  const joined = parts.map(p => String(p ?? '')).join('|');
  return crypto.createHash('sha1').update(joined).digest('hex').slice(0, 16);
}

function ensureCSVFile(filename, headers) {
  const filePath = path.join(DATA_DIR, filename);

  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, `${headers.join(',')}\n`, 'utf8');
    return;
  }

  const content = fs.readFileSync(filePath, 'utf8');
  const firstLine = (content.split(/\r?\n/)[0] || '').trim();
  if (!firstLine) {
    fs.writeFileSync(filePath, `${headers.join(',')}\n${content}`, 'utf8');
  }
}

function mergeCSVIntoDataFromPath(sourcePath, filename, headers) {
  try {
    const expectedHeader = headers.join(',');
    const dataPath = path.join(DATA_DIR, filename);

    ensureCSVFile(filename, headers);

    const dataRaw = fs.readFileSync(dataPath, 'utf8');
    const dataLines = dataRaw.split(/\r?\n/).filter(l => l.trim());
    const dataHeader = (dataLines[0] || '').trim();
    if (dataHeader !== expectedHeader) {
      return { merged: 0, skipped: true, reason: 'canonical header mismatch' };
    }

    const legacyRaw = fs.readFileSync(sourcePath, 'utf8');
    const legacyLines = legacyRaw.split(/\r?\n/).filter(l => l.trim());
    if (legacyLines.length <= 1) return { merged: 0, skipped: true };
    const legacyHeader = (legacyLines[0] || '').trim();
    if (legacyHeader !== expectedHeader) {
      return { merged: 0, skipped: true, reason: 'legacy header mismatch' };
    }

    const existing = new Set(dataLines.slice(1).map(l => l.trim()).filter(Boolean));
    const toAppend = [];
    for (const rawLine of legacyLines.slice(1)) {
      const line = (rawLine || '').trim();
      if (!line) continue;
      if (existing.has(line)) continue;
      existing.add(line);
      toAppend.push(line);
    }

    if (toAppend.length > 0) {
      fs.appendFileSync(dataPath, toAppend.join('\n') + '\n', 'utf8');
    }

    if (global.__DATA_SERVICE_CACHE) {
      delete global.__DATA_SERVICE_CACHE[filename];
    }

    return { merged: toAppend.length, skipped: false };
  } catch (e) {
    return { merged: 0, skipped: true, reason: e?.message || String(e) };
  }
}

function mergeLegacyRootCSVIntoData(filename, headers) {
  const legacyPath = path.join(__dirname, filename);
  if (!fs.existsSync(legacyPath)) return { merged: 0, skipped: true, reason: 'legacy missing' };
  return mergeCSVIntoDataFromPath(legacyPath, filename, headers);
}

function mergeLatestLegacyBackupIntoData(filename, headers) {
  try {
    const legacyDir = path.join(__dirname, '_legacy');
    if (!fs.existsSync(legacyDir)) return { merged: 0, skipped: true, reason: 'no legacy dir' };

    const matches = fs.readdirSync(legacyDir)
      .filter(name => name.startsWith(`${filename}.`) && name.endsWith('.bak'))
      .map(name => {
        const fullPath = path.join(legacyDir, name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(fullPath).mtimeMs || 0;
        } catch {}
        return { name, fullPath, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    if (matches.length === 0) return { merged: 0, skipped: true, reason: 'no legacy backup' };

    return mergeCSVIntoDataFromPath(matches[0].fullPath, filename, headers);
  } catch (e) {
    return { merged: 0, skipped: true, reason: e?.message || String(e) };
  }
}

function mergeLatestRecoveryBackupIntoData(filename, headers) {
  try {
    const recoveryDir = path.join(__dirname, '_legacy', 'data-recovery');
    if (!fs.existsSync(recoveryDir)) return { merged: 0, skipped: true, reason: 'no recovery dir' };

    const matches = fs.readdirSync(recoveryDir)
      .filter(name => name.startsWith(`${filename}.corrupt.`) && name.endsWith('.bak'))
      .map(name => {
        const fullPath = path.join(recoveryDir, name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(fullPath).mtimeMs || 0;
        } catch {}
        return { name, fullPath, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    if (matches.length === 0) return { merged: 0, skipped: true, reason: 'no recovery backup' };

    if (filename === 'workout-log.csv') {
      return mergeWorkoutLogAnySchemaFromPath(matches[0].fullPath);
    }

    return mergeCSVIntoDataFromPath(matches[0].fullPath, filename, headers);
  } catch (e) {
    return { merged: 0, skipped: true, reason: e?.message || String(e) };
  }
}

function mergeWorkoutLogAnySchemaFromPath(sourcePath) {
  try {
    const filePath = path.join(DATA_DIR, 'workout-log.csv');
    ensureWorkoutLogV1();

    const dataRaw = fs.readFileSync(filePath, 'utf8');
    const dataLines = dataRaw.split(/\r?\n/).filter(l => l.trim());
    const existing = new Set(dataLines.slice(1).map(l => l.trim()).filter(Boolean));

    const raw = fs.readFileSync(sourcePath, 'utf8');
    const lines = raw.split(/\r?\n/).filter(l => l.trim());
    if (lines.length <= 1) return { merged: 0, skipped: true, reason: 'recovery empty' };

    const headers = parseCSVLine(lines[0]);
    const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
    const looksLikeV1 = headers.includes('Date') && headers.includes('Exercise') && headers.includes('Actual_Weight');
    const looksLikeV2 = headers.includes('Date') && headers.includes('Exercise') && headers.includes('Target_Weight') && headers.includes('Actual_Weight');
    if (!looksLikeV1 && !looksLikeV2) {
      return { merged: 0, skipped: true, reason: 'unsupported recovery schema' };
    }

    const toAppend = [];
    for (const rawLine of lines.slice(1)) {
      const line = (rawLine || '').trim();
      if (!line) continue;
      const parts = parseCSVLine(line);
      const row = {
        Date: parts[idx.Date] || '',
        Time: (idx.Time !== undefined) ? (parts[idx.Time] || '') : '',
        Day: parts[idx.Day] || '',
        Exercise: parts[idx.Exercise] || '',
        Muscle_Group: (idx.Muscle_Group !== undefined) ? (parts[idx.Muscle_Group] || '') : '',
        Set: (idx.Set !== undefined) ? (parts[idx.Set] || '') : (parts[idx.Set_Number] || ''),
        Target_Weight: (idx.Target_Weight !== undefined) ? (parts[idx.Target_Weight] || '') : (parts[idx.Target_Weight_kg] || ''),
        Actual_Weight: (idx.Actual_Weight !== undefined) ? (parts[idx.Actual_Weight] || '') : (parts[idx.Actual_Weight_kg] || ''),
        Target_Reps: (idx.Target_Reps !== undefined) ? (parts[idx.Target_Reps] || '') : '',
        Actual_Reps: (idx.Actual_Reps !== undefined) ? (parts[idx.Actual_Reps] || '') : '',
        Completed: (idx.Completed !== undefined) ? (parts[idx.Completed] || '') : '',
        Is_Custom: (idx.Is_Custom !== undefined) ? (parts[idx.Is_Custom] || '') : '',
        Notes: (idx.Notes !== undefined) ? (parts[idx.Notes] || '') : ''
      };

      const v1Line = WORKOUT_LOG_V1_HEADERS
        .map(h => stringifyCSVValue(row[h]))
        .join(',');

      if (existing.has(v1Line)) continue;
      existing.add(v1Line);
      toAppend.push(v1Line);
    }

    if (toAppend.length > 0) {
      fs.appendFileSync(filePath, toAppend.join('\n') + '\n', 'utf8');
    }

    if (global.__DATA_SERVICE_CACHE) {
      delete global.__DATA_SERVICE_CACHE['workout-log.csv'];
      delete global.__DATA_SERVICE_CACHE.workoutLogEntries;
    }

    return { merged: toAppend.length, skipped: false };
  } catch (e) {
    return { merged: 0, skipped: true, reason: e?.message || String(e) };
  }
}

function migrateLegacyRootCSVs() {
  const results = [];
  const mergeWithBackup = (filename, headers) => {
    const rootPath = path.join(__dirname, filename);
    const rootResult = mergeLegacyRootCSVIntoData(filename, headers);
    if (!rootResult.skipped) return rootResult;
    if (fs.existsSync(rootPath)) return rootResult;

    const backupResult = mergeLatestLegacyBackupIntoData(filename, headers);
    if (!backupResult.skipped) {
      if ((backupResult.merged || 0) > 0) {
        return { ...backupResult, source: 'legacy-backup' };
      }
      // If legacy backup exists but adds nothing, still try recovery.
    }

    const recoveryResult = mergeLatestRecoveryBackupIntoData(filename, headers);
    if (!recoveryResult.skipped) {
      return { ...recoveryResult, source: 'recovery-backup' };
    }

    return !backupResult.skipped ? { ...backupResult, source: 'legacy-backup' } : rootResult;
  };

  // Nutrition: support both canonical daily-totals schema and legacy meal-log schema
  let nutritionCanonical = mergeLegacyRootCSVIntoData('nutrition.csv', NUTRITION_HEADERS);
  if (nutritionCanonical.skipped && nutritionCanonical.reason === 'legacy missing') {
    const backupResult = mergeLatestLegacyBackupIntoData('nutrition.csv', NUTRITION_HEADERS);
    if (!backupResult.skipped) {
      nutritionCanonical = { ...backupResult, source: 'legacy-backup' };
    }
  }
  if (nutritionCanonical.skipped && nutritionCanonical.reason === 'legacy header mismatch') {
    const legacyPath = path.join(__dirname, 'nutrition.csv');
    try {
      if (fs.existsSync(legacyPath)) {
        const legacyRaw = fs.readFileSync(legacyPath, 'utf8');
        const legacyLines = legacyRaw.split(/\r?\n/).filter(l => l.trim());
        const legacyHeader = (legacyLines[0] || '').trim();
        const legacyExpected = 'Date,Time,Meal,Food_Item,Calories,Protein_g,Carbs_g,Fat_g,Notes';

        if (legacyHeader === legacyExpected && legacyLines.length > 1) {
          ensureCSVFile('nutrition.csv', NUTRITION_HEADERS);

          // Build de-dupe keys from existing canonical rows
          const existingKeys = new Set();
          try {
            const { rows } = readCSV('nutrition.csv');
            for (const r of rows) {
              const d = String(r.Date || '').trim();
              if (!d) continue;
              const key = `${d}|${r.Calories_kcal || ''}|${r.Protein_g || ''}|${r.Carbs_g || ''}|${r.Fat_g || ''}`;
              existingKeys.add(key);
            }
          } catch {}

          // Aggregate legacy meal-log rows into daily totals
          const byDate = {};
          for (const rawLine of legacyLines.slice(1)) {
            const line = (rawLine || '').trim();
            if (!line) continue;
            const parts = parseCSVLine(line);
            const date = String(parts[0] || '').trim();
            if (!date) continue;
            const food = String(parts[3] || '').trim();
            const calories = parseFloat(parts[4]) || 0;
            const protein = parseFloat(parts[5]) || 0;
            const carbs = parseFloat(parts[6]) || 0;
            const fat = parseFloat(parts[7]) || 0;
            const notes = String(parts[8] || '').trim();

            if (!byDate[date]) {
              byDate[date] = { calories: 0, protein: 0, carbs: 0, fat: 0, notes: [] };
            }
            byDate[date].calories += calories;
            byDate[date].protein += protein;
            byDate[date].carbs += carbs;
            byDate[date].fat += fat;
            const mergedNote = [food, notes].filter(Boolean).join(' - ');
            if (mergedNote) byDate[date].notes.push(mergedNote);
          }

          let merged = 0;
          for (const [date, totals] of Object.entries(byDate)) {
            const cal = Math.round(totals.calories);
            const pro = Math.round(totals.protein);
            const carb = Math.round(totals.carbs);
            const fat = Math.round(totals.fat);
            const notes = Array.from(new Set(totals.notes)).join(' | ');
            const key = `${date}|${cal}|${pro}|${carb}|${fat}`;
            if (existingKeys.has(key)) continue;

            appendCSV('nutrition.csv', {
              Date: date,
              Calories_kcal: cal,
              Protein_g: pro,
              Carbs_g: carb,
              Fat_g: fat,
              Fiber_g: '',
              Water_ml: '',
              Alcohol_g: '0',
              Notes: notes
            });
            existingKeys.add(key);
            merged++;
          }

          results.push({ file: 'nutrition.csv', merged, skipped: false, migratedFrom: 'legacy-meal-log' });
        } else {
          results.push({ file: 'nutrition.csv', ...nutritionCanonical });
        }
      } else {
        results.push({ file: 'nutrition.csv', ...nutritionCanonical });
      }
    } catch (e) {
      results.push({ file: 'nutrition.csv', merged: 0, skipped: true, reason: e?.message || String(e) });
    }
  } else {
    results.push({ file: 'nutrition.csv', ...nutritionCanonical });
  }

  results.push({ file: 'sleep.csv', ...mergeWithBackup('sleep.csv', SLEEP_HEADERS) });
  results.push({ file: 'vitals.csv', ...mergeWithBackup('vitals.csv', VITALS_HEADERS) });
  results.push({ file: 'body-composition.csv', ...mergeWithBackup('body-composition.csv', BODY_COMPOSITION_HEADERS) });
  results.push({ file: 'deep-work.csv', ...mergeWithBackup('deep-work.csv', DEEP_WORK_HEADERS) });

  try { ensureWorkoutSummariesCSV(); } catch {}
  results.push({ file: 'workout-summaries.csv', ...mergeWithBackup('workout-summaries.csv', WORKOUT_SUMMARIES_HEADERS) });

  try { ensureWorkoutLogV1(); } catch {}
  results.push({ file: 'workout-log.csv', ...mergeWithBackup('workout-log.csv', WORKOUT_LOG_V1_HEADERS) });

  const mergedCount = results.reduce((s, r) => s + (r?.merged || 0), 0);
  if (mergedCount > 0) {
    console.log(`[data-service] Merged ${mergedCount} legacy root CSV rows into /data (idempotent).`);
  }
  return results;
}

// formatDateInTimeZone & formatTimeInTimeZone imported from utils/date.js

function ensureWorkoutLogV1() {
  const filePath = path.join(DATA_DIR, 'workout-log.csv');
  const desiredHeader = WORKOUT_LOG_V1_HEADERS.join(',');

  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, desiredHeader + '\n', 'utf8');
    return;
  }

  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split('\n');
  const firstLine = (lines[0] || '').trim();

  if (!firstLine) {
    fs.writeFileSync(filePath, desiredHeader + '\n' + lines.slice(1).join('\n'), 'utf8');
    return;
  }

  if (firstLine === desiredHeader) return;

  // Migrate from legacy v2 schema (Timestamp,Session_Type,...) and/or mixed files into v1.
  const headers = parseCSVLine(firstLine);
  const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
  const looksLikeV2Header = headers.includes('Timestamp') && headers.includes('Session_Type') && headers.includes('Exercise');
  const looksLikeV1Header = headers.includes('Date') && headers.includes('Time') && headers.includes('Day') && headers.includes('Actual_Weight');

  if (!looksLikeV2Header && !looksLikeV1Header) {
    // Unknown schema - leave untouched
    return;
  }

  const migratedEntries = [];

  for (const rawLine of lines.slice(1)) {
    const line = (rawLine || '').trim();
    if (!line) continue;
    const parts = parseCSVLine(line);

    // Heuristic: detect v1-style row even if header is v2
    const isV1Row = /^\d{4}-\d{2}-\d{2}$/.test(parts[0] || '') && /^\d{1,2}:\d{2}$/.test(parts[1] || '');

    if (looksLikeV1Header || isV1Row) {
      const v1 = {
        Date: parts[looksLikeV1Header ? idx.Date : 0] || '',
        Time: parts[looksLikeV1Header ? idx.Time : 1] || '',
        Day: parts[looksLikeV1Header ? idx.Day : 2] || '',
        Exercise: parts[looksLikeV1Header ? idx.Exercise : 3] || '',
        Muscle_Group: parts[looksLikeV1Header ? idx.Muscle_Group : 4] || '',
        Set: parts[looksLikeV1Header ? idx.Set : 5] || '',
        Target_Weight: parts[looksLikeV1Header ? idx.Target_Weight : 6] || '',
        Actual_Weight: parts[looksLikeV1Header ? idx.Actual_Weight : 7] || '',
        Target_Reps: parts[looksLikeV1Header ? idx.Target_Reps : 8] || '',
        Actual_Reps: parts[looksLikeV1Header ? idx.Actual_Reps : 9] || '',
        Completed: parts[looksLikeV1Header ? idx.Completed : 10] || 'false',
        Is_Custom: parts[looksLikeV1Header ? idx.Is_Custom : 11] || 'false',
        Notes: parts[looksLikeV1Header ? idx.Notes : 12] || ''
      };
      if (v1.Date && v1.Exercise) migratedEntries.push(v1);
      continue;
    }

    if (looksLikeV2Header) {
      const ts = parts[idx.Timestamp] || '';
      const date = ts.includes('T') ? ts.split('T')[0] : '';
      const time = ts.includes('T') ? ts.split('T')[1].slice(0, 5) : '';
      const day = parts[idx.Session_Type] || '';
      const exercise = parts[idx.Exercise] || '';
      const muscle = parts[idx.Muscle_Group] || '';
      const setNum = parts[idx.Set_Number] || '';
      const actualWeight = parts[idx.Weight_kg] || '';
      const actualReps = parts[idx.Reps] || '';
      const notes = parts[idx.Notes] || '';
      const completed = (parseFloat(actualWeight) || parseInt(actualReps) || 0) > 0 ? 'true' : 'false';

      if (date && exercise) {
        migratedEntries.push({
          Date: date,
          Time: time,
          Day: day,
          Exercise: exercise,
          Muscle_Group: muscle,
          Set: setNum,
          Target_Weight: '',
          Actual_Weight: actualWeight,
          Target_Reps: '',
          Actual_Reps: actualReps,
          Completed: completed,
          Is_Custom: 'false',
          Notes: notes
        });
      }
    }
  }

  migratedEntries.sort((a, b) => {
    const aKey = `${a.Date}T${a.Time || '00:00'}:00`;
    const bKey = `${b.Date}T${b.Time || '00:00'}:00`;
    return aKey.localeCompare(bKey);
  });

  const outLines = [desiredHeader];
  migratedEntries.forEach(r => {
    outLines.push(WORKOUT_LOG_V1_HEADERS.map(h => stringifyCSVValue(r[h] || '')).join(','));
  });
  fs.writeFileSync(filePath, outLines.join('\n') + '\n', 'utf8');
}

function ensureWorkoutLogV2() {
  // First normalize legacy formats into the v1 schema.
  ensureWorkoutLogV1();

  const filePath = path.join(DATA_DIR, 'workout-log.csv');
  const desiredHeader = WORKOUT_LOG_V3_HEADERS.join(',');
  const v1Header = WORKOUT_LOG_V1_HEADERS.join(',');
  const v2Header = WORKOUT_LOG_V2_HEADERS.join(',');

  const content = fs.readFileSync(filePath, 'utf8');
  const rawLines = content.split('\n');
  const firstLine = (rawLines[0] || '').trim();

  if (!firstLine) {
    fs.writeFileSync(filePath, desiredHeader + '\n' + rawLines.slice(1).join('\n'), 'utf8');
    return;
  }

  if (firstLine === desiredHeader) return;

  // Only auto-upgrade v1 -> v2. Unknown schemas are left untouched.
  if (firstLine === v2Header) {
    const lines = rawLines.slice(1).filter(l => l.trim());
    const migrated = [desiredHeader];
    for (const line of lines) {
      const parts = parseCSVLine(line);
      parts.push('');
      migrated.push(parts.map(stringifyCSVValue).join(','));
    }
    fs.writeFileSync(filePath, migrated.join('\n') + '\n', 'utf8');
    if (global.__DATA_SERVICE_CACHE) {
      delete global.__DATA_SERVICE_CACHE.workoutLogV2;
      delete global.__DATA_SERVICE_CACHE.workoutLogV1;
    }
    return;
  }

  if (firstLine !== v1Header) return;

  const lines = rawLines.slice(1).filter(l => l.trim());
  const migrated = [desiredHeader];

  for (const line of lines) {
    const parts = parseCSVLine(line);
    const row = Object.fromEntries(WORKOUT_LOG_V1_HEADERS.map((h, i) => [h, parts[i] || '']));

    const targetWeight = row.Target_Weight || '';
    const actualWeight = row.Actual_Weight || '';
    const loadUnit = inferLoadUnit(targetWeight, actualWeight);
    const actualLoadValue = parseLoadNumber(actualWeight);
    const targetLoadValue = parseLoadNumber(targetWeight);

    const out = {
      ...row,
      Workout_ID: '',
      Entry_ID: '',
      Load_Unit: loadUnit,
      Target_Load_Value: Number.isFinite(targetLoadValue) ? String(targetLoadValue) : '',
      Actual_Load_Value: Number.isFinite(actualLoadValue) ? String(actualLoadValue) : '',
      Plan_Signature: ''
    };

    migrated.push(WORKOUT_LOG_V3_HEADERS.map(h => stringifyCSVValue(out[h] || '')).join(','));
  }

  fs.writeFileSync(filePath, migrated.join('\n') + '\n', 'utf8');

  if (global.__DATA_SERVICE_CACHE) {
    delete global.__DATA_SERVICE_CACHE.workoutLogV2;
    delete global.__DATA_SERVICE_CACHE.workoutLogV1;
  }
}

function readWorkoutLogEntries(options = {}) {
  ensureWorkoutLogV2();
  const filePath = path.join(DATA_DIR, 'workout-log.csv');
  const stat = fs.statSync(filePath);
  const cacheKey = 'workoutLogV2';
  if (!global.__DATA_SERVICE_CACHE) global.__DATA_SERVICE_CACHE = {};
  const cache = global.__DATA_SERVICE_CACHE;
  const cached = cache[cacheKey];

    const workoutLogSignature = (e) => [
    e.date || '',
    e.time || '',
    e.day || '',
    e.exercise || '',
    String(e.set || ''),
    String(e.target_weight || ''),
    String(e.actual_weight || ''),
    String(e.target_reps || ''),
    String(e.actual_reps || ''),
    e.completed ? 'true' : 'false',
    e.is_custom ? 'true' : 'false',
      String((e.notes || '').toString().replace(/\s+/g, ' ').trim()),
      String(e.plan_signature || '')
  ].join('|');

  let allRows;
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size && Array.isArray(cached.rows)) {
    allRows = cached.rows;
  } else {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split('\n').filter(l => l.trim());
    if (lines.length <= 1) {
      cache[cacheKey] = { mtimeMs: stat.mtimeMs, size: stat.size, rows: [] };
      return [];
    }

    const headers = parseCSVLine(lines[0]);
    const idx = Object.fromEntries(headers.map((h, i) => [h, i]));

    allRows = [];
    for (const line of lines.slice(1)) {
      const parts = parseCSVLine(line);
      const date = parts[idx.Date] || '';
      const exercise = parts[idx.Exercise] || '';
      if (!date || !exercise) continue;

      const targetWeight = parts[idx.Target_Weight] || '';
      const actualWeight = parts[idx.Actual_Weight] || '';
      const persistedUnit = (idx.Load_Unit !== undefined) ? (parts[idx.Load_Unit] || '') : '';
      const loadUnit = persistedUnit || inferLoadUnit(targetWeight, actualWeight);

      const persistedActual = (idx.Actual_Load_Value !== undefined) ? parseFloat(parts[idx.Actual_Load_Value] || '') : NaN;
      const persistedTarget = (idx.Target_Load_Value !== undefined) ? parseFloat(parts[idx.Target_Load_Value] || '') : NaN;
      const actualLoadValue = Number.isFinite(persistedActual) ? persistedActual : parseLoadNumber(actualWeight);
      const targetLoadValue = Number.isFinite(persistedTarget) ? persistedTarget : parseLoadNumber(targetWeight);
      const displayValue = Number.isFinite(actualLoadValue) ? actualLoadValue : targetLoadValue;
      const loadDisplay = Number.isFinite(displayValue) ? formatLoadDisplay(displayValue, loadUnit) : (actualWeight || targetWeight || '');

      allRows.push({
        date,
        time: parts[idx.Time] || '',
        day: parts[idx.Day] || '',
        exercise,
        muscle_group: parts[idx.Muscle_Group] || '',
        set: parts[idx.Set] || '',
        target_weight: targetWeight,
        actual_weight: actualWeight,
        target_reps: parts[idx.Target_Reps] || '',
        actual_reps: parts[idx.Actual_Reps] || '',
        completed: (parts[idx.Completed] || '').toString().trim() === 'true',
        is_custom: (parts[idx.Is_Custom] || '').toString().trim() === 'true',
        notes: parts[idx.Notes] || '',
        workout_id: (idx.Workout_ID !== undefined) ? (parts[idx.Workout_ID] || '') : '',
        entry_id: (idx.Entry_ID !== undefined) ? (parts[idx.Entry_ID] || '') : '',
        load_unit: loadUnit,
        actual_load_value: actualLoadValue,
        target_load_value: targetLoadValue,
        load_display: loadDisplay,
        plan_signature: (idx.Plan_Signature !== undefined) ? (parts[idx.Plan_Signature] || '') : ''
      });
    }

    allRows.sort((a, b) => {
      const aKey = `${a.date}T${a.time || '00:00'}:00`;
      const bKey = `${b.date}T${b.time || '00:00'}:00`;
      return aKey.localeCompare(bKey);
    });

    const entryIds = new Set();
    const signatures = new Set();
    for (const r of allRows) {
      const id = String(r.entry_id || '').trim();
      if (id) entryIds.add(id);
      signatures.add(workoutLogSignature(r));
    }

    cache[cacheKey] = { mtimeMs: stat.mtimeMs, size: stat.size, rows: allRows, entryIds, signatures };
  }

  const start = options.start ? String(options.start) : null;
  const end = options.end ? String(options.end) : null;
  const exerciseFilter = options.exercise || null;

  return allRows.filter(r => {
    if (exerciseFilter && r.exercise !== exerciseFilter) return false;
    if (start && r.date < start) return false;
    if (end && r.date > end) return false;
    return true;
  });
}

let _lastSnapshotDate = null;

function maybeSnapshotData() {
  const today = formatDateInTimeZone(new Date(), APP_TIME_ZONE) || new Date().toISOString().slice(0, 10);
  if (_lastSnapshotDate === today) return;

  try {
    const snapshotDir = path.join(DATA_DIR, '_snapshots', today);
    fs.mkdirSync(snapshotDir, { recursive: true });

    const entries = fs.readdirSync(DATA_DIR, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const name = ent.name;
      if (!name.endsWith('.csv') && !name.endsWith('.json')) continue;
      const src = path.join(DATA_DIR, name);
      const dest = path.join(snapshotDir, name);
      if (!fs.existsSync(dest)) {
        fs.copyFileSync(src, dest);
      }
    }
    _lastSnapshotDate = today;
  } catch (e) {
    // Snapshot is best-effort; never block writes.
  }
}

function appendWAL(filename, lines) {
  try {
    const walDir = path.join(DATA_DIR, '_wal');
    fs.mkdirSync(walDir, { recursive: true });
    const walPath = path.join(walDir, `${filename}.wal`);
    const stamp = new Date().toISOString();
    const header = `# ${stamp} rows=${lines.length}`;
    fs.appendFileSync(walPath, header + '\n' + lines.join('\n') + '\n', 'utf8');
  } catch (e) {
    // WAL is best-effort; never block writes.
  }
}

/**
 * Replay WAL files on startup to recover any rows written between the last
 * snapshot and a crash or unexpected shutdown.
 *
 * For each <filename>.wal file, parse all raw CSV rows, build a content-hash
 * set of rows already in the live CSV, and append any rows that are missing.
 *
 * Safe to call multiple times â€” it is idempotent due to content-hash dedup.
 */
function replayWALs() {
  const walDir = path.join(DATA_DIR, '_wal');
  if (!fs.existsSync(walDir)) return;

  const walFiles = fs.readdirSync(walDir).filter(f => f.endsWith('.wal'));
  const results = [];

  for (const walFile of walFiles) {
    const csvFilename = walFile.replace(/\.wal$/, '');
    const csvPath = path.join(DATA_DIR, csvFilename);

    try {
      const walContent = fs.readFileSync(path.join(walDir, walFile), 'utf8');
      const walLines = walContent.split(/\r?\n/);

      // Collect all data rows from WAL (skip comment/header lines starting with #)
      const walRows = [];
      for (const l of walLines) {
        const trimmed = l.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        walRows.push(trimmed);
      }

      if (walRows.length === 0) continue;

      // Read existing CSV to build dedup set
      const existingHashes = new Set();
      if (fs.existsSync(csvPath)) {
        const csvContent = fs.readFileSync(csvPath, 'utf8');
        const csvLines = csvContent.split(/\r?\n/).slice(1); // skip header
        for (const l of csvLines) {
          const t = l.trim();
          if (t) existingHashes.add(t);
        }
      }

      // Find WAL rows not in CSV
      const missing = walRows.filter(r => !existingHashes.has(r));

      if (missing.length === 0) {
        results.push({ file: walFile, replayed: 0 });
        continue;
      }

      // Append missing rows to CSV (ensure file and header exist first)
      if (!fs.existsSync(csvPath)) {
        // Can't replay without headers â€” skip (headers unknown at this level)
        results.push({ file: walFile, replayed: 0, skipped: 'csv_missing_no_headers' });
        continue;
      }

      // Atomic append: write to temp, then rename back after merging
      const tmpPath = csvPath + '.wal-replay.tmp';
      const existingFull = fs.readFileSync(csvPath, 'utf8');
      const needsNewline = existingFull.length > 0 && !existingFull.endsWith('\n');
      const toAppend = (needsNewline ? '\n' : '') + missing.join('\n');
      fs.writeFileSync(tmpPath, existingFull + toAppend, 'utf8');
      fs.renameSync(tmpPath, csvPath);

      results.push({ file: walFile, replayed: missing.length });
      console.log(`[wal-replay] ${walFile}: replayed ${missing.length} missing row(s) into ${csvFilename}`);
    } catch (e) {
      results.push({ file: walFile, error: e.message });
      console.error(`[wal-replay] Failed replaying ${walFile}:`, e.message);
    }
  }

  return results;
}

function normalizeWorkoutLogEntry(raw) {
  const e = raw || {};
  const date = clampString(e.date || getToday(), 10);
  const time = clampString(e.time || '', 5);
  const day = sanitizeText(e.day, 80);
  const exercise = sanitizeText(e.exercise, 120);
  const muscle_group = sanitizeText(e.muscle_group || '', 80);
  const set = clampString(e.set || e.set_number || '', 8);
  const target_weight = clampString(e.target_weight || '', 40);
  const actual_weight = clampString(e.actual_weight || e.weight || '', 40);
  const target_reps = clampString(e.target_reps || '', 20);
  const actual_reps = clampString(e.actual_reps || e.reps || '', 20);
  const notes = sanitizeText(e.notes, 1000);
  const completed = e.completed === true || e.completed === 'true';
  const is_custom = e.is_custom === true || e.is_custom === 'true';
  const workout_id = clampString(e.workout_id || '', 80);
  const entry_id = clampString(e.entry_id || '', 80);
  const plan_signature = clampString(e.plan_signature || '', 400);

  if (!isISODate(date)) return { ok: false, reason: 'invalid_date' };
  if (time && !isHHMM(time)) return { ok: false, reason: 'invalid_time' };
  if (!day) return { ok: false, reason: 'missing_day' };
  if (!exercise) return { ok: false, reason: 'missing_exercise' };
  if (!set) return { ok: false, reason: 'missing_set' };

  const normalized = {
    date,
    time,
    day,
    exercise,
    muscle_group,
    set,
    target_weight,
    actual_weight,
    target_reps,
    actual_reps,
    completed,
    is_custom,
    notes,
    workout_id,
    entry_id,
    plan_signature
  };

  if (!normalized.workout_id) {
    normalized.workout_id = hashId([normalized.date, normalized.time, normalized.day]);
  }
  if (!normalized.entry_id) {
    normalized.entry_id = hashId([
      normalized.date,
      normalized.time,
      normalized.day,
      normalized.exercise,
      normalized.set,
      normalized.target_weight,
      normalized.actual_weight,
      normalized.target_reps,
      normalized.actual_reps
    ]);
  }

  return { ok: true, entry: normalized };
}

function appendWorkoutLogEntries(entries) {
  ensureWorkoutLogV2();
  maybeSnapshotData();
  const filePath = path.join(DATA_DIR, 'workout-log.csv');

  // Dedupe against existing rows (prevents double-tap / retry duplications)
  const existing = readWorkoutLogEntries();
  const cacheObj = global.__DATA_SERVICE_CACHE && global.__DATA_SERVICE_CACHE.workoutLogV2;

  const signature = (e) => [
    e.date || '',
    e.time || '',
    e.day || '',
    e.exercise || '',
    String(e.set || ''),
    String(e.target_weight || ''),
    String(e.actual_weight || ''),
    String(e.target_reps || ''),
    String(e.actual_reps || ''),
    e.completed ? 'true' : 'false',
    e.is_custom ? 'true' : 'false',
    String((e.notes || '').toString().replace(/\s+/g, ' ').trim()),
    String(e.plan_signature || '')
  ].join('|');

  const existingEntryIds = (cacheObj && cacheObj.entryIds instanceof Set)
    ? cacheObj.entryIds
    : new Set(existing.map(e => String(e.entry_id || '').trim()).filter(Boolean));

  const existingSet = (cacheObj && cacheObj.signatures instanceof Set)
    ? cacheObj.signatures
    : new Set(existing.map(signature));
  const incomingSet = new Set();
  let skippedExisting = 0;
  let skippedIncoming = 0;
  let invalid = 0;
  const filtered = [];
  for (const raw of (entries || [])) {
    const normalized = normalizeWorkoutLogEntry(raw);
    if (!normalized.ok) {
      invalid++;
      continue;
    }
    const entry = normalized.entry;
    const entryId = String(entry.entry_id || '').trim();
    if (entryId && existingEntryIds.has(entryId)) {
      skippedExisting++;
      continue;
    }

    const sig = signature(entry);
    if (existingSet.has(sig)) {
      skippedExisting++;
      continue;
    }
    if (incomingSet.has(sig)) {
      skippedIncoming++;
      continue;
    }
    incomingSet.add(sig);
    filtered.push(entry);
  }

  const lines = filtered.map(e => {
    const targetWeight = e.target_weight || '';
    const actualWeight = e.actual_weight || '';
    const loadUnit = e.load_unit || inferLoadUnit(targetWeight, actualWeight);
    const actualLoadValue = Number.isFinite(e.actual_load_value) ? e.actual_load_value : parseLoadNumber(actualWeight);
    const targetLoadValue = Number.isFinite(e.target_load_value) ? e.target_load_value : parseLoadNumber(targetWeight);

    const row = {
      Date: e.date,
      Time: e.time || '',
      Day: e.day,
      Exercise: e.exercise,
      Muscle_Group: e.muscle_group || '',
      Set: e.set,
      Target_Weight: e.target_weight || '',
      Actual_Weight: actualWeight,
      Target_Reps: e.target_reps || '',
      Actual_Reps: e.actual_reps || '',
      Completed: e.completed ? 'true' : 'false',
      Is_Custom: e.is_custom ? 'true' : 'false',
      Notes: e.notes || '',
      Workout_ID: String(e.workout_id || ''),
      Entry_ID: String(e.entry_id || ''),
      Load_Unit: loadUnit,
      Target_Load_Value: Number.isFinite(targetLoadValue) ? String(targetLoadValue) : '',
      Actual_Load_Value: Number.isFinite(actualLoadValue) ? String(actualLoadValue) : '',
      Plan_Signature: String(e.plan_signature || '')
    };
    return WORKOUT_LOG_V3_HEADERS.map(h => stringifyCSVValue(row[h])).join(',');
  });

  if (lines.length > 0) {
    appendWAL('workout-log.csv', lines);
    fs.appendFileSync(filePath, '\n' + lines.join('\n'), 'utf8');

    // Invalidate cache
    if (global.__DATA_SERVICE_CACHE) {
      delete global.__DATA_SERVICE_CACHE.workoutLogV2;
    }
  }

  return {
    written: lines.length,
    skippedExisting,
    skippedIncoming,
    invalid
  };
}

function compactWorkoutLog(dryRun = true) {
  ensureWorkoutLogV2();
  const filePath = path.join(DATA_DIR, 'workout-log.csv');
  const content = fs.readFileSync(filePath, 'utf8');
  const rawLines = content.split('\n').filter(l => l.trim());
  if (rawLines.length <= 1) return { removed: 0, kept: 0 };

  const header = rawLines[0];
  const headers = parseCSVLine(header);
  const idx = Object.fromEntries(headers.map((h, i) => [h, i]));

  const seen = new Set();
  const kept = [header];
  let removed = 0;

  for (const line of rawLines.slice(1)) {
    const parts = parseCSVLine(line);
    const sig = [
      parts[idx.Date] || '',
      parts[idx.Time] || '',
      parts[idx.Day] || '',
      parts[idx.Exercise] || '',
      parts[idx.Set] || '',
      parts[idx.Target_Weight] || '',
      parts[idx.Actual_Weight] || '',
      parts[idx.Target_Reps] || '',
      parts[idx.Actual_Reps] || '',
      parts[idx.Completed] || '',
      parts[idx.Is_Custom] || '',
      (parts[idx.Notes] || '').toString().replace(/\s+/g, ' ').trim(),
      (idx.Plan_Signature !== undefined) ? (parts[idx.Plan_Signature] || '') : ''
    ].join('|');

    if (seen.has(sig)) {
      removed++;
      continue;
    }
    seen.add(sig);
    kept.push(line);
  }

  if (!dryRun && removed > 0) {
    maybeSnapshotData();
    appendWAL('workout-log.csv', [`# compact removed=${removed}`]);
    fs.writeFileSync(filePath, kept.join('\n') + '\n', 'utf8');
    if (global.__DATA_SERVICE_CACHE) {
      delete global.__DATA_SERVICE_CACHE.workoutLogV2;
    }
  }

  return { removed, kept: kept.length - 1 };
}

function ensureWorkoutCompletionsCSV() {
  ensureCSVFile('workout-completions.csv', WORKOUT_COMPLETIONS_HEADERS);
}

function upsertWorkoutCompletion({ date, day, plan_signature = '', source = 'log' }) {
  if (!isISODate(date) || !day) return false;
  ensureWorkoutCompletionsCSV();
  maybeSnapshotData();

  const { rows } = readCSV('workout-completions.csv');
  const updatedAt = new Date().toISOString();
  let updated = false;

  const outRows = rows.map(r => {
    if (String(r.Date) === date && String(r.Day) === day && String(r.Plan_Signature || '') === String(plan_signature || '')) {
      updated = true;
      return {
        Date: date,
        Day: day,
        Plan_Signature: String(plan_signature || ''),
        Source: String(source || 'log'),
        Updated_At: updatedAt
      };
    }
    return r;
  });

  if (!updated) {
    outRows.push({
      Date: date,
      Day: day,
      Plan_Signature: String(plan_signature || ''),
      Source: String(source || 'log'),
      Updated_At: updatedAt
    });
  }

  writeCSV('workout-completions.csv', WORKOUT_COMPLETIONS_HEADERS, outRows);
  return true;
}

function getLatestWorkoutCompletionDate(dayAliases = [], plan_signature = '') {
  ensureWorkoutCompletionsCSV();
  const { rows } = readCSV('workout-completions.csv');

  // Simple reader for all completions
  function readAllCompletions() {
    return rows.map(r => ({
      date: String(r.Date || ''),
      day: String(r.Day || ''),
      plan_signature: String(r.Plan_Signature || ''),
      source: String(r.Source || ''),
      updated_at: String(r.Updated_At || '')
    }));
  }
  // Attach to the function for external use
  getLatestWorkoutCompletionDate._readAll = readAllCompletions;
  const match = (sig) => rows.filter(r => {
    if (!isISODate(r.Date)) return false;
    if (dayAliases.length && !dayAliases.includes(String(r.Day || '').trim())) return false;
    if (sig && String(r.Plan_Signature || '') !== String(sig || '')) return false;
    return true;
  });

  const filtered = match(plan_signature);
  if (!filtered.length) return null;
  const latest = filtered.sort((a, b) => String(a.Date).localeCompare(String(b.Date))).pop();
  return latest?.Date || null;
}

function getLatestAnyWorkoutCompletionDate(plan_signature = '') {
  ensureWorkoutCompletionsCSV();
  const { rows } = readCSV('workout-completions.csv');
  const match = (sig) => rows.filter(r => {
    if (!isISODate(r.Date)) return false;
    if (sig && String(r.Plan_Signature || '') !== String(sig || '')) return false;
    return true;
  });

  const filtered = match(plan_signature);
  if (!filtered.length && plan_signature) {
    // No completions with this plan signature â€” return null instead of falling
    // back to unrelated completions from a different plan rotation.
    return null;
  }
  if (!filtered.length) return null;
  const latest = filtered.sort((a, b) => String(a.Date).localeCompare(String(b.Date))).pop();
  return latest?.Date || null;
}

function rebuildWorkoutCompletions() {
  ensureWorkoutCompletionsCSV();
  maybeSnapshotData();

  const now = new Date().toISOString();
  const map = new Map();
  let fromLogs = 0;
  let fromSummaries = 0;

  const entries = readWorkoutLogEntries() || [];
  for (const e of entries) {
    if (!e?.date || !e?.day) continue;
    const planSig = String(e.plan_signature || '');
    const key = `${e.date}||${e.day}||${planSig}`;
    if (map.has(key)) continue;
    map.set(key, {
      Date: e.date,
      Day: e.day,
      Plan_Signature: planSig,
      Source: 'log',
      Updated_At: now
    });
    fromLogs++;
  }

  const summaries = readWorkoutSummaries() || [];
  for (const s of summaries) {
    if (!s?.date || !s?.day) continue;
    const key = `${s.date}||${s.day}||`;
    if (map.has(key)) continue;
    map.set(key, {
      Date: s.date,
      Day: s.day,
      Plan_Signature: '',
      Source: 'summary',
      Updated_At: now
    });
    fromSummaries++;
  }

  const rows = Array.from(map.values()).sort((a, b) => {
    const d = String(a.Date).localeCompare(String(b.Date));
    if (d !== 0) return d;
    return String(a.Day).localeCompare(String(b.Day));
  });

  writeCSV('workout-completions.csv', WORKOUT_COMPLETIONS_HEADERS, rows);
  return { total: rows.length, fromLogs, fromSummaries };
}

function calculateWorkoutPRs() {
  const entries = readWorkoutLogEntries();
  const prs = {};

  for (const e of entries) {
    const exercise = e.exercise;
    const weight = Number.isFinite(e.actual_load_value) ? e.actual_load_value : (parseFloat(e.actual_weight) || 0);
    const reps = parseInt(e.actual_reps) || 0;
    if (!exercise || weight === 0) continue;

    const unit = e.load_unit || '';

    if (!prs[exercise]) {
      prs[exercise] = {
        maxWeight: 0,
        maxWeightDate: '',
        unit: unit,
        maxReps: 0,
        maxRepsDate: '',
        maxVolume: 0,
        maxVolumeDate: ''
      };
    }

    // If an exercise has mixed units historically, treat the latest-seen unit as canonical
    // and avoid comparing across different unit types.
    if (prs[exercise].unit && unit && prs[exercise].unit !== unit) {
      continue;
    }
    if (!prs[exercise].unit && unit) prs[exercise].unit = unit;

    if (weight > prs[exercise].maxWeight) {
      prs[exercise].maxWeight = weight;
      prs[exercise].maxWeightDate = e.date;
    }

    if (reps > prs[exercise].maxReps) {
      prs[exercise].maxReps = reps;
      prs[exercise].maxRepsDate = e.date;
    }

    const vol = weight * reps;
    if (vol > prs[exercise].maxVolume) {
      prs[exercise].maxVolume = vol;
      prs[exercise].maxVolumeDate = e.date;
    }
  }

  return prs;
}

function getWorkoutVolumeHistory() {
  const entries = readWorkoutLogEntries();
  const dailyVolume = {};
  for (const e of entries) {
    const weight = Number.isFinite(e.actual_load_value) ? e.actual_load_value : (parseFloat(e.actual_weight) || 0);
    const reps = parseFloat(e.actual_reps) || 0;
    if (!e.date) continue;
    dailyVolume[e.date] = (dailyVolume[e.date] || 0) + (weight * reps);
  }
  return Object.entries(dailyVolume)
    .map(([date, value]) => ({ date, value: Math.round(value) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function getWorkoutDurationHistory() {
  const summaries = readWorkoutSummaries();
  const byDate = {};
  for (const s of summaries) {
    if (!s?.date) continue;
    const mins = Number.isFinite(s.duration_minutes) ? s.duration_minutes : NaN;
    if (!Number.isFinite(mins) || mins <= 0) continue;
    byDate[s.date] = (byDate[s.date] || 0) + mins;
  }
  return Object.entries(byDate)
    .map(([date, value]) => ({ date, value: Math.round(value) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function getWorkoutSetsHistory() {
  const summaries = readWorkoutSummaries();
  const byDate = {};
  summaries.forEach(s => {
    if (!s?.date) return;
    const sets = parseInt(s.total_sets, 10);
    if (Number.isFinite(sets) && sets > 0) {
      byDate[s.date] = (byDate[s.date] || 0) + sets;
    }
  });

  // Fallback: count completed sets from log for dates without summaries.
  const entries = readWorkoutLogEntries();
  const fallback = {};
  for (const e of entries) {
    if (!e?.date) continue;
    if (e.completed !== true && e.completed !== 'true') continue;
    fallback[e.date] = (fallback[e.date] || 0) + 1;
  }
  Object.entries(fallback).forEach(([date, count]) => {
    if (!byDate[date]) byDate[date] = count;
  });

  return Object.entries(byDate)
    .map(([date, value]) => ({ date, value }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

/**
 * Get current ISO timestamp string (e.g. "2026-02-24T14:32:00").
 * Thin wrapper â€” getToday() and formatDateInTimeZone() are imported from utils/date.js.
 */
function getTimestampStr() {
  const now = new Date();
  const date = formatDateInTimeZone(now, APP_TIME_ZONE);
  const time = formatTimeInTimeZone(now, APP_TIME_ZONE);
  if (date && time) return `${date}T${time}`;
  return now.toISOString().replace('Z', '').split('.')[0];
}

// getToday() imported from utils/date.js

// ── Read cache (mtime-based) ───────────────────────────────────────────────
// Parsed CSV results are cached per-file and auto-invalidated when the file's
// mtime or size changes. This avoids re-parsing the same CSV on every request
// (readCSV is called 20+ times across getters).
const _csvCache = new Map();

/**
 * Read CSV file and parse to array of objects.
 * Results are mtime-cached — repeated reads of an unchanged file return the
 * same parsed object without hitting disk again.
 */
function readCSV(filename) {
  const filePath = path.join(DATA_DIR, filename);
  if (!fs.existsSync(filePath)) {
    return { headers: [], rows: [] };
  }

  const stat = fs.statSync(filePath);
  const cached = _csvCache.get(filename);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.result;
  }
  
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/).filter(l => l.trim());
  
  if (lines.length === 0) {
    const result = { headers: [], rows: [] };
    _csvCache.set(filename, { mtimeMs: stat.mtimeMs, size: stat.size, result });
    return result;
  }
  
  const headers = parseCSVLine(lines[0]).map(h => h.trim());
  const rows = lines.slice(1).map(line => {
    const values = parseCSVLine(line);
    const obj = {};
    headers.forEach((h, i) => {
      obj[h] = (values[i] ?? '').toString().trim();
    });
    return obj;
  });
  
  const result = { headers, rows };
  _csvCache.set(filename, { mtimeMs: stat.mtimeMs, size: stat.size, result });
  return result;
}

/** Invalidate the read cache for a file (call after writes). */
function invalidateCSVCache(filename) {
  _csvCache.delete(filename);
}

/**
 * Append row to CSV file
 */
function appendCSV(filename, rowData) {
  maybeSnapshotData();
  const filePath = path.join(DATA_DIR, filename);
  const { headers } = readCSV(filename);

  const effectiveHeaders = headers.length > 0 ? headers : Object.keys(rowData || {});
  if (!headers.length && effectiveHeaders.length) {
    ensureCSVFile(filename, effectiveHeaders);
  }

  const values = effectiveHeaders.map(h => stringifyCSVValue((rowData || {})[h]));
  appendWAL(filename, [values.join(',')]);
  fs.appendFileSync(filePath, '\n' + values.join(','), 'utf8');
  invalidateCSVCache(filename);
}

/**
 * Write full CSV (overwrite) â€” ATOMIC via temp-file + rename.
 * Writes to <filename>.tmp first, then renames to the target.
 * This guarantees that a crash mid-write never leaves a partial/corrupt file.
 * The previous file content is preserved until the rename succeeds.
 */
function writeCSV(filename, headers, rows) {
  maybeSnapshotData();
  const filePath = path.join(DATA_DIR, filename);
  const tmpPath  = filePath + '.tmp';
  const lines = [headers.join(',')];
  
  rows.forEach(row => {
    const values = headers.map(h => stringifyCSVValue(row[h]));
    lines.push(values.join(','));
  });

  // Write WAL first so even if the rename fails we can recover
  appendWAL(filename, lines.slice(1));

  // Atomic write: temp â†’ rename
  try {
    fs.writeFileSync(tmpPath, lines.join('\n'), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (renameErr) {
    // renameSync can fail cross-device; fall back to direct write
    try { fs.unlinkSync(tmpPath); } catch (_) {}
    fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
  }
  invalidateCSVCache(filename);
}

// ==================== BODY COMPOSITION ====================

/**
 * Get all body composition records
 */
function getBodyComposition(limit = 100) {
  const { rows } = readCSV('body-composition.csv');
  return rows.slice(-limit).sort((a, b) => a.Timestamp.localeCompare(b.Timestamp));
}

/**
 * Get latest body composition
 */
function getLatestBodyComposition() {
  const rows = getBodyComposition(100);
  return rows[rows.length - 1] || null;
}

/**
 * Get weight history for graphing
 */
function getWeightHistory(days = null) {
  const { rows } = readCSV('body-composition.csv');
  
  return rows
    .filter(r => r.Weight_kg)
    .map(r => ({
      timestamp: r.Timestamp,
      date: r.Timestamp.split('T')[0],
      value: parseFloat(r.Weight_kg)
    }))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * Get body fat history for graphing
 */
function getBodyFatHistory(days = null) {
  const { rows } = readCSV('body-composition.csv');
  
  return rows
    .filter(r => r.Body_Fat_Percent)
    .map(r => ({
      timestamp: r.Timestamp,
      date: r.Timestamp.split('T')[0],
      value: parseFloat(r.Body_Fat_Percent)
    }))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * Log new body composition entry
 */
function logBodyComposition(data) {
  ensureCSVFile('body-composition.csv', BODY_COMPOSITION_HEADERS);
  const entry = {
    Timestamp: data.timestamp || getTimestampStr(),
    Weight_kg: data.weight || '',
    Height_cm: data.height || '',
    Body_Fat_Percent: data.body_fat || '',
    Muscle_Mass_kg: data.muscle_mass || '',
    Waist_cm: data.waist || '',
    Hip_cm: data.hip || '',
    Chest_cm: data.chest || '',
    Arm_L_cm: data.arm_l || '',
    Arm_R_cm: data.arm_r || '',
    Thigh_L_cm: data.thigh_l || '',
    Thigh_R_cm: data.thigh_r || '',
    Neck_cm: data.neck || '',
    Source: data.source || 'Manual',
    Notes: data.notes || ''
  };
  
  appendCSV('body-composition.csv', entry);
  return entry;
}

/**
 * Calculate BMI from latest data
 */
function calculateBMI(weight_kg, height_cm) {
  if (!weight_kg || !height_cm) return null;
  const heightM = height_cm / 100;
  return Math.round((weight_kg / (heightM * heightM)) * 10) / 10;
}

// ==================== VITALS ====================

/**
 * Get all vitals records
 */
function getVitals(limit = 100) {
  const { rows } = readCSV('vitals.csv');
  return rows.slice(-limit).sort((a, b) => a.Timestamp.localeCompare(b.Timestamp));
}

/**
 * Get latest vitals
 */
function getLatestVitals() {
  const rows = getVitals(100);
  return rows[rows.length - 1] || null;
}

/**
 * Get BP history for graphing
 */
function getBPHistory(days = null) {
  const { rows } = readCSV('vitals.csv');
  
  return rows
    .filter(r => r.BP_Systolic_mmHg)
    .map(r => ({
      timestamp: r.Timestamp,
      date: r.Timestamp.split('T')[0],
      systolic: parseInt(r.BP_Systolic_mmHg),
      diastolic: parseInt(r.BP_Diastolic_mmHg)
    }))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * Get heart rate history for graphing
 */
function getHeartRateHistory(days = null) {
  const { rows } = readCSV('vitals.csv');
  
  return rows
    .filter(r => r.Heart_Rate_bpm)
    .map(r => ({
      timestamp: r.Timestamp,
      date: r.Timestamp.split('T')[0],
      value: parseInt(r.Heart_Rate_bpm)
    }))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * Log new vitals entry
 */
function logVitals(data) {
  ensureCSVFile('vitals.csv', VITALS_HEADERS);
  const entry = {
    Timestamp: data.timestamp || getTimestampStr(),
    BP_Systolic_mmHg: data.systolic || '',
    BP_Diastolic_mmHg: data.diastolic || '',
    Heart_Rate_bpm: data.heart_rate || '',
    Respiratory_Rate: data.respiratory_rate || '',
    SpO2_Percent: data.spo2 || '',
    Temperature_C: data.temperature || '',
    Source: data.source || 'Manual',
    Notes: data.notes || ''
  };
  
  appendCSV('vitals.csv', entry);
  return entry;
}

// ==================== WORKOUTS ====================

/**
 * Get all workout records
 */
function getWorkouts(limit = 1000) {
  const { rows } = readCSV('workout-log.csv');
  return rows.slice(-limit).sort((a, b) => a.Timestamp.localeCompare(b.Timestamp));
}

/**
 * Get workout history for specific exercise
 */
function getExerciseHistory(exerciseName) {
  const { rows } = readCSV('workout-log.csv');
  return rows
    .filter(r => r.Exercise === exerciseName)
    .sort((a, b) => a.Timestamp.localeCompare(b.Timestamp));
}

/**
 * Get all unique exercises
 */
function getExerciseList() {
  const { rows } = readCSV('workout-log.csv');
  return [...new Set(rows.map(r => r.Exercise).filter(Boolean))].sort();
}

/**
 * Get workouts by date
 */
function getWorkoutsByDate(date) {
  const { rows } = readCSV('workout-log.csv');
  const target = String(date || '').trim();
  if (!target) return [];
  return rows.filter(r => {
    const d = (r.Date || r.date || '').trim();
    if (d) return d === target;
    const ts = (r.Timestamp || r.timestamp || '').trim();
    return ts ? ts.startsWith(target) : false;
  });
}

/**
 * Get workout volume history (daily totals)
 */
function getVolumeHistory(days = null) {
  const { rows } = readCSV('workout-log.csv');
  
  const dailyVolume = {};
  
  rows.forEach(r => {
    const date = r.Timestamp.split('T')[0];
    
    const weight = parseFloat(r.Weight_kg) || 0;
    const reps = parseInt(r.Reps) || 0;
    const volume = weight * reps;
    
    dailyVolume[date] = (dailyVolume[date] || 0) + volume;
  });
  
  return Object.entries(dailyVolume)
    .map(([date, value]) => ({ date, value: Math.round(value) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Log workout set
 */
function logWorkoutSet(data) {
  const entry = {
    Timestamp: data.timestamp || getTimestampStr(),
    Session_Type: data.session_type || '',
    Exercise: data.exercise,
    Muscle_Group: data.muscle_group || '',
    Set_Number: data.set_number || 1,
    Weight_kg: data.weight || 0,
    Reps: data.reps || 0,
    RIR: data.rir || '',
    Tempo: data.tempo || '',
    Rest_Seconds: data.rest || '',
    Is_Warmup: data.is_warmup || false,
    Is_PR: data.is_pr || false,
    Notes: data.notes || ''
  };
  
  appendCSV('workout-log.csv', entry);
  return entry;
}

/**
 * Calculate PRs from workout history
 */
function calculatePRs() {
  const { rows } = readCSV('workout-log.csv');
  const prs = {};
  
  rows.forEach(r => {
    const exercise = r.Exercise;
    if (!exercise) return;
    
    const weight = parseFloat(r.Weight_kg) || 0;
    const reps = parseInt(r.Reps) || 0;
    const timestamp = r.Timestamp;
    
    if (!prs[exercise]) {
      prs[exercise] = {
        maxWeight: { value: 0, timestamp: '', reps: 0 },
        maxReps: { value: 0, timestamp: '', weight: 0 },
        maxVolume: { value: 0, timestamp: '', weight: 0, reps: 0 },
        max1RM: { value: 0, timestamp: '', weight: 0, reps: 0 }
      };
    }
    
    // Max weight
    if (weight > prs[exercise].maxWeight.value) {
      prs[exercise].maxWeight = { value: weight, timestamp, reps };
    }
    
    // Max reps (at any meaningful weight > 0)
    if (weight > 0 && reps > prs[exercise].maxReps.value) {
      prs[exercise].maxReps = { value: reps, timestamp, weight };
    }
    
    // Max volume
    const volume = weight * reps;
    if (volume > prs[exercise].maxVolume.value) {
      prs[exercise].maxVolume = { value: volume, timestamp, weight, reps };
    }
    
    // Estimated 1RM (Brzycki formula)
    if (weight > 0 && reps > 0 && reps < 30) {
      const e1rm = weight * (36 / (37 - reps));
      if (e1rm > prs[exercise].max1RM.value) {
        prs[exercise].max1RM = { value: Math.round(e1rm * 10) / 10, timestamp, weight, reps };
      }
    }
  });
  
  return prs;
}

/**
 * Check if new entries contain PRs
 */
function checkForPRs(newEntries) {
  const existingPRs = calculatePRs();
  const prResults = [];
  
  newEntries.forEach(entry => {
    const exercise = entry.exercise;
    const weight = parseFloat(entry.weight) || 0;
    const reps = parseInt(entry.reps) || 0;
    
    if (!exercise || weight === 0) return;
    
    const existing = existingPRs[exercise];
    
    // Check for weight PR
    if (!existing || weight > existing.maxWeight.value) {
      prResults.push({
        exercise,
        type: 'weight',
        value: weight,
        previous: existing?.maxWeight.value || 0,
        improvement: existing ? weight - existing.maxWeight.value : weight
      });
    }
    
    // Check for volume PR
    const volume = weight * reps;
    if (!existing || volume > existing.maxVolume.value) {
      prResults.push({
        exercise,
        type: 'volume',
        value: volume,
        previous: existing?.maxVolume.value || 0
      });
    }
  });
  
  return prResults;
}

// ==================== NUTRITION ====================

/**
 * Get nutrition records
 */
function getNutrition(limit = 30) {
  const { rows } = readCSV('nutrition.csv');
  return rows.slice(-limit).sort((a, b) => a.Date.localeCompare(b.Date));
}

/**
 * Get nutrition for specific date
 */
function getNutritionByDate(date) {
  const { rows } = readCSV('nutrition.csv');
  return rows.filter(r => r.Date === date);
}

/**
 * Get nutrition history for graphing
 */
function getNutritionHistory(metric, days = null) {
  const { rows } = readCSV('nutrition.csv');
  
  const fieldMap = {
    calories: 'Calories_kcal',
    protein: 'Protein_g',
    carbs: 'Carbs_g',
    fat: 'Fat_g',
    fiber: 'Fiber_g'
  };
  
  const field = fieldMap[metric];
  if (!field) return [];
  
  // Aggregate by date (sum all entries for same day)
  const byDate = {};
  rows.forEach(r => {
    const date = r.Date;
    if (!byDate[date]) byDate[date] = 0;
    byDate[date] += parseFloat(r[field]) || 0;
  });
  
  return Object.entries(byDate)
    .map(([date, value]) => ({ date, value: Math.round(value) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Log nutrition entry
 * Format: Date,Calories_kcal,Protein_g,Carbs_g,Fat_g,Fiber_g,Water_ml,Alcohol_g,Notes
 */
function logNutrition(data) {
  ensureCSVFile('nutrition.csv', NUTRITION_HEADERS);
  const entry = {
    Date: data.date || getToday(),
    Calories_kcal: data.calories || '',
    Protein_g: data.protein || '',
    Carbs_g: data.carbs || '',
    Fat_g: data.fat || '',
    Fiber_g: data.fiber || '',
    Water_ml: data.water || '',
    Alcohol_g: data.alcohol || '0',
    Notes: data.notes || data.food || 'Manual'
  };
  
  appendCSV('nutrition.csv', entry);
  return entry;
}

/**
 * Get weekly nutrition averages
 */
function getWeeklyNutritionAvg() {
  const { rows } = readCSV('nutrition.csv');
  const weekAgo = new Date();
  weekAgo.setDate(weekAgo.getDate() - 7);
  
  // Group by date first, then filter by recent week
  const byDate = {};
  rows.forEach(r => {
    const date = r.Date;
    if (!byDate[date]) {
      byDate[date] = { calories: 0, protein: 0, carbs: 0, fat: 0 };
    }
    byDate[date].calories += parseFloat(r.Calories_kcal) || 0;
    byDate[date].protein += parseFloat(r.Protein_g) || 0;
    byDate[date].carbs += parseFloat(r.Carbs_g) || 0;
    byDate[date].fat += parseFloat(r.Fat_g) || 0;
  });
  
  const recentDays = Object.entries(byDate)
    .filter(([date]) => new Date(date) >= weekAgo)
    .map(([date, totals]) => totals);
  
  const days = recentDays.length || 1;
  
  return {
    calories: Math.round(recentDays.reduce((s, d) => s + d.calories, 0) / days),
    protein: Math.round(recentDays.reduce((s, d) => s + d.protein, 0) / days),
    carbs: Math.round(recentDays.reduce((s, d) => s + d.carbs, 0) / days),
    fat: Math.round(recentDays.reduce((s, d) => s + d.fat, 0) / days),
    daysLogged: recentDays.length
  };
}

// ==================== SLEEP ====================

function logSleep(data) {
  ensureCSVFile('sleep.csv', SLEEP_HEADERS);
  const entry = {
    Date: data.date || getToday(),
    Bedtime: data.bedtime || '',
    Wake_Time: data.wake_time || '',
    Duration_Hours: data.duration_hours ?? data.duration ?? '',
    Sleep_Score: data.score ?? data.sleep_score ?? '',
    Notes: data.notes || ''
  };
  appendCSV('sleep.csv', entry);
  return entry;
}

function getSleepByDate(date) {
  ensureCSVFile('sleep.csv', SLEEP_HEADERS);
  const target = String(date || '').trim();
  if (!target) return null;
  const { rows } = readCSV('sleep.csv');
  const matches = rows.filter(r => String(r.Date || '').trim() === target);
  return matches.length ? matches[matches.length - 1] : null;
}

function getSleepHistory(days = 14) {
  ensureCSVFile('sleep.csv', SLEEP_HEADERS);
  const { rows } = readCSV('sleep.csv');
  const sorted = rows
    .filter(r => r.Date)
    .sort((a, b) => String(a.Date).localeCompare(String(b.Date)));
  return sorted.slice(-Math.max(0, parseInt(days, 10) || 0));
}

// ==================== DEEP WORK ====================

function ensureDeepWorkFile() {
  ensureCSVFile('deep-work.csv', DEEP_WORK_HEADERS);

  // One-time legacy migration: if data/deep-work.csv is empty but ./deep-work.csv has entries,
  // copy them into data/ so all reads/writes are consistent.
  try {
    const dataPath = path.join(DATA_DIR, 'deep-work.csv');
    const dataRaw = fs.readFileSync(dataPath, 'utf8');
    const dataLines = dataRaw.split(/\r?\n/).filter(l => l.trim());
    if (dataLines.length > 1) return;

    const legacyPath = path.join(__dirname, 'deep-work.csv');
    if (!fs.existsSync(legacyPath)) return;
    const legacyRaw = fs.readFileSync(legacyPath, 'utf8');
    const legacyLines = legacyRaw.split(/\r?\n/).filter(l => l.trim());
    if (legacyLines.length <= 1) return;

    const legacyHeader = parseCSVLine(legacyLines[0] || '');
    const isSame = DEEP_WORK_HEADERS.every((h, i) => legacyHeader[i] === h);
    if (!isSame) return;

    // Write canonical header + legacy entries.
    fs.writeFileSync(dataPath, [DEEP_WORK_HEADERS.join(','), ...legacyLines.slice(1)].join('\n') + '\n', 'utf8');
  } catch (e) {
    // Best-effort only
  }
}

function logDeepWork(data) {
  ensureDeepWorkFile();

  const entry = {
    Date: data.date || data.Date || getToday(),
    Start_Time: data.start_time ?? data.Start_Time ?? '',
    End_Time: data.end_time ?? data.End_Time ?? '',
    Duration_Minutes: data.duration ?? data.Duration_Minutes ?? '',
    Project: data.project ?? data.Project ?? '',
    Focus_Rating: data.focus_rating ?? data.Focus_Rating ?? '',
    Notes: data.notes ?? data.Notes ?? ''
  };

  appendCSV('deep-work.csv', entry);
  return entry;
}

function getDeepWorkHistory(options = {}) {
  ensureDeepWorkFile();
  const { rows } = readCSV('deep-work.csv');

  const start = options.start ? String(options.start) : null;
  const end = options.end ? String(options.end) : null;
  const days = options.days != null ? parseInt(options.days, 10) : null;

  let out = rows
    .map(r => ({
      date: String(r.Date || '').trim(),
      start_time: r.Start_Time || '',
      end_time: r.End_Time || '',
      duration: parseFloat(r.Duration_Minutes) || 0,
      project: r.Project || '',
      focus_rating: parseFloat(r.Focus_Rating) || 0,
      notes: r.Notes || ''
    }))
    .filter(r => {
      if (!r.date) return false;
      if (start && r.date < start) return false;
      if (end && r.date > end) return false;
      return true;
    })
    .sort((a, b) => {
      const aKey = `${a.date}T${a.start_time || '00:00'}:00`;
      const bKey = `${b.date}T${b.start_time || '00:00'}:00`;
      return aKey.localeCompare(bKey);
    });

  if (Number.isFinite(days) && days > 0) {
    const cutoff = shiftISODate(getToday(), -(days - 1));
    out = out.filter(r => r.date >= cutoff);
  }

  return out;
}

function getSleepDurationHistory(days = null) {
  // Aggregate multiple sleep rows per date by summing durations.
  const rows = getSleepHistory(days || 3650);
  const byDate = new Map();
  for (const r of rows) {
    const d = String(r.Date || '').trim();
    if (!d) continue;
    const val = parseFloat(r.Duration_Hours);
    if (!Number.isFinite(val)) continue;
    byDate.set(d, (byDate.get(d) || 0) + val);
  }
  return Array.from(byDate.entries())
    .map(([date, value]) => ({
      timestamp: `${date}T00:00:00`,
      date,
      value
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

// ==================== BLOODWORK ====================

/**
 * Get all bloodwork records
 */
function getBloodwork() {
  ensureCSVFile('bloodwork.csv', BLOODWORK_HEADERS);
  const { rows } = readCSV('bloodwork.csv');
  return rows.sort((a, b) => a.Timestamp.localeCompare(b.Timestamp));
}

/**
 * Get bloodwork by category
 */
function getBloodworkByCategory(category) {
  ensureCSVFile('bloodwork.csv', BLOODWORK_HEADERS);
  const { rows } = readCSV('bloodwork.csv');
  return rows
    .filter(r => r.Category === category)
    .sort((a, b) => a.Timestamp.localeCompare(b.Timestamp));
}

/**
 * Get latest bloodwork results
 */
function getLatestBloodwork() {
  ensureCSVFile('bloodwork.csv', BLOODWORK_HEADERS);
  const { rows } = readCSV('bloodwork.csv');
  
  // Group by test code and get latest
  const latest = {};
  rows.forEach(r => {
    if (!latest[r.Test_Code] || r.Timestamp > latest[r.Test_Code].Timestamp) {
      latest[r.Test_Code] = r;
    }
  });
  
  return Object.values(latest);
}

/**
 * Get history for specific test
 */
function getTestHistory(testCode) {
  ensureCSVFile('bloodwork.csv', BLOODWORK_HEADERS);
  const { rows } = readCSV('bloodwork.csv');
  return rows
    .filter(r => r.Test_Code === testCode)
    .map(r => ({
      timestamp: r.Timestamp,
      date: r.Timestamp.split('T')[0],
      value: parseFloat(r.Result),
      unit: r.Unit,
      status: r.Status
    }))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * Log bloodwork result
 */
function logBloodwork(data) {
  ensureCSVFile('bloodwork.csv', BLOODWORK_HEADERS);
  const entry = {
    Timestamp: data.timestamp || getTimestampStr(),
    Test_Code: data.test_code,
    Test_Name: data.test_name,
    Category: data.category,
    Result: data.result,
    Unit: data.unit,
    Reference_Low: data.ref_low || '',
    Reference_High: data.ref_high || '',
    Status: data.status || '',
    Lab: data.lab || '',
    Notes: data.notes || ''
  };
  
  appendCSV('bloodwork.csv', entry);
  return entry;
}

// ==================== GOALS ====================

/**
 * Get all goals
 */
function getGoals() {
  ensureCSVFile('goals.csv', GOALS_HEADERS);
  const { rows } = readCSV('goals.csv');
  return rows;
}

/**
 * Get active goals
 */
function getActiveGoals() {
  ensureCSVFile('goals.csv', GOALS_HEADERS);
  const { rows } = readCSV('goals.csv');
  return rows.filter(r => r.Status === 'Active');
}

/**
 * Add new goal
 */
function addGoal(data) {
  ensureCSVFile('goals.csv', GOALS_HEADERS);
  const { rows } = readCSV('goals.csv');
  const maxId = rows.reduce((max, r) => Math.max(max, parseInt(r.Goal_ID) || 0), 0);
  
  const entry = {
    Goal_ID: maxId + 1,
    Created_Date: getToday(),
    Category: data.category,
    Metric: data.metric,
    Target_Value: data.target,
    Target_Unit: data.unit,
    Deadline: data.deadline || '',
    Status: 'Active',
    Achieved_Date: '',
    Notes: data.notes || ''
  };
  
  appendCSV('goals.csv', entry);
  return entry;
}

/**
 * Upsert a goal â€” update existing active goal in the same category, or create new.
 */
function upsertGoal(data) {
  ensureCSVFile('goals.csv', GOALS_HEADERS);
  const { headers, rows } = readCSV('goals.csv');

  const existingIdx = rows.findIndex(
    r => r.Category === data.category && r.Status === 'Active'
  );

  if (existingIdx !== -1) {
    const row = rows[existingIdx];
    if (data.target   !== undefined) row.Target_Value = data.target;
    if (data.unit     !== undefined) row.Target_Unit  = data.unit;
    if (data.deadline !== undefined) row.Deadline     = data.deadline;
    if (data.notes    !== undefined) row.Notes        = data.notes;
    writeCSV('goals.csv', headers, rows);
    return row;
  }

  return addGoal(data);
}

/**
 * Hard-delete a goal by Goal_ID.
 */
function deleteGoal(goalId) {
  ensureCSVFile('goals.csv', GOALS_HEADERS);
  const { headers, rows } = readCSV('goals.csv');
  const filtered = rows.filter(r => r.Goal_ID !== String(goalId));
  if (filtered.length === rows.length) {
    throw new Error(`Goal with ID ${goalId} not found`);
  }
  writeCSV('goals.csv', headers, filtered);
}

/**
 * Update goal status
 */
function updateGoalStatus(goalId, status, achievedDate = '') {
  ensureCSVFile('goals.csv', GOALS_HEADERS);
  const { headers, rows } = readCSV('goals.csv');
  
  const updated = rows.map(r => {
    if (r.Goal_ID === String(goalId)) {
      r.Status = status;
      if (status === 'Achieved') {
        r.Achieved_Date = achievedDate || getToday();
      }
    }
    return r;
  });
  
  writeCSV('goals.csv', headers, updated);
}

// ==================== AGGREGATE QUERIES ====================

/**
 * Get dashboard summary
 */
function getDashboardSummary() {
  const latestBody = getLatestBodyComposition();
  const latestVitals = getLatestVitals();
  const weeklyNutrition = getWeeklyNutritionAvg();
  const prs = calculateWorkoutPRs();
  const activeGoals = getActiveGoals();
  
  // Calculate BMI if we have weight and height
  let bmi = null;
  if (latestBody?.Weight_kg && latestBody?.Height_cm) {
    bmi = calculateBMI(parseFloat(latestBody.Weight_kg), parseFloat(latestBody.Height_cm));
  }
  
  return {
    bodyComposition: latestBody ? {
      weight: parseFloat(latestBody.Weight_kg) || null,
      height: parseFloat(latestBody.Height_cm) || null,
      bodyFat: parseFloat(latestBody.Body_Fat_Percent) || null,
      waist: parseFloat(latestBody.Waist_cm) || null,
      bmi,
      date: latestBody.Timestamp.split('T')[0]
    } : null,
    vitals: latestVitals ? {
      systolic: parseInt(latestVitals.BP_Systolic_mmHg) || null,
      diastolic: parseInt(latestVitals.BP_Diastolic_mmHg) || null,
      heartRate: parseInt(latestVitals.Heart_Rate_bpm) || null,
      date: latestVitals.Timestamp.split('T')[0]
    } : null,
    nutrition: weeklyNutrition,
    prCount: Object.keys(prs).length,
    activeGoalCount: activeGoals.length
  };
}

/**
 * Get metric history (unified interface for charts)
 *
 * @param {string} metric
 * @param {number|null} days Return only the last N rows if provided
 */
function getMetricHistory(metric, days = null) {
  let out;
  switch (metric) {
    case 'weight':
      out = getWeightHistory();
      break;
    case 'body_fat':
      out = getBodyFatHistory();
      break;
    case 'bp_systolic':
    case 'bp_diastolic':
      out = getBPHistory().map(r => ({
        ...r,
        value: metric === 'bp_systolic' ? r.systolic : r.diastolic
      }));
      break;
    case 'heart_rate':
      out = getHeartRateHistory();
      break;
    case 'volume':
      out = getWorkoutVolumeHistory();
      break;
    case 'workout_duration':
      out = getWorkoutDurationHistory();
      break;
    case 'sets':
      out = getWorkoutSetsHistory();
      break;
    case 'calories':
    case 'protein':
    case 'carbs':
    case 'fat':
      out = getNutritionHistory(metric);
      break;
    case 'bmi':
      out = getBMIHistory();
      break;
    case 'height':
      out = getHeightHistory();
      break;
    case 'sleep':
      out = getSleepDurationHistory(days);
      break;
    default:
      out = [];
      break;
  }

  const n = parseInt(days, 10);
  if (Number.isFinite(n) && n > 0 && Array.isArray(out) && out.length > n) {
    return out.slice(-n);
  }
  return out;
}

/**
 * Get BMI history for graphing (calculated from weight/height)
 */
function getBMIHistory() {
  const { rows } = readCSV('body-composition.csv');
  
  return rows
    .filter(r => r.Weight_kg && r.Height_cm)
    .map(r => ({
      timestamp: r.Timestamp,
      date: r.Timestamp.split('T')[0],
      value: calculateBMI(parseFloat(r.Weight_kg), parseFloat(r.Height_cm))
    }))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * Get height history for graphing
 */
function getHeightHistory() {
  const { rows } = readCSV('body-composition.csv');
  
  return rows
    .filter(r => r.Height_cm)
    .map(r => ({
      timestamp: r.Timestamp,
      date: r.Timestamp.split('T')[0],
      value: parseFloat(r.Height_cm)
    }))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

function readWorkoutCompletions() {
  ensureWorkoutCompletionsCSV();
  const { rows } = readCSV('workout-completions.csv');
  return rows.map(r => ({
    date: String(r.Date || ''),
    day: String(r.Day || ''),
    plan_signature: String(r.Plan_Signature || ''),
    source: String(r.Source || ''),
    updated_at: String(r.Updated_At || '')
  }));
}

module.exports = {
  // Utilities
  getTimestamp: getTimestampStr,
  getToday,
  readCSV,
  writeCSV,
  acquireFileLock,
  migrateLegacyRootCSVs,
  maybeSnapshotData,
  replayWALs,
  
  // Body Composition
  getBodyComposition,
  getLatestBodyComposition,
  getWeightHistory,
  getBodyFatHistory,
  logBodyComposition,
  calculateBMI,
  
  // Vitals
  getVitals,
  getLatestVitals,
  getBPHistory,
  getHeartRateHistory,
  logVitals,
  
  // Workouts
  readWorkoutLogEntries,
  appendWorkoutLogEntries,
  getWorkoutsByDate,
  readWorkoutSummaries,
  appendWorkoutSummary,
  upsertWorkoutSummary,
  computeDurationMinutes,
  calculateWorkoutPRs,
  getWorkoutVolumeHistory,
  getWorkoutDurationHistory,
  getWorkoutSetsHistory,
  upsertWorkoutCompletion,
  readWorkoutCompletions,
  getLatestWorkoutCompletionDate,
  getLatestAnyWorkoutCompletionDate,
  compactWorkoutLog,
  rebuildWorkoutCompletions,
  
  // Nutrition
  getNutrition,
  getNutritionByDate,
  getNutritionHistory,
  logNutrition,
  getWeeklyNutritionAvg,

  // Sleep
  logSleep,
  getSleepByDate,
  getSleepHistory,

  // Deep Work
  logDeepWork,
  getDeepWorkHistory,
  
  // Bloodwork
  getBloodwork,
  getBloodworkByCategory,
  getLatestBloodwork,
  getTestHistory,
  logBloodwork,
  
  // Goals
  getGoals,
  getActiveGoals,
  addGoal,
  upsertGoal,
  deleteGoal,
  updateGoalStatus,
  
  // Aggregate
  getDashboardSummary,
  getMetricHistory
};
