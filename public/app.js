// ==================== THEME ====================
const THEME_PREF_KEY = 'gym_theme_preference';

// App-wide timezone: auto-detected from the user's browser.
// Falls back to UTC if detection fails.
const APP_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

// Avoid using toISOString().split('T')[0] for UI dates (UTC drift).
function getAppISODate(input = new Date()) {
  try {
    const d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: APP_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(d);
  } catch (e) {
    const d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
}

function shiftISODate(dateStr, deltaDays) {
  if (!dateStr) return getAppISODate(new Date());
  const [y, m, d] = String(dateStr).split('-').map(n => parseInt(n, 10));
  if (!y || !m || !d) return getAppISODate(new Date());
  // Use UTC noon to avoid DST edge cases.
  const baseMs = Date.UTC(y, m - 1, d, 12, 0, 0);
  const shifted = new Date(baseMs + (deltaDays || 0) * 86400000);
  return getAppISODate(shifted);
}

function getSystemTheme() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getThemePreference() {
  return localStorage.getItem(THEME_PREF_KEY) || 'dark';
}

function getEffectiveTheme(pref) {
  return pref === 'system' ? getSystemTheme() : pref;
}

function applyTheme(pref) {
  const effective = getEffectiveTheme(pref);
  document.documentElement.dataset.theme = effective;
  document.documentElement.dataset.themePref = pref;

  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute('content', effective === 'dark' ? '#000000' : '#ffffff');
}

function updateThemeUI() {
  const pref = getThemePreference();
  document.querySelectorAll('.theme-btn').forEach(btn => {
    btn.classList.toggle('selected', btn.dataset.theme === pref);
  });
}

function setThemePreference(pref) {
  localStorage.setItem(THEME_PREF_KEY, pref);
  applyTheme(pref);
  updateThemeUI();
  rebuildChartColors();
}

// Default to dark unless user chose otherwise
applyTheme(getThemePreference());

// Keep in sync when in System mode
try {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (getThemePreference() === 'system') {
      applyTheme('system');
      rebuildChartColors();
    }
  });
} catch (e) {
  // Safari < 14 fallback not needed for core functionality
}

function isDarkTheme() {
  return document.documentElement.dataset.theme === 'dark';
}

let chartColors = null;
function rebuildChartColors() {
  const dark = isDarkTheme();
  chartColors = {
    grid: dark ? '#2e2e2e' : '#f5f5f5',
    ticks: dark ? '#8c8c8c' : '#757575',
    gold: '#d4a82c',
    goldAlpha: dark ? 'rgba(212, 168, 44, 0.12)' : 'rgba(212, 168, 44, 0.18)',
    grey: dark ? '#6b6b6b' : '#525252',
    background: dark ? '#1a1a1a' : '#ffffff'
  };
}

rebuildChartColors();

// Set global Chart.js defaults for crisp rendering on all screens
if (typeof Chart !== 'undefined') {
  Chart.defaults.devicePixelRatio = Math.max(window.devicePixelRatio || 1, 2);
}

// Global state
let currentDay = '';
let workoutData = [];
let customExercises = [];
let currentPlanSignature = '';
const _planChangeSkipAutoJump = new Set();
let allPRs = {}; // Store all PRs for reference
let saveTimeout = null;
let historyChart = null;
let progressCharts = {};

// ==================== BATMAN-LEVEL FEATURES ====================

// Register Service Worker for PWA
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js')
    .then(reg => console.log('SW registered'))
    .catch(err => console.log('SW registration failed'));
}

// ==================== SETTINGS MODAL ====================
const settingsModal = document.getElementById('settings-modal');

function openSettings() {
  if (!settingsModal) return;
  settingsModal.style.display = 'flex';
  settingsModal.classList.add('active');
  updateThemeUI();
  loadUserKnowledge(); // Load goals and preferences
  updateWorkoutQueueStatus();
}

function closeSettings() {
  if (!settingsModal) return;
  settingsModal.classList.remove('active');
  settingsModal.style.display = 'none';
}

function getWorkoutQueueStats() {
  let queued = 0;
  let pending = 0;
  try {
    const raw = localStorage.getItem('workout_log_queue_v1');
    const q = JSON.parse(raw || '[]');
    queued = Array.isArray(q) ? q.length : 0;
  } catch (e) {
    queued = 0;
  }

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) || '';
      if (key.startsWith('pending_workout_log_')) pending += 1;
    }
  } catch (e) {
    pending = 0;
  }

  return { queued, pending };
}

function updateWorkoutQueueStatus() {
  const statusEl = document.getElementById('workout-queue-status');
  if (!statusEl) return;
  const { queued, pending } = getWorkoutQueueStats();
  statusEl.textContent = `Queued workouts: ${queued} â€¢ Pending backups: ${pending}`;
}

async function flushWorkoutQueueNow() {
  const btn = document.getElementById('flush-workout-queue-btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Sendingâ€¦';
  }

  let sent = 0;
  let remaining = 0;
  try {
    const key = 'workout_log_queue_v1';
    const raw = localStorage.getItem(key);
    const q = JSON.parse(raw || '[]');
    if (Array.isArray(q) && q.length) {
      const kept = [];
      for (const item of q) {
        if (!item || !Array.isArray(item.entries) || !item.entries.length) continue;
        try {
          const resp = await fetch('/api/log-workout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ entries: item.entries })
          });
          if (!resp.ok) {
            kept.push(item);
          } else {
            sent += 1;
            try {
              const pendingKey = `pending_workout_log_${item.date}_${item.day}`;
              localStorage.removeItem(pendingKey);
            } catch (e) {}
          }
        } catch (e) {
          kept.push(item);
        }
      }
      remaining = kept.length;
      try { localStorage.setItem(key, JSON.stringify(kept)); } catch (e) {}
    }
  } catch (e) {}

  updateWorkoutQueueStatus();
  if (btn) {
    btn.disabled = false;
    btn.textContent = 'Send queued now';
  }

  if (sent > 0) {
    showToast(`Sent ${sent} queued workout${sent === 1 ? '' : 's'}.`, 'success');
  } else if (remaining > 0) {
    showToast('Some queued workouts could not be sent.', 'error');
  } else {
    showToast('No queued workouts to send.', 'info');
  }
}

// Load user knowledge (goals, preferences)
async function loadUserKnowledge() {
  try {
    const response = await fetch('/api/user/knowledge?userId=default');
    const knowledge = await response.json();
    
    // Populate goals
    const goalsInput = document.getElementById('user-goals-input');
    if (goalsInput && knowledge.goals?.current) {
      goalsInput.value = knowledge.goals.current;
    }
    
    // Populate preferences
    const prefsInput = document.getElementById('user-preferences-input');
    if (prefsInput && knowledge.preferences) {
      const prefText = Object.entries(knowledge.preferences)
        .map(([key, value]) => `${key}: ${value}`)
        .join('\n');
      prefsInput.value = prefText;
    }
  } catch (error) {
    console.error('Failed to load user knowledge:', error);
  }
}

// Save user goals
async function saveUserGoals() {
  const goalsInput = document.getElementById('user-goals-input');
  if (!goalsInput) return;
  
  const goals = goalsInput.value.trim();
  
  try {
    const response = await fetch('/api/user/knowledge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: 'default',
        knowledge: {
          goals: {
            current: goals || null
          }
        }
      })
    });
    
    if (response.ok) {
      showToast('Goals saved! AI will remember them.', 'success');
      haptic('success');
    } else {
      showToast('Failed to save goals', 'error');
    }
  } catch (error) {
    console.error('Failed to save goals:', error);
    showToast('Failed to save goals', 'error');
  }
}

// Save user preferences
async function saveUserPreferences() {
  const prefsInput = document.getElementById('user-preferences-input');
  if (!prefsInput) return;
  
  const prefsText = prefsInput.value.trim();
  
  // Parse preferences from text (simple key: value format)
  const preferences = {};
  if (prefsText) {
    const lines = prefsText.split('\n').filter(l => l.trim());
    lines.forEach(line => {
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0) {
        const key = line.substring(0, colonIdx).trim();
        const value = line.substring(colonIdx + 1).trim();
        if (key && value) {
          preferences[key] = value;
        }
      } else {
        // If no colon, just store the whole line as a general preference
        const key = `preference_${Object.keys(preferences).length + 1}`;
        preferences[key] = line.trim();
      }
    });
  }
  
  try {
    const response = await fetch('/api/user/knowledge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: 'default',
        knowledge: {
          preferences
        }
      })
    });
    
    if (response.ok) {
      showToast('Preferences saved! AI will use them.', 'success');
      haptic('success');
    } else {
      showToast('Failed to save preferences', 'error');
    }
  } catch (error) {
    console.error('Failed to save preferences:', error);
    showToast('Failed to save preferences', 'error');
  }
}

document.getElementById('open-settings-btn')?.addEventListener('click', (e) => {
  e.preventDefault();
  openSettings();
});

document.getElementById('open-settings-nav-btn')?.addEventListener('click', (e) => {
  e.preventDefault();
  openSettings();
});

document.getElementById('flush-workout-queue-btn')?.addEventListener('click', (e) => {
  e.preventDefault();
  flushWorkoutQueueNow();
});

document.getElementById('debug-local-storage-btn')?.addEventListener('click', (e) => {
  e.preventDefault();
  debugLocalStorage();
});

function debugLocalStorage() {
  const output = document.getElementById('debug-local-storage-output');
  if (!output) return;
  output.style.display = 'block';
  
  let lines = [];
  lines.push('=== LOCAL STORAGE DEBUG ===');
  lines.push('Date: ' + new Date().toISOString());
  lines.push('');
  
  // Find all workout-related keys
  const allKeys = Object.keys(localStorage);
  const workoutKeys = allKeys.filter(k => k.startsWith('workout_') || k.startsWith('custom_exercises_'));
  const queueKeys = allKeys.filter(k => k.includes('queue') || k.includes('pending'));
  
  lines.push('--- WORKOUT DRAFT KEYS (' + workoutKeys.length + ') ---');
  workoutKeys.sort().forEach(k => {
    const val = localStorage.getItem(k);
    const preview = val ? (val.length > 100 ? val.substring(0, 100) + '...' : val) : '(empty)';
    lines.push(k + ': ' + preview);
  });
  
  lines.push('');
  lines.push('--- QUEUE/PENDING KEYS (' + queueKeys.length + ') ---');
  queueKeys.sort().forEach(k => {
    const val = localStorage.getItem(k);
    const preview = val ? (val.length > 100 ? val.substring(0, 100) + '...' : val) : '(empty)';
    lines.push(k + ': ' + preview);
  });
  
  // Look for Feb 2 specifically
  lines.push('');
  lines.push('--- FEB 2, 2026 KEYS ---');
  const feb2Keys = allKeys.filter(k => k.includes('2026-02-02'));
  if (feb2Keys.length === 0) {
    lines.push('(none found)');
  } else {
    feb2Keys.forEach(k => {
      const val = localStorage.getItem(k);
      lines.push(k + ': ' + (val ? val.substring(0, 200) : '(empty)'));
    });
  }
  
  // Current day info
  lines.push('');
  lines.push('--- CURRENT STATE ---');
  lines.push('currentDay: ' + (typeof currentDay !== 'undefined' ? currentDay : 'undefined'));
  lines.push('currentPlanSignature: ' + (typeof currentPlanSignature !== 'undefined' ? currentPlanSignature : 'undefined'));
  const dateInput = document.getElementById('workout-date');
  lines.push('workout-date value: ' + (dateInput ? dateInput.value : 'N/A'));
  
  output.textContent = lines.join('\n');
}

document.getElementById('force-recover-draft-btn')?.addEventListener('click', (e) => {
  e.preventDefault();
  forceRecoverDraft();
});

function forceRecoverDraft() {
  // Try to recover draft for current date + day from localStorage, ignoring signature
  const dateInput = document.getElementById('workout-date');
  const date = dateInput ? dateInput.value : '';
  const day = currentDay;
  
  if (!date || !day) {
    showToast('No workout loaded. Select a day first.', 'error');
    return;
  }
  
  const key = `workout_${date}_${day}`;
  const savedRaw = localStorage.getItem(key);
  
  if (!savedRaw) {
    showToast(`No local draft for ${date} ${day}`, 'error');
    return;
  }
  
  try {
    const savedData = JSON.parse(savedRaw);
    if (savedData && typeof savedData === 'object') {
      applySavedData(savedData);
      showToast(`Recovered draft for ${date} ${day}!`, 'success');
      closeSettings();
    } else {
      showToast('Draft data is invalid', 'error');
    }
  } catch (err) {
    showToast('Failed to parse draft: ' + err.message, 'error');
  }
}

document.getElementById('force-sync-to-server-btn')?.addEventListener('click', (e) => {
  e.preventDefault();
  forceSyncCurrentWorkoutToServer();
});

async function forceSyncCurrentWorkoutToServer() {
  const dateInput = document.getElementById('workout-date');
  const date = dateInput ? dateInput.value : '';
  const day = currentDay;
  
  if (!date || !day) {
    showToast('No workout loaded. Select a day first.', 'error');
    return;
  }
  
  const startTime = document.getElementById('workout-start-time')?.value || window.workoutStartTime || new Date().toTimeString().slice(0, 5);
  
  // Inline workout ID generation
  const workoutIdKey = `workout_id_${date}_${day}`;
  let workoutId = '';
  try { workoutId = localStorage.getItem(workoutIdKey) || ''; } catch (e) {}
  if (!workoutId) {
    const rand = Math.random().toString(16).slice(2, 10);
    workoutId = `w_${date.replace(/-/g, '')}_${day.replace(/\s+/g, '-').slice(0, 20)}_${rand}`;
  }
  
  // Try to get data from localStorage first (works for locked workouts)
  const storageKey = `workout_${date}_${day}`;
  const savedRaw = localStorage.getItem(storageKey);
  let savedData = null;
  try { savedData = savedRaw ? JSON.parse(savedRaw) : null; } catch (e) {}
  
  const entries = [];
  
  if (savedData && typeof savedData === 'object') {
    // Build entries from localStorage data
    for (const [exerciseName, exData] of Object.entries(savedData)) {
      if (!exData || !Array.isArray(exData.sets)) continue;
      const muscleGroup = exData.muscleGroup || '';
      const notes = exData.notes || '';
      const isCustom = exData.isCustom || false;
      
      exData.sets.forEach((setData, idx) => {
        if (!setData) return;
        const setNum = idx + 1;
        const weight = setData.weight || '';
        const reps = setData.reps || '';
        const done = setData.done || false;
        const targetWeight = setData.targetWeight || '';
        const targetReps = setData.targetReps || '';
        
        if (weight || reps || done) {
          entries.push({
            date,
            time: startTime,
            day,
            exercise: exerciseName,
            muscle_group: muscleGroup,
            set: String(setNum),
            target_weight: targetWeight,
            actual_weight: weight,
            target_reps: targetReps,
            actual_reps: reps,
            completed: !!done,
            is_custom: !!isCustom,
            notes,
            workout_id: workoutId,
            plan_signature: currentPlanSignature || ''
          });
        }
      });
    }
  }
  
  // Fallback: try to gather from DOM if localStorage was empty
  if (entries.length === 0) {
    const exercises = document.querySelectorAll('.exercise-card');
    exercises.forEach(card => {
      const exerciseName = card.dataset.exercise;
      const isCustom = card.dataset.custom === 'true';
      const notes = card.querySelector('.notes-input')?.value || '';
      const muscleGroup = card.querySelector('.exercise-muscle')?.textContent || '';
      const sets = card.querySelectorAll('.set-row');

      sets.forEach(setRow => {
        const setNum = setRow.dataset.set;
        const weightInput = setRow.querySelector('.weight-input');
        const repsInput = setRow.querySelector('.reps-input');
        const weight = weightInput?.value || '';
        const reps = repsInput?.value || '';
        const targetWeight = weightInput?.dataset?.targetDisplay || '';
        const targetReps = repsInput?.dataset?.targetDisplay || '';
        const done = setRow.querySelector('.set-done')?.classList.contains('checked');

        if (weight || reps || done) {
          entries.push({
            date,
            time: startTime,
            day,
            exercise: exerciseName,
            muscle_group: muscleGroup,
            set: setNum,
            target_weight: targetWeight,
            actual_weight: weight,
            target_reps: targetReps,
            actual_reps: reps,
            completed: !!done,
            is_custom: isCustom,
            notes,
            workout_id: workoutId,
            plan_signature: currentPlanSignature || ''
          });
        }
      });
    });
  }
  
  console.log('[Force Sync] date:', date, 'day:', day, 'entries:', entries.length, entries);
  
  if (entries.length === 0) {
    showToast('No workout data found in localStorage or DOM', 'error');
    return;
  }
  
  try {
    showToast(`Syncing ${entries.length} sets...`, 'info');
    const resp = await fetch('/api/log-workout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries })
    });
    
    if (resp.ok) {
      const result = await resp.json();
      showToast(`Saved ${result.writtenCount || entries.length} sets to server!`, 'success');
      closeSettings();
    } else {
      const errText = await resp.text();
      showToast('Server error: ' + errText, 'error');
      console.error('[Force Sync] Server error:', errText);
    }
  } catch (err) {
    showToast('Network error: ' + err.message, 'error');
    console.error('[Force Sync] Network error:', err);
  }
}

settingsModal?.addEventListener('click', (e) => {
  if (e.target === settingsModal) closeSettings();
});

document.addEventListener('click', (e) => {
  if (e.target && e.target.classList && e.target.classList.contains('theme-btn')) {
    const pref = e.target.dataset.theme;
    if (pref) setThemePreference(pref);
  }
});

// Haptic feedback helper
function haptic(type = 'light') {
  if ('vibrate' in navigator) {
    const patterns = {
      light: [10],
      medium: [20],
      heavy: [30],
      success: [10, 50, 10],
      error: [50, 30, 50]
    };
    navigator.vibrate(patterns[type] || patterns.light);
  }
}

// Toast notification system
function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  toast.style.cssText = `
    position: fixed;
    top: 20px;
    right: 20px;
    padding: 12px 20px;
    border-radius: 8px;
    color: white;
    font-weight: 600;
    z-index: 10000;
    animation: slideIn 0.3s ease-out;
    box-shadow: 0 4px 12px rgba(0,0,0,0.15);
  `;
  
  if (type === 'success') {
    toast.style.background = 'linear-gradient(135deg, #4caf50 0%, #45a049 100%)';
  } else if (type === 'error') {
    toast.style.background = 'linear-gradient(135deg, #f44336 0%, #e53935 100%)';
  } else {
    toast.style.background = 'linear-gradient(135deg, #2196f3 0%, #1976d2 100%)';
  }
  
  document.body.appendChild(toast);
  
  setTimeout(() => {
    toast.style.animation = 'slideOut 0.3s ease-in';
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

// Add toast animations to head if not already present
if (!document.getElementById('toast-animations')) {
  const style = document.createElement('style');
  style.id = 'toast-animations';
  style.textContent = `
    @keyframes slideIn {
      from { transform: translateX(100%); opacity: 0; }
      to { transform: translateX(0); opacity: 1; }
    }
    @keyframes slideOut {
      from { transform: translateX(0); opacity: 1; }
      to { transform: translateX(100%); opacity: 0; }
    }
  `;
  document.head.appendChild(style);
}

// Pull to refresh on Progress tab
let pullStartY = 0;
let isPulling = false;

document.getElementById('progress-tab').addEventListener('touchstart', (e) => {
  if (window.scrollY === 0) {
    pullStartY = e.touches[0].clientY;
    isPulling = true;
  }
});

document.getElementById('progress-tab').addEventListener('touchmove', (e) => {
  if (!isPulling) return;
  const pullDistance = e.touches[0].clientY - pullStartY;
  
  if (pullDistance > 60 && window.scrollY === 0) {
    document.querySelector('.pull-indicator')?.classList.add('visible');
  }
});

document.getElementById('progress-tab').addEventListener('touchend', (e) => {
  const indicator = document.querySelector('.pull-indicator');
  if (indicator?.classList.contains('visible')) {
    indicator.classList.add('refreshing');
    haptic('medium');
    loadProgressData().then(() => {
      indicator.classList.remove('visible', 'refreshing');
    });
  }
  isPulling = false;
});

// NOTE: Swipe-between-tabs removed. It conflicted with swiping charts/cards.

// Visual progress indicator update
function updateWorkoutProgress() {
  const progressBar = document.getElementById('workout-progress');
  const progressFill = document.getElementById('progress-fill');
  const progressText = document.getElementById('progress-text');
  
  if (!currentDay) {
    progressBar.style.display = 'none';
    return;
  }
  
  const allSets = document.querySelectorAll('.set-done');
  const completedSets = document.querySelectorAll('.set-done.checked');
  
  const total = allSets.length;
  const completed = completedSets.length;
  const percentage = total > 0 ? Math.round((completed / total) * 100) : 0;
  
  progressBar.style.display = 'flex';
  progressFill.style.width = `${percentage}%`;
  progressText.textContent = `${completed} / ${total} sets`;
  
  // Animate on completion
  if (percentage === 100 && total > 0) {
    haptic('success');
    progressFill.style.background = 'linear-gradient(90deg, var(--green), var(--gold))';
  } else {
    progressFill.style.background = 'linear-gradient(90deg, var(--grey-600), var(--gold))';
  }
}

// Drag and drop for exercises
let draggedExercise = null;

function initDragAndDrop() {
  const container = document.getElementById('workout-container');
  const cards = container.querySelectorAll('.exercise-card');
  
  cards.forEach(card => {
    const handle = card.querySelector('.drag-handle');
    if (!handle) return;
    
    handle.addEventListener('touchstart', (e) => {
      draggedExercise = card;
      card.classList.add('dragging');
      haptic('light');
    }, { passive: true });
    
    card.addEventListener('touchmove', (e) => {
      if (!draggedExercise) return;
      
      const touch = e.touches[0];
      const target = document.elementFromPoint(touch.clientX, touch.clientY);
      const targetCard = target?.closest('.exercise-card');
      
      cards.forEach(c => c.classList.remove('drag-over'));
      if (targetCard && targetCard !== draggedExercise) {
        targetCard.classList.add('drag-over');
      }
    }, { passive: true });
    
    card.addEventListener('touchend', (e) => {
      if (!draggedExercise) return;
      
      const touch = e.changedTouches[0];
      const target = document.elementFromPoint(touch.clientX, touch.clientY);
      const targetCard = target?.closest('.exercise-card');
      
      if (targetCard && targetCard !== draggedExercise) {
        // Swap positions
        const allCards = Array.from(container.querySelectorAll('.exercise-card'));
        const dragIndex = allCards.indexOf(draggedExercise);
        const targetIndex = allCards.indexOf(targetCard);
        
        if (dragIndex < targetIndex) {
          targetCard.after(draggedExercise);
        } else {
          targetCard.before(draggedExercise);
        }
        
        haptic('medium');
        triggerAutoSave();
      }
      
      cards.forEach(c => c.classList.remove('dragging', 'drag-over'));
      draggedExercise = null;
    });
  });
}

// Skeleton loader
function showSkeletonLoader(container, count = 3) {
  let html = '';
  for (let i = 0; i < count; i++) {
    html += `
      <div class="skeleton-card">
        <div class="skeleton skeleton-title"></div>
        <div class="skeleton skeleton-text"></div>
        <div class="skeleton skeleton-text"></div>
        <div class="skeleton skeleton-text"></div>
      </div>
    `;
  }
  container.innerHTML = html;
}

// =====================================================================
// WORKOUT NAVIGATION â€” Cohesive swipeable workout cards
// =====================================================================
let _workoutSlots = [];   // [{day, date, isNextUp}, ...]
let _currentSlotIdx = 0;
let _slotsLoaded = false;
let _slotNavBusy = false;

const WORKOUT_ROTATION = [
  'Day 1 - Push A',
  'Day 2 - Pull A',
  'Day 3 - Legs A',
  'Day 4 - Push B',
  'Day 5 - Pull B',
  'Day 6 - Legs B'
];

function getNextWorkoutDay(sessions) {
  if (!sessions || sessions.length === 0) return WORKOUT_ROTATION[0];
  // Only consider sessions that are part of the PPL rotation
  const rotationSessions = sessions.filter(s => WORKOUT_ROTATION.includes(s.day));
  if (rotationSessions.length === 0) return WORKOUT_ROTATION[0];

  // Skip phantom sessions: if today has 3+ rotation sessions, prefer
  // the first rotation session on a different date
  const todayISO = getAppISODate(new Date());
  const todayRotation = rotationSessions.filter(s => s.date === todayISO);
  let lastSession = rotationSessions[0];
  if (todayRotation.length >= 3) {
    const nonToday = rotationSessions.find(s => s.date !== todayISO);
    if (nonToday) lastSession = nonToday;
  }

  const idx = WORKOUT_ROTATION.indexOf(lastSession.day);
  return WORKOUT_ROTATION[(idx + 1) % WORKOUT_ROTATION.length];
}

function getSessionDayLabel(day) {
  const match = day.match(/Day \d+ - (.+)/);
  return match ? match[1] : day;
}

function formatSessionDate(dateStr) {
  try {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const todayStr = getAppISODate(new Date());
    const yesterday = getAppISODate(new Date(Date.now() - 86400000));
    if (dateStr === todayStr) return 'Today';
    if (dateStr === yesterday) return 'Yesterday';
    return `${days[dt.getDay()]}, ${months[dt.getMonth()]} ${d}`;
  } catch { return dateStr; }
}

/**
 * Build slots: OLD completed sessions on LEFT â† â†’ RIGHT new/upcoming
 *   Slots 0..N-1 = Past sessions (oldest first â†’ newest)
 *   Slot N = Next Up (fresh workout for next day in rotation)
 * User starts on the rightmost "Next Up" slot.
 */
let _exercisePRs = {}; // global exercise PR data from server

async function loadWorkoutSlots(options = {}) {
  try {
    const res = await fetch('/api/workout-sessions');
    const data = await res.json();
    const sessions = (data.sessions || []);
    _exercisePRs = data.exercisePRs || {};

    // Next rotation day is based only on PPL rotation sessions
    const nextDay = getNextWorkoutDay(sessions);

    // Date cutoff: only show sessions from the last 45 days
    const cutoffDate = getAppISODate(new Date(Date.now() - 45 * 86400000));

    // Filter out test sessions and very old data
    const recentSessions = sessions.filter(s => {
      if (!s.date || s.date < cutoffDate) return false;
      // Exclude test/debug sessions
      if (/^test/i.test(s.day)) return false;
      return true;
    });

    // Build one slot per unique day name (most recent session only).
    // Includes non-rotation days (Arms, custom days, etc.) so they
    // appear in the user's past workout history.
    const byDay = {};
    recentSessions.forEach(s => {
      if (!byDay[s.day]) byDay[s.day] = s;
    });

    // For rotation days, validate dates against a known-good session list.
    // If a rotation day's most recent session shares a date with many other
    // sessions on today (phantom duplicates from date correction), prefer
    // the next available session for that day instead.
    const todayISO = getAppISODate(new Date());
    WORKOUT_ROTATION.forEach(d => {
      if (!byDay[d]) return;
      const top = byDay[d];
      // Check if this rotation day has a suspicious same-day duplicate:
      // the day's real session is on a different date but a phantom exists today
      if (top.date === todayISO) {
        const otherToday = recentSessions.filter(
          s => s.date === todayISO && WORKOUT_ROTATION.includes(s.day) && s.day !== d
        );
        // If 3+ rotation days all share today's date, it's phantom data
        if (otherToday.length >= 2) {
          const alt = recentSessions.find(s => s.day === d && s.date !== todayISO);
          if (alt) byDay[d] = alt;
        }
      }
    });

    // Build past slots for every unique day that has a session,
    // then sort by date ascending (oldest on left, newest on right).
    const pastSlots = Object.values(byDay)
      .map(s => ({
        day: s.day,
        date: s.date,
        isNextUp: false,
        completed: !!s.completed,
        sessionId: s.sessionId || null,
        exercises: s.exercises || [],
        isCustomDay: !WORKOUT_ROTATION.includes(s.day)
      }))
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

    // Past slots (oldestâ†’newest) on LEFT, full upcoming rotation on RIGHT.
    // Build all 6 upcoming rotation days starting from nextDay so the user
    // can swipe forward through the entire next rotation.
    const nextDayIdx = WORKOUT_ROTATION.indexOf(nextDay);
    const upcomingSlots = WORKOUT_ROTATION.map((_, i) => {
      const rotIdx = (nextDayIdx + i) % WORKOUT_ROTATION.length;
      return {
        day: WORKOUT_ROTATION[rotIdx],
        date: null,
        isNextUp: i === 0,
        isUpcoming: i > 0,
        completed: false,
        sessionId: null,
        exercises: []
      };
    });

    _workoutSlots = [...pastSlots, ...upcomingSlots];

    _slotsLoaded = true;
    // Start on the first upcoming slot (Next Up)
    _currentSlotIdx = pastSlots.length;

    renderWorkoutDots();
    updateNavArrows();
    updateCardHero(_workoutSlots[_currentSlotIdx]);
    loadSlotWorkout(_workoutSlots[_currentSlotIdx]);

    // After completion, animate the new Next Up slot sliding in from the right
    // so the user feels the completed workout recede into history behind them
    if (options.animateForward) {
      const slide = document.getElementById('workout-content-slide');
      if (slide) {
        slide.style.setProperty('--wc-dir', '30px');
        slide.classList.add('wc-fade-in');
        slide.addEventListener('animationend', () => {
          slide.classList.remove('wc-fade-in');
          slide.style.removeProperty('--wc-dir');
        }, { once: true });
      }
    }
  } catch (e) {
    console.warn('Failed to load workout slots:', e);
    _workoutSlots = [{ day: WORKOUT_ROTATION[0], date: null, isNextUp: true, completed: false }];
    _slotsLoaded = true;
    _currentSlotIdx = 0;
    renderWorkoutDots();
    updateNavArrows();
    updateCardHero(_workoutSlots[0]);
    loadSlotWorkout(_workoutSlots[0]);
  }
}

function navigateToSlot(idx, animate = true) {
  if (idx < 0 || idx >= _workoutSlots.length) return;
  if (_slotNavBusy) return;

  const slot = _workoutSlots[idx];
  const goingForward = idx > _currentSlotIdx;
  _currentSlotIdx = idx;

  // Update fixed elements in-place immediately (no slide)
  updateCardHero(slot);
  renderWorkoutDots();
  updateNavArrows();

  // Activate matching day button
  const dayBtns = document.querySelectorAll('.day-btn');
  dayBtns.forEach(b => {
    b.classList.remove('active');
    if (b.dataset.day === slot.day) b.classList.add('active');
  });

  const slide = document.getElementById('workout-content-slide');
  if (!slide) { loadSlotWorkout(slot); return; }

  if (animate) {
    _slotNavBusy = true;
    // Lock height so layout doesn't jump when content swaps
    slide.style.minHeight = slide.offsetHeight + 'px';
    // Fade out quickly
    slide.classList.add('wc-fade-out');
    const afterOut = () => {
      slide.removeEventListener('animationend', afterOut);
      slide.classList.remove('wc-fade-out');
      // Swap content while invisible
      loadSlotWorkout(slot);
      // Set direction hint for fade-in (follows swipe direction)
      slide.style.setProperty('--wc-dir', goingForward ? '20px' : '-20px');
      slide.classList.add('wc-fade-in');
      const afterIn = () => {
        slide.removeEventListener('animationend', afterIn);
        slide.classList.remove('wc-fade-in');
        slide.style.minHeight = '';
        _slotNavBusy = false;
      };
      slide.addEventListener('animationend', afterIn, { once: true });
    };
    slide.addEventListener('animationend', afterOut, { once: true });
  } else {
    loadSlotWorkout(slot);
  }
}

function loadSlotWorkout(slot) {
  const dateInput = document.getElementById('workout-date');
  if (slot.isNextUp || slot.isUpcoming) {
    if (dateInput) dateInput.value = getAppISODate(new Date());
    document.getElementById('workout-start-time').value = '';
  }

  const dayBtns = document.querySelectorAll('.day-btn');
  dayBtns.forEach(b => {
    b.classList.remove('active');
    if (b.dataset.day === slot.day) b.classList.add('active');
  });
  currentDay = slot.day;

  if (slot.isNextUp || slot.isUpcoming) {
    loadWorkout(slot.day);
  } else if (slot.isCustomDay && slot.exercises && slot.exercises.length > 0) {
    // Non-rotation days (Arms, custom, etc.) have no plan template.
    // Render directly from session exercise data and lock as read-only.
    loadCustomDayFromSession(slot);
  } else {
    loadWorkout(slot.day, { forceDate: slot.date });
  }
}

/**
 * Render a completed custom-day workout from its session exercise data.
 * Converts the session format to plan format, renders, hydrates, and locks.
 */
async function loadCustomDayFromSession(slot) {
  const dateInput = document.getElementById('workout-date');
  if (dateInput) dateInput.value = slot.date;

  // Convert session exercises â†’ plan format for renderWorkout
  const planExercises = [];
  (slot.exercises || []).forEach(ex => {
    (ex.sets || []).forEach(s => {
      planExercises.push({
        exercise: ex.name,
        muscle_group: ex.muscle_group || '',
        set: s.set || '1',
        target_reps: s.target_reps || '',
        target_weight: s.target_weight || '',
        notes: ''
      });
    });
  });

  workoutData = planExercises;
  currentPlanSignature = null;
  customExercises = [];
  renderWorkout(slot.day, planExercises);

  // Hydrate actual values from server log
  await hydrateWorkoutFromServer(slot.date, slot.day);

  // Always lock custom-day past sessions as read-only
  await lockWorkout();
}

function updateCardHero(slot) {
  const badge = document.getElementById('workout-card-badge');
  const dayEl = document.getElementById('workout-card-day');
  const dateEl = document.getElementById('workout-card-date');

  if (badge) {
    if (slot.isNextUp) {
      badge.style.display = '';
      badge.textContent = 'NEXT UP';
      badge.style.color = 'var(--gold)';
      badge.style.background = 'rgba(201,162,39,0.1)';
    } else if (slot.isUpcoming) {
      badge.style.display = '';
      badge.textContent = 'UPCOMING';
      badge.style.color = '#94a3b8';
      badge.style.background = 'rgba(148,163,184,0.1)';
    } else if (slot.completed) {
      badge.style.display = '';
      badge.textContent = 'âœ“ COMPLETED';
      badge.style.color = '#22c55e';
      badge.style.background = 'rgba(34,197,94,0.1)';
    } else {
      badge.style.display = 'none';
    }
  }
  if (dayEl) dayEl.textContent = getSessionDayLabel(slot.day);
  if (dateEl) {
    if (slot.isNextUp) {
      const pastCount = _workoutSlots.filter(s => !s.isNextUp && !s.isUpcoming).length;
      dateEl.textContent = pastCount > 0 ? 'swipe right â†’ history' : '';
    } else if (slot.isUpcoming) {
      dateEl.textContent = 'preview Â· swipe left for more';
    } else if (slot.date) {
      const isPast = !slot.isNextUp && !slot.isUpcoming;
      dateEl.textContent = formatSessionDate(slot.date) + (isPast ? '  Â·  read only' : '');
    } else {
      dateEl.textContent = '';
    }
  }
}

function updateNavArrows() {
  const prev = document.getElementById('workout-nav-prev');
  const next = document.getElementById('workout-nav-next');
  if (prev) prev.disabled = _currentSlotIdx <= 0;
  if (next) next.disabled = _currentSlotIdx >= _workoutSlots.length - 1;
}

function renderWorkoutDots() {
  const dotsEl = document.getElementById('workout-nav-dots');
  if (!dotsEl) return;
  let html = '';
  for (let i = 0; i < _workoutSlots.length; i++) {
    const cls = ['workout-dot'];
    if (i === _currentSlotIdx) cls.push('active');
    if (_workoutSlots[i]?.isNextUp) cls.push('next-up');
    if (_workoutSlots[i]?.isUpcoming) cls.push('upcoming');
    if (_workoutSlots[i]?.completed) cls.push('completed');
    html += `<div class="${cls.join(' ')}"></div>`;
  }
  dotsEl.innerHTML = html;
}

// Swipe handling on the workout tab
function initWorkoutSwipe() {
  const tab = document.getElementById('workout-tab');
  const slide = document.getElementById('workout-content-slide');
  if (!tab || !slide || tab._swipeInit) return;
  tab._swipeInit = true;

  // Prevent iOS/Chrome overscroll bounce on the tab
  tab.style.overscrollBehaviorX = 'none';
  tab.style.touchAction = 'pan-y';

  let startX = 0, startY = 0, dx = 0, isDragging = false, isHorizontal = null;
  const threshold = 30; // px to trigger swipe (was 50)

  function px(e) { return e.touches ? e.touches[0].clientX : e.clientX; }
  function py(e) { return e.touches ? e.touches[0].clientY : e.clientY; }

  function onStart(e) {
    if (_slotNavBusy) return;
    const tag = e.target.tagName.toLowerCase();
    // Only block actual form inputs, not buttons
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.target.closest('.drag-handle')) return;
    startX = px(e);
    startY = py(e);
    dx = 0;
    isDragging = true;
    isHorizontal = null;
  }

  function onMove(e) {
    if (!isDragging) return;
    const ddx = px(e) - startX;
    const ddy = py(e) - startY;

    // Decide direction once after small movement
    if (isHorizontal === null && (Math.abs(ddx) > 8 || Math.abs(ddy) > 8)) {
      isHorizontal = Math.abs(ddx) >= Math.abs(ddy);
      if (!isHorizontal) { isDragging = false; return; }
      // Lock to horizontal â€” kill vertical scroll
      tab.style.touchAction = 'none';
    }
    if (!isHorizontal) return;
    e.preventDefault();
    dx = ddx;

    // Live drag feedback on the content area only
    const clamped = Math.max(-120, Math.min(120, dx * 0.4));
    slide.style.transform = `translateX(${clamped}px)`;
    slide.style.opacity = Math.max(0.55, 1 - Math.abs(dx) / 350);
  }

  function onEnd() {
    if (!isDragging) return;
    isDragging = false;
    // Restore vertical scroll
    tab.style.touchAction = 'pan-y';

    // Snap-back animation
    slide.style.transition = 'transform 0.15s ease-out, opacity 0.15s ease-out';
    slide.style.transform = '';
    slide.style.opacity = '';
    setTimeout(() => { slide.style.transition = ''; }, 160);

    if (isHorizontal && Math.abs(dx) > threshold) {
      if (dx < 0) navigateToSlot(_currentSlotIdx + 1); // swipe left = forward (newer)
      else navigateToSlot(_currentSlotIdx - 1);         // swipe right = backward (older)
    }
    dx = 0;
  }

  tab.addEventListener('touchstart', onStart, { passive: true });
  tab.addEventListener('touchmove', onMove, { passive: false });
  tab.addEventListener('touchend', onEnd);
}

// Nav arrow handlers
document.getElementById('workout-nav-prev')?.addEventListener('click', () => {
  navigateToSlot(_currentSlotIdx - 1);
});
document.getElementById('workout-nav-next')?.addEventListener('click', () => {
  navigateToSlot(_currentSlotIdx + 1);
});

// Init
loadWorkoutSlots();
initWorkoutSwipe();

// Tab switching
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`${btn.dataset.tab}-tab`).classList.add('active');
    
    if (btn.dataset.tab === 'workout') {
      // Refresh slots if needed
      if (!_slotsLoaded) loadWorkoutSlots();
    }
    if (btn.dataset.tab === 'progress') {
      loadProgressData();
    }
    if (btn.dataset.tab === 'focus') {
      loadFocusData();
    }
  });
});

