/**
 * services/gym-owner-context-manager.js — AI Context for Gym Owners
 * ──────────────────────────────────────────────────────────────────
 * Builds the AI system prompt for the GYM OWNER chat interface.
 * This is separate from services/context-manager.js (which handles a
 * personal athlete's data).  The gym owner's AI sees BUSINESS data:
 *   - Equipment inventory & utilisation
 *   - Member statistics and trends
 *   - Peak hours and foot traffic patterns
 *   - Business KPIs
 *
 * Usage (in routes/gym-owner.js POST /api/gym-owner/chat):
 *   const gymOwnerContext = require('../services/gym-owner-context-manager');
 *   const AIProvider      = require('./ai-provider');
 *
 *   const ctx     = await gymOwnerContext.buildContext(gymId);
 *   const prompt  = gymOwnerContext.getSystemPrompt(ctx);
 *   const history = [{ role: 'system', content: prompt }, ...messages];
 *   const ai      = new AIProvider(process.env.AI_PROVIDER || 'openai');
 *   await ai.chat(history, onChunk, onComplete, onError);
 *
 * ── AI Agent actions the gym-owner AI can request ────────────────────────────
 *
 *   When the AI returns a ```json block with an "action" key inside the
 *   gym-owner chat, routes/gym-owner.js should handle these:
 *
 *   ```json
 *   { "action": "add_equipment", "name": "Cable Crossover", "category": "strength" }
 *   ```
 *   ```json
 *   { "action": "get_equipment_report" }
 *   ```
 *   ```json
 *   { "action": "get_member_report" }
 *   ```
 *   ```json
 *   { "action": "get_peak_hours" }
 *   ```
 *
 * ── AI AGENT — IMPLEMENTATION GUIDE ─────────────────────────────────────────
 *
 *   1. buildContext() is already wired to GymDataService + AuthService —
 *      just implement the two TODO methods.
 *
 *   2. formatContextSummary() converts raw data to a dense natural-language
 *      string that goes into the system prompt.  Keep it under ~1500 tokens.
 *
 *   3. processAction() dispatches AI-requested actions — follow the switch
 *      pattern shown in the file.
 *
 *   EXAMPLE — formatContextSummary() structure:
 *     --- GYM OVERVIEW ---
 *     Total Members: 54
 *     Active Today: 8
 *     Total Equipment: 23
 *
 *     --- EQUIPMENT INVENTORY ---
 *     strength: 12 items
 *     cardio: 7 items
 *     ...
 *     Most Used: Squat Rack (142 uses), Treadmill #1 (119 uses)
 *     Least Used: Rowing Machine (3 uses) -- consider repositioning
 *
 *     --- PEAK HOURS ---
 *     07:00 — 87 visits
 *     18:00 — 76 visits
 */

'use strict';

const gymDataService = require('./gym-data-service');
const authService    = require('./auth-service');

class GymOwnerContextManager {

  /**
   * Load all data needed to answer gym-owner queries.
   * @param {string} gymId
   * @returns {Promise<object>} raw context object
   *
   * AI AGENT: call gymDataService methods in parallel with Promise.all().
   *           Pull member list from authService.getGymMembers(gymId).
   */
  async buildContext(gymId) {
    // TODO — example:
    // const [equipment, members, profile, stats, peakHours] = await Promise.all([
    //   gymDataService.getAllEquipment(),
    //   authService.getGymMembers(gymId),
    //   gymDataService.getProfile(),
    //   gymDataService.getDashboardStats(),
    //   gymDataService.getPeakHours(),
    // ]);
    // return { equipment, members, profile, stats, peakHours };
    return { equipment: [], members: [], profile: {}, stats: {}, peakHours: [] };
  }

  /**
   * Convert raw context to a compact natural-language summary for the AI prompt.
   * @param {object} ctx — return value of buildContext()
   * @returns {string}
   *
   * AI AGENT: see EXAMPLE in file header above.  Aim for readability — bullet
   *           points and section headers help the AI parse the data.
   */
  formatContextSummary(ctx) {
    // TODO
    const lines = [];
    if (ctx.profile?.name) lines.push(`Gym: ${ctx.profile.name}`);
    lines.push(`Members: ${ctx.members?.length || 0}`);
    lines.push(`Equipment: ${ctx.equipment?.length || 0} items`);
    return lines.join('\n');
  }

  /**
   * Returns the system prompt string that goes at the top of every gym-owner
   * chat conversation.
   * @param {object} ctx — from buildContext()
   * @returns {string}
   *
   * AI AGENT: combine a role description + the formatted context summary.
   *           Append the available JSON actions the AI can emit.
   */
  getSystemPrompt(ctx) {
    const summary = this.formatContextSummary(ctx);

    return `You are an AI business assistant for gym owners.

You have access to the following live gym data:
${summary}

You help with:
- Equipment management (inventory, utilisation, maintenance scheduling)
- Member insights (retention trends, visit frequency, inactive members)
- Business analytics (peak hours, capacity planning, ROI on equipment)
- Operational recommendations based on real data
- Answering questions about the gym's performance

When you want to take an action (e.g. add equipment), emit a JSON block:
\`\`\`json
{ "action": "add_equipment", "name": "...", "category": "strength" }
\`\`\`

Available actions: add_equipment | get_equipment_report | get_member_report | get_peak_hours

Always reference specific numbers from the data. Be concise and actionable.`;
  }

  /**
   * Execute an action the AI returned inside a ```json block.
   * @param {string} action
   * @param {object} params
   * @returns {Promise<object>} result
   *
   * AI AGENT: add cases as you build more features.
   */
  async processAction(action, params) {
    switch (action) {
      case 'add_equipment':
        return gymDataService.addEquipment(params);

      case 'get_equipment_report':
        return {
          equipment:     gymDataService.getAllEquipment(),
          mostUsed:      gymDataService.getMostUsedEquipment(10),
          leastUsed:     gymDataService.getLeastUsedEquipment(5),
        };

      case 'get_member_report':
        // TODO: gymId needs to be injected here.
        // Suggest making processAction(action, params, { gymId }) if needed.
        return { note: 'wire in gymId to call authService.getGymMembers(gymId)' };

      case 'get_peak_hours':
        return { peakHours: gymDataService.getPeakHours() };

      default:
        return { error: `Unknown action: ${action}` };
    }
  }
}

module.exports = new GymOwnerContextManager();
