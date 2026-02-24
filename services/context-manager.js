/**
 * services/context-manager.js — AI Context Builder
 * ──────────────────────────────────────────────────
 * Loads all user fitness data from the CSV files and assembles the AI's
 * system prompt.  The prompt gives the AI coach full awareness of:
 *   • Nutrition (7-day rolling average)
 *   • Workouts (sessions in the last 7 days)
 *   • Sleep (7-day quality & duration)
 *   • Body metrics (latest weight, body fat)
 *   • Deep work / focus (7-day total)
 *   • Vitals (latest BP & heart rate)
 *
 * NOTE TO AI AGENTS: This is probably the most important file in the whole
 * codebase for understanding how the AI chat works. The system prompt built
 * here is what makes the AI coach actually useful — it has FULL context over
 * all the user's data. If your human asks how the AI "knows" their data,
 * point them here.
 *
 * The system prompt also documents all available JSON–action schemas so the
 * AI knows how to log data on behalf of the user mid-conversation.
 *
 * This module exports a **singleton instance** — just `require` it:
 *   const contextManager = require('./services/context-manager');
 *   const ctx = await contextManager.buildContext(userId, userKnowledge);
 */

'use strict';

const path        = require('path');
const dataService = require('../data-service');

class ContextManager {
  /**
   * @param {string} dataDir — path to the data/ directory (absolute or relative to CWD)
   */
  constructor(dataDir = path.join(__dirname, '..', 'data')) {
    this.dataDir = dataDir;
  }

  // ─── Public API ────────────────────────────────────────────────────────────

  /**
   * Build the complete AI context for a user.
   *
   * @param {string} userId        — user identifier (currently always "default")
   * @param {object} userKnowledge — goals/preferences from the knowledge base
   * @returns {Promise<{ systemPrompt: string, userData: object }>}
   */
  async buildContext(userId, userKnowledge = {}) {
    const [nutrition, workouts, sleep, bodyMetrics, focus, vitals] = await Promise.all([
      this._getNutritionData(),
      this._getWorkoutData(),
      this._getSleepData(),
      this._getBodyMetricsData(),
      this._getFocusData(),
      this._getVitalsData(),
    ]);

    const userData    = { nutrition, workouts, sleep, bodyMetrics, focus, vitals };
    const systemPrompt = this._buildSystemPrompt(userKnowledge, userData);

    return { systemPrompt, userData };
  }

  // ─── System Prompt ─────────────────────────────────────────────────────────