// Initialize dates
const today = new Date();
document.getElementById('workout-date').value = getAppISODate(today);
// Start time is inferred automatically on first logged set/reps/done.
document.getElementById('workout-start-time').value = '';

// Progress date range (default: all time)
setAllTimeRange();

// Storage helpers
function getStorageKey() {
  const date = document.getElementById('workout-date').value;
  return `workout_${date}_${currentDay}`;
}

function getCustomExercisesKey() {
  const date = document.getElementById('workout-date').value;
  return `custom_exercises_${date}_${currentDay}`;
}

function getSignatureKey() {
  const date = document.getElementById('workout-date').value;
  return `workout_signature_${date}_${currentDay}`;
}

function getPlanSignatureKey(day) {
  return `workout_plan_signature_${day}`;
}

function getRotationStartKey() {
  return 'workout_rotation_start_date';
}

function getPlanChangedDayKey(day) {
  return `workout_plan_changed_${day}`;
}

function markPlanChangedDay(day) {
  try {
    if (day) localStorage.setItem(getPlanChangedDayKey(day), 'true');
  } catch (e) {}
}

function isPlanChangedDay(day) {
  try {
    return day ? localStorage.getItem(getPlanChangedDayKey(day)) === 'true' : false;
  } catch (e) {
    return false;
  }
}

function getRotationStartDate() {
  try {
    return localStorage.getItem(getRotationStartKey()) || '';
  } catch (e) {
    return '';
  }
}

function setRotationStartDate(dateStr) {
  try {
    if (dateStr) localStorage.setItem(getRotationStartKey(), dateStr);
  } catch (e) {}
}

function clearLocalWorkoutStateForDay(day) {
  try {
    const suffix = `_${day}`;
    const keys = Object.keys(localStorage);
    keys.forEach((k) => {
      if (k.endsWith(suffix) && (k.startsWith('workout_') || k.startsWith('custom_exercises_'))) {
        localStorage.removeItem(k);
      }
      if (k.endsWith(suffix) && (k.startsWith('workout_locked_') || k.startsWith('workout_week_completed_') || k.startsWith('workout_id_'))) {
        localStorage.removeItem(k);
      }
    });
  } catch (e) {}
}

function detectPlanSignatureChange(day, signature) {
  if (!day || !signature) return false;
  const key = getPlanSignatureKey(day);
  const prev = localStorage.getItem(key);
  if (!prev) {
    localStorage.setItem(key, signature);
    return false;
  }
  // Migration safety: if previous signature matches legacy ordering,
  // update to the normalized signature without triggering a rotation reset.
  try {
    const legacySig = buildLegacyPlanSignature(workoutData || []);
    if (legacySig && prev === legacySig) {
      localStorage.setItem(key, signature);
      return false;
    }
  } catch (e) {}
  if (prev !== signature) {
    localStorage.setItem(key, signature);
    setRotationStartDate(getAppISODate(new Date()));
    markPlanChangedDay(day);
    clearLocalWorkoutStateForDay(day);
    _planChangeSkipAutoJump.add(day);
    return true;
  }
  return false;
}

function buildPlanSignature(exercises) {
  if (!Array.isArray(exercises)) return '';
  // Stable signature tied to the plan template (not user-entered values)
  const rows = exercises.map(ex => ({
    exercise: String(ex.exercise || '').trim().toLowerCase(),
    set: String(ex.set || '').trim(),
    target_reps: String(ex.target_reps || '').trim(),
    target_weight: String(ex.target_weight || '').trim()
  }));

  rows.sort((a, b) => {
    const ex = a.exercise.localeCompare(b.exercise);
    if (ex !== 0) return ex;
    const sa = parseInt(a.set, 10);
    const sb = parseInt(b.set, 10);
    if (Number.isFinite(sa) && Number.isFinite(sb) && sa !== sb) return sa - sb;
    if (a.set !== b.set) return a.set.localeCompare(b.set);
    const reps = a.target_reps.localeCompare(b.target_reps);
    if (reps !== 0) return reps;
    return a.target_weight.localeCompare(b.target_weight);
  });

  const parts = rows.map(row => [
    row.exercise,
    row.set,
    row.target_reps,
    row.target_weight
  ].join('|'));
  return parts.join('||');
}

function buildLegacyPlanSignature(exercises) {
  if (!Array.isArray(exercises)) return '';
  const parts = exercises.map(ex => [
    ex.exercise || '',
    ex.set || '',
    ex.target_reps || '',
    ex.target_weight || ''
  ].join('|'));
  return parts.join('||');
}

function getPlanSignatureCandidates() {
  const sigs = [];
  if (currentPlanSignature) sigs.push(currentPlanSignature);
  try {
    const legacy = buildLegacyPlanSignature(workoutData || []);
    if (legacy && legacy !== currentPlanSignature) sigs.push(legacy);
  } catch (e) {}
  return sigs;
}

function hashSignature(sig) {
  const s = String(sig || '');
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h) + s.charCodeAt(i);
    h |= 0;
  }
  return (h >>> 0).toString(36);
}

function getPlanSignatureHash(sig) {
  return sig ? hashSignature(sig) : 'none';
}

// Auto-save functions
function autoSave() {
  if (!currentDay) return;
  
  const indicator = document.getElementById('save-indicator');
  indicator.textContent = 'Saving...';
  indicator.className = 'save-indicator saving';
  
  const data = collectWorkoutData();
  localStorage.setItem(getStorageKey(), JSON.stringify(data));
  localStorage.setItem(getCustomExercisesKey(), JSON.stringify(customExercises));
  if (currentPlanSignature) {
    localStorage.setItem(getSignatureKey(), currentPlanSignature);
  }
  scheduleDraftSave(data);
  
  setTimeout(() => {
    indicator.textContent = 'Saved (draft)';
    indicator.className = 'save-indicator saved';
    setTimeout(() => {
      indicator.textContent = 'Auto-save (draft)';
      indicator.className = 'save-indicator';
    }, 1500);
  }, 300);
}

function triggerAutoSave() {
  if (saveTimeout) clearTimeout(saveTimeout);
  saveTimeout = setTimeout(autoSave, 500);
}

function loadSavedData(expectedSignature) {
  const saved = localStorage.getItem(getStorageKey());
  if (!saved) return null;
  if (expectedSignature) {
    const sig = localStorage.getItem(getSignatureKey());
    // If there's no signature or it doesn't match, treat as stale and ignore.
    if (!sig || sig !== expectedSignature) return null;
  }
  return JSON.parse(saved);
}

function loadSavedDataLenient() {
  const saved = localStorage.getItem(getStorageKey());
  if (!saved) return null;
  try { return JSON.parse(saved); } catch (e) { return null; }
}

function hasAnyLoggedSets(data) {
  if (!data || typeof data !== 'object') return false;
  return Object.values(data).some(ex => Array.isArray(ex?.sets) && ex.sets.some(s => s && (s.weight || s.reps || s.done)));
}

let draftSaveTimeout = null;
let draftSavePending = null;

function scheduleDraftSave(savedData) {
  if (!currentDay) return;
  if (!hasAnyLoggedSets(savedData)) return;

  const date = document.getElementById('workout-date')?.value || '';
  const day = currentDay;
  const startTime = document.getElementById('workout-start-time')?.value || window.workoutStartTime || '';

  draftSavePending = {
    date,
    day,
    planSignature: currentPlanSignature || '',
    savedData,
    customExercises,
    startTime
  };

  if (draftSaveTimeout) clearTimeout(draftSaveTimeout);
  draftSaveTimeout = setTimeout(async () => {
    const payload = draftSavePending;
    draftSavePending = null;
    if (!payload || !hasAnyLoggedSets(payload.savedData)) return;
    try {
      await fetch('/api/workout-draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (e) {}
  }, 1200);
}

async function deleteWorkoutDraft(date, day, planSignature) {
  if (!date || !day) return;
  try {
    await fetch('/api/workout-draft', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date, day, planSignature: planSignature || '' })
    });
  } catch (e) {}
}

async function tryHydrateDraftFromServer(day) {
  if (!day) return null;
  const date = document.getElementById('workout-date')?.value || '';
  if (!date) return null;
  try {
    const url = `/api/workout-draft?date=${encodeURIComponent(date)}&day=${encodeURIComponent(day)}&planSignature=${encodeURIComponent(currentPlanSignature || '')}`;
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const json = await resp.json();
    const draft = json?.draft || null;
    if (draft?.savedData && typeof draft.savedData === 'object') {
      applySavedData(draft.savedData);
      return draft;
    }
  } catch (e) {}
  return null;
}

function loadCustomExercises() {
  const saved = localStorage.getItem(getCustomExercisesKey());
  return saved ? JSON.parse(saved) : [];
}

