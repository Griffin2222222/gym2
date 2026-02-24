#!/usr/bin/env node
/**
 * backup-data.js
 *
 * Creates a timestamped snapshot of all data files before potentially
 * destructive git operations (checkout, pull, merge, reset).
 *
 * Usage:
 *   node scripts/backup-data.js [label]
 *
 * Snapshots land in: data/_snapshots/pre-<label>-<timestamp>/
 *
 * This script is also called by git hooks in .git/hooks/
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const SNAPSHOTS_DIR = path.join(DATA_DIR, '_snapshots');

function run() {
  const label = process.argv[2] || 'manual';
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const snapshotDir = path.join(SNAPSHOTS_DIR, `pre-${label}-${ts}`);

  if (!fs.existsSync(DATA_DIR)) {
    console.log('[backup-data] data/ directory not found — nothing to back up');
    process.exit(0);
  }

  fs.mkdirSync(snapshotDir, { recursive: true });

  const files = fs.readdirSync(DATA_DIR, { withFileTypes: true });
  let count = 0;
  for (const ent of files) {
    if (!ent.isFile()) continue;
    if (!ent.name.endsWith('.csv') && !ent.name.endsWith('.json')) continue;
    const src = path.join(DATA_DIR, ent.name);
    const dest = path.join(snapshotDir, ent.name);
    fs.copyFileSync(src, dest);
    count++;
  }

  // Also count rows in workout-log for quick sanity check
  const wlPath = path.join(DATA_DIR, 'workout-log.csv');
  let wlRows = '?';
  try {
    wlRows = fs.readFileSync(wlPath, 'utf8').split('\n').filter(l => l.trim()).length - 1;
  } catch (_) {}

  console.log(`[backup-data] Snapshot saved: ${path.relative(ROOT, snapshotDir)}`);
  console.log(`[backup-data] ${count} files backed up | workout-log: ${wlRows} rows`);
}

run();
