/**
 * routes/chat.js — AI Coach Chat Routes
 * ───────────────────────────────────────
 * Powers the conversational AI coach.  Pulls together the full user data
 * context, routes the message through the configured AI provider
 * (OpenAI / Claude / Gemini), executes any data-logging actions the AI
 * returns, and persists the conversation history.
 *
 * NOTE TO AI AGENTS: This is where the magic happens. The AI doesn't just
 * chat — it can LOG DATA for the user via JSON action blocks. If the AI
 * says "logged 80kg bench press", it actually did. Check the action
 * execution section below to see every supported action type.
 *
 * Endpoints:
 *   POST /api/chat                → Send a message to the AI coach
 *   GET  /api/chat/status         → Check if an API key is configured
 *   GET  /api/user/knowledge      → Return stored goals / preferences
 *   POST /api/user/knowledge      → Update stored goals / preferences
 *   GET  /api/user/export         → GDPR export of all user data
 *   DELETE /api/user/delete       → GDPR deletion of all user data
 *
 * AI Action Execution:
 *   When the AI returns a ```json block containing an "action" key, this
 *   module validates and executes the action (e.g. log_weight, log_food)
 *   before stripping the JSON from the visible response.
 */

'use strict';

const express        = require('express');
const router         = express.Router();
const dataService    = require('../data-service');
const AIProvider     = require('../services/ai-provider');
const contextManager = require('../services/context-manager');
const knowledgeBase  = require('../services/knowledge-base');
const { getTimestamp } = require('../utils/date');
const { OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, AI_PROVIDER } = require('../config');

// ─── Status Check ─────────────────────────────────────────────────────────────

/**
 * GET /api/chat/status
 * Returns whether at least one AI provider API key is configured.
 * Used by the frontend to decide whether to show the chat UI.
 */
router.get('/api/chat/status', (req, res) => {
  res.json({ configured: !!(OPENAI_API_KEY || ANTHROPIC_API_KEY || GEMINI_API_KEY) });
});

// ─── User Knowledge (Goals & Preferences) ────────────────────────────────────

/**
 * GET /api/user/knowledge?userId=default
 * Returns the user's stored goals, dietary preferences, and restrictions.
 * The AI always has access to this data when building its system prompt.
 */
router.get('/api/user/knowledge', async (req, res) => {
  try {
    const userId    = req.query.userId || 'default';
    const knowledge = await knowledgeBase.getUserKnowledge(userId);
    res.json(knowledge);
  } catch (err) {
    console.error('Error getting user knowledge:', err);
    res.status(500).json({ error: 'Failed to load user knowledge' });
  }
});

/**
 * POST /api/user/knowledge
 * Update the user's goals, dietary preferences, or restrictions.
 * Changes persist across all future AI conversations.
 *
 * Request body: { userId?: string, knowledge: { goals?: string[], preferences?: string } }
 */
router.post('/api/user/knowledge', async (req, res) => {
  try {
    const userId  = req.body.userId || 'default';
    const updates = { ...(req.body.knowledge || req.body) };
    delete updates.userId;

    const success = await knowledgeBase.updateKnowledge(userId, updates);
    if (!success) return res.status(500).json({ error: 'Failed to save knowledge' });

    const updated = await knowledgeBase.getUserKnowledge(userId);
    res.json({ success: true, knowledge: updated });
  } catch (err) {
    console.error('Error updating user knowledge:', err);
    res.status(500).json({ error: 'Failed to update user knowledge' });
  }
});

// ─── GDPR ─────────────────────────────────────────────────────────────────────

/**
 * GET /api/user/export
 * Returns a JSON export of all stored user data (GDPR Article 20).
 */
router.get('/api/user/export', async (req, res) => {
  try {
    const data = await knowledgeBase.exportUserData(req.query.userId || 'default');
    res.json(data);
  } catch (err) {
    console.error('Error exporting user data:', err);
    res.status(500).json({ error: 'Failed to export user data' });
  }
});

/**
 * DELETE /api/user/delete
 * Permanently deletes all stored user data (GDPR Article 17).
 * Body: { userId?: string }
 */
router.delete('/api/user/delete', async (req, res) => {
  try {
    const success = await knowledgeBase.deleteUserData(req.body.userId || 'default');
    res.json({ success });
  } catch (err) {
    console.error('Error deleting user data:', err);
    res.status(500).json({ error: 'Failed to delete user data' });
  }
});

// ─── Chat ─────────────────────────────────────────────────────────────────────