function makeSetUID() {
  try {
    const a = new Uint32Array(2);
    crypto.getRandomValues(a);
    return `s_${a[0].toString(16)}${a[1].toString(16)}`;
  } catch (e) {
    return `s_${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
  }
}

function ensureSetUIDs() {
  document.querySelectorAll('.exercise-card .set-row').forEach(row => {
    if (!row.dataset.entryUid) row.dataset.entryUid = makeSetUID();
  });
}

function collectWorkoutData() {
  const exercises = document.querySelectorAll('.exercise-card');
  const data = {};
  
  exercises.forEach(card => {
    const exerciseName = card.dataset.exercise;
    const notes = card.querySelector('.notes-input')?.value || '';
    const sets = [];
    
    card.querySelectorAll('.set-row').forEach(setRow => {
      if (!setRow.dataset.entryUid) setRow.dataset.entryUid = makeSetUID();
      sets.push({
        uid: setRow.dataset.entryUid,
        weight: setRow.querySelector('.weight-input')?.value || '',
        reps: setRow.querySelector('.reps-input')?.value || '',
        done: setRow.querySelector('.set-done')?.classList.contains('checked') || false,
        targetWeight: setRow.querySelector('.weight-input')?.dataset.targetDisplay || '',
        targetReps: setRow.querySelector('.reps-input')?.dataset.targetDisplay || ''
      });
    });
    
    data[exerciseName] = { notes, sets, isCustom: card.dataset.custom === 'true' };
  });
  
  return data;
}

function applySavedData(savedData) {
  if (!savedData) return;
  
  Object.entries(savedData).forEach(([exerciseName, data]) => {
    const card = document.querySelector(`.exercise-card[data-exercise="${exerciseName}"]`);
    if (!card) return;
    
    if (data.notes) {
      const notesInput = card.querySelector('.notes-input');
      if (notesInput) notesInput.value = data.notes;
    }
    
    const setRows = card.querySelectorAll('.set-row');
    data.sets.forEach((set, i) => {
      if (setRows[i]) {
        if (set?.uid && !setRows[i].dataset.entryUid) {
          setRows[i].dataset.entryUid = set.uid;
        }
        const weightInput = setRows[i].querySelector('.weight-input');
        const repsInput = setRows[i].querySelector('.reps-input');
        const doneBtn = setRows[i].querySelector('.set-done');
        
        if (weightInput && set.weight) {
          weightInput.value = set.weight;
          updateInputStyle(weightInput);
        }
        if (repsInput && set.reps) {
          repsInput.value = set.reps;
          updateInputStyle(repsInput);
        }
        if (doneBtn && set.done) {
          doneBtn.classList.add('checked');
        }
      }
    });
  });

  // Ensure every visible set row has a stable UID (for idempotent entry_id)
  ensureSetUIDs();
}

function updateInputStyle(input) {
  const value = parseFloat(input.value);
  const target = parseFloat(input.dataset.target);
  
  input.classList.remove('filled', 'above-target', 'below-target');
  
  if (input.value) {
    input.classList.add('filled');
    if (!isNaN(value) && !isNaN(target)) {
      if (value > target) {
        input.classList.add('above-target');
      } else if (value < target) {
        input.classList.add('below-target');
      }
    }
  }
}

// Day selection â€” uses same navigation system as swiping
document.querySelectorAll('.day-btn').forEach(btn => {
  btn.addEventListener('click', async () => {
    const clickedDay = btn.dataset.day;
    
    // Handle custom workout separately
    if (clickedDay === 'Custom') {
      document.querySelectorAll('.day-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentDay = clickedDay;
      showCustomWorkoutModal();
      return;
    }

    // Find matching slot in the navigation.
    // When currently viewing an upcoming/next-up slot, prefer the upcoming
    // version of the clicked day (not the completed past slot).
    const currentSlot = _workoutSlots[_currentSlotIdx];
    const isCurrentlyUpcoming = currentSlot && (currentSlot.isNextUp || currentSlot.isUpcoming);
    let slotIdx = -1;
    if (isCurrentlyUpcoming) {
      // Prefer upcoming/nextUp slot for the clicked day
      slotIdx = _workoutSlots.findIndex(s => s.day === clickedDay && (s.isNextUp || s.isUpcoming));
    }
    if (slotIdx === -1) {
      // Fall back to any matching slot (first match = past)
      slotIdx = _workoutSlots.findIndex(s => s.day === clickedDay);
    }
    if (slotIdx !== -1 && slotIdx !== _currentSlotIdx) {
      // Navigate to the existing slot with animation
      navigateToSlot(slotIdx);
    } else if (slotIdx === -1) {
      // Day not in rotation slots â€” load directly with slide animation
      document.querySelectorAll('.day-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentDay = clickedDay;

      // Update hero
      const badge = document.getElementById('workout-card-badge');
      const dayLabel = document.getElementById('workout-card-day');
      const dateLabel = document.getElementById('workout-card-date');
      if (badge) badge.style.display = 'none';
      if (dayLabel) dayLabel.textContent = getSessionDayLabel(currentDay);
      if (dateLabel) dateLabel.textContent = '';

      // Fade content out and back in
      const slide = document.getElementById('workout-content-slide');
      if (slide && !_slotNavBusy) {
        _slotNavBusy = true;
        slide.style.minHeight = slide.offsetHeight + 'px';
        slide.classList.add('wc-fade-out');
        const afterOut = () => {
          slide.removeEventListener('animationend', afterOut);
          slide.classList.remove('wc-fade-out');
          loadWorkout(currentDay);
          slide.style.setProperty('--wc-dir', '20px');
          slide.classList.add('wc-fade-in');
          const afterIn = () => {
            slide.removeEventListener('animationend', afterIn);
            slide.classList.remove('wc-fade-in');
            slide.style.minHeight = '';
            _slotNavBusy = false;
          };
          slide.addEventListener('animationend', afterIn, { once: true });
        };
        slide.addEventListener('animationend', afterOut, { once: true });
      } else {
        await loadWorkout(currentDay);
      }
    }
    // If slotIdx === _currentSlotIdx, already on this slot, do nothing
  });
});

// Load PRs on startup
loadAllPRs();

const WORKOUT_LOG_QUEUE_KEY_GLOBAL = 'workout_log_queue_v1';

function loadWorkoutQueueGlobal() {
  try {
    const raw = localStorage.getItem(WORKOUT_LOG_QUEUE_KEY_GLOBAL);
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function removeWorkoutFromQueueGlobal(workoutId) {
  try {
    const q = loadWorkoutQueueGlobal().filter(x => x && x.workout_id !== workoutId);
    localStorage.setItem(WORKOUT_LOG_QUEUE_KEY_GLOBAL, JSON.stringify(q));
  } catch (e) {}
}

function findQueuedWorkoutGlobal(date, day) {
  const pendingKey = `pending_workout_log_${date}_${day}`;
  try {
    const pendingRaw = localStorage.getItem(pendingKey);
    if (pendingRaw) {
      const pending = JSON.parse(pendingRaw);
      if (pending?.entries?.length) return { source: 'pending', key: pendingKey, item: pending };
    }
  } catch (e) {}

  try {
    const q = loadWorkoutQueueGlobal();
    const match = q.find(x => x && x.date === date && x.day === day && Array.isArray(x.entries) && x.entries.length);
    if (match) return { source: 'queue', item: match };
  } catch (e) {}

  return null;
}

async function attemptRecoverQueuedWorkout(date, day) {
  if (!date || !day) return { recovered: false };
  const found = findQueuedWorkoutGlobal(date, day);
  if (!found || !found.item) return { recovered: false };

  try {
    const resp = await fetch('/api/log-workout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries: found.item.entries })
    });

    if (!resp.ok) return { recovered: false };

    if (found.source === 'pending' && found.key) {
      try { localStorage.removeItem(found.key); } catch (e) {}
    }
    if (found.item?.workout_id) {
      removeWorkoutFromQueueGlobal(found.item.workout_id);
    }

    return { recovered: true };
  } catch (e) {
    return { recovered: false };
  }
}

async function loadWorkout(day, options = {}) {
  const container = document.getElementById('workout-container');
  container.innerHTML = '<div class="loading">Loading...</div>';
  const skipAutoJump = options.skipAutoJump === true || !!options.forceDate;

  // If a specific date was requested (e.g. from session card view), set it immediately
  if (options.forceDate) {
    const dateInput = document.getElementById('workout-date');
    if (dateInput) dateInput.value = options.forceDate;
  }
  
  // Force auto-jump for unchanged days (none in v2 â€” all days updated Feb 14 2026)
  const unchangedDays = [];
  const isUnchangedDay = unchangedDays.includes(day);
  
  try {
    const response = await fetch(`/api/workout-plan/${encodeURIComponent(day)}`);
    const data = await response.json();
    workoutData = data.exercises;
    currentPlanSignature = buildPlanSignature(workoutData);
    const planChanged = detectPlanSignatureChange(day, currentPlanSignature);
    const planChangedFlag = isUnchangedDay ? false : isPlanChangedDay(day);
    if (planChanged && !options.forceDate) {
      const todayISO = getAppISODate(new Date());
      const dateInput = document.getElementById('workout-date');
      if (dateInput && todayISO) {
        dateInput.value = todayISO;
      }
    }
    customExercises = loadCustomExercises();
    renderWorkout(day, workoutData);

    let savedDataApplied = false;
    const savedData = loadSavedData(currentPlanSignature);
    if (savedData) {
      applySavedData(savedData);
      savedDataApplied = true;
    } else {
      const draft = await tryHydrateDraftFromServer(day);
      if (draft?.savedData) savedDataApplied = true;
    }

    // If this workout was already completed in the selected week, jump to that date
    // unless the plan has changed (new rotation) or the caller asked to skip.
    // This prevents older weeks from overriding the current week's view.
    if (!skipAutoJump && !planChanged && !planChangedFlag && !_planChangeSkipAutoJump.has(day)) {
      const selectedDate = document.getElementById('workout-date').value;
      let targetWeekDate = selectedDate;
      const strictLatestForPlan = currentPlanSignature
        ? await getLatestLoggedWorkoutDateStrict(day, getPlanSignatureCandidates())
        : null;
      // Only allow signature-less fallbacks when there are already logged
      // workouts for the current plan. Without this, a new plan with no
      // logged data would jump to old-plan sessions and auto-lock them.
      const allowAnyFallback = !currentPlanSignature || !!strictLatestForPlan;

      // Primary: current week
      let bestDate = getWeeklyCompletedDate(targetWeekDate, day, currentPlanSignature);
      if (!bestDate && (!currentPlanSignature || strictLatestForPlan)) {
        bestDate = await findLatestLoggedDateInWeek(targetWeekDate, day, currentPlanSignature);
      }

      // Fallback: latest active rotation week (based on most recent workout logged)
      if (!bestDate && allowAnyFallback) {
        const latestAny = await getLatestLoggedAnyWorkoutDate();
        if (latestAny) {
          targetWeekDate = latestAny;
          bestDate = getWeeklyCompletedDate(targetWeekDate, day, currentPlanSignature);
          if (!bestDate) {
            bestDate = await findLatestLoggedDateInWeek(targetWeekDate, day, currentPlanSignature);
          }
        }
      }

      // Final fallback: same week, but ignore plan signature
      if (!bestDate && allowAnyFallback) {
        bestDate = await findLatestLoggedDateInWeek(targetWeekDate, day, null);
      }

      // Last resort: pick the latest logged session for this day (any week)
      if (!bestDate && allowAnyFallback) {
        bestDate = await getLatestLoggedWorkoutDate(day);
      }

      // If local weekly completion is stale, override with server completion date.
      // Only check when we already have v2 data (allowAnyFallback). Without
      // this, old-plan completions leak through the server-side fallback and
      // set lock keys for the new plan.
      if (allowAnyFallback) {
        try {
          const completionDate = await getLatestCompletionDate(day, currentPlanSignature);
          if (completionDate && (!bestDate || completionDate > bestDate)) {
            bestDate = completionDate;
            setWeeklyCompleted(bestDate, day, bestDate, currentPlanSignature);
            const lockKey = getWorkoutLockKey(bestDate, day, currentPlanSignature);
            localStorage.setItem(lockKey, 'true');
          }
        } catch (e) {}
      }

      if (bestDate && bestDate !== selectedDate) {
        document.getElementById('workout-date').value = bestDate;
        return await loadWorkout(day, { skipAutoJump: true });
      }
    }

    if (planChangedFlag) {
      const rotationStart = getRotationStartDate();
      const selectedDate = document.getElementById('workout-date').value;
      const todayISO = getAppISODate(new Date());
      if (rotationStart && selectedDate && selectedDate < rotationStart && todayISO) {
        const dateInput = document.getElementById('workout-date');
        if (dateInput) {
          dateInput.value = todayISO;
          return await loadWorkout(day, { skipAutoJump: true });
        }
      }
    }

    if (_planChangeSkipAutoJump.has(day)) {
      _planChangeSkipAutoJump.delete(day);
    }

    // Show last session performance (previous week/rotation) while keeping current inputs empty.
    // Uses "before" to exclude the currently selected date.
    try {
      const workoutDateForHints = document.getElementById('workout-date').value;
      const previousSession = await getPreviousWorkoutSession(day, workoutDateForHints);
      applyPreviousSessionHints(previousSession);
    } catch (e) {}

    // Hydrate from server log so the workout view matches Progress metrics
    const workoutDate = document.getElementById('workout-date').value;
    let hasServerLog = await hydrateWorkoutFromServer(workoutDate, day);

    if (!hasServerLog) {
      try {
        const recovery = await attemptRecoverQueuedWorkout(workoutDate, day);
        if (recovery?.recovered) {
          hasServerLog = await hydrateWorkoutFromServer(workoutDate, day);
        }
      } catch (e) {}
    }

    // Only attempt lenient (signature-less) draft recovery when there is
    // no current plan signature.  With a plan signature, stale autosave
    // data from a prior plan rotation would pollute the new workout with
    // old exercises/reps.  Better to show a clean slate.
    if (!hasServerLog && !savedDataApplied && !currentPlanSignature) {
      const lenient = loadSavedDataLenient();
      if (lenient) {
        applySavedData(lenient);
        savedDataApplied = true;
        showToast('Recovered local draft (signature mismatch).', 'info');
      }
    }

    let hasQueuedLog = false;
    if (!hasServerLog) {
      try {
        const queued = findQueuedWorkoutGlobal(workoutDate, day);
        if (queued) {
          hasQueuedLog = true;
          showQueuedLogBanner(workoutDate, day);
        }
      } catch (e) {}
    }

    // If completion exists but no set log was found, show recovery prompt.
    try {
      const completionDate = await getLatestCompletionDate(day, currentPlanSignature);
      const todayISO = getAppISODate(new Date());
      if (!hasQueuedLog && !hasServerLog && completionDate && completionDate === workoutDate && completionDate === todayISO) {
        showMissingLogBanner(workoutDate, day, completionDate);
      } else {
        if (!hasQueuedLog) hideMissingLogBanner();
      }
    } catch (e) {
      if (!hasQueuedLog) hideMissingLogBanner();
    }

    // Backfill: for older workouts, generate and persist summaries on view.
    // Uses server AI when available, with a local fallback.
    if (hasServerLog && isPastISODate(workoutDate)) {
      await summarizeWorkoutNotesWithAI(workoutDate, day);
    }

    // Apply note view (summary/original) after summaries are generated.
    applyStoredNoteViews(workoutDate, day);

    // Fill per-set deltas using exercise history across any day/rotation.
    try {
      await applyExerciseHistoryDeltas();
    } catch (e) {}

    // Show workout insights (week vs last week) for all workouts, not just locked.
    // lockWorkout() also calls renderWorkoutInsights so only trigger here for unlocked.
    try {
      if (!isWorkoutLocked()) {
        await renderWorkoutInsights(workoutDate, day);
      }
    } catch (e) {}

    // If it's a past date and it already has server-logged data, force read-only.
    // This prevents editing historical workouts after they've been saved.
    if (!isWorkoutLocked() && hasServerLog && isPastISODate(workoutDate)) {
      await lockWorkout();
    }
  } catch (err) {
    container.innerHTML = '<div class="loading">Error loading workout</div>';
  }
}

// ==================== WEEKLY WORKOUT COMPLETION ====================

function toISODate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isValidISODate(dateStr) {
  return typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
}

function isPastISODate(dateStr) {
  if (!isValidISODate(dateStr)) return false;
  const todayISO = getAppISODate(new Date());
  return dateStr < todayISO;
}

function addDaysToISO(dateStr, days) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.split('-').map(n => parseInt(n, 10));
  if (!y || !m || !d) return '';
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return toISODate(dt);
}

// Week starts on Monday
function getWeekStart(dateStr) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.split('-').map(n => parseInt(n, 10));
  if (!y || !m || !d) return '';
  const dt = new Date(y, m - 1, d);
  const day = dt.getDay(); // 0=Sun..6=Sat
  const diffToMonday = (day === 0 ? -6 : 1) - day;
  dt.setDate(dt.getDate() + diffToMonday);
  return toISODate(dt);
}

function getWeeklyCompletionKey(weekStart, workoutDay, planSignature) {
  const planHash = getPlanSignatureHash(planSignature);
  return `workout_week_completed_${weekStart}_${workoutDay}_${planHash}`;
}

function getWeeklyCompletedDate(dateStr, workoutDay, planSignature) {
  const weekStart = getWeekStart(dateStr);
  if (!weekStart || !workoutDay) return null;
  const key = getWeeklyCompletionKey(weekStart, workoutDay, planSignature);
  const val = localStorage.getItem(key);
  return val || null;
}

// Backfill weekly completion for workouts completed before weekly mapping existed.
// Scans date+day lock keys for the selected week and sets the weekly key.
function ensureWeeklyCompletion(dateStr, workoutDay, planSignature) {
  const existing = getWeeklyCompletedDate(dateStr, workoutDay, planSignature);
  if (existing) return existing;
  const weekStart = getWeekStart(dateStr);
  if (!weekStart || !workoutDay) return null;

  for (let i = 0; i < 7; i++) {
    const ds = addDaysToISO(weekStart, i);
    const lockKey = getWorkoutLockKey(ds, workoutDay, planSignature);
    if (localStorage.getItem(lockKey) === 'true') {
      const wkKey = getWeeklyCompletionKey(weekStart, workoutDay, planSignature);
      localStorage.setItem(wkKey, ds);
      return ds;
    }
  }
  return null;
}

function setWeeklyCompleted(dateStr, workoutDay, completedDateStr, planSignature) {
  const weekStart = getWeekStart(dateStr);
  if (!weekStart || !workoutDay || !completedDateStr) return;
  const key = getWeeklyCompletionKey(weekStart, workoutDay, planSignature);
  localStorage.setItem(key, completedDateStr);
}

function getWorkoutLockKey(dateStr, workoutDay, planSignature) {
  const planHash = getPlanSignatureHash(planSignature);
  return `workout_locked_${dateStr}_${workoutDay}_${planHash}`;
}

function cssEscapeIdent(value) {
  try {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
  } catch (e) {}
  // Minimal fallback for attribute selectors
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function getWorkoutDayAliases(day) {
  const d = String(day || '').trim();
  if (!d) return [];
  const aliases = new Set([d]);
  const map = {
    'Day 1 - Push A': 'Push',
    'Day 2 - Pull A': 'Pull',
    'Day 3 - Legs A': 'Legs'
  };
  if (map[d]) aliases.add(map[d]);
  return Array.from(aliases);
}

function isSameWorkoutDay(entryDay, selectedDay) {
  const entry = String(entryDay || '').trim();
  if (!entry) return false;
  const aliases = getWorkoutDayAliases(selectedDay);
  return aliases.includes(entry);
}

async function hydrateWorkoutFromServer(dateStr, workoutDay) {
  if (!dateStr || !workoutDay) return false;

  // Unchanged days bypass plan signature filtering (none in v2 â€” all days updated Feb 14 2026)
  const unchangedDays = [];
  const isUnchangedDay = unchangedDays.includes(workoutDay);

  try {
    const qs = new URLSearchParams({ start: dateStr, end: dateStr });
    if (!isUnchangedDay && currentPlanSignature) qs.set('planSignature', currentPlanSignature);
    let res = await fetch(`/api/progress?${qs.toString()}`);
    if (!res.ok) return false;
    const payload = await res.json();
    let entries = (payload.entries || []).filter(e => e.date === dateStr && isSameWorkoutDay(e.day, workoutDay));
    // If signature-filtered query found nothing, always fall back to
    // signature-less query. This handles entries logged before plan
    // signatures were introduced, and past sessions viewed from slots.
    if (!entries.length && !isUnchangedDay && currentPlanSignature) {
      const fallback = new URLSearchParams({ start: dateStr, end: dateStr });
      res = await fetch(`/api/progress?${fallback.toString()}`);
      if (res.ok) {
        const fallbackPayload = await res.json();
        entries = (fallbackPayload.entries || []).filter(e => e.date === dateStr && isSameWorkoutDay(e.day, workoutDay));
      }
    }
    if (!entries.length) return false;

    const loggedTime = entries.find(e => e.time)?.time;
    if (loggedTime) {
      const timeInput = document.getElementById('workout-start-time');
      if (timeInput) timeInput.value = loggedTime;
    }

    const byExercise = {};
    entries.forEach(e => {
      const ex = e.exercise;
      if (!ex) return;
      if (!byExercise[ex]) byExercise[ex] = { notes: '', sets: [] };
      const setIndex = Math.max(0, (parseInt(e.set, 10) || 1) - 1);
      byExercise[ex].sets[setIndex] = {
        weight: e.actual_weight ?? '',
        reps: e.actual_reps ?? '',
        done: !!e.completed
      };
      if (e.notes && !byExercise[ex].notes) byExercise[ex].notes = e.notes;
    });

    Object.entries(byExercise).forEach(([exerciseName, data]) => {
      const card = document.querySelector(`.exercise-card[data-exercise="${cssEscapeIdent(exerciseName)}"]`);
      if (!card) return;

      if (data.notes) {
        const notesInput = card.querySelector('.notes-input');
        if (notesInput) notesInput.value = data.notes;
      }

      const setRows = card.querySelectorAll('.set-row');
      data.sets.forEach((set, i) => {
        if (!setRows[i]) return;
        const weightInput = setRows[i].querySelector('.weight-input');
        const repsInput = setRows[i].querySelector('.reps-input');
        const doneBtn = setRows[i].querySelector('.set-done');

        if (weightInput && set.weight !== '') {
          weightInput.value = String(set.weight);
          updateInputStyle(weightInput);
        }
        if (repsInput && set.reps !== '') {
          repsInput.value = String(set.reps);
          updateInputStyle(repsInput);
        }
        if (doneBtn && set.done) {
          doneBtn.classList.add('checked');
        }
      });
    });

    updateWorkoutProgress();
    return true;
  } catch (err) {
    // Silent: hydration is best-effort
    return false;
  }
}

const _weeklyLoggedDateCache = new Map();

async function getLatestLoggedWorkoutDate(workoutDay) {
  if (!workoutDay) return null;
  // Unchanged days bypass plan signature filtering (none in v2 â€” all days updated Feb 14 2026)
  const unchangedDays = [];
  const isUnchangedDay = unchangedDays.includes(workoutDay);
  
  try {
    const qs = new URLSearchParams({ day: workoutDay });
    // Only use plan signature for B-days (which were changed)
    if (!isUnchangedDay && currentPlanSignature) qs.set('planSignature', currentPlanSignature);
    const res = await fetch(`/api/workouts/latest?${qs.toString()}`);
    if (!res.ok) return null;
    const payload = await res.json();
    return payload?.date || null;
  } catch (e) {
    return null;
  }
}

async function getLatestLoggedWorkoutDateStrict(workoutDay, planSignature) {
  if (!workoutDay) return null;
  try {
    const sigs = Array.isArray(planSignature) ? planSignature.filter(Boolean) : [planSignature].filter(Boolean);
    const attempts = sigs.length > 0 ? sigs : [''];

    for (const sig of attempts) {
      const qs = new URLSearchParams({ day: workoutDay });
      if (sig) qs.set('planSignature', sig);
      const res = await fetch(`/api/workouts/latest?${qs.toString()}`);
      if (!res.ok) continue;
      const payload = await res.json();
      if (payload?.date) return payload.date;
    }
    return null;
  } catch (e) {
    return null;
  }
}

async function getLatestLoggedAnyWorkoutDate() {
  try {
    const qs = new URLSearchParams();
    if (currentPlanSignature) qs.set('planSignature', currentPlanSignature);
    const res = await fetch(`/api/workouts/latest-any?${qs.toString()}`);
    if (!res.ok) return null;
    const payload = await res.json();
    return payload?.date || null;
  } catch (e) {
    return null;
  }
}

async function getLatestCompletionDate(workoutDay, planSignature) {
  if (!workoutDay) return null;
  try {
    const qs = new URLSearchParams({ day: workoutDay });
    if (planSignature) qs.set('planSignature', planSignature);
    const res = await fetch(`/api/workouts/completion-latest?${qs.toString()}`);
    if (!res.ok) return null;
    const payload = await res.json();
    return payload?.date || null;
  } catch (e) {
    return null;
  }
}

async function findLatestLoggedDateInWeek(dateStr, workoutDay, planSignature) {
  const weekStart = getWeekStart(dateStr);
  if (!weekStart || !workoutDay) return null;
  const cacheKey = `${weekStart}::${workoutDay}::${planSignature || 'any'}`;
  if (_weeklyLoggedDateCache.has(cacheKey)) return _weeklyLoggedDateCache.get(cacheKey);

  const weekEnd = addDaysToISO(weekStart, 6);
  try {
    const qs = new URLSearchParams({ start: weekStart, end: weekEnd });
    if (planSignature) qs.set('planSignature', planSignature);
    let res = await fetch(`/api/progress?${qs.toString()}`);
    if (!res.ok) {
      _weeklyLoggedDateCache.set(cacheKey, null);
      return null;
    }
    const payload = await res.json();
    const dates = new Set(
      (payload.entries || [])
        .filter(e => isSameWorkoutDay(e.day, workoutDay) && e.date)
        .map(e => e.date)
    );

    if (dates.size === 0) {
      _weeklyLoggedDateCache.set(cacheKey, null);
      return null;
    }

    // ISO date string ordering matches chronological ordering
    const latest = Array.from(dates).sort().pop();

    // Backfill weekly completion state from server logs so past workouts
    // (logged before local lock keys existed) still appear completed.
    try {
      setWeeklyCompleted(weekStart, workoutDay, latest, planSignature);
      const lockKey = getWorkoutLockKey(latest, workoutDay, planSignature);
      if (localStorage.getItem(lockKey) !== 'true') {
        localStorage.setItem(lockKey, 'true');
      }
    } catch (e) {}

    _weeklyLoggedDateCache.set(cacheKey, latest);
    return latest;
  } catch (err) {
    _weeklyLoggedDateCache.set(cacheKey, null);
    return null;
  }
}

async function findLatestLoggedDateSince(startDate, workoutDay) {
  if (!startDate || !workoutDay) return null;
  try {
    const todayISO = getAppISODate(new Date());
    const res = await fetch(`/api/progress?start=${startDate}&end=${todayISO}`);
    if (!res.ok) return null;
    const payload = await res.json();
    const dates = new Set(
      (payload.entries || [])
        .filter(e => isSameWorkoutDay(e.day, workoutDay) && e.date)
        .map(e => e.date)
    );
    if (dates.size === 0) return null;
    return Array.from(dates).sort().pop();
  } catch (e) {
    return null;
  }
}

function parseTarget(val) {
  if (!val) return NaN;
  const match = val.toString().match(/[\d.]+/);
  return match ? parseFloat(match[0]) : NaN;
}

const _previousSessionCache = new Map();

async function getPreviousWorkoutSession(workoutDay, beforeDateStr) {
  if (!workoutDay) return { date: null, time: null, entries: [] };
  const before = beforeDateStr ? String(beforeDateStr) : '';
  const cacheKey = `${workoutDay}::${before}`;
  if (_previousSessionCache.has(cacheKey)) return _previousSessionCache.get(cacheKey);

  // Unchanged days bypass plan signature filtering (none in v2 â€” all days updated Feb 14 2026)
  const unchangedDays = [];
  const isUnchangedDay = unchangedDays.includes(workoutDay);

  try {
    const qs = new URLSearchParams({ day: workoutDay });
    if (before) qs.set('before', before);
    // Only use plan signature for B-days (which were changed)
    if (!isUnchangedDay && currentPlanSignature) qs.set('planSignature', currentPlanSignature);
    const res = await fetch(`/api/workouts/previous-session?${qs.toString()}`);
    if (!res.ok) {
      const empty = { date: null, time: null, entries: [] };
      _previousSessionCache.set(cacheKey, empty);
      return empty;
    }
    let payload = await res.json();
    const strictDate = currentPlanSignature
      ? await getLatestLoggedWorkoutDateStrict(workoutDay, getPlanSignatureCandidates())
      : null;
    // Only fall back to signature-less queries when v2 data already exists
    // (strictDate is truthy). Without this, a fresh v2 plan would load old
    // plan sessions as "last time" hints (e.g. showing Jan 26 instead of Feb 12).
    const allowLegacyFallback = !!strictDate;
    if (!payload?.entries?.length && !isUnchangedDay && currentPlanSignature && allowLegacyFallback) {
      const fallback = new URLSearchParams({ day: workoutDay });
      if (before) fallback.set('before', before);
      const fallbackRes = await fetch(`/api/workouts/previous-session?${fallback.toString()}`);
      if (fallbackRes.ok) payload = await fallbackRes.json();
    }
    const session = {
      date: payload?.date || null,
      time: payload?.time || null,
      entries: Array.isArray(payload?.entries) ? payload.entries : []
    };
    _previousSessionCache.set(cacheKey, session);
    return session;
  } catch (e) {
    const empty = { date: null, time: null, entries: [] };
    _previousSessionCache.set(cacheKey, empty);
    return empty;
  }
}

function getTargetUnit(targetDisplay) {
  const s = String(targetDisplay || '').toLowerCase();
  if (s.includes('lb')) return 'lb';
  if (s.includes('kg')) return 'kg';
  return '';
}

function formatSignedDelta(delta, unit) {
  if (!Number.isFinite(delta) || delta === 0) return '';
  const sign = delta > 0 ? '+' : '';
  const rounded = Math.round(delta * 10) / 10;
  return `${sign}${rounded}${unit || ''}`;
}

function applyPreviousSessionHints(session) {
  const banner = document.getElementById('last-session-banner');
  if (banner) {
    if (session && session.date) {
      const when = `${session.date}${session.time ? ` ${session.time}` : ''}`;
      banner.textContent = `Last time: ${when}`;
      banner.style.display = 'block';
    } else {
      banner.style.display = 'none';
      banner.textContent = '';
    }
  }

  const entries = (session && Array.isArray(session.entries)) ? session.entries : [];
  const byKey = new Map();
  for (const e of entries) {
    const ex = String(e.exercise || '').trim();
    const set = String(e.set || '').trim();
    if (!ex || !set) continue;
    byKey.set(`${ex}__${set}`, e);
  }

  document.querySelectorAll('.exercise-card').forEach(card => {
    const exerciseName = String(card.dataset.exercise || '').trim();
    if (!exerciseName) return;

    card.querySelectorAll('.set-row').forEach(row => {
      const setNum = String(row.dataset.set || '').trim();
      const entry = byKey.get(`${exerciseName}__${setNum}`);

      const weightEl = row.querySelector('.last-weight');
      const repsEl = row.querySelector('.last-reps');
      const deltaWeightEl = row.querySelector('.delta-weight');
      const deltaRepsEl = row.querySelector('.delta-reps');

      if (!entry) {
        if (weightEl) { weightEl.style.display = 'none'; weightEl.textContent = ''; }
        if (repsEl) { repsEl.style.display = 'none'; repsEl.textContent = ''; }
        if (deltaWeightEl) {
          deltaWeightEl.textContent = 'â€”';
          deltaWeightEl.classList.remove('delta-pos', 'delta-neg', 'delta-neutral');
          deltaWeightEl.classList.add('delta-neutral');
          deltaWeightEl.style.display = 'block';
        }
        if (deltaRepsEl) {
          deltaRepsEl.textContent = 'â€”';
          deltaRepsEl.classList.remove('delta-pos', 'delta-neg', 'delta-neutral');
          deltaRepsEl.classList.add('delta-neutral');
          deltaRepsEl.style.display = 'block';
        }
        return;
      }

      const weightInput = row.querySelector('.weight-input');
      const repsInput = row.querySelector('.reps-input');
      const lastWeightDisplay = String(entry.actual_weight || '').trim();
      const lastRepsDisplay = String(entry.actual_reps || '').trim();

      if (weightEl) {
        const targetDisplay = weightInput?.dataset?.targetDisplay || '';
        const unit = getTargetUnit(targetDisplay);
        const unitLabel = unit ? ` ${unit}` : '';
        const targetVal = parseTarget(targetDisplay);
        const lastVal = parseTarget(lastWeightDisplay);
        const delta = (Number.isFinite(targetVal) && Number.isFinite(lastVal)) ? (targetVal - lastVal) : NaN;
        const deltaText = Number.isFinite(delta) && delta !== 0 ? ` (${formatSignedDelta(delta, unitLabel)})` : '';
        weightEl.textContent = `Last: ${lastWeightDisplay || '-'}${deltaText}`;
        weightEl.style.display = 'block';
      }

      if (deltaWeightEl) {
        const targetDisplay = weightInput?.dataset?.targetDisplay || '';
        const unit = getTargetUnit(targetDisplay);
        const unitLabel = unit ? ` ${unit}` : '';
        const targetVal = parseTarget(targetDisplay);
        const lastVal = parseTarget(lastWeightDisplay);
        const delta = (Number.isFinite(targetVal) && Number.isFinite(lastVal)) ? (targetVal - lastVal) : NaN;
        if (Number.isFinite(delta)) {
          const deltaText = `${formatSignedDelta(delta, unitLabel)}`;
          deltaWeightEl.textContent = deltaText || '0';
          deltaWeightEl.classList.remove('delta-pos', 'delta-neg', 'delta-neutral');
          deltaWeightEl.classList.add(delta > 0 ? 'delta-pos' : (delta < 0 ? 'delta-neg' : 'delta-neutral'));
          deltaWeightEl.style.display = 'block';
        } else {
          deltaWeightEl.style.display = 'none';
          deltaWeightEl.textContent = '';
        }
      }

      if (repsEl) {
        const targetDisplay = repsInput?.dataset?.targetDisplay || '';
        const targetVal = parseTarget(targetDisplay);
        const lastVal = parseTarget(lastRepsDisplay);
        const delta = (Number.isFinite(targetVal) && Number.isFinite(lastVal)) ? (targetVal - lastVal) : NaN;
        const repUnit = Number.isFinite(delta) && delta !== 0 ? (Math.abs(delta) === 1 ? ' rep' : ' reps') : '';
        const deltaText = Number.isFinite(delta) && delta !== 0 ? ` (${formatSignedDelta(delta, '')}${repUnit})` : '';
        repsEl.textContent = `Last: ${lastRepsDisplay || '-'}${deltaText}`;
        repsEl.style.display = 'block';
      }

      if (deltaRepsEl) {
        const targetDisplay = repsInput?.dataset?.targetDisplay || '';
        const targetVal = parseTarget(targetDisplay);
        const lastVal = parseTarget(lastRepsDisplay);
        const delta = (Number.isFinite(targetVal) && Number.isFinite(lastVal)) ? (targetVal - lastVal) : NaN;
        if (Number.isFinite(delta)) {
          const repUnit = Math.abs(delta) === 1 ? ' rep' : ' reps';
          const deltaText = `${formatSignedDelta(delta, '')}${repUnit}`;
          deltaRepsEl.textContent = deltaText || '0 reps';
          deltaRepsEl.classList.remove('delta-pos', 'delta-neg', 'delta-neutral');
          deltaRepsEl.classList.add(delta > 0 ? 'delta-pos' : (delta < 0 ? 'delta-neg' : 'delta-neutral'));
          deltaRepsEl.style.display = 'block';
        } else {
          deltaRepsEl.style.display = 'none';
          deltaRepsEl.textContent = '';
        }
      }
    });
  });
}

const _exerciseHistoryCache = new Map();

async function getExerciseHistory(exerciseName) {
  const key = String(exerciseName || '').trim();
  if (!key) return [];
  if (_exerciseHistoryCache.has(key)) return _exerciseHistoryCache.get(key);
  try {
    const res = await fetch(`/api/exercise-history/${encodeURIComponent(key)}`);
    if (!res.ok) {
      _exerciseHistoryCache.set(key, []);
      return [];
    }
    const data = await res.json();
    const history = Array.isArray(data?.history) ? data.history : [];
    history.sort((a, b) => {
      const aKey = getEntryDateTimeKey(a);
      const bKey = getEntryDateTimeKey(b);
      if (aKey === bKey) return 0;
      return aKey < bKey ? -1 : 1;
    });
    _exerciseHistoryCache.set(key, history);
    return history;
  } catch (e) {
    _exerciseHistoryCache.set(key, []);
    return [];
  }
}

function getEntryDateTimeKey(entry) {
  const date = String(entry?.date || '').trim();
  const time = String(entry?.time || '').trim() || '00:00';
  return `${date}T${time}`;
}

function getLatestSetEntries(entries) {
  const map = new Map();
  (entries || []).forEach(e => {
    const ex = String(e?.exercise || '').trim();
    const set = String(e?.set || '').trim();
    if (!ex || !set) return;
    const hasData = String(e?.actual_reps || '').trim() || String(e?.actual_weight || '').trim();
    if (!hasData) return;
    const key = `${ex}__${set}`;
    map.set(key, e);
  });
  return map;
}

async function applyExerciseHistoryDeltas() {
  const cards = Array.from(document.querySelectorAll('.exercise-card'));
  if (!cards.length) return;

  await Promise.all(cards.map(async (card) => {
    const exerciseName = String(card.dataset.exercise || '').trim();
    if (!exerciseName) return;
    const history = await getExerciseHistory(exerciseName);
    if (!history.length) return;

    const latestBySet = getLatestSetEntries(history);
    card.querySelectorAll('.set-row').forEach(row => {
      const setNum = String(row.dataset.set || '').trim();
      if (!setNum) return;
      const key = `${exerciseName}__${setNum}`;
      const entry = latestBySet.get(key);

      const deltaWeightEl = row.querySelector('.delta-weight');
      const deltaRepsEl = row.querySelector('.delta-reps');
      if (!deltaWeightEl && !deltaRepsEl) return;

      const weightInput = row.querySelector('.weight-input');
      const repsInput = row.querySelector('.reps-input');

      const shouldFillWeight = deltaWeightEl && (!deltaWeightEl.textContent || deltaWeightEl.textContent.trim() === 'â€”');
      const shouldFillReps = deltaRepsEl && (!deltaRepsEl.textContent || deltaRepsEl.textContent.trim() === 'â€”');

      if (!entry) {
        return;
      }

      if (shouldFillWeight && deltaWeightEl) {
        const targetDisplay = weightInput?.dataset?.targetDisplay || '';
        const unit = getTargetUnit(targetDisplay);
        const unitLabel = unit ? ` ${unit}` : '';
        const targetVal = parseTarget(targetDisplay);
        const lastWeightDisplay = String(entry.actual_weight || entry.target_weight || '').trim();
        const lastVal = parseTarget(lastWeightDisplay);
        const delta = (Number.isFinite(targetVal) && Number.isFinite(lastVal)) ? (targetVal - lastVal) : NaN;
        if (Number.isFinite(delta)) {
          deltaWeightEl.textContent = `${formatSignedDelta(delta, unitLabel)}` || '0';
          deltaWeightEl.classList.remove('delta-pos', 'delta-neg', 'delta-neutral');
          deltaWeightEl.classList.add(delta > 0 ? 'delta-pos' : (delta < 0 ? 'delta-neg' : 'delta-neutral'));
          deltaWeightEl.style.display = 'block';
        }
      }

      if (shouldFillReps && deltaRepsEl) {
        const targetDisplay = repsInput?.dataset?.targetDisplay || '';
        const targetVal = parseTarget(targetDisplay);
        const lastRepsDisplay = String(entry.actual_reps || entry.target_reps || '').trim();
        const lastVal = parseTarget(lastRepsDisplay);
        const delta = (Number.isFinite(targetVal) && Number.isFinite(lastVal)) ? (targetVal - lastVal) : NaN;
        if (Number.isFinite(delta)) {
          const repUnit = Math.abs(delta) === 1 ? ' rep' : ' reps';
          deltaRepsEl.textContent = `${formatSignedDelta(delta, '')}${repUnit}` || '0 reps';
          deltaRepsEl.classList.remove('delta-pos', 'delta-neg', 'delta-neutral');
          deltaRepsEl.classList.add(delta > 0 ? 'delta-pos' : (delta < 0 ? 'delta-neg' : 'delta-neutral'));
          deltaRepsEl.style.display = 'block';
        }
      }
    });
  }));
}

function hideMissingLogBanner() {
  const banner = document.getElementById('missing-log-banner');
  if (!banner) return;
  banner.style.display = 'none';
  banner.textContent = '';
  banner.innerHTML = '';
}

function showMissingLogBanner(dateStr, workoutDay, completionDate) {
  const banner = document.getElementById('missing-log-banner');
  if (!banner) return;
  const when = completionDate || dateStr || '';
  const message = `Completed on ${when} but no set data was found on the server.`;

  banner.innerHTML = `
    <div class="missing-log-message">${message}</div>
    <div class="missing-log-actions">
      <button class="missing-log-btn" data-action="recover" type="button">Try recovery</button>
      <button class="missing-log-btn secondary" data-action="dismiss" type="button">Dismiss</button>
    </div>
  `;
  banner.style.display = 'block';

  const recoverBtn = banner.querySelector('[data-action="recover"]');
  const dismissBtn = banner.querySelector('[data-action="dismiss"]');
  const messageEl = banner.querySelector('.missing-log-message');

  if (dismissBtn) {
    dismissBtn.addEventListener('click', () => hideMissingLogBanner());
  }

  if (recoverBtn) {
    recoverBtn.addEventListener('click', async () => {
      recoverBtn.disabled = true;
      recoverBtn.textContent = 'Recovering...';
      try {
        const recovery = await attemptRecoverQueuedWorkout(dateStr, workoutDay);
        if (recovery?.recovered) {
          const hasLog = await hydrateWorkoutFromServer(dateStr, workoutDay);
          if (hasLog) {
            hideMissingLogBanner();
            return;
          }
        }
        if (messageEl) {
          messageEl.textContent = 'No local data found to recover. You can re-enter sets for this day.';
        }
      } catch (e) {
        if (messageEl) {
          messageEl.textContent = 'Recovery failed. Please re-enter sets for this day.';
        }
      } finally {
        recoverBtn.disabled = false;
        recoverBtn.textContent = 'Try recovery';
      }
    });
  }
}

function showQueuedLogBanner(dateStr, workoutDay) {
  const banner = document.getElementById('missing-log-banner');
  if (!banner) return;
  const when = dateStr || '';
  const message = `Local workout log queued for ${when}. Send it to the server now.`;

  banner.innerHTML = `
    <div class="missing-log-message">${message}</div>
    <div class="missing-log-actions">
      <button class="missing-log-btn" data-action="recover" type="button">Send now</button>
      <button class="missing-log-btn secondary" data-action="dismiss" type="button">Dismiss</button>
    </div>
  `;
  banner.style.display = 'block';

  const recoverBtn = banner.querySelector('[data-action="recover"]');
  const dismissBtn = banner.querySelector('[data-action="dismiss"]');
  const messageEl = banner.querySelector('.missing-log-message');

  if (dismissBtn) {
    dismissBtn.addEventListener('click', () => hideMissingLogBanner());
  }

  if (recoverBtn) {
    recoverBtn.addEventListener('click', async () => {
      recoverBtn.disabled = true;
      recoverBtn.textContent = 'Sending...';
      try {
        const recovery = await attemptRecoverQueuedWorkout(dateStr, workoutDay);
        if (recovery?.recovered) {
          const hasLog = await hydrateWorkoutFromServer(dateStr, workoutDay);
          if (hasLog) {
            hideMissingLogBanner();
            return;
          }
        }
        if (messageEl) {
          messageEl.textContent = 'Send failed. Please try again.';
        }
      } catch (e) {
        if (messageEl) {
          messageEl.textContent = 'Send failed. Please try again.';
        }
      } finally {
        recoverBtn.disabled = false;
        recoverBtn.textContent = 'Send now';
      }
    });
  }
}

// Normalize exercise name to stable ID (matches server-side logic)
function normalizeExerciseId(name) {
  return (name || '').toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9\-]/g, '');
}

function getExercisePRBadge(exerciseName) {
  const eid = normalizeExerciseId(exerciseName);
  const pr = _exercisePRs[eid];
  if (!pr || !pr.bestWeight) return '';
  const unit = pr.unit ? ` ${pr.unit}` : '';
  return `<span class="exercise-pr-badge" title="PR: ${pr.bestWeight}${unit} × ${pr.bestReps} reps (${pr.date})">🏆 ${pr.bestWeight}${unit}</span>`;
}

function createExerciseCard(exerciseName, data, isCustom = false) {
  const escapedName = exerciseName.replace(/'/g, "\\'");
  const prBadge = getExercisePRBadge(exerciseName);
  return `
    <div class="exercise-card" data-exercise="${exerciseName}" data-custom="${isCustom}" draggable="false">
      <div class="exercise-header">
        <div class="drag-handle" title="Drag to reorder">
          <span></span><span></span><span></span>
        </div>
        <div class="exercise-info">
          <div class="exercise-name">
            ${exerciseName}
            ${isCustom ? '<span class="custom-badge">+</span>' : ''}
            ${prBadge}
          </div>
          <div class="exercise-muscle">${data.muscle_group}</div>
        </div>
        <div class="exercise-actions">
          <div class="exercise-target">
            <div class="target-label">Target</div>
            <div class="target-value">${data.sets.length} sets</div>
          </div>
          <button class="history-btn" onclick="showHistory('${escapedName}')">History</button>
          ${isCustom ? `<button class="remove-exercise-btn" onclick="removeExercise('${escapedName}')">×</button>` : ''}
        </div>
      </div>
      
      <div class="set-labels">
        <span class="set-label"></span>
        <span class="set-label">Weight</span>
        <span class="set-label">Reps</span>
        <span class="set-label"></span>
      </div>
      
      <div class="sets-container">
        ${data.sets.map((set, i) => `
          <div class="set-row" data-set="${i + 1}">
            <div class="set-number">${i + 1}</div>
            <div class="input-group">
              <div class="planned-value">${set.target_weight || '-'}</div>
              <div class="last-value last-weight" data-exercise="${exerciseName}" data-set="${i + 1}"></div>
              <div class="delta-value delta-weight" data-exercise="${exerciseName}" data-set="${i + 1}"></div>
              <input type="text" class="set-input weight-input" 
                data-exercise="${exerciseName}" 
                data-set="${i + 1}"
                data-target="${parseTarget(set.target_weight)}"
                data-target-display="${set.target_weight || ''}">
            </div>
            <div class="input-group">
              <div class="planned-value">${set.target_reps || '-'}</div>
              <div class="last-value last-reps" data-exercise="${exerciseName}" data-set="${i + 1}"></div>
              <div class="delta-value delta-reps" data-exercise="${exerciseName}" data-set="${i + 1}"></div>
              <input type="text" class="set-input reps-input" 
                data-exercise="${exerciseName}" 
                data-set="${i + 1}"
                data-target="${parseTarget(set.target_reps)}"
                data-target-display="${set.target_reps || ''}">
            </div>
            <button class="set-done" data-exercise="${exerciseName}" data-set="${i + 1}"></button>
          </div>
        `).join('')}
      </div>
      
      <button class="add-set-btn" onclick="addSet('${escapedName}')">+ Add Set</button>
      
      ${data.tip ? `<div class="tip">${data.tip}</div>` : ''}
      
      <div class="exercise-notes">
        <div class="notes-header">
          <div class="notes-label">Notes</div>
          <button type="button" class="notes-toggle" data-action="toggle-note-view" data-exercise="${exerciseName}" style="display:none;">Original</button>
        </div>
        <textarea class="notes-input" placeholder="Notes..." data-exercise="${exerciseName}"></textarea>
      </div>
    </div>
  `;
}

function renderWorkout(day, exercises) {
  const container = document.getElementById('workout-container');
  
  if ((!exercises || exercises.length === 0) && customExercises.length === 0) {
    container.innerHTML = '<div class="loading">No exercises found for this day</div>';
    return;
  }
  
  const grouped = {};
  exercises.forEach(ex => {
    if (!grouped[ex.exercise]) {
      grouped[ex.exercise] = { muscle_group: ex.muscle_group, tip: ex.notes, sets: [] };
    }
    grouped[ex.exercise].sets.push({ target_reps: ex.target_reps, target_weight: ex.target_weight });
  });
  
  let html = `<div class="workout-title">${day}</div>`;
  html += `<div class="last-session-banner" id="last-session-banner" style="display:none;"></div>`;
  html += `<div class="missing-log-banner" id="missing-log-banner" style="display:none;"></div>`;
  html += `<div class="workout-insights" id="workout-insights"></div>`;
  
  Object.entries(grouped).forEach(([exerciseName, data]) => {
    html += createExerciseCard(exerciseName, data, false);
  });
  
  customExercises.forEach(ex => {
    const data = {
      muscle_group: ex.muscle_group,
      tip: ex.notes,
      sets: ex.sets.map(() => ({ target_reps: ex.target_reps, target_weight: ex.target_weight }))
    };
    html += createExerciseCard(ex.name, data, true);
  });
  
  html += `<button class="add-exercise-btn" onclick="openModal()">+ Add Exercise</button>`;
  container.innerHTML = html;
  
  // Reset locked state first
  workoutLocked = false;
  workoutStarted = false;
  window.workoutStartTime = null;
  const startTimeInput = document.getElementById('workout-start-time');
  if (startTimeInput) startTimeInput.value = '';
  container.classList.remove('workout-locked');
  const existingBanner = container.querySelector('.locked-banner');
  if (existingBanner) existingBanner.remove();
  document.getElementById('save-btn').style.display = 'block';
  
  attachEventListeners();

  // Ensure each set row has a stable UID (saved via autosave) before any logging.
  ensureSetUIDs();
  
  // Check if this specific workout is locked (date + day combo)
  const workoutDate = document.getElementById('workout-date').value;
  const lockKey = getWorkoutLockKey(workoutDate, day, currentPlanSignature);
  // Only check legacy (no-hash) lock keys when there's no plan signature.
  // Otherwise old-plan locks contaminate new-plan workouts.
  const legacyLockKey = currentPlanSignature ? null : `workout_locked_${workoutDate}_${day}`;
  if (localStorage.getItem(lockKey) === 'true' || (legacyLockKey && localStorage.getItem(legacyLockKey) === 'true')) {
    lockWorkout();
  }
}

function attachEventListeners() {
  const container = document.getElementById('workout-container');
  
  container.querySelectorAll('.set-input').forEach(input => {
    input.addEventListener('input', (e) => {
      // Check if workout is locked
      if (isWorkoutLocked()) {
        e.preventDefault();
        input.value = '';
        return;
      }
      
      // Check if start time is set when user starts entering data
      if (!checkStartTimeBeforeInput(e)) {
        return;
      }
      
      updateInputStyle(input);
      triggerAutoSave();
    });
  });
  
  container.querySelectorAll('.notes-input').forEach(input => {
    input.addEventListener('input', (e) => {
      if (isWorkoutLocked()) {
        e.preventDefault();
        input.value = '';
        return;
      }
      triggerAutoSave();
    });
  });

  container.querySelectorAll('.notes-toggle').forEach(btn => {
    btn.addEventListener('click', async () => {
      const card = btn.closest('.exercise-card');
      if (!card) return;
      const workoutDate = document.getElementById('workout-date')?.value;
      if (!workoutDate || !currentDay) return;
      const ex = card.getAttribute('data-exercise');
      if (!ex) return;

      const currentView = getExerciseNoteView(workoutDate, currentDay, ex);
      const nextView = currentView === 'summary' ? 'original' : 'summary';
      setExerciseNoteView(workoutDate, currentDay, ex, nextView);

      if (nextView === 'summary') {
        await summarizeWorkoutNotesWithAI(workoutDate, currentDay);
      }

      applyExerciseNoteView(card, workoutDate, currentDay);
      updateNoteToggleForCard(card, workoutDate, currentDay);
    });
  });
  
  container.querySelectorAll('.set-done').forEach(btn => {
    btn.addEventListener('click', (e) => {
      if (isWorkoutLocked()) {
        e.preventDefault();
        return;
      }
      
      if (!checkStartTimeBeforeInput(e)) {
        return;
      }
      
      btn.classList.toggle('checked');
      haptic('light');
      updateWorkoutProgress();
      triggerAutoSave();
    });
  });
  
  // Initialize drag and drop
  initDragAndDrop();
  
  // Update progress indicator
  updateWorkoutProgress();
}

function addSet(exerciseName) {
  const card = document.querySelector(`.exercise-card[data-exercise="${exerciseName}"]`);
  const setsContainer = card.querySelector('.sets-container');
  const currentSets = setsContainer.querySelectorAll('.set-row').length;
  const newSetNum = currentSets + 1;
  
  const firstSet = setsContainer.querySelector('.set-row');
  const targetWeight = firstSet?.querySelector('.weight-input')?.dataset.targetDisplay || '';
  const targetReps = firstSet?.querySelector('.reps-input')?.dataset.targetDisplay || '';
  
  const setHtml = `
    <div class="set-row" data-set="${newSetNum}">
      <div class="set-number">${newSetNum}</div>
      <div class="input-group">
        <div class="planned-value">${targetWeight || '-'}</div>
        <div class="last-value last-weight" data-exercise="${exerciseName}" data-set="${newSetNum}"></div>
        <input type="text" class="set-input weight-input" 
          data-exercise="${exerciseName}" 
          data-set="${newSetNum}"
          data-target="${parseTarget(targetWeight)}"
          data-target-display="${targetWeight}">
      </div>
      <div class="input-group">
        <div class="planned-value">${targetReps || '-'}</div>
        <div class="last-value last-reps" data-exercise="${exerciseName}" data-set="${newSetNum}"></div>
        <input type="text" class="set-input reps-input" 
          data-exercise="${exerciseName}" 
          data-set="${newSetNum}"
          data-target="${parseTarget(targetReps)}"
          data-target-display="${targetReps}">
      </div>
      <button class="set-done" data-exercise="${exerciseName}" data-set="${newSetNum}"></button>
    </div>
  `;
  
  setsContainer.insertAdjacentHTML('beforeend', setHtml);
  card.querySelector('.target-value').textContent = `${newSetNum} sets`;
  
  const newRow = setsContainer.lastElementChild;
  if (newRow && !newRow.dataset.entryUid) newRow.dataset.entryUid = makeSetUID();
  newRow.querySelectorAll('.set-input').forEach(input => {
    input.addEventListener('input', () => {
      updateInputStyle(input);
      triggerAutoSave();
    });
  });
  newRow.querySelector('.set-done').addEventListener('click', function() {
    this.classList.toggle('checked');
    triggerAutoSave();
  });

  // Re-apply last-session hints so the new set row gets populated (if applicable).
  try {
    const workoutDate = document.getElementById('workout-date').value;
    if (currentDay && workoutDate) {
      getPreviousWorkoutSession(currentDay, workoutDate)
        .then(s => applyPreviousSessionHints(s))
        .catch(() => {});
    }
  } catch (e) {}
  
  triggerAutoSave();
}

// Modal functions
function openModal() {
  document.getElementById('add-exercise-modal').classList.add('active');
  document.getElementById('new-exercise-name').focus();
}

function closeModal() {
  document.getElementById('add-exercise-modal').classList.remove('active');
  document.getElementById('new-exercise-name').value = '';
  document.getElementById('new-muscle-group').value = '';
  document.getElementById('new-sets').value = '3';
  document.getElementById('new-target-weight').value = '';
  document.getElementById('new-target-reps').value = '';
  document.getElementById('new-notes').value = '';
}

function addExercise() {
  const name = document.getElementById('new-exercise-name').value.trim();
  const muscleGroup = document.getElementById('new-muscle-group').value.trim();
  const sets = parseInt(document.getElementById('new-sets').value) || 3;
  const targetWeight = document.getElementById('new-target-weight').value.trim();
  const targetReps = document.getElementById('new-target-reps').value.trim();
  const notes = document.getElementById('new-notes').value.trim();
  
  if (!name) {
    alert('Please enter an exercise name');
    return;
  }
  
  const newExercise = {
    name,
    muscle_group: muscleGroup || 'Custom',
    target_weight: targetWeight,
    target_reps: targetReps,
    notes,
    sets: Array(sets).fill({})
  };
  
  customExercises.push(newExercise);
  renderWorkout(currentDay, workoutData);
  
  const savedData = loadSavedData(currentPlanSignature);
  if (savedData) applySavedData(savedData);
  
  closeModal();
  triggerAutoSave();
  saveCustomExerciseToServer(newExercise);
}

async function saveCustomExerciseToServer(exercise) {
  const date = document.getElementById('workout-date').value;
  try {
    await fetch('/api/add-exercise', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        day: currentDay,
        exercise: exercise.name,
        muscle_group: exercise.muscle_group,
        sets: exercise.sets.length,
        target_weight: exercise.target_weight,
        target_reps: exercise.target_reps,
        notes: exercise.notes
      })
    });
  } catch (err) {
    console.error('Failed to save custom exercise:', err);
  }
}

function removeExercise(exerciseName) {
  customExercises = customExercises.filter(ex => ex.name !== exerciseName);
  renderWorkout(currentDay, workoutData);
  const savedData = loadSavedData(currentPlanSignature);
  if (savedData) applySavedData(savedData);
  triggerAutoSave();
}

// Load PRs on startup
async function loadAllPRs() {
  try {
    const response = await fetch('/api/prs');
    const data = await response.json();
    allPRs = data.prs || {};
  } catch (err) {
    console.error('Failed to load PRs:', err);
  }
}

// History Modal
function formatLoadValue(value, unit) {
  if (!Number.isFinite(value)) return '-';
  const rounded = Math.round(value * 10) / 10;
  return unit ? `${rounded} ${unit}` : `${rounded}`;
}

function isBodyweightEntry(entry) {
  const w = String(entry?.actual_weight || entry?.target_weight || '').trim().toLowerCase();
  return w === 'bw' || w === 'bodyweight' || w === 'body weight' || w === 'bw ';
}

function isCompletedEntry(entry) {
  // An entry counts as valid if it has actual reps OR an actual load value
  const reps = parseFloat(entry?.actual_reps);
  const hasReps = Number.isFinite(reps) && reps > 0;
  const load = Number.isFinite(entry?.actual_load_value) ? entry.actual_load_value : parseFloat(entry?.actual_weight);
  const hasLoad = Number.isFinite(load);
  return hasReps || hasLoad || isBodyweightEntry(entry);
}

function getEntryLoad(entry) {
  const unit = entry?.load_unit || '';
  const raw = Number.isFinite(entry?.actual_load_value)
    ? entry.actual_load_value
    : (Number.isFinite(entry?.target_load_value) ? entry.target_load_value : null);
  // Fall back to parsing actual/target weight strings
  const parsed = raw !== null ? raw : (parseFloat(entry?.actual_weight) || parseFloat(entry?.target_weight) || 0);
  // For plate-based exercises, 0 is a valid value (plate 0)
  const value = (unit === 'plates' || unit === 'plate') ? parsed : parsed;
  const display = entry?.load_display || (Number.isFinite(value) && value > 0 ? formatLoadValue(value, unit) : (entry?.actual_weight || entry?.target_weight || '-'));
  return { unit, value, display, isBodyweight: isBodyweightEntry(entry) };
}

async function showHistory(exerciseName) {
  document.getElementById('history-modal-title').textContent = exerciseName + ' History';
  openModal('history-modal');
  document.getElementById('history-list').innerHTML = '<div class="loading">Loading history...</div>';
  document.getElementById('history-pr-banner').style.display = 'none';
  
  try {
    const response = await fetch(`/api/exercise-history/${encodeURIComponent(exerciseName)}`);
    const data = await response.json();
    
    if (!data.history || data.history.length === 0) {
      document.getElementById('history-list').innerHTML = '<div class="no-history">No history found for this exercise</div>';
      return;
    }
    
    // Filter out incomplete/empty entries first (abandoned sessions, empty rows)
    const allHistory = (Array.isArray(data.history) ? data.history : [])
      .filter(e => isCompletedEntry(e))
      .sort((a, b) => {
        const aKey = getEntryDateTimeKey(a);
        const bKey = getEntryDateTimeKey(b);
        if (aKey === bKey) return 0;
        return aKey < bKey ? -1 : 1;
      });

    const isBWExercise = allHistory.length > 0 && allHistory.every(e => isBodyweightEntry(e));

    const preferredUnit = (() => {
      for (let i = allHistory.length - 1; i >= 0; i--) {
        const u = allHistory[i]?.load_unit || '';
        if (u) return u;
      }
      return '';
    })();

    // For charting and PRs, use same filtered dataset
    const chartHistory = preferredUnit
      ? allHistory.filter(h => (h.load_unit || '') === preferredUnit)
      : allHistory;

    // Find PR: for bodyweight exercises, PR = max reps; otherwise PR = max weight
    let maxWeight = 0;
    let maxWeightDate = '';
    let maxWeightReps = 0;
    let maxWeightDisplay = '';
    let maxRepsForBW = 0;

    chartHistory.forEach(entry => {
      const { value, display } = getEntryLoad(entry);
      const reps = parseFloat(entry.actual_reps) || 0;
      if (isBWExercise) {
        if (reps > maxRepsForBW) {
          maxRepsForBW = reps;
          maxWeightDate = entry.date;
          maxWeightReps = reps;
          maxWeightDisplay = 'Bodyweight';
        }
      } else if (value > maxWeight) {
        maxWeight = value;
        maxWeightDisplay = display;
        maxWeightDate = entry.date;
        maxWeightReps = entry.actual_reps || entry.target_reps;
      }
    });
    
    // Show PR banner
    const hasPR = isBWExercise ? maxRepsForBW > 0 : maxWeight > 0;
    if (hasPR) {
      document.getElementById('history-pr-banner').style.display = 'block';
      const prText = isBWExercise
        ? `${maxRepsForBW} reps (${new Date(maxWeightDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })})`
        : `${maxWeightDisplay} x ${maxWeightReps} reps (${new Date(maxWeightDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })})`;
      document.getElementById('history-pr-value').textContent = prText;
    }
    
    // Render chart â€” use same filtered data as PR calculation
    renderHistoryChart(chartHistory, preferredUnit, isBWExercise);
    
    // Render list â€” also use filtered data so list matches chart
    let listHtml = '';
    const grouped = {};
    
    allHistory.forEach(entry => {
      if (!grouped[entry.date]) grouped[entry.date] = [];
      grouped[entry.date].push(entry);
    });
    
    Object.entries(grouped).reverse().forEach(([date, sets]) => {
      let isPRDate = false;
      if (isBWExercise) {
        const dateMaxReps = Math.max(...sets.map(s => parseFloat(s.actual_reps) || 0));
        isPRDate = dateMaxReps === maxRepsForBW && date === maxWeightDate;
      } else {
        const dateMaxWeight = Math.max(...sets.map(s => {
          const { value } = getEntryLoad(s);
          if (preferredUnit && (s.load_unit || '') !== preferredUnit) return 0;
          return value;
        }));
        isPRDate = dateMaxWeight > 0 && dateMaxWeight === maxWeight && date === maxWeightDate;
      }
      
      listHtml += `
        <div class="history-item ${isPRDate ? 'has-pr' : ''}">
          <div class="history-date">
            ${new Date(date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
            ${isPRDate ? '<span class="pr-badge">PR</span>' : ''}
          </div>
          <div class="history-sets">
            ${sets.map(s => {
              const { value: setWeight, display: setDisplay } = getEntryLoad(s);
              const setReps = parseFloat(s.actual_reps) || 0;
              let isPRSet = false;
              if (isBWExercise) {
                isPRSet = setReps === maxRepsForBW && date === maxWeightDate;
              } else {
                isPRSet = (!preferredUnit || (s.load_unit || '') === preferredUnit) && setWeight > 0 && setWeight === maxWeight && date === maxWeightDate;
              }
              const displayWeight = isBWExercise ? 'BW' : setDisplay;
              return `
                <div class="history-set ${isPRSet ? 'is-pr' : ''}">
                  <span class="weight">${displayWeight}</span> x 
                  <span class="reps">${s.actual_reps || s.target_reps || '-'}</span>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    });
    
    document.getElementById('history-list').innerHTML = listHtml;
  } catch (err) {
    document.getElementById('history-list').innerHTML = '<div class="no-history">Error loading history</div>';
  }
}

function renderHistoryChart(history, unitLabel, isBWExercise) {
  const ctx = document.getElementById('history-chart').getContext('2d');
  
  if (historyChart) historyChart.destroy();
  
  // Get per-date aggregates (max + average; fallback to reps when load is missing)
  const dateAgg = {};
  history.forEach(entry => {
    const dateKey = entry?.date;
    if (!dateKey) return;
    const { value: load } = getEntryLoad(entry);
    const reps = parseFloat(entry.actual_reps) || parseFloat(entry.target_reps) || 0;
    if (!dateAgg[dateKey]) {
      dateAgg[dateKey] = { loads: [], reps: [] };
    }
    // For plate-based exercises, 0 is valid (plate 0); for others require > 0
    const isPlate = (entry?.load_unit || '').toLowerCase().includes('plate');
    if (Number.isFinite(load) && (load > 0 || (isPlate && load === 0))) dateAgg[dateKey].loads.push(load);
    if (Number.isFinite(reps) && reps > 0) dateAgg[dateKey].reps.push(reps);
  });

  // Filter out dates that have no valid data points at all
  const allDates = Object.keys(dateAgg).sort().filter(d => {
    return dateAgg[d].loads.length > 0 || dateAgg[d].reps.length > 0;
  });
  const labels = allDates.slice(-10);

  if (labels.length === 0) {
    // Nothing to chart â€” clear canvas
    historyChart = null;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    return;
  }

  const maxLoads = labels.map(d => Math.max(...(dateAgg[d].loads.length ? dateAgg[d].loads : [0])));
  const avgLoads = labels.map(d => {
    const arr = dateAgg[d].loads;
    if (!arr.length) return 0;
    return arr.reduce((a, b) => a + b, 0) / arr.length;
  });
  const maxRepsArr = labels.map(d => Math.max(...(dateAgg[d].reps.length ? dateAgg[d].reps : [0])));
  const avgReps = labels.map(d => {
    const arr = dateAgg[d].reps;
    if (!arr.length) return 0;
    return arr.reduce((a, b) => a + b, 0) / arr.length;
  });

  // Use reps for bodyweight exercises, otherwise use loads (if any exist)
  const hasWeights = !isBWExercise && maxLoads.some(v => Number.isFinite(v) && v > 0);
  const primary = hasWeights ? maxLoads : maxRepsArr;
  const secondary = hasWeights ? avgLoads : avgReps;
  const primaryLabel = hasWeights ? 'Max Load' : 'Max Reps';
  const secondaryLabel = hasWeights ? 'Avg Load' : 'Avg Reps';
  
  historyChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: labels.map(d => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })),
      datasets: [
        {
          label: primaryLabel,
          data: primary,
          borderColor: chartColors.gold,
          backgroundColor: chartColors.goldAlpha,
          tension: 0.3,
          fill: true
        },
        {
          label: secondaryLabel,
          data: secondary,
          borderColor: '#94a3b8',
          backgroundColor: 'rgba(148, 163, 184, 0.15)',
          tension: 0.3,
          fill: false
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: true, labels: { boxWidth: 10, color: chartColors.ticks } } },
      scales: {
        y: { 
          beginAtZero: false, 
          grid: { color: chartColors.grid },
          ticks: { color: chartColors.ticks },
          title: {
            display: true,
            text: hasWeights ? (unitLabel ? `Load (${unitLabel})` : 'Load') : 'Reps',
            color: chartColors.ticks,
            font: { size: 8, weight: 600 }
          }
        },
        x: { 
          grid: { display: false },
          ticks: { color: chartColors.ticks }
        }
      }
    }
  });
}

function closeHistoryModal() {
  closeModal('history-modal');
}

function closePRModal() {
  closeModal('pr-modal');
}

// Workout Summary Modal Functions
let selectedDifficulty = 0;

function showWorkoutSummary() {
  const data = window.currentWorkoutData;
  if (!data) return;
  
  // Calculate stats
  const exercises = [...new Set(data.logData.map(entry => entry.exercise))];
  const completedSets = data.logData.filter(entry => entry.completed);
  const totalVolume = data.logData.reduce((sum, entry) => {
    return sum + (parseFloat(entry.actual_weight || 0) * parseFloat(entry.actual_reps || 0));
  }, 0);
  const duration = Math.round((data.endTime - data.startTime) / (1000 * 60)); // minutes
  
  // Update stats display
  document.getElementById('summary-exercises').textContent = exercises.length;
  document.getElementById('summary-sets').textContent = completedSets.length;
  document.getElementById('summary-volume').textContent = Math.round(totalVolume);
  document.getElementById('summary-time').textContent = duration + 'min';
  
  // Reset form
  selectedDifficulty = 0;
  document.getElementById('workout-notes').value = '';
  document.querySelectorAll('.difficulty-btn').forEach(btn => btn.classList.remove('selected'));
  
  openModal('workout-summary-modal');
}

function closeWorkoutSummary() {
  closeModal('workout-summary-modal');
}

async function finalizeWorkoutCompletion(difficultyRating, notes) {
  const data = window.currentWorkoutData;
  if (!data) {
    closeWorkoutSummary();
    return;
  }

  const workoutDate = data.logData[0]?.date || getAppISODate(new Date());
  const prList = data?.prData?.newPRs || [];

  // Always attempt to persist a summary so duration metrics are consistent
  try {
    const summaryData = {
      date: workoutDate,
      day: currentDay,
      start_time: window.workoutStartTime || '00:00',
      end_time: window.workoutEndTime || new Date().toTimeString().slice(0, 5),
      exercises: [...new Set(data.logData.map(e => e.exercise))].join(', '),
      total_sets: data.logData.filter(e => e.completed).length,
      difficulty_rating: difficultyRating || 0,
      notes: notes || '',
      total_prs: prList.length
    };

    await fetch('/api/workout-summary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(summaryData)
    });
  } catch (err) {
    console.log('Could not save workout summary:', err);
  }

  // Lock the workout and mark it completed for the entire week
  const lockKey = getWorkoutLockKey(workoutDate, currentDay, currentPlanSignature);
  localStorage.setItem(lockKey, 'true');
  // Legacy key for backward compatibility
  localStorage.setItem(`workout_locked_${workoutDate}_${currentDay}`, 'true');
  setWeeklyCompleted(workoutDate, currentDay, workoutDate, currentPlanSignature);
  if (!workoutLocked) {
    await lockWorkout();
  }

  // Clear current workout data
  window.currentWorkoutData = null;
  window.workoutStartTime = null;
  window.workoutEndTime = null;

  closeWorkoutSummary();

  // Show PR modal if there are new PRs
  if (prList.length > 0) {
    setTimeout(() => {
      showPRModal(prList);
    }, 300);
  }

  showToast('Workout complete! Swipe â† for your next session.', 'success');

  // If Progress tab is active, refresh it after completion.
  if (document.getElementById('progress-tab')?.classList.contains('active')) {
    try { await loadProgressData(); } catch (e) {}
  }

  // Refresh workout slots so "next up" advances â€” animate forward so the
  // completed workout visually recedes into history and Next Up slides in
  try { await loadWorkoutSlots({ animateForward: true }); } catch (e) {}
}

async function skipWorkoutSummary() {
  await finalizeWorkoutCompletion(0, '');
}

async function saveWorkoutSummary() {
  const notes = document.getElementById('workout-notes').value;
  await finalizeWorkoutCompletion(selectedDifficulty, notes);
}

// Difficulty rating handlers
document.addEventListener('click', (e) => {
  if (e.target.classList.contains('difficulty-btn')) {
    document.querySelectorAll('.difficulty-btn').forEach(btn => btn.classList.remove('selected'));
    e.target.classList.add('selected');
    selectedDifficulty = parseInt(e.target.dataset.rating);
  }
});

// ============ PR DETAIL MODAL ============
let prDetailChart = null;
let prDetailData = [];
let currentPRSort = 'date';

async function showPRDetail(exerciseName) {
  const modal = document.getElementById('pr-detail-modal');
  modal.classList.add('active');
  
  document.getElementById('pr-detail-title').textContent = exerciseName;
  document.getElementById('pr-detail-list').innerHTML = '<div class="loading">Loading records...</div>';
  
  try {
    const response = await fetch(`/api/exercise-history/${encodeURIComponent(exerciseName)}`);
    const data = await response.json();
    
    if (!data.history || data.history.length === 0) {
      document.getElementById('pr-detail-list').innerHTML = '<div class="no-history">No records found</div>';
      return;
    }
    
    // Process all sets into individual records
    prDetailData = [];
    let bestWeight = 0;
    let bestReps = 0;
    let bestVolume = 0;
    let bestE1RM = 0;

    const preferredUnit = (() => {
      for (let i = data.history.length - 1; i >= 0; i--) {
        const u = data.history[i]?.load_unit || '';
        if (u) return u;
      }
      return '';
    })();

    const isE1RMUnit = (unit) => {
      return unit === 'kg' || unit === 'lb' || unit === 'kg/side' || unit === 'lb/side';
    };

    const historyForDetail = preferredUnit
      ? data.history.filter(h => (h.load_unit || '') === preferredUnit)
      : data.history;
    
    historyForDetail.forEach(entry => {
      const unit = entry?.load_unit || '';
      const weight = Number.isFinite(entry?.actual_load_value)
        ? entry.actual_load_value
        : (parseFloat(entry.actual_weight) || parseFloat(entry.target_weight) || 0);
      const reps = parseInt(entry.actual_reps) || parseInt(entry.target_reps) || 0;
      const volume = weight * reps;
      const e1rm = isE1RMUnit(unit) ? (weight * (1 + reps / 30)) : null; // Epley formula
      
      if (weight > 0 || reps > 0) {
        prDetailData.push({
          date: entry.date,
          weight,
          unit,
          loadDisplay: entry?.load_display || (unit ? `${weight} ${unit}` : `${weight}`),
          reps,
          volume,
          e1rm: Number.isFinite(e1rm) ? (Math.round(e1rm * 10) / 10) : null,
          setNum: entry.set_number || 1,
          notes: entry.notes
        });
        
        if (weight > bestWeight) bestWeight = weight;
        if (reps > bestReps) bestReps = reps;
        if (volume > bestVolume) bestVolume = volume;
        if (Number.isFinite(e1rm) && e1rm > bestE1RM) bestE1RM = e1rm;
      }
    });
    
    // Update stats
    document.getElementById('pr-stat-weight').textContent = preferredUnit ? `${bestWeight} ${preferredUnit}` : `${bestWeight}`;
    document.getElementById('pr-stat-reps').textContent = bestReps;
    document.getElementById('pr-stat-volume').textContent = Math.round(bestVolume);
    document.getElementById('pr-detail-subtitle').textContent = `${prDetailData.length} recorded sets`;
    
    // Render chart
    renderPRDetailChart(prDetailData, bestWeight, preferredUnit);
    
    // Render list
    renderPRDetailList(prDetailData, bestWeight, bestVolume);
    
  } catch (err) {
    console.error('Failed to load PR detail:', err);
    document.getElementById('pr-detail-list').innerHTML = '<div class="no-history">Error loading records</div>';
  }
}

function renderPRDetailChart(records, bestWeight, unitLabel) {
  const ctx = document.getElementById('pr-detail-chart').getContext('2d');
  
  if (prDetailChart) prDetailChart.destroy();
  
  // Group by date and get max weight per date
  const dateWeights = {};
  records.forEach(r => {
    if (!dateWeights[r.date] || r.weight > dateWeights[r.date]) {
      dateWeights[r.date] = r.weight;
    }
  });
  
  const sortedDates = Object.keys(dateWeights).sort();
  const weights = sortedDates.map(d => dateWeights[d]);
  
  prDetailChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: sortedDates.map(d => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })),
      datasets: [{
        label: 'Weight',
        data: weights,
        borderColor: chartColors.gold,
        backgroundColor: chartColors.goldAlpha,
        tension: 0.3,
        fill: true,
        pointRadius: 4,
        pointBackgroundColor: weights.map(w => w === bestWeight ? chartColors.gold : chartColors.grey)
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { 
          beginAtZero: false, 
          grid: { color: chartColors.grid },
          ticks: { color: chartColors.ticks },
          title: {
            display: true,
            text: unitLabel ? `Load (${unitLabel})` : 'Load',
            color: chartColors.ticks,
            font: { size: 8, weight: 600 }
          }
        },
        x: { 
          grid: { display: false },
          ticks: { color: chartColors.ticks, maxRotation: 45 }
        }
      }
    }
  });
}

function renderPRDetailList(records, bestWeight, bestVolume) {
  // Sort records based on current sort
  let sorted = [...records];
  
  switch(currentPRSort) {
    case 'date':
      sorted.sort((a, b) => new Date(b.date) - new Date(a.date));
      break;
    case 'weight':
      sorted.sort((a, b) => b.weight - a.weight);
      break;
    case 'reps':
      sorted.sort((a, b) => b.reps - a.reps);
      break;
    case 'volume':
      sorted.sort((a, b) => b.volume - a.volume);
      break;
    case 'e1rm':
      sorted.sort((a, b) => b.e1rm - a.e1rm);
      break;
  }
  
  const html = sorted.map((r, i) => {
    const isPR = r.weight === bestWeight;
    const isVolumePR = r.volume === bestVolume;
    const badges = [];
    if (isPR) badges.push('PR');
    if (isVolumePR && !isPR) badges.push('VOL');
    
    return `
      <div class="pr-record ${isPR ? 'is-pr' : ''}">
        <div class="pr-record-date">
          ${new Date(r.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' })}
          ${badges.map(b => `<span class="pr-record-badge">${b}</span>`).join('')}
        </div>
        <div class="pr-record-weight">${r.loadDisplay || r.weight}</div>
        <div class="pr-record-reps">×${r.reps}</div>
        <div class="pr-record-volume">${Math.round(r.volume)}</div>
      </div>
    `;
  }).join('');
  
  document.getElementById('pr-detail-list').innerHTML = html;
}

function closePRDetail() {
  document.getElementById('pr-detail-modal').classList.remove('active');
}

// Sort button handlers
document.querySelectorAll('.pr-sort-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.pr-sort-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentPRSort = btn.dataset.sort;
    
    // Re-render with new sort
    if (prDetailData.length > 0) {
      const bestWeight = Math.max(...prDetailData.map(r => r.weight));
      const bestVolume = Math.max(...prDetailData.map(r => r.volume));
      renderPRDetailList(prDetailData, bestWeight, bestVolume);
    }
  });
});

// Close modal on backdrop click
document.getElementById('pr-detail-modal').addEventListener('click', (e) => {
  if (e.target.id === 'pr-detail-modal') {
    closePRDetail();
  }
});

function showPRModal(prs) {
  if (!prs || prs.length === 0) return;
  
  const listEl = document.getElementById('pr-summary-list');
  listEl.innerHTML = prs.map(pr => `
    <div class="pr-summary-item">
      <div class="pr-exercise-name">${pr.exercise}</div>
      <div class="pr-details">
        New PR: <strong>${pr.unit ? `${pr.weight} ${pr.unit}` : pr.weight}</strong>
        ${pr.previousBest ? `<span class="pr-improvement">(+${pr.improvement}${pr.unit ? ` ${pr.unit}` : ''} from ${pr.previousBest}${pr.unit ? ` ${pr.unit}` : ''})</span>` : '<span class="pr-improvement">(First recorded!)</span>'}
      </div>
    </div>
  `).join('');
  
  document.getElementById('pr-modal').classList.add('active');
}

// ========== WORKOUT START TIME & LOCKING SYSTEM ==========

let workoutStarted = false;
let workoutLocked = false;
let pendingInput = null;

function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.style.display = 'flex';
  el.classList.add('active');
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('active');
  el.style.display = 'none';
}

function checkStartTimeBeforeInput(e) {
  const timeEl = document.getElementById('workout-start-time');
  const existing = timeEl?.value || '';

  // Infer start time on the first logged interaction.
  if (!existing && !workoutStarted) {
    const now = new Date().toTimeString().slice(0, 5);
    if (timeEl) timeEl.value = now;
    window.workoutStartTime = now;
    workoutStarted = true;
    return true;
  }

  // If user manually set a start time before logging, respect it.
  if (existing && !workoutStarted) {
    window.workoutStartTime = existing;
    workoutStarted = true;
  }

  return true;
}

function isWorkoutLocked() {
  return workoutLocked;
}

function showStartTimeModal() {
  const currentTime = new Date().toTimeString().slice(0, 5);
  document.getElementById('confirm-start-time').value = currentTime;
  openModal('start-time-modal');
}

function closeStartTimeModal() {
  closeModal('start-time-modal');
  pendingInput = null;
}

function confirmStartTime() {
  const startTime = document.getElementById('confirm-start-time').value;
  if (!startTime) return;
  
  document.getElementById('workout-start-time').value = startTime;
  window.workoutStartTime = startTime;
  workoutStarted = true;
  closeStartTimeModal();
  
  // Restore pending input if any
  if (pendingInput) {
    pendingInput.element.value = pendingInput.value;
    pendingInput.element.dispatchEvent(new Event('input'));
    pendingInput = null;
  }
}

function showEndTimeModal() {
  const currentTime = new Date().toTimeString().slice(0, 5);
  document.getElementById('confirm-end-time').value = currentTime;
  openModal('end-time-modal');
}

function closeEndTimeModal() {
  closeModal('end-time-modal');
}

function confirmEndTime() {
  const endTime = document.getElementById('confirm-end-time').value;
  if (!endTime) return;
  
  // Store end time for workout summary
  window.workoutEndTime = endTime;
  closeEndTimeModal();
  
  // Proceed to save workflow
  saveWorkoutData();
}

// If user edits start time manually, treat workout as started and use it.
document.getElementById('workout-start-time').addEventListener('change', (e) => {
  const v = e.target.value;
  if (v) {
    workoutStarted = true;
    window.workoutStartTime = v;
  }
});

function parseISOToLocalDate(dateStr) {
  if (!isValidISODate(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(n => parseInt(n, 10));
  return new Date(y, m - 1, d);
}

function diffDaysISO(startISO, endISO) {
  const start = parseISOToLocalDate(startISO);
  const end = parseISOToLocalDate(endISO);
  if (!start || !end) return 0;
  const ms = end.getTime() - start.getTime();
  return Math.round(ms / (1000 * 60 * 60 * 24));
}

function formatSignedInt(value) {
  if (!Number.isFinite(value)) return 'â€”';
  const sign = value > 0 ? '+' : '';
  return `${sign}${Math.round(value)}`;
}

function formatPercent(value, decimals = 0) {
  if (!Number.isFinite(value)) return 'â€”';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(decimals)}%`;
}

// ==================== NOTES SUMMARIZATION (SERVER AI + LOCAL FALLBACK) ====================

function normalizeNoteText(text) {
  return (text || '')
    .toString()
    .replace(/\r/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function getNoteSummaryKey(dateStr, workoutDay, exerciseName) {
  return `workout_note_summary_${dateStr}_${workoutDay}_${exerciseName}`;
}

function getNoteRawKey(dateStr, workoutDay, exerciseName) {
  return `workout_note_raw_${dateStr}_${workoutDay}_${exerciseName}`;
}

function getNoteViewKey(dateStr, workoutDay, exerciseName) {
  return `workout_note_view_${dateStr}_${workoutDay}_${exerciseName}`;
}

function getExerciseNoteView(dateStr, workoutDay, exerciseName) {
  const key = getNoteViewKey(dateStr, workoutDay, exerciseName);
  const stored = localStorage.getItem(key);
  if (stored === 'original' || stored === 'summary') return stored;
  // Default to summary when available (reflection mode UX)
  const sumKey = getNoteSummaryKey(dateStr, workoutDay, exerciseName);
  return localStorage.getItem(sumKey) ? 'summary' : 'original';
}

function setExerciseNoteView(dateStr, workoutDay, exerciseName, view) {
  const key = getNoteViewKey(dateStr, workoutDay, exerciseName);
  localStorage.setItem(key, view === 'original' ? 'original' : 'summary');
}

function smartSummarizeNote(text, maxLen = 220) {
  const t = normalizeNoteText(text);
  if (!t) return '';

  // Split by sentence-ish boundaries and new lines
  const parts = t
    .split(/(?:\n+|(?<=[.!?])\s+)/)
    .map(s => s.trim())
    .filter(Boolean);

  const hasSignal = (s) => {
    const lower = s.toLowerCase();
    return (
      /\d/.test(s) ||
      /(pr|pb|pain|tight|form|tempo|cue|shoulder|elbow|knee|back|lat|depth|range)/.test(lower)
    );
  };

  const chosen = [];
  if (parts[0]) chosen.push(parts[0]);
  for (let i = 1; i < parts.length && chosen.length < 2; i++) {
    if (hasSignal(parts[i])) chosen.push(parts[i]);
  }

  let out = chosen.join('\n');
  out = out
    .replace(/\b(i\s+)?(felt|feels|feeling)\b/ig, '')
    .replace(/\b(really|very|just|kind of|sort of)\b/ig, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const bullets = out
    .split(/\n+/)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 3)
    .map(s => `â€¢ ${s}`);

  let finalOut = bullets.join('\n');
  if (finalOut.length > maxLen) finalOut = finalOut.slice(0, maxLen - 1).trimEnd() + 'â€¦';
  return finalOut;
}

function isBulletStyleSummary(text) {
  const t = (text || '').toString().trim();
  if (!t) return false;
  // We consider it "new style" if it contains bullet points.
  return t.includes('â€¢') || /^[-*]\s+/m.test(t);
}

function applyNotesTextToCard(card, text) {
  const notesEl = card?.querySelector('.notes-input');
  if (!notesEl) return;
  notesEl.value = text || '';
  notesEl.scrollTop = 0;
}

function ensureRawStored(dateStr, workoutDay, exerciseName, rawText) {
  const raw = normalizeNoteText(rawText);
  if (!raw) return '';
  const rawKey = getNoteRawKey(dateStr, workoutDay, exerciseName);
  if (!localStorage.getItem(rawKey)) {
    localStorage.setItem(rawKey, raw);
  }
  return raw;
}

function applyExerciseNoteView(card, dateStr, workoutDay) {
  const ex = card?.dataset?.exercise;
  if (!ex) return;
  const view = getExerciseNoteView(dateStr, workoutDay, ex);
  const rawKey = getNoteRawKey(dateStr, workoutDay, ex);
  const sumKey = getNoteSummaryKey(dateStr, workoutDay, ex);
  const raw = localStorage.getItem(rawKey) || normalizeNoteText(card.querySelector('.notes-input')?.value || '');
  const summary = localStorage.getItem(sumKey) || '';

  if (view === 'summary' && summary) {
    applyNotesTextToCard(card, summary);
  } else {
    applyNotesTextToCard(card, raw);
  }
}

function updateNoteToggleForCard(card, dateStr, workoutDay) {
  const ex = card?.dataset?.exercise;
  if (!ex) return;
  const toggle = card.querySelector('.notes-toggle');
  if (!toggle) return;

  const sumKey = getNoteSummaryKey(dateStr, workoutDay, ex);
  const hasSummary = !!localStorage.getItem(sumKey);
  const locked = document.getElementById('workout-container')?.classList?.contains('workout-locked');

  if (!locked && !hasSummary) {
    toggle.style.display = 'none';
    return;
  }

  toggle.style.display = 'inline-flex';
  const view = getExerciseNoteView(dateStr, workoutDay, ex);
  toggle.textContent = view === 'summary' ? 'Original' : 'Summary';
}

function applyStoredNoteViews(dateStr, workoutDay) {
  if (!dateStr || !workoutDay) return;
  document.querySelectorAll('.exercise-card').forEach(card => {
    applyExerciseNoteView(card, dateStr, workoutDay);
    updateNoteToggleForCard(card, dateStr, workoutDay);
  });
}

async function summarizeNotesViaServer(notes) {
  const res = await fetch('/api/summarize-notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notes })
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    const detail = msg && msg.trim().length > 0 ? msg.trim() : res.statusText;
    throw new Error(`Summarize request failed (${res.status}): ${detail}`);
  }
  const payload = await res.json();
  return Array.isArray(payload?.summaries) ? payload.summaries : [];
}

async function summarizeWorkoutNotesWithAI(dateStr, workoutDay) {
  if (!dateStr || !workoutDay) return;

  const cards = Array.from(document.querySelectorAll('.exercise-card'));
  const jobs = [];

  cards.forEach(card => {
    const ex = card?.dataset?.exercise;
    if (!ex) return;
    const notesEl = card.querySelector('.notes-input');
    const raw = ensureRawStored(dateStr, workoutDay, ex, notesEl?.value || '');
    if (!raw) return;

    const sumKey = getNoteSummaryKey(dateStr, workoutDay, ex);
    const existing = localStorage.getItem(sumKey);
    // Replace legacy/low-quality summaries that aren't in bullet format.
    if (existing && isBulletStyleSummary(existing)) return;
    jobs.push({ ex, raw });
  });

  if (jobs.length === 0) {
    applyStoredNoteViews(dateStr, workoutDay);
    return;
  }

  // Batch to respect server cap (40)
  const batches = [];
  for (let i = 0; i < jobs.length; i += 40) {
    batches.push(jobs.slice(i, i + 40));
  }

  for (const batch of batches) {
    const inputs = batch.map(j => j.raw);
    let summaries = [];

    try {
      summaries = await summarizeNotesViaServer(inputs);
    } catch (e) {
      console.warn('AI note summarization failed; using local fallback.', e);
      summaries = [];
    }

    batch.forEach((job, idx) => {
      const sumKey = getNoteSummaryKey(dateStr, workoutDay, job.ex);
      const summary = normalizeNoteText(summaries[idx] || '') || smartSummarizeNote(job.raw);
      if (!summary) return;
      localStorage.setItem(sumKey, summary);
    });
  }

  // Default to summary view for reflection mode unless user explicitly chose otherwise.
  cards.forEach(card => {
    const ex = card?.dataset?.exercise;
    if (!ex) return;
    const viewKey = getNoteViewKey(dateStr, workoutDay, ex);
    if (!localStorage.getItem(viewKey)) {
      setExerciseNoteView(dateStr, workoutDay, ex, 'summary');
    }
  });

  applyStoredNoteViews(dateStr, workoutDay);
}

function summarizeProgressEntries(entries) {
  let reps = 0;
  let volume = 0;
  let completedSets = 0;

  (entries || []).forEach(e => {
    if (!e || !e.completed) return;
    const r = parseFloat(e.actual_reps);
    const w = parseFloat(e.actual_weight);
    if (Number.isFinite(r) && r > 0) {
      reps += r;
    }
    if (Number.isFinite(r) && r > 0 && Number.isFinite(w) && w > 0) {
      volume += w * r;
    }
    completedSets += 1;
  });

  return { reps, volume, completedSets };
}

async function fetchProgressEntries(startISO, endISO) {
  try {
    const res = await fetch(`/api/progress?start=${startISO}&end=${endISO}`);
    if (!res.ok) return [];
    const payload = await res.json();
    return payload.entries || [];
  } catch (e) {
    return [];
  }
}

async function renderWorkoutInsights(dateStr, workoutDay) {
  const container = document.getElementById('workout-container');
  const el = document.getElementById('workout-insights');
  if (!container || !el || !isValidISODate(dateStr) || !workoutDay) return;

  const weekStart = getWeekStart(dateStr);
  if (!weekStart) {
    el.style.display = 'none';
    return;
  }

  const weekEnd = addDaysToISO(weekStart, 6);
  const todayISO = getAppISODate(new Date());
  const inSameWeek = todayISO >= weekStart && todayISO <= weekEnd;
  const thisWeekEnd = inSameWeek ? todayISO : weekEnd;

  const rangeDays = Math.max(1, diffDaysISO(weekStart, thisWeekEnd) + 1);
  const lastWeekStart = addDaysToISO(weekStart, -7);
  const lastWeekEnd = addDaysToISO(lastWeekStart, rangeDays - 1);

  el.innerHTML = `
    <div class="workout-insights-title">Key insights Â· ${workoutDay.replace(/^Day\s*\d+\s*-\s*/i, '')}</div>
    <div class="workout-insights-grid">
      <div class="workout-insight">
        <div class="workout-insight-label">Extra reps this week</div>
        <div class="workout-insight-value">â€¦</div>
        <div class="workout-insight-sub">Comparing to last week</div>
      </div>
      <div class="workout-insight">
        <div class="workout-insight-label">Volume change</div>
        <div class="workout-insight-value">â€¦</div>
        <div class="workout-insight-sub">Comparing to last week</div>
      </div>
    </div>
  `;

  const [thisWeekEntries, lastWeekEntries] = await Promise.all([
    fetchProgressEntries(weekStart, thisWeekEnd),
    fetchProgressEntries(lastWeekStart, lastWeekEnd)
  ]);

  const thisFiltered = (thisWeekEntries || []).filter(e => e && isSameWorkoutDay(e.day, workoutDay));
  const lastFiltered = (lastWeekEntries || []).filter(e => e && isSameWorkoutDay(e.day, workoutDay));
  const hasSessionEntries = thisFiltered.some(e => e && e.date === dateStr);

  const thisSum = summarizeProgressEntries(thisFiltered);
  const lastSum = summarizeProgressEntries(lastFiltered);

  const deltaReps = thisSum.reps - lastSum.reps;
  const deltaRepsPct = lastSum.reps > 0 ? (deltaReps / lastSum.reps) * 100 : NaN;

  const deltaVol = thisSum.volume - lastSum.volume;
  const deltaVolPct = lastSum.volume > 0 ? (deltaVol / lastSum.volume) * 100 : NaN;

  const cards = el.querySelectorAll('.workout-insight');
  if (cards[0]) {
    const v = cards[0].querySelector('.workout-insight-value');
    const s = cards[0].querySelector('.workout-insight-sub');
    if (v) {
      const isNew = lastSum.reps === 0 && thisSum.reps > 0;
      v.textContent = isNew ? `+${Math.round(thisSum.reps)} reps` : `${formatSignedInt(deltaReps)} reps`;
      v.classList.remove('delta-pos', 'delta-neg', 'delta-neutral');
      v.classList.add((isNew || deltaReps > 0) ? 'delta-pos' : (deltaReps < 0 ? 'delta-neg' : 'delta-neutral'));
    }
    if (s) s.textContent = `This week: ${Math.round(thisSum.reps)} â€¢ Last week: ${Math.round(lastSum.reps)}${Number.isFinite(deltaRepsPct) ? ` (${formatPercent(deltaRepsPct, 0)})` : (lastSum.reps === 0 && thisSum.reps > 0 ? ' (new)' : '')}`;
  }

  if (cards[1]) {
    const v = cards[1].querySelector('.workout-insight-value');
    const s = cards[1].querySelector('.workout-insight-sub');
    if (v) {
      const isNew = lastSum.volume === 0 && thisSum.volume > 0;
      v.textContent = isNew ? 'New' : `${Number.isFinite(deltaVolPct) ? formatPercent(deltaVolPct, 1) : 'â€”'}`;
      v.classList.remove('delta-pos', 'delta-neg', 'delta-neutral');
      v.classList.add((isNew || deltaVolPct > 0) ? 'delta-pos' : (deltaVolPct < 0 ? 'delta-neg' : 'delta-neutral'));
    }
    if (s) s.textContent = `This week: ${Math.round(thisSum.volume).toLocaleString()} â€¢ Last week: ${Math.round(lastSum.volume).toLocaleString()}`;
  }

  if (!hasSessionEntries) {
    let note = el.querySelector('.workout-insights-note');
    if (!note) {
      note = document.createElement('div');
      note.className = 'workout-insights-note';
      el.appendChild(note);
    }
    note.textContent = 'No set logs found for this session. Insights reflect other logged days in the week.';
  } else {
    el.querySelector('.workout-insights-note')?.remove();
  }

  // Per-exercise deltas (this week-to-date vs last week-to-date)
  const exAgg = (entries) => {
    const map = new Map();
    (entries || []).forEach(e => {
      if (!e || !e.completed) return;
      const ex = e.exercise;
      if (!ex) return;
      const r = parseFloat(e.actual_reps);
      const w = parseFloat(e.actual_weight);
      const prev = map.get(ex) || { reps: 0, volume: 0 };
      if (Number.isFinite(r) && r > 0) prev.reps += r;
      if (Number.isFinite(r) && r > 0 && Number.isFinite(w) && w > 0) prev.volume += (w * r);
      map.set(ex, prev);
    });
    return map;
  };

  const thisByEx = exAgg(thisFiltered);
  const lastByEx = exAgg(lastFiltered);

  document.querySelectorAll('.exercise-card').forEach(card => {
    const ex = card.getAttribute('data-exercise');
    if (!ex) return;
    const headerInfo = card.querySelector('.exercise-info');
    if (!headerInfo) return;

    const thisEx = thisByEx.get(ex) || { reps: 0, volume: 0 };
    const lastEx = lastByEx.get(ex) || { reps: 0, volume: 0 };
    if (thisEx.reps === 0 && lastEx.reps === 0) {
      headerInfo.querySelector('.exercise-insight')?.remove();
      return;
    }

    const deltaExReps = thisEx.reps - lastEx.reps;
    const deltaExVolPct = lastEx.volume > 0 ? ((thisEx.volume - lastEx.volume) / lastEx.volume) * 100 : NaN;
    const isNewEx = lastEx.reps === 0 && thisEx.reps > 0;

    const repsText = isNewEx ? `+${Math.round(thisEx.reps)} reps` : `${formatSignedInt(deltaExReps)} reps`;
    const repsClass = (isNewEx || deltaExReps > 0) ? 'delta-pos' : (deltaExReps < 0 ? 'delta-neg' : 'delta-neutral');

    const volIsNew = lastEx.volume === 0 && thisEx.volume > 0;
    const volText = volIsNew ? 'New volume' : (Number.isFinite(deltaExVolPct) ? `${formatPercent(deltaExVolPct, 0)} vol` : '');
    const volClass = volIsNew ? 'delta-pos' : (deltaExVolPct > 0 ? 'delta-pos' : (deltaExVolPct < 0 ? 'delta-neg' : 'delta-neutral'));

    let insight = headerInfo.querySelector('.exercise-insight');
    if (!insight) {
      insight = document.createElement('div');
      insight.className = 'exercise-insight';
      headerInfo.appendChild(insight);
    }

    insight.innerHTML = `
      <span class="${repsClass}">${repsText}</span>
      ${volText ? `<span class="${volClass}">${volText}</span>` : ''}
    `;
  });
}

async function lockWorkout() {
  workoutLocked = true;
  const container = document.getElementById('workout-container');
  container.classList.add('workout-locked');
  
  // Add locked banner at top
  let banner = container.querySelector('.locked-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.className = 'locked-banner';
    banner.textContent = 'âœ“ Completed & saved â€” swipe left for your next workout';
    container.insertBefore(banner, container.firstChild);
  }

  // Key insights (week vs last week)
  let insights = document.getElementById('workout-insights');
  if (!insights) {
    insights = document.createElement('div');
    insights.className = 'workout-insights';
    insights.id = 'workout-insights';
    const afterBanner = banner.nextSibling;
    if (afterBanner) {
      container.insertBefore(insights, afterBanner);
    } else {
      container.appendChild(insights);
    }
  }

  const workoutDate = document.getElementById('workout-date')?.value;
  // Only sync on lock if saveWorkoutData() didn't already send the data.
  // This prevents the triple-write bug where the same workout data is
  // sent 3-5 times via overlapping save paths.
  if (workoutDate && !window._workoutSaveInProgress) {
    try { await syncWorkoutOnLock(workoutDate, currentDay); } catch (e) {}
  }
  if (workoutDate) {
    // Summarize notes (server AI + local fallback) and persist raw+summary.
    // This runs when a workout is completed/locked (reflection mode).
    await summarizeWorkoutNotesWithAI(workoutDate, currentDay);
    applyStoredNoteViews(workoutDate, currentDay);
    renderWorkoutInsights(workoutDate, currentDay);
  }
  
  // Hide save button
  document.getElementById('save-btn').style.display = 'none';
}

// Custom Workout Modal Functions
function showCustomWorkoutModal() {
  document.getElementById('custom-workout-name').value = '';
  document.getElementById('custom-workout-exercises').value = '';
  openModal('custom-workout-modal');
}

function closeCustomWorkoutModal() {
  closeModal('custom-workout-modal');
}

function createCustomWorkout() {
  const name = document.getElementById('custom-workout-name').value.trim();
  if (!name) {
    alert('Please enter a workout name');
    return;
  }
  
  const exercisesText = document.getElementById('custom-workout-exercises').value.trim();
  const exercises = exercisesText ? exercisesText.split('\n').filter(e => e.trim()).map(e => ({
    name: e.trim(),
    sets: 3,
    reps: '8-12',
    rest: '60s'
  })) : [];
  
  closeCustomWorkoutModal();
  
  // Set the custom workout day
  currentDay = `Custom - ${name}`;
  
  // Load the custom workout
  workoutData = exercises;
  customExercises = [];
  renderWorkout(currentDay, workoutData);
  
  // Reset locked state for new workout
  workoutLocked = false;
  workoutStarted = false;
  document.getElementById('save-btn').style.display = 'block';
}

// Save workout to server
document.getElementById('save-btn').addEventListener('click', async () => {
  if (workoutLocked) return;

  // Ensure we have a start time even if inference didn't trigger.
  const startTimeInput = document.getElementById('workout-start-time');
  if (startTimeInput && !startTimeInput.value) {
    const inferred = window.workoutStartTime || new Date().toTimeString().slice(0, 5);
    startTimeInput.value = inferred;
    window.workoutStartTime = inferred;
    workoutStarted = true;
  }

  // Snapshot local data before attempting to log (prevents data loss on failures).
  try {
    if (typeof collectWorkoutData === 'function') {
      const snap = collectWorkoutData();
      localStorage.setItem(getStorageKey(), JSON.stringify(snap));
      localStorage.setItem(getCustomExercisesKey(), JSON.stringify(customExercises));
    }
  } catch (e) {}
  
  const exercises = document.querySelectorAll('.exercise-card');
  const logData = [];
  
  // Check if there's any data to save
  exercises.forEach(card => {
    const sets = card.querySelectorAll('.set-row');
    sets.forEach(setRow => {
      const weight = setRow.querySelector('.weight-input').value;
      const reps = setRow.querySelector('.reps-input').value;
      const done = setRow.querySelector('.set-done').classList.contains('checked');
      
      if (weight || reps || done) {
        logData.push({ hasData: true });
      }
    });
  });
  
  if (logData.length === 0) {
    const btn = document.getElementById('save-btn');
    btn.textContent = 'Nothing to save';
    setTimeout(() => { btn.textContent = 'Save to Log'; }, 1500);
    return;
  }
  
  // Show end time modal first
  try {
    showEndTimeModal();
  } catch (e) {
    alert('Could not open the save dialog. Please refresh and try again.');
  }
});

const safeIdPart = (s) => String(s || '')
  .trim()
  .replace(/\s+/g, '-')
  .replace(/[^a-zA-Z0-9:_\-\.]/g, '')
  .slice(0, 40);

const getOrCreateWorkoutId = (date, day, startHHMM) => {
  const key = `workout_id_${date}_${day}`;
  try {
    const existing = localStorage.getItem(key);
    if (existing && /^[a-zA-Z0-9:_\-\.]{6,80}$/.test(existing)) return existing;
  } catch (e) {}

  const rand = (() => {
    try {
      const a = new Uint32Array(2);
      crypto.getRandomValues(a);
      return (a[0].toString(16) + a[1].toString(16)).slice(0, 16);
    } catch (e) {
      return Math.random().toString(16).slice(2, 10);
    }
  })();

  const id = `w_${date.replace(/-/g, '')}_${safeIdPart(day)}_${safeIdPart(startHHMM)}_${rand}`.slice(0, 80);
  try { localStorage.setItem(key, id); } catch (e) {}
  return id;
};

function buildWorkoutLogEntries({ date, time, day, workoutId }) {
  const exercises = document.querySelectorAll('.exercise-card');
  const logData = [];

  exercises.forEach(card => {
    const exerciseName = card.dataset.exercise;
    const isCustom = card.dataset.custom === 'true';
    const notes = card.querySelector('.notes-input')?.value || '';
    const muscleGroup = card.querySelector('.exercise-muscle')?.textContent || '';
    const sets = card.querySelectorAll('.set-row');

    sets.forEach(setRow => {
      const setNum = setRow.dataset.set;
      const weightInput = setRow.querySelector('.weight-input');
      const repsInput = setRow.querySelector('.reps-input');
      const weight = weightInput?.value || '';
      const reps = repsInput?.value || '';
      const targetWeight = weightInput?.dataset?.targetDisplay || '';
      const targetReps = repsInput?.dataset?.targetDisplay || '';
      const done = setRow.querySelector('.set-done')?.classList.contains('checked');

      if (weight || reps || done) {
        const uid = setRow.dataset.entryUid || setNum || '';
        if (!setRow.dataset.entryUid) setRow.dataset.entryUid = uid;
        const entryId = `e_${workoutId}_${safeIdPart(exerciseName)}_${safeIdPart(uid)}`.slice(0, 80);
        logData.push({
          date,
          time,
          day,
          exercise: exerciseName,
          muscle_group: muscleGroup,
          set: setNum,
          target_weight: targetWeight,
          actual_weight: weight,
          target_reps: targetReps,
          actual_reps: reps,
          completed: !!done,
          is_custom: isCustom,
          notes,
          workout_id: workoutId,
          entry_id: entryId,
          plan_signature: currentPlanSignature || ''
        });
      }
    });
  });

  return logData;
}

async function syncWorkoutOnLock(date, day) {
  if (!date || !day) return;

  // CRITICAL: Correct stale dates - use today if the provided date is in the past
  const todayISO = getAppISODate(new Date());
  const effectiveDate = (date === todayISO) ? date : todayISO;
  if (date !== effectiveDate) {
    console.warn(`[syncWorkoutOnLock] Corrected workout date from ${date} to ${effectiveDate}`);
  }

  const startTime = document.getElementById('workout-start-time')?.value || window.workoutStartTime || new Date().toTimeString().slice(0, 5);
  const workoutId = getOrCreateWorkoutId(effectiveDate, day, startTime);
  const logData = buildWorkoutLogEntries({ date: effectiveDate, time: startTime, day, workoutId });

  if (!logData.length) return;

  const WORKOUT_LOG_QUEUE_KEY = 'workout_log_queue_v1';
  const pendingKey = `pending_workout_log_${date}_${day}`;
  try {
    localStorage.setItem(pendingKey, JSON.stringify({
      savedAt: new Date().toISOString(),
      date,
      day,
      workout_id: workoutId,
      entries: logData
    }));
  } catch (e) {}

  try {
    const raw = localStorage.getItem(WORKOUT_LOG_QUEUE_KEY);
    const q = JSON.parse(raw || '[]');
    const next = Array.isArray(q) ? q : [];
    const idx = next.findIndex(x => x && x.workout_id === workoutId);
    const payload = { workout_id: workoutId, date, day, createdAt: new Date().toISOString(), entries: logData };
    if (idx >= 0) next[idx] = payload;
    else next.push(payload);
    localStorage.setItem(WORKOUT_LOG_QUEUE_KEY, JSON.stringify(next));
  } catch (e) {}

  try {
    const resp = await fetch('/api/log-workout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries: logData })
    });

    if (resp.ok) {
      try {
        const raw = localStorage.getItem(WORKOUT_LOG_QUEUE_KEY);
        const q = JSON.parse(raw || '[]');
        const kept = Array.isArray(q) ? q.filter(x => x && x.workout_id !== workoutId) : [];
        localStorage.setItem(WORKOUT_LOG_QUEUE_KEY, JSON.stringify(kept));
      } catch (e) {}
      try { localStorage.removeItem(pendingKey); } catch (e) {}
      try { await deleteWorkoutDraft(date, day, currentPlanSignature); } catch (e) {}
    }
  } catch (e) {
    // Keep queued for retry via auto-sync.
  }
}

async function saveWorkoutData() {
  const WORKOUT_LOG_QUEUE_KEY = 'workout_log_queue_v1';

  const loadQueue = () => {
    try {
      const raw = localStorage.getItem(WORKOUT_LOG_QUEUE_KEY);
      const parsed = JSON.parse(raw || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  };

  const saveQueue = (q) => {
    try { localStorage.setItem(WORKOUT_LOG_QUEUE_KEY, JSON.stringify(q)); } catch (e) {}
  };

  const enqueueWorkout = (item) => {
    const q = loadQueue();
    const idx = q.findIndex(x => x && x.workout_id === item.workout_id);
    if (idx >= 0) q[idx] = item;
    else q.push(item);
    saveQueue(q);
    return q;
  };

  const removeFromQueue = (workoutId) => {
    const q = loadQueue().filter(x => x && x.workout_id !== workoutId);
    saveQueue(q);
    return q;
  };

  const flushWorkoutQueue = async () => {
    const q = loadQueue();
    if (!q.length) return { flushed: 0 };

    let flushed = 0;
    const kept = [];

    for (const item of q) {
      if (!item || !Array.isArray(item.entries) || !item.entries.length) continue;
      try {
        const resp = await fetch('/api/log-workout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entries: item.entries })
        });

        if (!resp.ok) {
          kept.push(item);
          continue;
        }

        // Success: remove from queue
        flushed++;
      } catch (e) {
        kept.push(item);
      }
    }

    saveQueue(kept);
    return { flushed, remaining: kept.length };
  };

  const btn = document.getElementById('save-btn');
  if (btn?.dataset?.saving === 'true') return;
  // Never re-save a locked (read-only) past workout
  if (isWorkoutLocked()) {
    return;
  }
  // Don't save preview/upcoming slots â€” only the active Next Up slot
  const currentSlot = _workoutSlots && _workoutSlots[_currentSlotIdx];
  if (currentSlot && currentSlot.isUpcoming) {
    return;
  }
  if (btn) {
    btn.dataset.saving = 'true';
    btn.disabled = true;
  }
  // Use current date when saving fresh workouts, but preserve the date
  // for workouts explicitly loaded on a past date (forceDate from slots).
  const frozenDate = document.getElementById('workout-date').value;
  const todayISO = getAppISODate(new Date());
  // Allow dates within the last 2 days (covers yesterday's late-night sessions).
  // Only override dates that are stale (> 2 days old) or in the future.
  let date = frozenDate;
  if (frozenDate && frozenDate !== todayISO) {
    const frozenMs = new Date(`${frozenDate}T12:00:00Z`).getTime();
    const todayMs = new Date(`${todayISO}T12:00:00Z`).getTime();
    const daysDiff = Math.round((todayMs - frozenMs) / 86400000);
    if (daysDiff > 2 || daysDiff < 0) {
      date = todayISO;
      document.getElementById('workout-date').value = date;
      console.warn(`[saveWorkoutData] Corrected stale date from ${frozenDate} to ${date} (${daysDiff} days old)`);
    }
  }
  const time = document.getElementById('workout-start-time').value || window.workoutStartTime || new Date().toTimeString().slice(0, 5);

  if (!currentPlanSignature && Array.isArray(workoutData) && workoutData.length) {
    currentPlanSignature = buildPlanSignature(workoutData);
    if (currentPlanSignature) {
      try { localStorage.setItem(getPlanSignatureKey(currentDay), currentPlanSignature); } catch (e) {}
    }
  }

  const workoutId = getOrCreateWorkoutId(date, currentDay, time);
  
  const logData = buildWorkoutLogEntries({ date, time, day: currentDay, workoutId });
  
  if (logData.length === 0) {
    btn.textContent = 'Nothing to save';
    setTimeout(() => { btn.textContent = 'Save to Log'; }, 1500);
    return;
  }

  // Keep a retry-safe backup payload until the server confirms receipt.
  const pendingKey = `pending_workout_log_${date}_${currentDay}`;
  try {
    localStorage.setItem(pendingKey, JSON.stringify({
      savedAt: new Date().toISOString(),
      date,
      day: currentDay,
      workout_id: workoutId,
      entries: logData
    }));
  } catch (e) {}

  // Always enqueue before network attempt (A++ offline safety)
  enqueueWorkout({
    workout_id: workoutId,
    date,
    day: currentDay,
    createdAt: new Date().toISOString(),
    entries: logData
  });

  btn.textContent = 'Savingâ€¦';
  
  try {
    // First check for PRs
    let prData = { newPRs: [] };
    try {
      const prResponse = await fetch('/api/check-prs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries: logData })
      });
      if (prResponse.ok) prData = await prResponse.json();
    } catch (e) {}
    
    // Then save the workout (best-effort immediate send). If it fails, it remains queued.
    let serverResult = null;
    try {
      const response = await fetch('/api/log-workout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries: logData })
      });

      if (!response.ok) {
        let msg = '';
        try { msg = (await response.text())?.slice(0, 200) || ''; } catch (e) {}
        const err = new Error(msg || `Server error (${response.status})`);
        err._status = response.status;
        throw err;
      }
      try { serverResult = await response.json(); } catch (e) {}
    } catch (e) {
      // If the server rejected the payload (4xx), don't keep retrying forever.
      if (e && typeof e._status === 'number' && e._status >= 400 && e._status < 500) {
        try { removeFromQueue(workoutId); } catch (err) {}
        e._clientError = true;
      } else {
        // Keep queued; try a quick flush pass anyway (handles transient failures)
        try { await flushWorkoutQueue(); } catch (err) {}
      }
      throw e;
    }

    // Success: remove this workout from queue BEFORE flushing
    // so flushWorkoutQueue doesn't re-send the same data.
    try { removeFromQueue(workoutId); } catch (e) {}

    // Flush any OTHER queued items (e.g. from prior offline sessions)
    try { await flushWorkoutQueue(); } catch (e) {}
    
    // Server confirmed receipt; clear pending backup.
    try { localStorage.removeItem(pendingKey); } catch (e) {}
    try { await deleteWorkoutDraft(date, currentDay, currentPlanSignature); } catch (e) {}

    // Immediately mark as completed/locked so the workout shows as completed with insights
    // even if the summary modal is skipped/closed.
    try {
      const lockKey = getWorkoutLockKey(date, currentDay, currentPlanSignature);
      localStorage.setItem(lockKey, 'true');
      // Legacy key for backward compatibility
      localStorage.setItem(`workout_locked_${date}_${currentDay}`, 'true');
      setWeeklyCompleted(date, currentDay, date, currentPlanSignature);
      // Mark that saveWorkoutData already sent data to server,
      // so lockWorkout() can skip the redundant syncWorkoutOnLock() call.
      window._workoutSaveInProgress = true;
      await lockWorkout();
      window._workoutSaveInProgress = false;
    } catch (e) { window._workoutSaveInProgress = false; }

    const written = serverResult?.writtenCount;
    if (Number.isFinite(written)) {
      btn.textContent = written > 0 ? `Saved ${written} sets` : 'Already saved';
    } else {
      btn.textContent = `Saved ${logData.length} sets`;
    }
    btn.classList.add('saved');
    
    // Store data for summary modal with proper end time
    const endTime = window.workoutEndTime || new Date().toTimeString().slice(0, 5);
    const startDateTime = new Date(`${date}T${time}:00`);
    const endDateTime = new Date(`${date}T${endTime}:00`);
    
    window.currentWorkoutData = {
      logData,
      prData,
      startTime: startDateTime,
      endTime: endDateTime
    };
    
    // Reload PRs
    await loadAllPRs();

    // If Progress tab is active, refresh it so charts update immediately.
    if (document.getElementById('progress-tab')?.classList.contains('active')) {
      try { await loadProgressData(); } catch (e) {}
    }
    
    // Show workout summary modal
    setTimeout(() => {
      showWorkoutSummary();
    }, 200);
    
    setTimeout(() => {
      btn.textContent = 'Save to Log';
      btn.classList.remove('saved');
    }, 2000);
  } catch (err) {
    console.error('Save to log failed:', err);
    if (err && err._clientError) {
      btn.textContent = 'Save failed';
      setTimeout(() => { btn.textContent = 'Save to Log'; }, 2500);
      alert(`Save failed â€” please fix the workout data and try again.\n\n${err.message || ''}`.trim());
    } else {
      btn.textContent = 'Saved locally (queued)';
      setTimeout(() => { btn.textContent = 'Save to Log'; }, 2000);
      alert('Could not reach the server â€” workout is saved locally and will auto-sync when youâ€™re back online.');
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.dataset.saving = 'false';
    }
  }
}

const flushWorkoutQueueBackground = () => {
  try {
    setTimeout(() => {
      try {
        const key = 'workout_log_queue_v1';
        const raw = localStorage.getItem(key);
        const q = JSON.parse(raw || '[]');
        if (!Array.isArray(q) || !q.length) return;

        (async () => {
          const kept = [];
          for (const item of q) {
            if (!item || !Array.isArray(item.entries) || !item.entries.length) continue;
            try {
              const resp = await fetch('/api/log-workout', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ entries: item.entries })
              });
              if (!resp.ok) kept.push(item);
            } catch (e) {
              kept.push(item);
            }
          }
          try { localStorage.setItem(key, JSON.stringify(kept)); } catch (e) {}
        })();
      } catch (e) {}
    }, 300);
  } catch (e) {}
};

// Auto-flush queued workout logs on load + when connectivity returns
window.addEventListener('load', flushWorkoutQueueBackground);
window.addEventListener('online', flushWorkoutQueueBackground);

// Date change handler
document.getElementById('workout-date').addEventListener('change', async () => {
  if (currentDay) {
    customExercises = loadCustomExercises();
    renderWorkout(currentDay, workoutData);
    let savedDataApplied = false;
    const savedData = loadSavedData(currentPlanSignature);
    if (savedData) {
      applySavedData(savedData);
      savedDataApplied = true;
    } else if (!currentPlanSignature) {
      // Only attempt lenient (signature-less) recovery when there is no
      // plan signature.  With a signature, stale autosave data from a
      // prior plan would fill the form with wrong exercises/reps.
      const lenient = loadSavedDataLenient();
      if (lenient) {
        applySavedData(lenient);
        savedDataApplied = true;
        showToast('Recovered local draft (signature mismatch).', 'info');
      }
    }

    const workoutDate = document.getElementById('workout-date').value;
    const hasServerLog = await hydrateWorkoutFromServer(workoutDate, currentDay);

    // Backfill summaries first, then apply.
    if (hasServerLog && isPastISODate(workoutDate)) {
      await summarizeWorkoutNotesWithAI(workoutDate, currentDay);
    }
    applyStoredNoteViews(workoutDate, currentDay);

    if (!isWorkoutLocked() && hasServerLog && isPastISODate(workoutDate)) {
      await lockWorkout();
    }
  }
});

// Progress Tab
// Always bypass HTTP cache for API calls. In some PWA/browser contexts,
// ETags can cause stale /api responses (e.g., heatmap not updating).
function apiFetch(url, options = {}) {
  return fetch(url, { cache: 'no-store', ...options });
}

async function loadProgressData() {
  const startDate = document.getElementById('progress-start').value;
  const endDate = document.getElementById('progress-end').value;
  const container = document.getElementById('progress-container');
  
  // Show skeleton loaders instead of "Loading..."
  showSkeletonLoader(container, 5);
  
  try {
    const [workoutRes, nutritionRes, healthRes] = await Promise.all([
      apiFetch(`/api/progress?start=${startDate}&end=${endDate}`),
      apiFetch('/api/nutrition-stats'),
      apiFetch('/api/health-markers')
    ]);
    
    const workoutData = await workoutRes.json();
    const nutritionData = await nutritionRes.json();
    const healthData = await healthRes.json();
    
    renderProgress(workoutData, nutritionData, healthData);
    if (typeof loadNewCharts === 'function') {
      try {
        await loadNewCharts();
      } catch (e) {
        console.warn('Failed to load extended charts:', e);
      }
    }
  } catch (err) {
    container.innerHTML = '<div class="loading">Error loading progress data</div>';
  }
}

function renderProgress(data, nutrition, health) {
  const container = document.getElementById('progress-container');

  function formatMinutesToTime(mins) {
    if (!Number.isFinite(mins)) return '-';
    const rounded = Math.round(mins);
    if (rounded < 60) return `${rounded}m`;
    const h = Math.floor(rounded / 60);
    const m = String(rounded % 60).padStart(2, '0');
    return `${h}h ${m}m`;
  }
  
  // Calculate stats
  const totalSets = data.entries?.length || 0;
  const totalWorkouts = new Set(data.entries?.map(e => e.date) || []).size;
  const totalVolume = (data.entries || []).reduce((sum, e) => {
    const weight = parseFloat(e.actual_weight) || 0;
    const reps = parseFloat(e.actual_reps) || 0;
    return sum + (weight * reps);
  }, 0);
  
  // Muscle group breakdown
  const muscleCount = {};
  (data.entries || []).forEach(e => {
    if (e.muscle_group) {
      muscleCount[e.muscle_group] = (muscleCount[e.muscle_group] || 0) + 1;
    }
  });
  
  const avg = nutrition.weeklyAvg || { calories: 0, protein: 0, carbs: 0, fat: 0 };

  const avgWorkoutMins = data.workoutTime?.averageMinutesOverall;
  const workoutTimeByDay = data.workoutTime?.byWorkoutDay || {};
  
  // Get latest weight from health data
  const latestWeight = health.latestWeight?.weight || '-';
  const weightDate = health.latestWeight?.date || '';
  
  let html = `
    <div class="stats-grid">
      <div class="stat-card" onclick="showMetricChart('weight', 'Weight', 'kg')">
        <div class="stat-value gold">${latestWeight}</div>
        <div class="stat-label">Weight (kg)</div>
        ${weightDate ? `<span class="last-updated">${weightDate}</span>` : ''}
      </div>
      <div class="stat-card" onclick="showMetricChart('volume', 'Volume', '')">
        <div class="stat-value blue">${Math.round(totalVolume / 1000)}k</div>
        <div class="stat-label">Volume</div>
      </div>
      <div class="stat-card">
        <div class="stat-value gold">${totalWorkouts}</div>
        <div class="stat-label">Workouts</div>
      </div>
      <div class="stat-card">
        <div class="stat-value blue">${formatMinutesToTime(avgWorkoutMins)}</div>
        <div class="stat-label">Avg Workout Time</div>
      </div>
      <div class="stat-card">
        <div class="stat-value blue">${totalSets}</div>
        <div class="stat-label">Total Sets</div>
      </div>
      <div class="stat-card" id="avg-sleep-stat" onclick="showMetricChart('sleep', 'Sleep', 'h')">
        <div class="stat-value gold">-</div>
        <div class="stat-label">Avg Sleep (3d)</div>
      </div>
    </div>
    
    <!-- Workout -->
    <div class="section-divider">Workout (8 Weeks)</div>
    <div id="workout-swipes"></div>
    
    <!-- Nutrition Section -->
    <div class="section-divider">Nutrition (7-Day Average)</div>
    
    <div class="macro-grid">
      <div class="macro-card" onclick="showMetricChart('calories', 'Calories', '')">
        <div class="macro-value calories">${avg.calories}</div>
        <div class="macro-label">Calories</div>
      </div>
      <div class="macro-card" onclick="showMetricChart('protein', 'Protein', 'g')">
        <div class="macro-value protein">${avg.protein}g</div>
        <div class="macro-label">Protein</div>
      </div>
      <div class="macro-card" onclick="showMetricChart('carbs', 'Carbs', 'g')">
        <div class="macro-value carbs">${avg.carbs}g</div>
        <div class="macro-label">Carbs</div>
      </div>
      <div class="macro-card" onclick="showMetricChart('fat', 'Fat', 'g')">
        <div class="macro-value fat">${avg.fat}g</div>
        <div class="macro-label">Fat</div>
      </div>
    </div>

    <div class="section-divider">Nutrition (8 Weeks)</div>
    <div id="nutrition-swipes"></div>
    
    <!-- Health Markers Section -->
    <div class="section-divider">Health (8 Weeks)</div>
    <div id="health-swipes"></div>

    <div class="section-divider">Health Markers</div>
    
    ${health.lipids ? `
    <div class="marker-section">
      <div class="marker-header">
        <div class="marker-title">Blood Lipids</div>
        <div class="marker-date">${health.lipids[0]?.date || ''}</div>
      </div>
      <div class="marker-grid">
        ${health.lipids.filter(l => l.date === health.lipids[0]?.date).map(l => `
          <div class="marker-item">
            <span class="marker-name">${l.test}</span>
            <span class="marker-result ${l.status?.toLowerCase()}">${l.result} ${l.unit}<span class="marker-ref">${l.reference}</span></span>
          </div>
        `).join('')}
      </div>
    </div>
    ` : ''}
    
    ${health.hormones ? `
    <div class="marker-section">
      <div class="marker-header">
        <div class="marker-title">Hormones</div>
        <div class="marker-date">${health.hormones[0]?.date || ''}</div>
      </div>
      <div class="marker-grid">
        ${health.hormones.map(h => `
          <div class="marker-item">
            <span class="marker-name">${h.test}</span>
            <span class="marker-result ${h.status?.toLowerCase()}">${h.result} ${h.unit}</span>
          </div>
        `).join('')}
      </div>
    </div>
    ` : ''}
    
    ${health.liver ? `
    <div class="marker-section">
      <div class="marker-header">
        <div class="marker-title">Liver Function</div>
        <div class="marker-date">${health.liver.date}</div>
      </div>
      <div class="marker-grid">
        <div class="marker-item">
          <span class="marker-name">Bilirubin</span>
          <span class="marker-result normal">${health.liver.bilirubin.value}<span class="marker-ref">${health.liver.bilirubin.ref}</span></span>
        </div>
        <div class="marker-item">
          <span class="marker-name">ALP</span>
          <span class="marker-result normal">${health.liver.alp.value}<span class="marker-ref">${health.liver.alp.ref}</span></span>
        </div>
        <div class="marker-item">
          <span class="marker-name">GGT</span>
          <span class="marker-result normal">${health.liver.ggt.value}<span class="marker-ref">${health.liver.ggt.ref}</span></span>
        </div>
        <div class="marker-item">
          <span class="marker-name">ALT</span>
          <span class="marker-result normal">${health.liver.alt.value}<span class="marker-ref">${health.liver.alt.ref}</span></span>
        </div>
        <div class="marker-item">
          <span class="marker-name">TSH</span>
          <span class="marker-result normal">${health.liver.tsh.value}</span>
        </div>
        <div class="marker-item">
          <span class="marker-name">Albumin</span>
          <span class="marker-result normal">${health.liver.albumin.value}</span>
        </div>
      </div>
    </div>
    ` : ''}
    
    ${health.kidney ? `
    <div class="marker-section">
      <div class="marker-header">
        <div class="marker-title">Kidney Function</div>
        <div class="marker-date">${health.kidney.date}</div>
      </div>
      <div class="marker-grid">
        <div class="marker-item">
          <span class="marker-name">Sodium</span>
          <span class="marker-result normal">${health.kidney.sodium.value}<span class="marker-ref">${health.kidney.sodium.ref}</span></span>
        </div>
        <div class="marker-item">
          <span class="marker-name">Potassium</span>
          <span class="marker-result normal">${health.kidney.potassium.value}<span class="marker-ref">${health.kidney.potassium.ref}</span></span>
        </div>
        <div class="marker-item">
          <span class="marker-name">Urea</span>
          <span class="marker-result normal">${health.kidney.urea.value}<span class="marker-ref">${health.kidney.urea.ref}</span></span>
        </div>
        <div class="marker-item">
          <span class="marker-name">Creatinine</span>
          <span class="marker-result normal">${health.kidney.creatinine.value}<span class="marker-ref">${health.kidney.creatinine.ref}</span></span>
        </div>
        <div class="marker-item">
          <span class="marker-name">eGFR</span>
          <span class="marker-result normal">${health.kidney.egfr.value}<span class="marker-ref">${health.kidney.egfr.ref}</span></span>
        </div>
      </div>
    </div>
    ` : ''}
    
    ${health.blood ? `
    <div class="marker-section">
      <div class="marker-header">
        <div class="marker-title">Blood Count</div>
        <div class="marker-date">${health.blood.date}</div>
      </div>
      <div class="marker-grid">
        <div class="marker-item">
          <span class="marker-name">Haemoglobin</span>
          <span class="marker-result normal">${health.blood.haemoglobin.value}<span class="marker-ref">${health.blood.haemoglobin.ref}</span></span>
        </div>
        <div class="marker-item">
          <span class="marker-name">RBC</span>
          <span class="marker-result normal">${health.blood.rbc.value}<span class="marker-ref">${health.blood.rbc.ref}</span></span>
        </div>
        <div class="marker-item">
          <span class="marker-name">Platelets</span>
          <span class="marker-result normal">${health.blood.platelets.value}</span>
        </div>
        <div class="marker-item">
          <span class="marker-name">White Cells</span>
          <span class="marker-result normal">${health.blood.whiteCells.value}<span class="marker-ref">${health.blood.whiteCells.ref}</span></span>
        </div>
      </div>
    </div>
    ` : ''}
    
    ${health.vitals ? `
    <div class="marker-section">
      <div class="marker-header">
        <div class="marker-title">Vitals</div>
        <div class="marker-date">${health.vitals.date}</div>
      </div>
      <div class="marker-grid">
        <div class="marker-item" style="cursor:pointer" onclick="showMetricChart('bp_systolic', 'Blood Pressure (Systolic)', ' mmHg')">
          <span class="marker-name">Blood Pressure</span>
          <span class="marker-result normal">${health.vitals.bpSystolic}/${health.vitals.bpDiastolic} mmHg</span>
        </div>
        <div class="marker-item" style="cursor:pointer" onclick="showMetricChart('pulse', 'Pulse', ' bpm')">
          <span class="marker-name">Pulse</span>
          <span class="marker-result normal">${health.vitals.pulse} bpm</span>
        </div>
        <div class="marker-item" style="cursor:pointer" onclick="showMetricChart('weight', 'Weight', 'kg')">
          <span class="marker-name">Weight</span>
          <span class="marker-result">${health.latestWeight?.weight || health.vitals.weight || '-'} kg</span>
        </div>
      </div>
    </div>
    ` : ''}
  `;
  
  container.innerHTML = html;

  // Load and display average sleep (3 days)
  (async () => {
    try {
      const sleepRes = await apiFetch('/api/sleep/history?days=3');
      const sleepJson = await sleepRes.json();
      const sleepData = sleepJson.data || [];
      if (sleepData.length > 0) {
        const avgSleep = sleepData.reduce((sum, d) => sum + (d.duration || 0), 0) / sleepData.length;
        const sleepStat = document.getElementById('avg-sleep-stat');
        if (sleepStat) {
          sleepStat.querySelector('.stat-value').textContent = avgSleep.toFixed(1) + 'h';
        }
      }
    } catch (e) { console.log('Could not load sleep avg', e); }
  })();

  // Render swipeable cards (2 per section)
  renderProgressSwipeCards(data, nutrition, health);
}

// ==================== SWIPEABLE PROGRESS CARDS ====================
const swipeCardState = {};

function destroySwipeCardChart(cardId) {
  const st = swipeCardState[cardId];
  if (st && st.chart) {
    try { st.chart.destroy(); } catch {}
    st.chart = null;
  }
}

function createSwipeCard({ parent, id, title, views }) {
  const card = document.createElement('div');
  card.className = 'chart-card swipe-card';
  card.id = id;

  card.innerHTML = `
    <div class="swipe-header">
      <div class="swipe-title">${title}</div>
      <div class="swipe-controls">
        <button class="swipe-nav-btn" type="button" id="${id}-prev" aria-label="Previous chart">â€¹</button>
        <div class="swipe-view" id="${id}-view"></div>
        <button class="swipe-nav-btn" type="button" id="${id}-next" aria-label="Next chart">â€º</button>
      </div>
    </div>
    <div class="swipe-modes" id="${id}-modes"></div>
    <div class="swipe-body" id="${id}-body"></div>
  `;

  parent.appendChild(card);

  swipeCardState[id] = {
    idx: 0,
    views: views || [],
    chart: null,
    cache: Object.create(null)
  };

  // Arrow buttons
  const prevBtn = card.querySelector(`#${CSS.escape(id)}-prev`);
  const nextBtn = card.querySelector(`#${CSS.escape(id)}-next`);
  if (prevBtn) prevBtn.addEventListener('click', () => { haptic('light'); swipeCardPrev(id); });
  if (nextBtn) nextBtn.addEventListener('click', () => { haptic('light'); swipeCardNext(id); });

  // Mode buttons (explicit switching)
  renderSwipeModes(id);

  const hammer = new Hammer(card);
  // Lower thresholds for easier iOS swipe detection
  hammer.get('swipe').set({ direction: Hammer.DIRECTION_HORIZONTAL, velocity: 0.2, threshold: 10 });
  hammer.on('swipeleft', () => { haptic('light'); swipeCardNext(id); });
  hammer.on('swiperight', () => { haptic('light'); swipeCardPrev(id); });

  swipeCardRender(id);
}

function swipeCardNext(id) {
  const st = swipeCardState[id];
  if (!st || st.views.length <= 1) return;
  st.idx = (st.idx + 1) % st.views.length;
  swipeCardRender(id);
}

function swipeCardPrev(id) {
  const st = swipeCardState[id];
  if (!st || st.views.length <= 1) return;
  st.idx = (st.idx - 1 + st.views.length) % st.views.length;
  swipeCardRender(id);
}

function setSwipeViewLabel(cardId, text) {
  const el = document.getElementById(`${cardId}-view`);
  if (el) el.textContent = text || '';
}

function renderSwipeModes(cardId) {
  const st = swipeCardState[cardId];
  const wrap = document.getElementById(`${cardId}-modes`);
  const prevBtn = document.getElementById(`${cardId}-prev`);
  const nextBtn = document.getElementById(`${cardId}-next`);
  if (!wrap || !st) return;

  const views = st.views || [];
  const showNav = views.length > 1;
  if (prevBtn) prevBtn.style.display = showNav ? '' : 'none';
  if (nextBtn) nextBtn.style.display = showNav ? '' : 'none';

  if (views.length <= 1) {
    wrap.innerHTML = '';
    return;
  }

  wrap.innerHTML = views.map((v, i) => {
    const name = v?.name || `View ${i + 1}`;
    const active = i === st.idx ? 'active' : '';
    return `<button type="button" class="swipe-mode-btn ${active}" data-idx="${i}" aria-pressed="${i === st.idx ? 'true' : 'false'}">${name}</button>`;
  }).join('');

  wrap.querySelectorAll('button[data-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-idx'), 10);
      if (!Number.isFinite(idx)) return;
      const s = swipeCardState[cardId];
      if (!s) return;
      if (idx === s.idx) return;
      s.idx = idx;
      haptic('light');
      swipeCardRender(cardId);
    });
  });
}