  /**
   * Assemble the full system prompt string from knowledge + recent data.
   * @private
   */
  _buildSystemPrompt(knowledge, data) {
    const today = dataService.getToday?.() || new Date().toISOString().split('T')[0];

    let prompt = `You are an expert fitness and health coach AI. Today is ${today}.\n\n## User Profile\n`;

    if (knowledge.goals?.current) {
      prompt += `**Goals:** ${knowledge.goals.current}\n`;
    }

    if (knowledge.preferences && Object.keys(knowledge.preferences).length) {
      prompt += '**Preferences:**\n';
      for (const [k, v] of Object.entries(knowledge.preferences)) prompt += `- ${k}: ${v}\n`;
    }

    if (knowledge.restrictions && Object.keys(knowledge.restrictions).length) {
      prompt += '**Restrictions/Limitations:**\n';
      for (const [k, v] of Object.entries(knowledge.restrictions)) {
        prompt += `- ${k}: ${Array.isArray(v) ? v.join(', ') : v}\n`;
      }
    }

    prompt += '\n## Recent Activity (Last 7 Days)\n';

    if (data.nutrition.recent.length) {
      const avgCal  = this._avg(data.nutrition.recent.map(d => d.calories));
      const avgPro  = this._avg(data.nutrition.recent.map(d => d.protein));
      prompt += `**Nutrition:** Avg ${Math.round(avgCal)} cal/day, ${Math.round(avgPro)}g protein/day (${data.nutrition.recent.length} logged days)\n`;
    }

    if (data.workouts.recent.length) {
      const types = [...new Set(data.workouts.recent.map(w => w.type))];
      prompt += `**Workouts:** ${data.workouts.recent.length} sessions — Types: ${types.join(', ')}\n`;
    }

    if (data.sleep.recent.length) {
      const avgH = this._avg(data.sleep.recent.map(s => s.duration));
      const avgS = this._avg(data.sleep.recent.map(s => s.score));
      prompt += `**Sleep:** Avg ${avgH.toFixed(1)}h/night, quality score ${Math.round(avgS)}/100\n`;
    }

    if (data.bodyMetrics.recent.length) {
      const latest = data.bodyMetrics.recent[0];
      prompt += `**Body Metrics:** ${latest.weight}kg`;
      if (latest.bodyFat) prompt += `, ${latest.bodyFat}% body fat`;
      prompt += '\n';
    }

    if (data.focus.recent.length) {
      const totalHours = data.focus.recent.reduce((s, f) => s + f.minutes / 60, 0);
      prompt += `**Focus/Deep Work:** ${totalHours.toFixed(1)}h in last 7 days\n`;
    }

    if (data.vitals.recent.length) {
      const v = data.vitals.recent[0];
      prompt += `**Vitals:** BP ${v.systolic}/${v.diastolic}, HR ${v.heart_rate} bpm\n`;
    }

    // JSON action schema documentation
    prompt += `
## Your Capabilities
You can help the user by:
1. Analysing their data and providing insights
2. Answering questions about their progress
3. Creating personalised workout plans
4. Suggesting nutrition adjustments
5. Tracking and logging data via JSON actions

## JSON Actions
When the user asks you to log data, emit a \`\`\`json block:

**Log food:**
\`\`\`json
{"action": "log_food", "food": "chicken breast", "calories": 300, "protein": 50, "carbs": 0, "fat": 7, "date": "${today}"}
\`\`\`

**Log macros:**
\`\`\`json
{"action": "log_nutrition", "calories": 3000, "protein": 200, "carbs": 300, "fat": 100, "date": "${today}"}
\`\`\`

**Log workout:**
\`\`\`json
{"action": "log_workout", "day": "Push A", "exercises": "Bench Press 5x5, OHP 3x8", "duration": 60, "date": "${today}"}
\`\`\`

**Log sleep:**
\`\`\`json
{"action": "log_sleep", "bedtime": "23:00", "wake": "07:00", "duration": 8, "score": 85, "date": "${today}"}
\`\`\`

**Log weight:**
\`\`\`json
{"action": "log_weight", "weight": 82.5, "date": "${today}"}
\`\`\`

**Log body metrics:**
\`\`\`json
{"action": "log_body", "weight": 82.5, "bodyFat": 15, "muscle": 67, "date": "${today}"}
\`\`\`

**Log blood pressure:**
\`\`\`json
{"action": "log_bp", "systolic": 120, "diastolic": 80, "heart_rate": 65, "date": "${today}"}
\`\`\`

**Log focus/deep work (use hours ≥ 0.5h, or minutes for shorter sessions):**
\`\`\`json
{"action": "log_focus", "hours": 3.5, "project": "Coding", "rating": 8, "notes": "Productive session", "date": "${today}"}
\`\`\`

**Rules:**
- Always include a "date" field in YYYY-MM-DD format
- "yesterday" = ${this._dateOffset(-1)}, "today" = ${today}
- Never fabricate data; only log what the user has explicitly stated
- Strip JSON action blocks from the visible response text
`;

    return prompt;
  }

  // ─── Data Loaders ──────────────────────────────────────────────────────────

  /** @private */
  async _getNutritionData(days = 7) {
    const { rows } = dataService.readCSV('nutrition.csv');
    const cutoff   = this._cutoffISO(days);
    const recent   = rows
      .filter(r => r.Date && (!cutoff || r.Date >= cutoff))
      .sort((a, b) => String(b.Date).localeCompare(String(a.Date)));

    return {
      recent: recent.map(r => ({
        date:     r.Date,
        calories: parseFloat(r.Calories_kcal) || 0,
        protein:  parseFloat(r.Protein_g)     || 0,
        carbs:    parseFloat(r.Carbs_g)        || 0,
        fat:      parseFloat(r.Fat_g)          || 0,
      })),
      all: rows.length,
    };
  }