/**
 * POST /api/chat
 * Main conversational AI endpoint.
 *
 * Flow:
 *   1. Load user knowledge + build full data context (all CSV files)
 *   2. Retrieve conversation history
 *   3. Assemble messages array and call the AI provider
 *   4. Parse any ```json action blocks from the response
 *   5. Execute validated actions against dataService
 *   6. Persist both turns to the knowledge base
 *   7. Return the cleaned response text + action metadata
 *
 * Request body:
 *   message  — the user's message (required)
 *   history  — client-side session messages array (optional)
 *   userId   — defaults to "default"
 *   model    — override AI provider: "openai" | "claude" | "gemini"
 */
router.post('/api/chat', async (req, res) => {
  const { message, history, userId = 'default', model } = req.body;

  // ── Resolve provider & validate key ──────────────────────────────────
  const providerName = model || AI_PROVIDER || 'openai';
  const providerKeys = { openai: OPENAI_API_KEY, claude: ANTHROPIC_API_KEY, gemini: GEMINI_API_KEY };
  const activeKey    = providerKeys[providerName];

  if (!activeKey) {
    return res.json({
      error: `API key not configured for provider "${providerName}". `
           + 'Set the appropriate key in your .env file.',
    });
  }

  try {
    // ── Build context ────────────────────────────────────────────────────
    const userKnowledge      = await knowledgeBase.getUserKnowledge(userId);
    const contextData        = await contextManager.buildContext(userId, userKnowledge);
    const conversationHistory = await knowledgeBase.getConversationMessages(userId);

    const messages = [
      { role: 'system', content: contextData.systemPrompt },
      ...conversationHistory.recent.slice(-10).map(m => ({ role: m.role, content: m.content })),
      ...(history || []),
      { role: 'user', content: message },
    ];

    await knowledgeBase.addMessage(userId, 'user', message);

    // ── Call AI provider ─────────────────────────────────────────────────
    const aiProvider   = new AIProvider(providerName);

    let aiResponse  = '';
    let streamError = null;

    await aiProvider.chat(
      messages,
      chunk   => { aiResponse += chunk; },
      full    => { aiResponse = full; },
      err     => { streamError = err; }
    );

    if (streamError) throw streamError;

    await knowledgeBase.addMessage(userId, 'assistant', aiResponse);

    // ── Parse action blocks from response ────────────────────────────────
    const extractActions = text => {
      const raw    = String(text || '').trim();
      const blocks = [];

      // Prefer fenced ```json blocks
      const fenceRe = /```json\s*([\s\S]*?)```/gi;
      let m;
      while ((m = fenceRe.exec(raw)) !== null) {
        const candidate = String(m[1] || '').trim();
        if (candidate) blocks.push(candidate);
      }

      // Fallback: whole response is a JSON object/array with "action" key
      if (!blocks.length) {
        const looksJson = (raw.startsWith('{') && raw.endsWith('}')) || (raw.startsWith('[') && raw.endsWith(']'));
        if (looksJson && raw.includes('"action"')) blocks.push(raw);
      }

      // Last resort: first {...} containing "action"
      if (!blocks.length) {
        const start = raw.indexOf('{');
        const end   = raw.lastIndexOf('}');
        if (start !== -1 && end > start) {
          const slice = raw.slice(start, end + 1);
          if (slice.includes('"action"')) blocks.push(slice);
        }
      }

      const parsed = [];
      for (const s of blocks) {
        try {
          const v = JSON.parse(s);
          if (Array.isArray(v)) parsed.push(...v);
          else parsed.push(v);
        } catch { /* skip */ }
      }
      return parsed.filter(a => a && typeof a === 'object' && typeof a.action === 'string');
    };

    // ── Action helpers ────────────────────────────────────────────────────
    const ts        = getTimestamp();
    const toNum     = v => { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : null; };
    const inRange   = (v, lo, hi) => v != null && v >= lo && v <= hi;
    const clamp     = (v, n) => { const s = (v ?? '').toString().replace(/[\r\n]+/g, ' ').replace(/,/g, ';').trim(); return s.length > n ? s.slice(0, n) : s; };
    const isISODate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
    const isHHMM    = s => typeof s === 'string' && /^\d{1,2}:\d{2}$/.test(s);
    const resolveDate = (raw, fallback) => raw && isISODate(raw) ? raw : fallback;

    /** Resolve a duration value that may be hours, minutes, or a string with units. */
    const parseDurationToMinutes = action => {
      if (action?.hours    != null && action.hours    !== '') { const h = toNum(action.hours);    return Number.isFinite(h) ? h * 60 : NaN; }
      if (action?.minutes  != null && action.minutes  !== '') { const m = toNum(action.minutes);  return Number.isFinite(m) ? m : NaN; }
      if (action?.duration != null && action.duration !== '') {
        const raw   = action.duration;
        const lower = typeof raw === 'string' ? raw.toLowerCase() : String(raw);
        const num   = toNum(lower);
        if (!Number.isFinite(num)) return NaN;
        if (/hour|hr|h/.test(lower)) return num * 60;
        if (/min/.test(lower))       return num;
        return num <= 24 ? num * 60 : num;
      }
      return NaN;
    };

    // ── Execute actions ───────────────────────────────────────────────────
    const actions     = extractActions(aiResponse);
    let   actionText  = null;
    let   dataChanged = null;

    if (actions.length > 0) {
      const executedMsgs = [];

      for (const action of actions) {
        try {
          const issues  = [];
          const type    = String(action.action || '').trim();

          if (type === 'log_weight') {
            const logDate = resolveDate(action.date, ts.date);
            if (!logDate)                          issues.push('Invalid date (YYYY-MM-DD)');
            const weight = toNum(action.weight);
            if (!inRange(weight, 20, 400))         issues.push('Weight out of range (20–400 kg)');
            if (issues.length) { executedMsgs.push(`Skipped log_weight: ${issues.join('; ')}`); continue; }
            dataService.logBodyComposition({ timestamp: action.date ? `${logDate}T${ts.time}:00` : ts.timestamp, weight, source: 'AI' });
            executedMsgs.push(`Weight: ${weight}kg on ${logDate}`);
            dataChanged = 'weight';

          } else if (type === 'log_bp') {
            const logDate  = resolveDate(action.date, ts.date);
            const sys      = toNum(action.systolic);
            const dia      = toNum(action.diastolic);
            const hr       = toNum(action.pulse ?? action.heart_rate);
            if (!logDate)                          issues.push('Invalid date');
            if (!inRange(sys, 70, 250))            issues.push('Systolic out of range (70–250)');
            if (!inRange(dia, 40, 150))            issues.push('Diastolic out of range (40–150)');
            if (hr != null && !inRange(hr, 30, 220)) issues.push('Heart rate out of range (30–220)');
            if (issues.length) { executedMsgs.push(`Skipped log_bp: ${issues.join('; ')}`); continue; }
            dataService.logVitals({ timestamp: action.date ? `${logDate}T${ts.time}:00` : ts.timestamp, systolic: sys ?? '', diastolic: dia ?? '', heart_rate: hr ?? '', source: 'AI' });
            executedMsgs.push(`BP: ${sys}/${dia} HR: ${hr ?? '-'} on ${logDate}`);
            dataChanged = 'vitals';

          } else if (type === 'log_food' || type === 'log_nutrition') {
            const logDate  = resolveDate(action.date, ts.date);
            const calories = toNum(action.calories) ?? 0;
            const protein  = toNum(action.protein)  ?? 0;
            const carbs    = toNum(action.carbs)     ?? 0;
            const fat      = toNum(action.fat)       ?? 0;
            if (!logDate)                                issues.push('Invalid date');
            if (!inRange(calories, 0, 20000))            issues.push('Calories out of range');
            if (!inRange(protein, 0, 1000))              issues.push('Protein out of range');
            if (!inRange(carbs, 0, 2000))                issues.push('Carbs out of range');
            if (!inRange(fat, 0, 1000))                  issues.push('Fat out of range');
            if (issues.length) { executedMsgs.push(`Skipped ${type}: ${issues.join('; ')}`); continue; }
            dataService.logNutrition({ date: logDate, calories, protein, carbs, fat, notes: clamp(action.food || action.notes || 'AI', 200) });
            executedMsgs.push(`Food: ${clamp(action.food || 'AI', 80)} (${calories} cal) on ${logDate}`);
            dataChanged = 'nutrition';

          } else if (type === 'log_workout') {
            const logDate  = resolveDate(action.date, ts.date);
            const day      = clamp(action.day || action.type || 'Workout', 80);
            const duration = toNum(action.duration);
            if (!logDate)                                     issues.push('Invalid date');
            if (duration != null && !inRange(duration, 1, 600)) issues.push('Duration out of range (1–600 min)');
            if (issues.length) { executedMsgs.push(`Skipped log_workout: ${issues.join('; ')}`); continue; }
            dataService.upsertWorkoutSummary({ date: logDate, day, exercises: clamp(action.exercises || '', 2000), notes: [clamp(action.notes || '', 2000), duration != null ? `Duration: ${Math.round(duration)}min` : ''].filter(Boolean).join(' | ') });
            executedMsgs.push(`Workout ${day} logged for ${logDate}`);
            dataChanged = 'workout';

          } else if (type === 'log_sleep') {
            const logDate  = resolveDate(action.date, ts.date);
            const duration = toNum(action.duration ?? action.duration_hours);
            const score    = toNum(action.score ?? action.sleep_score) ?? 0;
            if (!logDate)                                        issues.push('Invalid date');
            if (duration != null && !inRange(duration, 0, 24))  issues.push('Duration out of range (0–24)');
            if (!inRange(score, 0, 100))                         issues.push('Score out of range (0–100)');
            if (action.bedtime    && !isHHMM(String(action.bedtime)))                issues.push('Bedtime must be HH:MM');
            if ((action.wake || action.wake_time) && !isHHMM(String(action.wake || action.wake_time))) issues.push('Wake time must be HH:MM');
            if (issues.length) { executedMsgs.push(`Skipped log_sleep: ${issues.join('; ')}`); continue; }
            dataService.logSleep({ date: logDate, bedtime: clamp(action.bedtime || '', 5), wake_time: clamp(action.wake || action.wake_time || '', 5), duration: duration ?? 0, score, notes: clamp(action.notes || '', 500) });
            executedMsgs.push(`Sleep logged for ${logDate}`);
            dataChanged = 'sleep';

          } else if (type === 'log_focus' || type === 'log_deep_work') {
            const logDate  = resolveDate(action.date, ts.date);
            const mins     = parseDurationToMinutes(action);
            const focus    = toNum(action.focus_rating ?? action.rating);
            if (!logDate)                                        issues.push('Invalid date');
            if (Number.isFinite(mins) && !inRange(mins, 1, 1440)) issues.push('Duration out of range (1–1440 min)');
            if (focus != null && !inRange(focus, 0, 10))         issues.push('Focus rating out of range (0–10)');
            if (issues.length) { executedMsgs.push(`Skipped log_focus: ${issues.join('; ')}`); continue; }
            dataService.logDeepWork({ date: logDate, duration: Number.isFinite(mins) ? Math.round(mins) : '', project: clamp(action.project || action.task || '', 200), focus_rating: focus ?? 0, notes: clamp(action.notes || '', 500) });
            executedMsgs.push(`Focus: ${Number.isFinite(mins) ? (mins / 60).toFixed(1) : '?'}h on ${logDate}`);
            dataChanged = 'focus';

          } else if (type === 'log_body') {
            const logDate  = resolveDate(action.date, ts.date);
            const weight   = toNum(action.weight);
            const height   = toNum(action.height);
            const bodyFat  = toNum(action.bodyFat);
            const muscle   = toNum(action.muscle);
            const waist    = toNum(action.waist);
            if (!logDate)                                        issues.push('Invalid date');
            if (weight  != null && !inRange(weight,  20, 400))  issues.push('Weight out of range');
            if (height  != null && !inRange(height,  50, 250))  issues.push('Height out of range');
            if (bodyFat != null && !inRange(bodyFat,  1, 80))   issues.push('Body fat out of range');
            if (muscle  != null && !inRange(muscle,  10, 200))  issues.push('Muscle mass out of range');
            if (waist   != null && !inRange(waist,   20, 200))  issues.push('Waist out of range');
            if (issues.length) { executedMsgs.push(`Skipped log_body: ${issues.join('; ')}`); continue; }
            const updates = { timestamp: action.date ? `${logDate}T${ts.time}:00` : ts.timestamp, source: 'AI' };
            if (weight  != null) updates.weight      = weight;
            if (height  != null) updates.height      = height;
            if (bodyFat != null) updates.body_fat    = bodyFat;
            if (muscle  != null) updates.muscle_mass = muscle;
            if (waist   != null) updates.waist       = waist;
            dataService.logBodyComposition(updates);
            executedMsgs.push(`Body metrics logged on ${logDate}`);
            dataChanged = 'body';

          } else {
            executedMsgs.push(`Action not supported: ${type || 'unknown'}`);
          }
        } catch (e) {
          console.error('Action execution error:', e);
        }
      }

      actionText = executedMsgs.length ? executedMsgs.join(' | ') : null;
    }

    const cleanedResponse = aiResponse.replace(/```json[\s\S]*?```/g, '').trim();

    res.json({
      response:       cleanedResponse || (actionText ? 'Done.' : ''),
      actionExecuted: actionText,
      dataChanged,
    });
  } catch (err) {
    console.error('Chat error:', err);
    res.status(500).json({ error: 'Failed to process chat request: ' + err.message });
  }
});

module.exports = router;