function getISODateNDaysAgo(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return getAppISODate(d);
}

async function fetchV2History(metric, days) {
  const res = await apiFetch(`/api/v2/history/${encodeURIComponent(metric)}?days=${days}`);
  const json = await res.json();
  return Array.isArray(json.data) ? json.data : [];
}

function memoAsync(cardId, key, fn) {
  const st = swipeCardState[cardId];
  if (!st) return fn();
  if (st.cache[key]) return st.cache[key];
  st.cache[key] = (async () => {
    try {
      return await fn();
    } catch (e) {
      delete st.cache[key];
      throw e;
    }
  })();
  return st.cache[key];
}

function alignSeriesByDate(seriesList) {
  const allDates = new Set();
  seriesList.forEach(s => (s || []).forEach(p => allDates.add(p.date)));
  const dates = Array.from(allDates).sort();
  const maps = seriesList.map(s => {
    const m = {};
    (s || []).forEach(p => { m[p.date] = p.value; });
    return m;
  });
  const values = maps.map(m => dates.map(d => (m[d] ?? null)));
  return { dates, values };
}

function movingAverage(values, windowSize = 7) {
  const out = [];
  for (let i = 0; i < values.length; i++) {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - windowSize + 1); j <= i; j++) {
      const v = values[j];
      if (v === null || v === undefined) continue;
      sum += v;
      count++;
    }
    out.push(count ? Math.round(sum / count) : null);
  }
  return out;
}