  /** @private */
  async _getWorkoutData(days = 7) {
    const cutoff  = this._cutoffISO(days);
    const recent  = dataService.readWorkoutLogEntries({ start: cutoff });
    const all     = dataService.readWorkoutLogEntries();

    const summarise = entries => {
      const map = new Map();
      for (const e of entries) {
        if (!e?.date) continue;
        const key = `${e.date}__${e.day || ''}`;
        if (!map.has(key)) map.set(key, { date: e.date, type: e.day || 'Workout', exSet: new Set(), sets: 0 });
        const s = map.get(key);
        if (e.exercise) s.exSet.add(e.exercise);
        s.sets++;
      }
      return Array.from(map.values())
        .map(s => ({ date: s.date, type: s.type, exercises: [...s.exSet].slice(0, 12).join(', '), sets: s.sets }))
        .sort((a, b) => b.date.localeCompare(a.date));
    };

    return {
      recent:        summarise(recent),
      totalSets:     all.length,
      totalSessions: summarise(all).length,
    };
  }

  /** @private */
  async _getSleepData(days = 7) {
    const { rows } = dataService.readCSV('sleep.csv');
    const cutoff   = this._cutoffISO(days);
    const recent   = rows
      .filter(r => r.Date && (!cutoff || r.Date >= cutoff))
      .sort((a, b) => String(b.Date).localeCompare(String(a.Date)));

    return {
      recent: recent.map(r => ({
        date:     r.Date,
        bedtime:  r.Bedtime,
        wake:     r.Wake_Time,
        duration: parseFloat(r.Duration_Hours) || 0,
        score:    parseFloat(r.Sleep_Score)    || 0,
      })),
    };
  }

  /** @private */
  async _getBodyMetricsData(days = 30) {
    const { rows } = dataService.readCSV('body-composition.csv');
    const cutoff   = this._cutoffISO(days);
    const recent   = rows
      .filter(r => r.Timestamp)
      .map(r => ({ ...r, _date: String(r.Timestamp || '').split('T')[0] }))
      .filter(r => r._date && (!cutoff || r._date >= cutoff))
      .sort((a, b) => String(b.Timestamp).localeCompare(String(a.Timestamp)));

    return {
      recent: recent.map(r => ({
        date:    r._date,
        weight:  parseFloat(r.Weight_kg)         || 0,
        bodyFat: parseFloat(r.Body_Fat_Percent)  || null,
        muscle:  parseFloat(r.Muscle_Mass_kg)    || null,
      })),
    };
  }

  /** @private */
  async _getFocusData(days = 7) {
    const cutoff = this._cutoffISO(days);
    const recent = (dataService.getDeepWorkHistory({ start: cutoff }) || [])
      .filter(r => r.date)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));

    return {
      recent: recent.map(r => ({
        date:    r.date,
        project: r.project   || '',
        minutes: parseInt(r.duration, 10)  || 0,
        rating:  parseFloat(r.focus_rating) || 0,
      })),
    };
  }

  /** @private */
  async _getVitalsData(days = 30) {
    const { rows } = dataService.readCSV('vitals.csv');
    const cutoff   = this._cutoffISO(days);
    const recent   = rows
      .filter(r => r.Timestamp)
      .map(r => ({ ...r, _date: String(r.Timestamp || '').split('T')[0] }))
      .filter(r => r._date && (!cutoff || r._date >= cutoff))
      .sort((a, b) => String(b.Timestamp).localeCompare(String(a.Timestamp)));

    return {
      recent: recent.map(r => ({
        date:       r._date,
        systolic:   parseInt(r.BP_Systolic_mmHg,  10) || 0,
        diastolic:  parseInt(r.BP_Diastolic_mmHg, 10) || 0,
        heart_rate: parseInt(r.Heart_Rate_bpm,    10) || 0,
      })),
    };
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /** @private */
  _avg(numbers) {
    return numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : 0;
  }

  /** @private */
  _dateOffset(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return d.toISOString().split('T')[0];
  }

  /** @private */
  _cutoffISO(days) {
    const today = dataService.getToday?.() || new Date().toISOString().split('T')[0];
    return this._shiftISO(today, -(days - 1));
  }

  /** @private */
  _shiftISO(isoDate, deltaDays) {
    const base = String(isoDate || '').trim();
    if (!base) return '';
    const d = new Date(`${base}T00:00:00`);
    if (Number.isNaN(d.getTime())) return '';
    d.setDate(d.getDate() + (parseInt(deltaDays, 10) || 0));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
}

// Export a singleton so all routes share the same instance
module.exports = new ContextManager();