function makeLineChart(ctx, { labels, datasets, yTitle = '', stacked = false, yMin = undefined, yMax = undefined, yTicksCb = undefined, y2 = null }) {
  return new Chart(ctx, {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: true, position: 'bottom', labels: { color: chartColors.ticks, boxWidth: 10, boxHeight: 10 } } },
      scales: {
        x: { grid: { color: chartColors.grid }, ticks: { color: chartColors.ticks, maxTicksLimit: 8 } },
        y: {
          beginAtZero: false,
          stacked,
          min: yMin,
          max: yMax,
          grid: { color: chartColors.grid },
          ticks: { color: chartColors.ticks, callback: yTicksCb },
          title: yTitle ? { display: true, text: yTitle, color: chartColors.ticks, font: { size: 8, weight: 600 } } : undefined
        },
        ...(y2 ? { y2 } : {})
      }
    }
  });
}

function makeBarChart(ctx, { labels, datasets, yTitle = '' }) {
  return new Chart(ctx, {
    type: 'bar',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: true, position: 'bottom', labels: { color: chartColors.ticks, boxWidth: 10, boxHeight: 10 } } },
      scales: {
        x: { grid: { display: false }, ticks: { color: chartColors.ticks, maxTicksLimit: 8 } },
        y: {
          beginAtZero: true,
          grid: { color: chartColors.grid },
          ticks: { color: chartColors.ticks },
          title: yTitle ? { display: true, text: yTitle, color: chartColors.ticks, font: { size: 8, weight: 600 } } : undefined
        }
      }
    }
  });
}

async function swipeCardRender(cardId) {
  const st = swipeCardState[cardId];
  if (!st) return;
  const view = st.views[st.idx];
  if (!view) return;

  destroySwipeCardChart(cardId);
  setSwipeViewLabel(cardId, view.name || '');
  renderSwipeModes(cardId);

  const body = document.getElementById(`${cardId}-body`);
  if (!body) return;
  body.innerHTML = `<div class="chart-container"><div class="loading">Loadingâ€¦</div></div>`;

  try {
    // Allow view to render any content; return a Chart instance if one is created.
    const chart = await view.render(body, { cardId });
    if (chart) swipeCardState[cardId].chart = chart;

    // iOS Safari reliability: attach swipe handlers directly to chart DOM too.
    // Chart.js sometimes consumes touch events on the canvas.
    const swipeTargets = [];
    const chartContainer = body.querySelector('.chart-container');
    if (chartContainer) swipeTargets.push(chartContainer);
    const canvas = body.querySelector('canvas');
    if (canvas) swipeTargets.push(canvas);
    swipeTargets.forEach(el => {
      const hm = new Hammer(el);
      hm.get('swipe').set({ direction: Hammer.DIRECTION_HORIZONTAL, velocity: 0.2, threshold: 10 });
      hm.on('swipeleft', () => { haptic('light'); swipeCardNext(cardId); });
      hm.on('swiperight', () => { haptic('light'); swipeCardPrev(cardId); });
    });
  } catch (e) {
    body.innerHTML = `<div class="chart-container"><div class="loading">Could not load</div></div>`;
    console.error('Swipe card render failed', cardId, view?.name, e);
  }
}

async function renderProgressSwipeCards(data, nutrition, health) {
  const days = 56; // 8 weeks

  // Workout section
  const workoutParent = document.getElementById('workout-swipes');
  workoutParent.innerHTML = '';

  createSwipeCard({
    parent: workoutParent,
    id: 'workout-card-1',
    title: 'Training Load',
    views: [
      {
        name: 'Volume',
        render: async (body, { cardId }) => {
          const series = await memoAsync(cardId, `v2:volume:${days}`, () => fetchV2History('volume', days));
          const labels = series.map(p => p.date);
          const values = series.map(p => p.value ?? null);
          const avg = movingAverage(values, 7);

          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return makeLineChart(ctx, {
            labels,
            datasets: [
              { label: 'Volume', data: values, borderColor: chartColors.grey, backgroundColor: 'rgba(255,255,255,0.04)', tension: 0.25, pointRadius: 0, fill: true },
              { label: '7d Avg', data: avg, borderColor: chartColors.gold, tension: 0.25, pointRadius: 0, fill: false }
            ],
            yTitle: 'Total (wt×reps)',
            yTicksCb: (v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : v)
          });
        }
      },
      {
        name: 'Duration',
        render: async (body, { cardId }) => {
          const series = await memoAsync(cardId, `v2:workout_duration:${days}`, () => fetchV2History('workout_duration', days));
          const labels = series.map(p => p.date);
          const values = series.map(p => p.value ?? null);
          const avg = movingAverage(values, 7);

          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return makeLineChart(ctx, {
            labels,
            datasets: [
              { label: 'Duration', data: values, borderColor: chartColors.grey, backgroundColor: 'rgba(255,255,255,0.04)', tension: 0.25, pointRadius: 0, fill: true },
              { label: '7d Avg', data: avg, borderColor: chartColors.gold, tension: 0.25, pointRadius: 0, fill: false }
            ],
            yTitle: 'minutes'
          });
        }
      },
      {
        name: 'Sets',
        render: async (body, { cardId }) => {
          const series = await memoAsync(cardId, `v2:sets:${days}`, () => fetchV2History('sets', days));
          const labels = series.map(p => p.date);
          const values = series.map(p => p.value ?? null);
          const avg = movingAverage(values, 7);

          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return makeLineChart(ctx, {
            labels,
            datasets: [
              { label: 'Sets', data: values, borderColor: chartColors.grey, backgroundColor: 'rgba(255,255,255,0.04)', tension: 0.25, pointRadius: 0, fill: true },
              { label: '7d Avg', data: avg, borderColor: chartColors.gold, tension: 0.25, pointRadius: 0, fill: false }
            ],
            yTitle: 'sets'
          });
        }
      },
      {
        name: 'Macros vs Sleep',
        render: async (body, { cardId }) => {
          const [volume, calories, sleep] = await Promise.all([
            memoAsync(cardId, `v2:volume:${days}`, () => fetchV2History('volume', days)),
            memoAsync(cardId, `v2:calories:${days}`, () => fetchV2History('calories', days)),
            memoAsync(cardId, `sleep:${days}`, async () => {
              const res = await apiFetch(`/api/sleep/history?days=${days}`);
              const json = await res.json();
              return Array.isArray(json.data) ? json.data : [];
            })
          ]);

          const sleepSeries = sleep.map(s => ({ date: s.date, value: s.duration }));
          const { dates, values } = alignSeriesByDate([volume, calories, sleepSeries]);

          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return new Chart(ctx, {
            type: 'line',
            data: {
              labels: dates,
              datasets: [
                { label: 'Training Volume', data: values[0], borderColor: chartColors.grey, tension: 0.25, pointRadius: 0, yAxisID: 'y' },
                { label: 'Calories', data: values[1], borderColor: chartColors.gold, tension: 0.25, pointRadius: 0, yAxisID: 'y2' },
                { label: 'Sleep (h)', data: values[2], borderColor: '#22c55e', tension: 0.25, pointRadius: 0, yAxisID: 'y3' }
              ]
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              interaction: { mode: 'index', intersect: false },
              plugins: { legend: { display: true, position: 'bottom', labels: { color: chartColors.ticks, boxWidth: 10, boxHeight: 10 } } },
              scales: {
                x: { grid: { color: chartColors.grid }, ticks: { color: chartColors.ticks, maxTicksLimit: 8 } },
                y: { grid: { color: chartColors.grid }, ticks: { color: chartColors.ticks }, title: { display: true, text: 'Volume', color: chartColors.ticks, font: { size: 8, weight: 600 } } },
                y2: { position: 'right', grid: { display: false }, ticks: { color: chartColors.ticks }, title: { display: true, text: 'Calories', color: chartColors.ticks, font: { size: 8, weight: 600 } } },
                y3: { position: 'right', grid: { display: false }, ticks: { color: chartColors.ticks }, offset: true, title: { display: true, text: 'Sleep (h)', color: chartColors.ticks, font: { size: 8, weight: 600 } } }
              }
            }
          });
        }
      }
    ]
  });

  createSwipeCard({
    parent: workoutParent,
    id: 'workout-card-2',
    title: 'Breakdown',
    views: [
      {
        name: 'Top Exercises',
        render: async (body, { cardId }) => {
          const entries = await memoAsync(cardId, `entries:all`, async () => (data.entries || []).slice());
          const volumeByExercise = {};
          entries.forEach(e => {
            const w = parseFloat(e.actual_weight) || 0;
            const r = parseFloat(e.actual_reps) || 0;
            if (!e.exercise) return;
            volumeByExercise[e.exercise] = (volumeByExercise[e.exercise] || 0) + (w * r);
          });
          const sorted = Object.entries(volumeByExercise).sort((a, b) => b[1] - a[1]).slice(0, 8);
          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          const labels = sorted.map(([n]) => (n.length > 18 ? n.substring(0, 18) + 'â€¦' : n));
          const values = sorted.map(([, v]) => Math.round(v));
          return new Chart(ctx, {
            type: 'bar',
            data: { labels, datasets: [{ label: 'Volume', data: values, backgroundColor: chartColors.grey, borderRadius: 4 }] },
            options: {
              indexAxis: 'y',
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { display: false } },
              scales: {
                x: { beginAtZero: true, grid: { color: chartColors.grid }, ticks: { color: chartColors.ticks, callback: (v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : v) }, title: { display: true, text: 'Volume', color: chartColors.ticks, font: { size: 8, weight: 600 } } },
                y: { grid: { display: false }, ticks: { color: chartColors.ticks } }
              }
            }
          });
        }
      },
      {
        name: 'Muscle Groups',
        render: async (body, { cardId }) => {
          const entries = await memoAsync(cardId, `entries:all`, async () => (data.entries || []).slice());
          const muscleGroups = {};
          entries.forEach(e => {
            if (!e.muscle_group) return;
            muscleGroups[e.muscle_group] = (muscleGroups[e.muscle_group] || 0) + 1;
          });
          const sorted = Object.entries(muscleGroups).sort((a, b) => b[1] - a[1]).slice(0, 8);
          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          const labels = sorted.map(([n]) => n);
          const values = sorted.map(([, v]) => v);
          return new Chart(ctx, {
            type: 'bar',
            data: { labels, datasets: [{ label: 'Sets', data: values, backgroundColor: chartColors.gold, borderRadius: 4 }] },
            options: {
              indexAxis: 'y',
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { display: false } },
              scales: {
                x: { beginAtZero: true, grid: { color: chartColors.grid }, ticks: { color: chartColors.ticks }, title: { display: true, text: 'Sets', color: chartColors.ticks, font: { size: 8, weight: 600 } } },
                y: { grid: { display: false }, ticks: { color: chartColors.ticks } }
              }
            }
          });
        }
      }
    ]
  });

  // Nutrition section
  const nutritionParent = document.getElementById('nutrition-swipes');
  nutritionParent.innerHTML = '';

  createSwipeCard({
    parent: nutritionParent,
    id: 'nutrition-card-1',
    title: 'Intake',
    views: [
      {
        name: 'Calories',
        render: async (body, { cardId }) => {
          const series = await memoAsync(cardId, `v2:calories:${days}`, () => fetchV2History('calories', days));
          const labels = series.map(p => p.date);
          const values = series.map(p => p.value ?? null);
          const avg = movingAverage(values, 7);
          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return makeLineChart(ctx, {
            labels,
            datasets: [
              { label: 'Calories', data: values, borderColor: chartColors.grey, backgroundColor: 'rgba(255,255,255,0.04)', tension: 0.25, pointRadius: 0, fill: true },
              { label: '7d Avg', data: avg, borderColor: chartColors.gold, tension: 0.25, pointRadius: 0, fill: false }
            ],
            yTitle: 'kcal'
          });
        }
      },
      {
        name: 'Macros (g)',
        render: async (body, { cardId }) => {
          const [p, c, f] = await Promise.all([
            memoAsync(cardId, `v2:protein:${days}`, () => fetchV2History('protein', days)),
            memoAsync(cardId, `v2:carbs:${days}`, () => fetchV2History('carbs', days)),
            memoAsync(cardId, `v2:fat:${days}`, () => fetchV2History('fat', days))
          ]);
          const { dates, values } = alignSeriesByDate([p, c, f]);
          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return makeLineChart(ctx, {
            labels: dates,
            datasets: [
              { label: 'Protein', data: values[0], borderColor: chartColors.gold, tension: 0.25, pointRadius: 0 },
              { label: 'Carbs', data: values[1], borderColor: chartColors.grey, borderDash: [6, 4], tension: 0.25, pointRadius: 0 },
              { label: 'Fat', data: values[2], borderColor: chartColors.grey, borderDash: [2, 4], tension: 0.25, pointRadius: 0 }
            ],
            yTitle: 'grams'
          });
        }
      },
      {
        name: 'Protein',
        render: async (body, { cardId }) => {
          const series = await memoAsync(cardId, `v2:protein:${days}`, () => fetchV2History('protein', days));
          const labels = series.map(p => p.date);
          const values = series.map(p => p.value ?? null);
          const avg = movingAverage(values, 7);
          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return makeLineChart(ctx, {
            labels,
            datasets: [
              { label: 'Protein', data: values, borderColor: chartColors.gold, backgroundColor: 'rgba(255,255,255,0.04)', tension: 0.25, pointRadius: 0, fill: true },
              { label: '7d Avg', data: avg, borderColor: chartColors.grey, tension: 0.25, pointRadius: 0, fill: false }
            ],
            yTitle: 'grams'
          });
        }
      }
    ]
  });

  // Health section
  const healthParent = document.getElementById('health-swipes');
  healthParent.innerHTML = '';

  createSwipeCard({
    parent: healthParent,
    id: 'health-card-1',
    title: 'Body Metrics',
    views: [
      {
        name: 'Weight',
        render: async (body, { cardId }) => {
          const w = await memoAsync(cardId, `v2:weight:${days}`, () => fetchV2History('weight', days));
          const labels = w.map(p => p.date);
          const values = w.map(p => p.value ?? null);
          const avg = movingAverage(values, 7);
          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return makeLineChart(ctx, {
            labels,
            datasets: [
              { label: 'Weight', data: values, borderColor: chartColors.grey, tension: 0.25, pointRadius: 0 },
              { label: '7d Avg', data: avg, borderColor: chartColors.gold, tension: 0.25, pointRadius: 0 }
            ],
            yTitle: 'kg'
          });
        }
      },
      {
        name: 'Body Fat %',
        render: async (body, { cardId }) => {
          const bf = await memoAsync(cardId, `v2:body_fat:${days}`, () => fetchV2History('body_fat', days));
          const labels = bf.map(p => p.date);
          const values = bf.map(p => p.value ?? null);
          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return makeLineChart(ctx, {
            labels,
            datasets: [
              { label: 'Body Fat %', data: values, borderColor: chartColors.gold, tension: 0.25, pointRadius: 0 }
            ],
            yTitle: '%'
          });
        }
      }
    ]
  });

  createSwipeCard({
    parent: healthParent,
    id: 'health-card-2',
    title: 'Recovery & Vitals',
    views: [
      {
        name: 'Sleep',
        render: async (body, { cardId }) => {
          const series = await memoAsync(cardId, `sleep:${days}`, async () => {
            const res = await apiFetch(`/api/sleep/history?days=${days}`);
            const json = await res.json();
            return Array.isArray(json.data) ? json.data : [];
          });
          const labels = series.map(p => p.date);
          const dur = series.map(p => p.duration ?? null);
          const score = series.map(p => p.score ?? null);
          const avg = movingAverage(dur, 7);
          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return new Chart(ctx, {
            type: 'line',
            data: {
              labels,
              datasets: [
                { label: 'Duration (h)', data: dur, borderColor: chartColors.grey, tension: 0.25, pointRadius: 0, yAxisID: 'y' },
                { label: '7d Avg (h)', data: avg, borderColor: chartColors.gold, tension: 0.25, pointRadius: 0, yAxisID: 'y', borderDash: [6, 4] },
                { label: 'Score', data: score, borderColor: chartColors.gold, tension: 0.25, pointRadius: 0, yAxisID: 'y2' }
              ]
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              interaction: { mode: 'index', intersect: false },
              plugins: { legend: { display: true, position: 'bottom', labels: { color: chartColors.ticks, boxWidth: 10, boxHeight: 10 } } },
              scales: {
                x: { grid: { color: chartColors.grid }, ticks: { color: chartColors.ticks, maxTicksLimit: 8 } },
                y: { grid: { color: chartColors.grid }, ticks: { color: chartColors.ticks }, title: { display: true, text: 'hours', color: chartColors.ticks, font: { size: 8, weight: 600 } } },
                y2: { position: 'right', min: 0, max: 100, grid: { display: false }, ticks: { color: chartColors.ticks }, title: { display: true, text: 'score', color: chartColors.ticks, font: { size: 8, weight: 600 } } }
              }
            }
          });
        }
      },
      {
        name: 'Resting HR',
        render: async (body, { cardId }) => {
          const hr = await memoAsync(cardId, `v2:heart_rate:${days}`, () => fetchV2History('heart_rate', days));
          const labels = hr.map(p => p.date);
          const values = hr.map(p => p.value ?? null);
          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return makeLineChart(ctx, {
            labels,
            datasets: [
              { label: 'HR', data: values, borderColor: chartColors.gold, tension: 0.25, pointRadius: 0 }
            ],
            yTitle: 'bpm'
          });
        }
      },
      {
        name: 'Blood Pressure',
        render: async (body, { cardId }) => {
          const [sys, dia] = await Promise.all([
            memoAsync(cardId, `v2:bp_systolic:${days}`, () => fetchV2History('bp_systolic', days)),
            memoAsync(cardId, `v2:bp_diastolic:${days}`, () => fetchV2History('bp_diastolic', days))
          ]);
          const { dates, values } = alignSeriesByDate([sys, dia]);
          body.innerHTML = `<div class="chart-container"><canvas></canvas></div>`;
          const ctx = body.querySelector('canvas').getContext('2d');
          return makeLineChart(ctx, {
            labels: dates,
            datasets: [
              { label: 'Systolic', data: values[0], borderColor: chartColors.gold, tension: 0.25, pointRadius: 0 },
              { label: 'Diastolic', data: values[1], borderColor: chartColors.grey, tension: 0.25, pointRadius: 0 }
            ],
            yTitle: 'mmHg'
          });
        }
      }
    ]
  });
}

async function loadNewCharts() {
  try {
    // Load Strength Gains calculation first (most prominent)
    const gainsRes = await apiFetch('/api/strength-gains');
    const gainsData = await gainsRes.json();
    renderStrengthGains(gainsData);
    
    // Load PR data
    const prRes = await apiFetch('/api/personal-records');
    const prData = await prRes.json();
    if (prData.prs && prData.prs.length > 0) {
      renderPRTimeline(prData.prs);
    }
    
    // Load heatmap data
    const heatmapRes = await apiFetch('/api/muscle-heatmap?weeks=8');
    const heatmapData = await heatmapRes.json();
    if (heatmapData.muscleGroups && heatmapData.muscleGroups.length > 0) {
      renderMuscleHeatmap(heatmapData);
    }
    
    // Load nutrition breakdown for pie chart
    const nutritionRes = await apiFetch('/api/nutrition-breakdown?days=7');
    const nutritionData = await nutritionRes.json();
    if (nutritionData.breakdown) {
      renderNutritionPie(nutritionData.breakdown);
    }
    
    // Load blood work trends
    const bloodworkRes = await apiFetch('/api/bloodwork/trends');
    const bloodworkData = await bloodworkRes.json();
    if (bloodworkData.testCount > 0) {
      renderBloodworkTrends(bloodworkData);
    }
    
    // Load data health status
    const healthRes = await apiFetch('/api/data-health');
    const healthData = await healthRes.json();
    renderDataHealth(healthData);
    
  } catch (err) {
    console.error('Failed to load new charts:', err);
  }
}

function renderBloodworkTrends(data) {
  const container = document.getElementById('progress-container');
  
  // Group tests by category
  const categories = {};
  Object.entries(data.tests).forEach(([code, test]) => {
    if (!categories[test.category]) categories[test.category] = [];
    categories[test.category].push({ code, ...test });
  });
  
  const bloodworkCard = document.createElement('div');
  bloodworkCard.className = 'chart-card';
  bloodworkCard.innerHTML = `
    <div class="chart-title">Blood Work Trends</div>
    <div style="margin-bottom: 12px;">
      <select id="bloodwork-category-select" onchange="renderBloodworkChart()" style="width: 100%; padding: 10px 12px; border: 1px solid #ddd; border-radius: 8px; font-size: 13px; background: #f5f5f5;">
        ${Object.keys(categories).map((cat, i) => `<option value="${cat}" ${i === 0 ? 'selected' : ''}>${cat}</option>`).join('')}
      </select>
    </div>
    <div class="chart-container" style="height: 200px;">
      <canvas id="bloodwork-chart"></canvas>
    </div>
    <div id="bloodwork-tests-grid" style="margin-top: 12px; display: grid; grid-template-columns: 1fr 1fr; gap: 8px;"></div>
  `;
  
  // Store data globally for chart rendering
  window.bloodworkData = data;
  window.bloodworkCategories = categories;
  
  container.appendChild(bloodworkCard);
  
  // Initial render
  setTimeout(() => renderBloodworkChart(), 100);
}

let bloodworkChartInstance = null;

function renderBloodworkChart() {
  const category = document.getElementById('bloodwork-category-select')?.value;
  if (!category || !window.bloodworkCategories) return;
  
  const tests = window.bloodworkCategories[category] || [];
  const ctx = document.getElementById('bloodwork-chart')?.getContext('2d');
  if (!ctx) return;
  
  // Destroy previous chart
  if (bloodworkChartInstance) {
    bloodworkChartInstance.destroy();
  }
  
  // Get all unique dates across tests
  const allDates = new Set();
  tests.forEach(test => {
    test.history.forEach(h => allDates.add(h.date));
  });
  const dates = Array.from(allDates).sort();
  
  // Create datasets
  const colors = ['#c9a227', '#3b82f6', '#22c55e', '#ef4444', '#8b5cf6', '#f59e0b', '#ec4899'];
  const datasets = tests.slice(0, 5).map((test, i) => {
    const dataMap = {};
    test.history.forEach(h => dataMap[h.date] = h.value);
    
    return {
      label: test.name,
      data: dates.map(d => dataMap[d] || null),
      borderColor: colors[i % colors.length],
      backgroundColor: colors[i % colors.length] + '20',
      tension: 0.3,
      spanGaps: true,
      pointRadius: 4
    };
  });
  
  bloodworkChartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels: dates.map(d => new Date(d).toLocaleDateString('en-US', { month: 'short', year: '2-digit' })),
      datasets
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { intersect: false, mode: 'index' },
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 8, font: { size: 10 } } }
      },
      scales: {
        x: { grid: { display: false } },
        y: { grid: { color: '#f0f0f0' } }
      }
    }
  });
  
  // Update tests grid
  const grid = document.getElementById('bloodwork-tests-grid');
  if (grid) {
    grid.innerHTML = tests.map(test => {
      const latest = test.history[test.history.length - 1];
      const isInRange = (!test.refLow || latest?.value >= test.refLow) && (!test.refHigh || latest?.value <= test.refHigh);
      return `
        <div style="background: #f5f5f5; border-radius: 8px; padding: 10px 12px; ${!isInRange ? 'border-left: 3px solid #ef4444;' : ''}">
          <div style="font-size: 10px; color: #888; text-transform: uppercase;">${test.name}</div>
          <div style="font-size: 16px; font-weight: 700; color: ${isInRange ? '#333' : '#ef4444'};">${latest?.value || '-'} <span style="font-size: 10px; font-weight: 400; color: #888;">${test.unit}</span></div>
          ${test.refLow || test.refHigh ? `<div style="font-size: 9px; color: #aaa;">Ref: ${test.refLow || ''}-${test.refHigh || ''}</div>` : ''}
        </div>
      `;
    }).join('');
  }
}

function renderStrengthGains(data) {
  const container = document.getElementById('progress-container');

  // Replace existing card if present
  const existing = container.querySelector('#strength-gains-card');
  if (existing) existing.remove();
  
  // Create the strength gains card - insert at the top
  const gainsCard = document.createElement('div');
  gainsCard.id = 'strength-gains-card';
  gainsCard.className = 'chart-card strength-gains-card';
  gainsCard.style.background = 'linear-gradient(135deg, #1a1a1a 0%, #2d2d2d 100%)';
  gainsCard.style.border = 'none';
  gainsCard.style.marginBottom = '16px';
  
  if (data.overallGainPerWeek > 0) {
    const daysText = data.daysToDouble ? `At this rate, you'll double your strength in ~${data.daysToDouble} days` : '';
    gainsCard.innerHTML = `
      <div style="text-align: center; padding: 8px 0;">
        <div style="font-size: 11px; color: #888; text-transform: uppercase; letter-spacing: 0.1em; margin-bottom: 8px;">Strength Progress</div>
        <div style="font-size: 42px; font-weight: 700; color: #c9a227; letter-spacing: -2px; text-shadow: 0 2px 12px rgba(201,162,39,0.4);">
          +${data.overallGainPerWeek}%
        </div>
        <div style="font-size: 14px; color: #fff; font-weight: 600; margin-top: 4px;">per week</div>
        ${daysText ? `<div style="font-size: 11px; color: #666; margin-top: 12px; font-style: italic;">${daysText}</div>` : ''}
      </div>
      ${data.exercises && data.exercises.length > 0 ? `
        <div style="margin-top: 16px; padding-top: 16px; border-top: 1px solid #333;">
          <div style="font-size: 10px; color: #666; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 10px;">Top Gainers</div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
            ${data.exercises.slice(0, 4).map(e => `
              <div style="background: #333; border-radius: 8px; padding: 10px 12px;">
                <div style="font-size: 10px; color: #888; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${e.exercise}</div>
                <div style="font-size: 16px; font-weight: 700; color: #22c55e;">+${e.totalGain}%</div>
                <div style="font-size: 9px; color: #555;">${e.firstPR}â†’${e.lastPR}${e.unit ? ` ${e.unit}` : ''}</div>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
      <div style="text-align: center; margin-top: 14px;">
        <div style="font-size: 10px; color: #555;">Based on ${data.totalExercisesTracked || 0} exercises tracked</div>
      </div>
    `;
  } else {
    gainsCard.innerHTML = `
      <div style="text-align: center; padding: 20px 0;">
        <div style="font-size: 11px; color: #888; text-transform: uppercase; letter-spacing: 0.1em; margin-bottom: 8px;">Strength Progress</div>
        <div style="font-size: 14px; color: #666; margin-top: 8px;">${data.message || 'Keep training to see your progress!'}</div>
      </div>
    `;
  }
  
  // Insert at the very top of the container
  container.insertBefore(gainsCard, container.firstChild);
}

function renderPRTimeline(prs) {
  const container = document.getElementById('progress-container');

  // Replace existing card if present
  const existing = container.querySelector('#pr-timeline-card');
  if (existing) existing.remove();
  
  // Insert PR timeline card after existing charts
  const prCard = document.createElement('div');
  prCard.id = 'pr-timeline-card';
  prCard.className = 'chart-card';
  prCard.innerHTML = `
    <div class="chart-title">Personal Records</div>
    <div class="pr-timeline">
      ${prs.slice(0, 10).map((pr, i) => `
        <div class="pr-item ${i < 2 ? 'current' : ''}" data-exercise="${pr.exercise}" onclick="showPRDetail('${pr.exercise.replace(/'/g, "\\'")}')">
          <div class="pr-exercise">${pr.exercise}</div>
          <div class="pr-value">${pr.unit ? `${pr.weight} ${pr.unit}` : pr.weight} × ${pr.reps}</div>
          <div class="pr-date">${pr.dateFormatted}</div>
        </div>
      `).join('')}
    </div>
  `;
  
  // Insert after the exercises chart
  const exercisesChart = container.querySelector('.chart-card:nth-child(4)');
  if (exercisesChart) {
    exercisesChart.after(prCard);
  } else {
    container.appendChild(prCard);
  }
}

function renderMuscleHeatmap(data) {
  const container = document.getElementById('progress-container');

  // Replace existing card if present
  const existing = container.querySelector('#muscle-heatmap-card');
  if (existing) existing.remove();
  
  // Find max volume for scaling
  let maxVol = 0;
  Object.values(data.heatmap).forEach(week => {
    Object.values(week).forEach(vol => {
      if (vol > maxVol) maxVol = vol;
    });
  });
  
  const getLevel = (vol) => {
    if (!vol || vol === 0) return 0;
    const ratio = vol / maxVol;
    if (ratio < 0.2) return 1;
    if (ratio < 0.4) return 2;
    if (ratio < 0.6) return 3;
    if (ratio < 0.8) return 4;
    return 5;
  };
  
  const heatmapCard = document.createElement('div');
  heatmapCard.id = 'muscle-heatmap-card';
  heatmapCard.className = 'chart-card';

  heatmapCard.style.setProperty('--heatmap-cols', String((data.weeks || []).length || 0));

  const formatISODateLabel = (isoDate) => {
    const parts = String(isoDate || '').split('-').map(n => parseInt(n, 10));
    if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return String(isoDate || '');
    const [y, m, d] = parts;
    const dt = new Date(y, (m - 1), d);
    const mon = dt.toLocaleString('en-US', { month: 'short' });
    return `${mon}<br>${d}`;
  };

  heatmapCard.innerHTML = `
    <div class="chart-title">Muscle Volume Heatmap (${data.weeks.length} Weeks)</div>
    <div class="heatmap-container">
      <div class="heatmap-grid">
        <div class="heatmap-header">
          <div class="heatmap-row-label"></div>
          ${data.weeks.map(w => `<div class="heatmap-label">${formatISODateLabel(w)}</div>`).join('')}
        </div>
        ${data.muscleGroups.map(muscle => `
          <div class="heatmap-row">
            <div class="heatmap-row-label">${muscle}</div>
            ${data.weeks.map(week => {
              const vol = data.heatmap[week]?.[muscle] || 0;
              const level = getLevel(vol);
              return `<div class="heatmap-cell level-${level}" title="${muscle}: ${Math.round(vol)} volume">${level > 0 ? Math.round(vol/1000) + 'k' : ''}</div>`;
            }).join('')}
          </div>
        `).join('')}
      </div>
      <div class="heatmap-legend">
        Less
        <div class="heatmap-legend-cell level-0"></div>
        <div class="heatmap-legend-cell level-1"></div>
        <div class="heatmap-legend-cell level-2"></div>
        <div class="heatmap-legend-cell level-3"></div>
        <div class="heatmap-legend-cell level-4"></div>
        <div class="heatmap-legend-cell level-5"></div>
        More
      </div>
    </div>
  `;
  
  // Insert after muscle breakdown
  const muscleBreakdown = container.querySelector('.chart-card:nth-child(3)');
  if (muscleBreakdown) {
    muscleBreakdown.after(heatmapCard);
  }
}

function renderNutritionPie(breakdown) {
  const container = document.getElementById('progress-container');
  
  // Find the nutrition section and add pie chart
  const nutritionSection = container.querySelector('.section-divider');
  if (!nutritionSection || !nutritionSection.textContent.includes('Nutrition')) return;
  
  const pieCard = document.createElement('div');
  pieCard.className = 'chart-card';
  pieCard.innerHTML = `
    <div class="chart-title">Macro Distribution</div>
    <div class="pie-chart-container">
      <canvas id="nutrition-pie" class="pie-chart-canvas"></canvas>
      <div class="pie-legend">
        <div class="pie-legend-item">
          <div class="pie-legend-color" style="background: var(--grey-700)"></div>
          <div class="pie-legend-label">Protein</div>
          <div class="pie-legend-value">${breakdown.protein}g (${breakdown.proteinCals} cal)</div>
        </div>
        <div class="pie-legend-item">
          <div class="pie-legend-color" style="background: var(--green)"></div>
          <div class="pie-legend-label">Carbs</div>
          <div class="pie-legend-value">${breakdown.carbs}g (${breakdown.carbsCals} cal)</div>
        </div>
        <div class="pie-legend-item">
          <div class="pie-legend-color" style="background: #f59e0b"></div>
          <div class="pie-legend-label">Fat</div>
          <div class="pie-legend-value">${breakdown.fat}g (${breakdown.fatCals} cal)</div>
        </div>
      </div>
    </div>
  `;
  
  // Insert after macro grid
  const macroGrid = nutritionSection.nextElementSibling;
  if (macroGrid) {
    macroGrid.after(pieCard);
    
    // Render the pie chart
    setTimeout(() => {
      const ctx = document.getElementById('nutrition-pie')?.getContext('2d');
      if (ctx) {
        new Chart(ctx, {
          type: 'doughnut',
          data: {
            labels: ['Protein', 'Carbs', 'Fat'],
            datasets: [{
              data: [breakdown.proteinCals, breakdown.carbsCals, breakdown.fatCals],
              backgroundColor: ['#404040', '#22c55e', '#f59e0b'],
              borderWidth: 0
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: true,
            cutout: '60%',
            plugins: {
              legend: { display: false }
            }
          }
        });
      }
    }, 100);
  }
}

function renderDataHealth(health) {
  const container = document.getElementById('progress-container');
  
  const healthDiv = document.createElement('div');
  healthDiv.className = 'data-health';
  healthDiv.innerHTML = `
    <div class="data-health-dot ${health.status}"></div>
    <div class="data-health-text">
      Data: ${health.status === 'healthy' ? 'All systems go' : health.issues[0] || 'Issues detected'} 
      Â· ${health.stats?.workoutEntries || 0} workout entries 
      Â· ${health.stats?.totalSizeKB || 0}KB
    </div>
    <button class="backup-btn" onclick="downloadBackup()">Backup</button>
  `;
  
  container.insertBefore(healthDiv, container.firstChild);
}

async function downloadBackup() {
  haptic('light');
  try {
    const response = await fetch('/api/backup');
    const serverBackup = await response.json();

    const localDump = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      localDump[key] = localStorage.getItem(key);
    }

    const combined = {
      ...serverBackup,
      themePreference: getThemePreference(),
      localStorage: localDump
    };

    const blob = new Blob([JSON.stringify(combined, null, 2)], { type: 'application/json' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gym-backup-${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    window.URL.revokeObjectURL(url);
    haptic('success');
  } catch (err) {
    haptic('error');
    alert('Backup failed');
  }
}

async function restoreBackupFromFile() {
  const input = document.getElementById('restore-backup-file');
  const file = input?.files?.[0];
  if (!file) {
    alert('Select a backup JSON file first');
    return;
  }

  let backup;
  try {
    backup = JSON.parse(await file.text());
  } catch (e) {
    alert('Invalid backup file');
    return;
  }

  const ok = confirm('Restore this backup? This will overwrite your current server data and app storage.');
  if (!ok) return;

  try {
    if (backup.data && typeof backup.data === 'object') {
      const resp = await fetch('/api/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: backup.data })
      });
      if (!resp.ok) throw new Error('Server restore failed');
    }

    if (backup.localStorage && typeof backup.localStorage === 'object') {
      Object.entries(backup.localStorage).forEach(([k, v]) => {
        try {
          if (typeof v === 'string') localStorage.setItem(k, v);
        } catch (e) {}
      });
    }

    if (backup.themePreference) {
      setThemePreference(backup.themePreference);
    }

    alert('Restore complete. Reloadingâ€¦');
    window.location.reload();
  } catch (err) {
    alert('Restore failed');
  }
}

function renderVolumeChart(entries) {
  const ctx = document.getElementById('volume-chart').getContext('2d');

  // Destroy old chart instance if any to avoid Chart.js canvas reuse issues
  if (progressCharts.volume) {
    try { progressCharts.volume.destroy(); } catch (e) {}
    progressCharts.volume = null;
  }
  
  // Group by date
  const dateVolume = {};
  entries.forEach(e => {
    const weight = Number.isFinite(e?.actual_load_value)
      ? e.actual_load_value
      : (parseFloat(e.actual_weight) || 0);
    const reps = parseFloat(e.actual_reps) || 0;
    dateVolume[e.date] = (dateVolume[e.date] || 0) + (weight * reps);
  });
  
  const labels = Object.keys(dateVolume).sort();
  const volumes = labels.map(d => Math.round(dateVolume[d]));
  
  const chart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: labels.map(d => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })),
      datasets: [{
        label: 'Volume',
        data: volumes,
        backgroundColor: '#9e9e9e',
        borderRadius: 4
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { 
        legend: { display: false },
        zoom: {
          pan: { enabled: true, mode: 'x' },
          zoom: {
            wheel: { enabled: true },
            pinch: { enabled: true },
            mode: 'x',
            onZoomComplete: ({chart}) => {
              chart.canvas.parentElement.classList.add('zoomed');
            }
          }
        },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              haptic('light');
              return `${ctx.formattedValue} total volume`;
            }
          }
        }
      },
      scales: {
        y: { 
          beginAtZero: true, 
          grid: { color: chartColors.grid }, 
          ticks: { color: chartColors.ticks },
          title: {
            display: true,
            text: 'Volume',
            color: chartColors.ticks,
            font: { size: 8, weight: 600 }
          }
        },
        x: { 
          grid: { display: false }, 
          ticks: { color: chartColors.ticks },
          title: {
            display: true,
            text: 'Date',
            color: chartColors.ticks,
            font: { size: 8, weight: 600 }
          }
        }
      },
      onClick: (e, elements) => {
        if (elements.length > 0) {
          const index = elements[0].index;
          const date = labels[index];
          const volume = volumes[index];
          haptic('medium');
          // Could show a detail modal here
          console.log(`Date: ${date}, Volume: ${volume}`);
        }
      }
    }
  });
  
  // Store chart for reset
  progressCharts.volume = chart;
}

function renderExercisesChart(entries) {
  const ctx = document.getElementById('exercises-chart').getContext('2d');

  // Destroy old chart instance if any to avoid Chart.js canvas reuse issues
  if (progressCharts.exercises) {
    try { progressCharts.exercises.destroy(); } catch (e) {}
    progressCharts.exercises = null;
  }
  
  // Sum volume by exercise
  const exerciseVolume = {};
  entries.forEach(e => {
    const weight = Number.isFinite(e?.actual_load_value)
      ? e.actual_load_value
      : (parseFloat(e.actual_weight) || 0);
    const reps = parseFloat(e.actual_reps) || 0;
    exerciseVolume[e.exercise] = (exerciseVolume[e.exercise] || 0) + (weight * reps);
  });
  
  const sorted = Object.entries(exerciseVolume).sort((a, b) => b[1] - a[1]).slice(0, 8);
  
  const chart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: sorted.map(([name]) => name.length > 15 ? name.substring(0, 15) + '...' : name),
      datasets: [{
        label: 'Volume',
        data: sorted.map(([, vol]) => Math.round(vol)),
        backgroundColor: chartColors.grey,
        borderRadius: 4
      }]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { 
          beginAtZero: true, 
          grid: { color: chartColors.grid }, 
          ticks: { color: chartColors.ticks },
          title: {
            display: true,
            text: 'Total Volume',
            color: chartColors.ticks,
            font: { size: 8, weight: 600 }
          }
        },
        y: { 
          grid: { display: false }, 
          ticks: { color: chartColors.ticks }
        }
      }
    }
  });

  progressCharts.exercises = chart;
}

// Progress date change handlers
document.getElementById('progress-start').addEventListener('change', () => {
  document.getElementById('all-time-btn').classList.remove('active');
  loadProgressData();
});
document.getElementById('progress-end').addEventListener('change', () => {
  document.getElementById('all-time-btn').classList.remove('active');
  loadProgressData();
});

// Set date range to all time (from start of data)
function setAllTimeRange() {
  document.getElementById('progress-start').value = '2020-01-01';
  document.getElementById('progress-end').value = getAppISODate(new Date());
  document.getElementById('all-time-btn').classList.add('active');
  loadProgressData();
}

// Default Progress range: last 8 weeks
(function initDefaultProgressRange() {
  const endEl = document.getElementById('progress-end');
  const startEl = document.getElementById('progress-start');
  if (!endEl || !startEl) return;
  if (!endEl.value) endEl.value = getAppISODate(new Date());
  if (!startEl.value) startEl.value = getISODateNDaysAgo(56);
})();

// ========== FOCUS TAB ==========

// Timer state
let timerRunning = false;
let timerInterval = null;
let timerSeconds = 0;
let timerStartTime = null;
let selectedFocusRating = 0;

// Timer controls
document.getElementById('timer-start').addEventListener('click', function() {
  if (!timerRunning) {
    startTimer();
  } else {
    stopTimer();
  }
});

document.getElementById('timer-reset').addEventListener('click', resetTimer);

// Focus rating buttons
document.querySelectorAll('#focus-rating .rating-btn').forEach(btn => {
  btn.addEventListener('click', function() {
    document.querySelectorAll('#focus-rating .rating-btn').forEach(b => b.classList.remove('selected'));
    this.classList.add('selected');
    selectedFocusRating = parseInt(this.dataset.rating);
  });
});

function startTimer() {
  const project = document.getElementById('timer-project').value.trim();
  if (!project) {
    document.getElementById('timer-project').style.borderColor = 'var(--red)';
    setTimeout(() => {
      document.getElementById('timer-project').style.borderColor = 'var(--grey-200)';
    }, 2000);
    return;
  }
  
  timerRunning = true;
  timerStartTime = new Date();
  document.getElementById('timer-start').textContent = 'Stop';
  document.getElementById('timer-start').classList.remove('start');
  document.getElementById('timer-start').classList.add('stop');
  document.getElementById('timer-display').classList.add('running');
  document.getElementById('timer-project').disabled = true;
  document.getElementById('focus-rating').style.display = 'none';
  
  timerInterval = setInterval(() => {
    timerSeconds++;
    updateTimerDisplay();
  }, 1000);
}

function stopTimer() {
  timerRunning = false;
  clearInterval(timerInterval);
  document.getElementById('timer-start').textContent = 'Save Session';
  document.getElementById('timer-start').classList.remove('stop');
  document.getElementById('timer-start').classList.add('start');
  document.getElementById('timer-display').classList.remove('running');
  document.getElementById('timer-reset').style.display = 'inline-block';
  document.getElementById('focus-rating').style.display = 'flex';
  
  // Change the start button to save
  document.getElementById('timer-start').onclick = saveSession;
}

function resetTimer() {
  timerSeconds = 0;
  timerStartTime = null;
  selectedFocusRating = 0;
  updateTimerDisplay();
  document.getElementById('timer-project').disabled = false;
  document.getElementById('timer-project').value = '';
  document.getElementById('timer-start').textContent = 'Start';
  document.getElementById('timer-start').onclick = function() {
    if (!timerRunning) startTimer();
    else stopTimer();
  };
  document.getElementById('timer-reset').style.display = 'none';
  document.getElementById('focus-rating').style.display = 'none';
  document.querySelectorAll('#focus-rating .rating-btn').forEach(b => b.classList.remove('selected'));
}

function updateTimerDisplay() {
  const hours = Math.floor(timerSeconds / 3600);
  const minutes = Math.floor((timerSeconds % 3600) / 60);
  const secs = timerSeconds % 60;
  document.getElementById('timer-display').textContent = 
    `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

async function saveSession() {
  const project = document.getElementById('timer-project').value.trim();
  const duration = Math.round(timerSeconds / 60);
  const endTime = new Date();
  
  if (duration < 1) {
    alert('Session too short to log');
    resetTimer();
    return;
  }
  
  const sessionData = {
    date: getAppISODate(timerStartTime),
    start_time: timerStartTime.toTimeString().slice(0, 5),
    end_time: endTime.toTimeString().slice(0, 5),
    duration: duration,
    project: project,
    focus_rating: selectedFocusRating || 3,
    notes: ''
  };
  
  try {
    const response = await fetch('/api/deep-work', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sessionData)
    });
    
    if (response.ok) {
      resetTimer();
      loadFocusData();
    }
  } catch (err) {
    console.error('Failed to save session:', err);
  }
}

async function logElevate() {
  const category = document.getElementById('elevate-category').value;
  const score = document.getElementById('elevate-score').value;
  const duration = document.getElementById('elevate-duration').value;
  const notes = document.getElementById('elevate-notes').value;
  
  if (!category || !score) {
    alert('Please select category and enter score');
    return;
  }
  
  try {
    await fetch('/api/brain-training', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: getAppISODate(new Date()),
        platform: 'Elevate',
        category,
        score,
        rating: 0,
        duration: duration || 0,
        notes
      })
    });
    
    document.getElementById('elevate-category').value = '';
    document.getElementById('elevate-score').value = '';
    document.getElementById('elevate-duration').value = '';
    document.getElementById('elevate-notes').value = '';
    loadFocusData();
  } catch (err) {
    console.error('Failed to log Elevate:', err);
  }
}

async function loadFocusData() {
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  
  try {
    const response = await fetch(`/api/focus-progress?start=${getAppISODate(thirtyDaysAgo)}`);
    const data = await response.json();
    
    renderFocusStats(data);
    renderSessionList(data.deepWork || []);
  } catch (err) {
    console.error('Failed to load focus data:', err);
  }
  
  // Load Sleep data
  loadSleepData();

  // Load Daily Summary (default to today local)
  dailySummaryDate = getAppISODate(new Date());
  loadDailySummary(dailySummaryDate);
}

function fmtHoursMinutes(totalMinutes) {
  const mins = Math.round(Number(totalMinutes) || 0);
  if (mins <= 0) return '0m';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h <= 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function fmtHoursFromMinutes(totalMinutes) {
  const mins = Number(totalMinutes) || 0;
  if (!Number.isFinite(mins) || mins <= 0) return '0h';
  const hours = mins / 60;
  const rounded = Math.round(hours * 10) / 10;
  return Number.isFinite(rounded) ? (String(rounded).endsWith('.0') ? `${Math.round(rounded)}h` : `${rounded}h`) : '0h';
}

let dailySummaryDate = getAppISODate(new Date());

function dailySummaryShift(deltaDays) {
  dailySummaryDate = shiftISODate(dailySummaryDate, deltaDays);
  loadDailySummary(dailySummaryDate);
}

function initDailySummarySwipe() {
  const el = document.getElementById('daily-summary');
  if (!el || el.dataset.swipeInit === '1') return;
  el.dataset.swipeInit = '1';

  let startX = 0;
  let startY = 0;
  let active = false;

  el.addEventListener('touchstart', (e) => {
    const t = e.touches && e.touches[0];
    if (!t) return;
    startX = t.clientX;
    startY = t.clientY;
    active = true;
  }, { passive: true });

  el.addEventListener('touchend', (e) => {
    if (!active) return;
    active = false;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - startX;
    const dy = t.clientY - startY;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    // Swipe left = newer day (forward), swipe right = older day (backward)
    if (dx < 0) dailySummaryShift(1);
    else dailySummaryShift(-1);
  }, { passive: true });
}

async function loadDailySummary(dateStr = dailySummaryDate) {
  const el = document.getElementById('daily-summary');
  if (!el) return;

  initDailySummarySwipe();

  const todayStr = getAppISODate(new Date());
  const effectiveDate = String(dateStr || '').trim() || todayStr;
  dailySummaryDate = effectiveDate;
  const tz = APP_TIME_ZONE;
  const canGoForward = effectiveDate < todayStr;
  try {
    const res = await fetch(`/api/daily-summary?date=${encodeURIComponent(effectiveDate)}&tz=${encodeURIComponent(tz)}`);
    const data = await res.json();

    const sleep = data.sleep;
    const focus = data.focus || { minutes: 0, projects: [] };
    const gym = data.gym || { didGym: false, sets: 0, exercises: 0 };
    const nutrition = data.nutrition || { logged: false, calories: 0, protein: 0, carbs: 0, fat: 0 };
    const github = data.github || { enabled: false };
    const workoutSummaries = Array.isArray(data.workoutSummaries) ? data.workoutSummaries : [];

    const sleepLine = sleep
      ? `${sleep.duration}h â€¢ ${sleep.score} pts (${sleep.bedtime} â†’ ${sleep.wake_time})`
      : 'No sleep logged';

    const gymLine = gym.didGym
      ? `Yes â€¢ ${gym.sets} sets â€¢ ${gym.exercises} exercises`
      : 'No workout logged';

    const nutritionLine = nutrition.logged
      ? `${nutrition.calories} kcal â€¢ P ${nutrition.protein}g â€¢ C ${nutrition.carbs}g â€¢ F ${nutrition.fat}g`
      : 'No nutrition logged';

    const githubLine = github.enabled
      ? (github.error ? `Error: ${github.error}` : `${(github.commits?.total ?? 0)} commits â€¢ ${(github.actions?.total ?? 0)} actions`)
      : 'Not connected';

    const topProjects = (focus.projects || []).slice(0, 3)
      .map(p => `${p.project} (${fmtHoursFromMinutes(p.minutes)})`)
      .join(' Â· ');

    el.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:10px;">
        <div style="display:flex; align-items:center; gap:10px;">
          <button type="button" class="swipe-nav-btn" onclick="dailySummaryShift(-1)" aria-label="Previous day">â€¹</button>
          <div style="font-weight:800; color: var(--grey-900);">${data.date || effectiveDate}</div>
          <button type="button" class="swipe-nav-btn" onclick="dailySummaryShift(1)" ${canGoForward ? '' : 'disabled'} aria-label="Next day">â€º</button>
        </div>
        <div style="font-size:11px; color: var(--grey-600);">Daily rollup</div>
      </div>

      <div style="display:grid; gap:10px;">
        <div style="padding:12px; background: var(--grey-100); border-radius: 10px;">
          <div style="font-size:10px; color: var(--grey-700); text-transform: uppercase; letter-spacing: 0.06em; margin-bottom:4px;">Sleep</div>
          <div style="font-size:13px; color: var(--grey-900); font-weight:700;">${sleepLine}</div>
        </div>

        <div style="padding:12px; background: var(--grey-100); border-radius: 10px;">
          <div style="font-size:10px; color: var(--grey-700); text-transform: uppercase; letter-spacing: 0.06em; margin-bottom:4px;">Focus</div>
          <div style="font-size:13px; color: var(--grey-900); font-weight:700;">${fmtHoursFromMinutes(focus.minutes)} today</div>
          ${topProjects ? `<div style="font-size:11px; color: var(--grey-600); margin-top:4px;">${topProjects}</div>` : ''}
        </div>

        <div style="padding:12px; background: var(--grey-100); border-radius: 10px;">
          <div style="font-size:10px; color: var(--grey-700); text-transform: uppercase; letter-spacing: 0.06em; margin-bottom:4px;">Gym</div>
          <div style="font-size:13px; color: var(--grey-900); font-weight:700;">${gymLine}</div>
          ${workoutSummaries.length ? `<div style="font-size:11px; color: var(--grey-600); margin-top:4px;">${workoutSummaries.map(s => (s.day ? s.day + ': ' : '') + (s.notes || '').trim()).filter(Boolean).slice(0,2).join(' Â· ')}</div>` : ''}
        </div>

        <div style="padding:12px; background: var(--grey-100); border-radius: 10px;">
          <div style="font-size:10px; color: var(--grey-700); text-transform: uppercase; letter-spacing: 0.06em; margin-bottom:4px;">Nutrition</div>
          <div style="font-size:13px; color: var(--grey-900); font-weight:700;">${nutritionLine}</div>
        </div>

        <div style="padding:12px; background: var(--grey-100); border-radius: 10px;">
          <div style="font-size:10px; color: var(--grey-700); text-transform: uppercase; letter-spacing: 0.06em; margin-bottom:4px;">GitHub</div>
          <div style="font-size:13px; color: var(--grey-900); font-weight:700;">${githubLine}</div>
        </div>
      </div>
    `;
  } catch (err) {
    el.innerHTML = '<div class="loading">Failed to load summary</div>';
    console.error('Failed to load daily summary:', err);
  }
}

// ==================== SLEEP TRACKING ====================

async function loadSleepData() {
  try {
    const response = await fetch('/api/sleep?days=30');
    const data = await response.json();
    
    document.getElementById('sleep-avg-duration').textContent = data.averages.duration ? `${data.averages.duration}h` : '-';
    document.getElementById('sleep-avg-score').textContent = data.averages.score || '-';
    document.getElementById('sleep-streak').textContent = data.streak || '0';
    document.getElementById('sleep-recommended').textContent = data.recommendedHours ? `${data.recommendedHours}h` : '-';
    
    // Render recent history
    const historyEl = document.getElementById('sleep-history');
    if (data.entries && data.entries.length > 0) {
      historyEl.innerHTML = `
        <div style="font-size: 10px; color: var(--grey-800); text-transform: uppercase; margin-bottom: 8px;">Recent Sleep</div>
        ${data.entries.slice(0, 7).map(e => `
          <div class="sleep-history-item" data-date="${e.date}" style="display: flex; align-items: center; padding: 10px 12px; background: var(--grey-100); border-radius: 8px; margin-bottom: 6px; cursor: pointer;">
            <div style="flex: 1;">
              <div style="font-size: 12px; font-weight: 600; color: var(--grey-800);">${new Date(e.date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</div>
              <div style="font-size: 10px; color: var(--grey-600);">${e.bedtime} â†’ ${e.wake_time}</div>
            </div>
            <div style="text-align: right;">
              <div style="font-size: 16px; font-weight: 700; color: #c9a227;">${e.duration}h</div>
              <div style="font-size: 10px; color: ${e.score >= 80 ? '#22c55e' : e.score >= 60 ? '#c9a227' : '#ef4444'};">${e.score} pts</div>
            </div>
          </div>
        `).join('')}
      `;
      attachSleepHistoryHandlers();
    } else {
      historyEl.innerHTML = '<div style="text-align: center; color: var(--grey-800); font-size: 12px; padding: 16px;">No sleep data yet</div>';
    }
  } catch (err) {
    console.error('Failed to load sleep data:', err);
  }
}

async function logSleep() {
  const bedtime = document.getElementById('sleep-bedtime').value;
  const waketime = document.getElementById('sleep-waketime').value;
  
  if (!bedtime || !waketime) {
    alert('Please enter both bedtime and wake time');
    return;
  }
  
  try {
    const response = await fetch('/api/sleep', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bedtime,
        wake_time: waketime
      })
    });
    
    const data = await response.json();
    
    if (data.success) {
      alert(`Sleep logged! ${data.duration}h - Score: ${data.score}`);
      loadSleepData();
    } else {
      alert('Failed to log sleep');
    }
  } catch (err) {
    alert('Error logging sleep');
  }
}

function closeSleepInsight() {
  closeModal('sleep-insight-modal');
}

function attachSleepHistoryHandlers() {
  document.querySelectorAll('.sleep-history-item').forEach(item => {
    item.addEventListener('click', async () => {
      const date = item.getAttribute('data-date');
      if (!date) return;
      try {
        const res = await fetch(`/api/sleep/insight?date=${encodeURIComponent(date)}`);
        const payload = await res.json();
        if (!payload?.success) return;

        const b = payload.breakdown || {};
        const title = `Sleep Insight Â· ${new Date(payload.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
        const content = `
          <div style="font-size: 12px; color: var(--grey-600); margin-bottom: 8px;">${payload.bedtime} â†’ ${payload.wakeTime} â€¢ ${payload.durationHours}h</div>
          <div style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; margin-bottom: 12px;">
            <div style="padding: 10px; background: var(--grey-100); border-radius: 10px;">
              <div style="font-size: 10px; color: var(--grey-600); text-transform: uppercase; letter-spacing: 0.06em;">Score</div>
              <div style="font-size: 18px; font-weight: 800; color: #c9a227;">${payload.score} pts</div>
            </div>
            <div style="padding: 10px; background: var(--grey-100); border-radius: 10px;">
              <div style="font-size: 10px; color: var(--grey-600); text-transform: uppercase; letter-spacing: 0.06em;">Recommended</div>
              <div style="font-size: 18px; font-weight: 800; color: var(--grey-900);">${payload.recommendedHours}h</div>
            </div>
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px;">
            <div style="padding: 8px 10px; background: var(--grey-100); border-radius: 8px; font-size: 11px; color: var(--grey-700);">Duration: ${b.durationScore || 0}/50</div>
            <div style="padding: 8px 10px; background: var(--grey-100); border-radius: 8px; font-size: 11px; color: var(--grey-700);">Bedtime: ${b.bedtimeScore || 0}/20</div>
            <div style="padding: 8px 10px; background: var(--grey-100); border-radius: 8px; font-size: 11px; color: var(--grey-700);">Consistency: ${b.consistencyScore || 0}/20</div>
            <div style="padding: 8px 10px; background: var(--grey-100); border-radius: 8px; font-size: 11px; color: var(--grey-700);">Recovery: ${b.recoveryScore || 0}/10</div>
          </div>
          <div style="font-size: 12px; color: var(--grey-700); line-height: 1.5;">
            <div style="font-weight: 700; margin-bottom: 4px;">Why this score:</div>
            <ul style="padding-left: 16px; margin: 0;">
              <li>${payload.guidance.duration}</li>
              <li>${payload.guidance.consistency}</li>
              <li>${payload.guidance.bedtime}</li>
              <li>${payload.guidance.recovery}</li>
            </ul>
          </div>
        `;

        document.getElementById('sleep-insight-title').textContent = title;
        document.getElementById('sleep-insight-content').innerHTML = content;
        openModal('sleep-insight-modal');
      } catch (e) {}
    });
  });
}

function renderFocusStats(data) {
  const today = getAppISODate(new Date());
  const weekAgoISO = shiftISODate(today, -7);
  
  // Today's hours
  const todayMinutes = (data.deepWork || [])
    .filter(s => s.date === today)
    .reduce((sum, s) => sum + s.duration, 0);
  
  // This week's hours
  const weekMinutes = (data.deepWork || [])
    .filter(s => String(s.date || '') >= weekAgoISO)
    .reduce((sum, s) => sum + s.duration, 0);
  
  // Average focus rating
  const ratings = (data.deepWork || []).filter(s => s.focus_rating > 0).map(s => s.focus_rating);
  const avgRating = ratings.length > 0 ? (ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(1) : '-';
  
  document.getElementById('today-hours').textContent = fmtHoursFromMinutes(todayMinutes);
  document.getElementById('week-hours').textContent = fmtHoursFromMinutes(weekMinutes);
  document.getElementById('avg-focus').textContent = avgRating;
}

function renderSessionList(sessions) {
  const container = document.getElementById('session-list');
  
  if (!sessions || sessions.length === 0) {
    container.innerHTML = '<div class="loading">No sessions yet</div>';
    return;
  }
  
  const recent = sessions.slice(-10).reverse();
  container.innerHTML = recent.map(s => `
    <div class="session-item">
      <div class="session-info">
        <div class="session-project">${s.project}</div>
        <div class="session-meta">${new Date(s.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} Â· ${s.start_time} - ${s.end_time}</div>
        <div class="session-rating">
          ${[1,2,3,4,5].map(i => `<div class="rating-dot ${i <= s.focus_rating ? 'filled' : ''}"></div>`).join('')}
        </div>
      </div>
      <div class="session-duration">${fmtHoursFromMinutes(s.duration)}</div>
    </div>
  `).join('');
}

// ==================== AI CHAT ====================
let chatHistory = [];

const chatOverlay = document.getElementById('chat-overlay');
const chatMessages = document.getElementById('chat-messages');
const chatInput = document.getElementById('chat-input');
const chatSend = document.getElementById('chat-send');

// Open chat
document.getElementById('open-chat-btn').addEventListener('click', () => {
  chatOverlay.classList.add('active');
  chatInput.focus();
});

// Close chat
document.getElementById('close-chat-btn').addEventListener('click', () => {
  chatOverlay.classList.remove('active');
});

// Close on overlay click
chatOverlay.addEventListener('click', (e) => {
  if (e.target === chatOverlay) {
    chatOverlay.classList.remove('active');
  }
});

// Send message
async function sendMessage() {
  const message = chatInput.value.trim();
  if (!message) return;
  
  // Add user message
  addMessage(message, 'user');
  chatInput.value = '';
  chatSend.disabled = true;
  
  // Show typing indicator
  const typingEl = document.createElement('div');
  typingEl.className = 'chat-typing';
  typingEl.innerHTML = '<div class="typing-dot"></div><div class="typing-dot"></div><div class="typing-dot"></div>';
  chatMessages.appendChild(typingEl);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        message, 
        history: chatHistory 
      })
    });
    
    const data = await response.json();
    
    // Remove typing indicator
    typingEl.remove();
    
    if (data.error) {
      addMessage(`Error: ${data.error}`, 'assistant');
    } else {
      addMessage(data.response, 'assistant');
      
      // Update history
      chatHistory.push({ role: 'user', content: message });
      chatHistory.push({ role: 'assistant', content: data.response });
      
      // Keep history manageable
      if (chatHistory.length > 20) {
        chatHistory = chatHistory.slice(-20);
      }
      
      // Show action notification and refresh data
      if (data.actionExecuted) {
        addMessage(`${data.actionExecuted}`, 'system');
        
        // Refresh relevant data in the app
        if (data.dataChanged) {
          setTimeout(() => {
            // Refresh progress data (includes nutrition stats and charts)
            if (typeof loadProgressData === 'function') {
              loadProgressData();
            }
            // Refresh the new charts (PR timeline, heatmap, nutrition pie)
            if (typeof loadNewCharts === 'function') {
              loadNewCharts();
            }
          }, 300);
        }
      }
    }
  } catch (err) {
    typingEl.remove();
    addMessage('Failed to connect. Check your connection.', 'assistant');
  }
  
  chatSend.disabled = false;
}

function addMessage(text, role) {
  const msgEl = document.createElement('div');
  msgEl.className = `chat-message ${role}`;
  msgEl.textContent = text;
  chatMessages.appendChild(msgEl);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

// Event listeners for sending
chatSend.addEventListener('click', sendMessage);
chatInput.addEventListener('keypress', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

// ===================== CHART MODAL =====================
let modalChart = null;

async function showMetricChart(metric, title, unit = '') {
  const modal = document.getElementById('chart-modal');
  const chartTitle = document.getElementById('chart-modal-title');
  const chartSubtitle = document.getElementById('chart-modal-subtitle');
  const chartCanvas = document.getElementById('modal-chart');
  const statsContainer = document.getElementById('chart-modal-stats');
  
  chartTitle.textContent = title;
  chartSubtitle.textContent = 'Loading...';
  modal.classList.add('active');
  
  try {
    const res = await fetch(`/api/v2/history/${metric}`);
    const data = await res.json();
    
    if (!data.data || data.data.length === 0) {
      chartSubtitle.textContent = 'No data yet';
      statsContainer.innerHTML = '<div style="text-align:center;color:var(--grey-400);padding:20px;">Start logging to see trends</div>';
      return;
    }
    
    chartSubtitle.textContent = `Last updated: ${data.lastUpdated || 'Unknown'}`;
    
    // Calculate stats
    const values = data.data.map(d => d.value).filter(v => Number.isFinite(v));
    if (values.length === 0) {
      chartSubtitle.textContent = 'No data yet';
      statsContainer.innerHTML = '<div style="text-align:center;color:var(--grey-400);padding:20px;">Start logging to see trends</div>';
      return;
    }
    const latest = values[values.length - 1];
    const min = Math.min(...values);
    const max = Math.max(...values);
    const avgRaw = values.reduce((a, b) => a + b, 0) / values.length;

    const wantsDecimals = metric === 'sleep' || values.some(v => Math.abs(v - Math.round(v)) > 1e-6);
    const fmt = (v) => {
      if (!Number.isFinite(v)) return 'â€”';
      if (wantsDecimals) {
        const r = Math.round(v * 10) / 10;
        return String(r).endsWith('.0') ? String(Math.round(r)) : String(r);
      }
      return String(Math.round(v));
    };
    
    statsContainer.innerHTML = `
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${fmt(latest)}${unit}</div>
        <div class="chart-modal-stat-label">Current</div>
      </div>
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${fmt(avgRaw)}${unit}</div>
        <div class="chart-modal-stat-label">Average</div>
      </div>
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${fmt(min)}-${fmt(max)}${unit}</div>
        <div class="chart-modal-stat-label">Range</div>
      </div>
    `;
    
    // Destroy previous chart
    if (modalChart) {
      modalChart.destroy();
    }
    
    // Create chart
    const ctx = chartCanvas.getContext('2d');
    modalChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: data.data.map(d => {
          const date = new Date(d.date);
          return date.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
        }),
        datasets: [{
          data: values,
          borderColor: '#c9a227',
          backgroundColor: 'rgba(201, 162, 39, 0.1)',
          borderWidth: 2,
          fill: true,
          tension: 0.3,
          pointRadius: 3,
          pointBackgroundColor: '#c9a227'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { font: { size: 10 }, maxRotation: 45 }
          },
          y: {
            grid: { color: 'rgba(0,0,0,0.05)' },
            ticks: { font: { size: 10 } }
          }
        }
      }
    });
  } catch (err) {
    chartSubtitle.textContent = 'Error loading data';
  }
}

function closeChartModal() {
  document.getElementById('chart-modal').classList.remove('active');
}

// Focus This Week chart - shows daily focus hours for the current week
async function showFocusWeekChart() {
  const modal = document.getElementById('chart-modal');
  const chartTitle = document.getElementById('chart-modal-title');
  const chartSubtitle = document.getElementById('chart-modal-subtitle');
  const chartCanvas = document.getElementById('modal-chart');
  const statsContainer = document.getElementById('chart-modal-stats');
  
  chartTitle.textContent = 'Focus This Week';
  chartSubtitle.textContent = 'Loading...';
  modal.classList.add('active');
  
  try {
    const res = await fetch('/api/focus-progress?days=7');
    const data = await res.json();
    
    if (!data.deepWork || data.deepWork.length === 0) {
      chartSubtitle.textContent = 'No focus data this week';
      statsContainer.innerHTML = '<div style="text-align:center;color:var(--grey-400);padding:20px;">Start logging focus sessions to see trends</div>';
      if (window.modalChart) window.modalChart.destroy();
      return;
    }
    
    // Group by date and sum hours
    const byDate = {};
    data.deepWork.forEach(s => {
      const date = s.date;
      if (!byDate[date]) byDate[date] = 0;
      const mins = parseFloat(s.duration) || 0;
      byDate[date] += mins / 60; // convert minutes to hours
    });
    
    const dates = Object.keys(byDate).sort();
    const hours = dates.map(d => Math.round(byDate[d] * 10) / 10);
    
    if (dates.length === 0) {
      chartSubtitle.textContent = 'No focus data this week';
      statsContainer.innerHTML = '<div style="text-align:center;color:var(--grey-400);padding:20px;">Start logging focus sessions</div>';
      if (window.modalChart) window.modalChart.destroy();
      return;
    }
    
    const totalHours = hours.reduce((a, b) => a + b, 0);
    const avgHours = totalHours / hours.length;
    const maxHours = Math.max(...hours);
    
    chartSubtitle.textContent = `Last ${dates.length} days of focus`;
    
    statsContainer.innerHTML = `
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${Math.round(totalHours * 10) / 10}h</div>
        <div class="chart-modal-stat-label">Total</div>
      </div>
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${Math.round(avgHours * 10) / 10}h</div>
        <div class="chart-modal-stat-label">Avg/Day</div>
      </div>
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${Math.round(maxHours * 10) / 10}h</div>
        <div class="chart-modal-stat-label">Peak Day</div>
      </div>
    `;
    
    if (window.modalChart) window.modalChart.destroy();
    window.modalChart = new Chart(chartCanvas, {
      type: 'bar',
      data: {
        labels: dates.map(d => new Date(d).toLocaleDateString('en-AU', { month: 'short', day: 'numeric' })),
        datasets: [{
          label: 'Hours',
          data: hours,
          backgroundColor: 'rgba(59, 130, 246, 0.8)',
          borderColor: '#3b82f6',
          borderWidth: 1
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 10 } } },
          y: { grid: { color: 'rgba(0,0,0,0.05)' }, ticks: { font: { size: 10 } }, beginAtZero: true }
        }
      }
    });
  } catch (err) {
    chartSubtitle.textContent = 'Error loading focus data';
    console.error('Focus week chart error:', err);
    if (window.modalChart) window.modalChart.destroy();
  }
}

// Focus Avg chart - shows average focus rating over time
async function showFocusAvgChart() {
  const modal = document.getElementById('chart-modal');
  const chartTitle = document.getElementById('chart-modal-title');
  const chartSubtitle = document.getElementById('chart-modal-subtitle');
  const chartCanvas = document.getElementById('modal-chart');
  const statsContainer = document.getElementById('chart-modal-stats');
  
  chartTitle.textContent = 'Average Focus Rating';
  chartSubtitle.textContent = 'Loading...';
  modal.classList.add('active');
  
  try {
    const res = await fetch('/api/focus-progress?days=30');
    const data = await res.json();
    
    if (!data.deepWork || data.deepWork.length === 0) {
      chartSubtitle.textContent = 'No focus data yet';
      statsContainer.innerHTML = '<div style="text-align:center;color:var(--grey-400);padding:20px;">Start logging focus sessions with ratings</div>';
      if (window.modalChart) window.modalChart.destroy();
      return;
    }
    
    // Group by date and average focus rating
    const byDate = {};
    data.deepWork.forEach(s => {
      const date = s.date;
      if (!byDate[date]) byDate[date] = { sum: 0, count: 0 };
      const rating = parseFloat(s.focus_rating) || 0;
      if (rating > 0) {
        byDate[date].sum += rating;
        byDate[date].count += 1;
      }
    });
    
    const dates = Object.keys(byDate).sort();
    const ratings = dates.map(d => byDate[d].count > 0 ? Math.round((byDate[d].sum / byDate[d].count) * 10) / 10 : 0).filter(r => r > 0);
    const filteredDates = dates.filter(d => byDate[d].count > 0);
    
    if (ratings.length === 0) {
      chartSubtitle.textContent = 'No rated sessions yet';
      statsContainer.innerHTML = '<div style="text-align:center;color:var(--grey-400);padding:20px;">Start logging focus sessions with ratings (1-5)</div>';
      if (window.modalChart) window.modalChart.destroy();
      return;
    }
    
    const latest = ratings[ratings.length - 1];
    const avgRating = ratings.reduce((a, b) => a + b, 0) / ratings.length;
    const maxRating = Math.max(...ratings);
    
    chartSubtitle.textContent = `Daily average focus ratings (1-5 scale)`;
    
    statsContainer.innerHTML = `
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${Math.round(latest * 10) / 10}</div>
        <div class="chart-modal-stat-label">Latest</div>
      </div>
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${Math.round(avgRating * 10) / 10}</div>
        <div class="chart-modal-stat-label">Average</div>
      </div>
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${Math.round(maxRating * 10) / 10}</div>
        <div class="chart-modal-stat-label">Peak</div>
      </div>
    `;
    
    if (window.modalChart) window.modalChart.destroy();
    window.modalChart = new Chart(chartCanvas, {
      type: 'line',
      data: {
        labels: filteredDates.map(d => new Date(d).toLocaleDateString('en-AU', { month: 'short', day: 'numeric' })),
        datasets: [{
          label: 'Focus Rating',
          data: ratings,
          borderColor: '#3b82f6',
          backgroundColor: 'rgba(59, 130, 246, 0.1)',
          fill: true,
          tension: 0.3,
          pointRadius: 3,
          pointBackgroundColor: '#3b82f6'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 10 }, maxRotation: 45 } },
          y: { grid: { color: 'rgba(0,0,0,0.05)' }, ticks: { font: { size: 10 } }, min: 0, max: 5 }
        }
      }
    });
  } catch (err) {
    chartSubtitle.textContent = 'Error loading focus data';
    console.error('Focus avg chart error:', err);
    if (window.modalChart) window.modalChart.destroy();
  }
}

// Sleep Duration chart - shows sleep hours over time
async function showSleepDurationChart() {
  const modal = document.getElementById('chart-modal');
  const chartTitle = document.getElementById('chart-modal-title');
  const chartSubtitle = document.getElementById('chart-modal-subtitle');
  const chartCanvas = document.getElementById('modal-chart');
  const statsContainer = document.getElementById('chart-modal-stats');
  
  chartTitle.textContent = 'Sleep Duration';
  chartSubtitle.textContent = 'Loading...';
  modal.classList.add('active');
  
  try {
    const res = await fetch('/api/sleep/history?days=30');
    const data = await res.json();
    
    if (!data.data || data.data.length === 0) {
      chartSubtitle.textContent = 'No sleep data yet';
      statsContainer.innerHTML = '<div style="text-align:center;color:var(--grey-400);padding:20px;">Start logging sleep to see trends</div>';
      if (window.modalChart) window.modalChart.destroy();
      return;
    }
    
    const dates = data.data.map(e => e.date);
    const durations = data.data.map(e => e.duration);
    
    const latest = durations[durations.length - 1];
    const avgDuration = Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) * 10) / 10;
    const maxDuration = Math.max(...durations);
    
    chartSubtitle.textContent = `Last ${durations.length} nights`;
    
    statsContainer.innerHTML = `
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${latest}h</div>
        <div class="chart-modal-stat-label">Latest</div>
      </div>
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${avgDuration}h</div>
        <div class="chart-modal-stat-label">Average</div>
      </div>
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${maxDuration}h</div>
        <div class="chart-modal-stat-label">Longest</div>
      </div>
    `;
    
    if (window.modalChart) window.modalChart.destroy();
    window.modalChart = new Chart(chartCanvas, {
      type: 'line',
      data: {
        labels: dates.map(d => new Date(d).toLocaleDateString('en-AU', { month: 'short', day: 'numeric' })),
        datasets: [{
          label: 'Hours',
          data: durations,
          borderColor: '#c9a227',
          backgroundColor: 'rgba(201, 162, 39, 0.1)',
          fill: true,
          tension: 0.3,
          pointRadius: 3,
          pointBackgroundColor: '#c9a227'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 10 }, maxRotation: 45 } },
          y: { grid: { color: 'rgba(0,0,0,0.05)' }, ticks: { font: { size: 10 } }, beginAtZero: true }
        }
      }
    });
  } catch (err) {
    chartSubtitle.textContent = 'Error loading sleep data';
    console.error('Sleep duration chart error:', err);
    if (window.modalChart) window.modalChart.destroy();
  }
}

// Sleep Score chart - shows sleep score over time
async function showSleepScoreChart() {
  const modal = document.getElementById('chart-modal');
  const chartTitle = document.getElementById('chart-modal-title');
  const chartSubtitle = document.getElementById('chart-modal-subtitle');
  const chartCanvas = document.getElementById('modal-chart');
  const statsContainer = document.getElementById('chart-modal-stats');
  
  chartTitle.textContent = 'Sleep Score';
  chartSubtitle.textContent = 'Loading...';
  modal.classList.add('active');
  
  try {
    const res = await fetch('/api/sleep/history?days=30');
    const data = await res.json();
    
    if (!data.data || data.data.length === 0) {
      chartSubtitle.textContent = 'No sleep data yet';
      statsContainer.innerHTML = '<div style="text-align:center;color:var(--grey-400);padding:20px;">Start logging sleep to see trends</div>';
      if (window.modalChart) window.modalChart.destroy();
      return;
    }
    
    const dates = data.data.map(e => e.date);
    const scores = data.data.map(e => e.score);
    
    const latest = scores[scores.length - 1];
    const avgScore = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
    const maxScore = Math.max(...scores);
    
    chartSubtitle.textContent = `Sleep quality score (0-100)`;
    
    statsContainer.innerHTML = `
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${latest}</div>
        <div class="chart-modal-stat-label">Latest</div>
      </div>
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${avgScore}</div>
        <div class="chart-modal-stat-label">Average</div>
      </div>
      <div class="chart-modal-stat">
        <div class="chart-modal-stat-value">${maxScore}</div>
        <div class="chart-modal-stat-label">Best</div>
      </div>
    `;
    
    if (window.modalChart) window.modalChart.destroy();
    window.modalChart = new Chart(chartCanvas, {
      type: 'line',
      data: {
        labels: dates.map(d => new Date(d).toLocaleDateString('en-AU', { month: 'short', day: 'numeric' })),
        datasets: [{
          label: 'Score',
          data: scores,
          borderColor: '#22c55e',
          backgroundColor: 'rgba(34, 197, 94, 0.1)',
          fill: true,
          tension: 0.3,
          pointRadius: 3,
          pointBackgroundColor: '#22c55e'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 10 }, maxRotation: 45 } },
          y: { grid: { color: 'rgba(0,0,0,0.05)' }, ticks: { font: { size: 10 } }, min: 0, max: 100 }
        }
      }
    });
  } catch (err) {
    chartSubtitle.textContent = 'Error loading sleep data';
    console.error('Sleep score chart error:', err);
    if (window.modalChart) window.modalChart.destroy();
  }
}

// Close modal on backdrop click
document.addEventListener('DOMContentLoaded', () => {
  // v2: All days updated Feb 14 2026 â€” nuclear cleanup of ALL workout-related
  // localStorage keys.  Old-plan autosave data, lock keys, weekly completion
  // keys, and signatures all contaminate the new plan rotation.
  try {
    const allDays = ['Day 1 - Push A', 'Day 2 - Pull A', 'Day 3 - Legs A', 'Day 4 - Push B', 'Day 5 - Pull B', 'Day 6 - Legs B'];
    const prefixes = ['workout_', 'custom_exercises_', 'workout_locked_', 'workout_week_completed_', 'workout_id_', 'workout_signature_'];
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      // Clear plan-changed flags
      if (allDays.some(d => k === getPlanChangedDayKey(d))) {
        keysToRemove.push(k);
        continue;
      }
      // Clear any workout-related key that mentions a day name
      if (allDays.some(d => k.includes(d)) && prefixes.some(p => k.startsWith(p))) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
  } catch (e) {}
  
  const modal = document.getElementById('chart-modal');
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) closeChartModal();
  });

  const historyModal = document.getElementById('history-modal');
  historyModal?.addEventListener('click', (e) => {
    if (e.target === historyModal) closeHistoryModal();
  });

  const sleepInsightModal = document.getElementById('sleep-insight-modal');
  sleepInsightModal?.addEventListener('click', (e) => {
    if (e.target === sleepInsightModal) closeSleepInsight();
  });

  const updateStickyOffsets = () => {
    const tabNav = document.querySelector('.tab-nav');
    if (!tabNav) return;
    const h = Math.ceil(tabNav.getBoundingClientRect().height);
    document.documentElement.style.setProperty('--tab-nav-height', `${h}px`);
  };

  updateStickyOffsets();
  window.addEventListener('resize', updateStickyOffsets);
});


