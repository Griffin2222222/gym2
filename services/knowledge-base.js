/**
 * services/knowledge-base.js — Conversation Memory & User Knowledge
 * ─────────────────────────────────────────────────────────────────────
 * Persists three types of data to disk:
 *
 *   1. **User knowledge** — goals, dietary preferences, physical restrictions,
 *      and any other context the user wants the AI to remember permanently.
 *      Stored in `data/user-knowledge.json`.
 *
 *   2. **Conversation messages** — the last 50 messages in full; older messages
 *      are compressed into keyword-based summaries to keep the file small.
 *      Stored in `data/conversation-messages.json`.
 *
 *   3. **GDPR helpers** — export and delete methods to comply with data
 *      portability (Article 20) and right-to-erasure (Article 17).
 *
 * This module exports a **singleton instance** — just `require` it:
 *   const knowledgeBase = require('./services/knowledge-base');
 *   const knowledge = await knowledgeBase.getUserKnowledge('default');
 */

'use strict';

const fs   = require('fs');
const path = require('path');

class KnowledgeBase {
  /**
   * @param {string} dataDir — absolute path to the data directory
   */
  constructor(dataDir = path.join(__dirname, '..', 'data')) {
    this.dataDir       = dataDir;
    this.knowledgeFile = path.join(dataDir, 'user-knowledge.json');
    this.messagesFile  = path.join(dataDir, 'conversation-messages.json');

    // Ensure the data directory exists on first run
    fs.mkdirSync(dataDir, { recursive: true });
  }

  // ─── User Knowledge ────────────────────────────────────────────────────────

  /**
   * Return the stored knowledge object for a user.
   * Creates a default-shaped object if none exists yet.
   *
   * @param {string} userId
   * @returns {Promise<object>}
   */
  async getUserKnowledge(userId) {
    try {
      if (!fs.existsSync(this.knowledgeFile)) return this._defaultKnowledge();
      const data = JSON.parse(fs.readFileSync(this.knowledgeFile, 'utf-8'));
      return data[userId] || this._defaultKnowledge();
    } catch (err) {
      console.error('Error reading knowledge base:', err);
      return this._defaultKnowledge();
    }
  }

  /**
   * Overwrite the knowledge object for a user.
   * @param {string} userId
   * @param {object} knowledge
   * @returns {Promise<boolean>}
   */
  async saveUserKnowledge(userId, knowledge) {
    try {
      const data = this._readJSON(this.knowledgeFile, {});
      data[userId] = { ...knowledge, lastUpdated: new Date().toISOString() };
      fs.writeFileSync(this.knowledgeFile, JSON.stringify(data, null, 2));
      return true;
    } catch (err) {
      console.error('Error saving knowledge base:', err);
      return false;
    }
  }

  /**
   * Deep-merge `updates` into the existing knowledge for a user.
   * @param {string} userId
   * @param {object} updates
   * @returns {Promise<boolean>}
   */
  async updateKnowledge(userId, updates) {
    const current = await this.getUserKnowledge(userId);
    const updated = this._deepMerge(current, updates);
    return this.saveUserKnowledge(userId, updated);
  }

  // ─── Conversation Messages ─────────────────────────────────────────────────

  /**
   * Return the conversation history for a user.
   * @param {string} userId
   * @returns {Promise<{ recent: object[], summaries: object[] }>}
   */
  async getConversationMessages(userId) {
    try {
      if (!fs.existsSync(this.messagesFile)) return { recent: [], summaries: [] };
      const data = JSON.parse(fs.readFileSync(this.messagesFile, 'utf-8'));
      return data[userId] || { recent: [], summaries: [] };
    } catch (err) {
      console.error('Error reading messages:', err);
      return { recent: [], summaries: [] };
    }
  }

  /**
   * Append a single message to the conversation history.
   * When the buffer exceeds 50 messages the oldest 20 are compressed into a
   * summary and removed from the recent array.
   *
   * @param {string} userId
   * @param {'user'|'assistant'} role
   * @param {string} content
   * @returns {Promise<boolean>}
   */
  async addMessage(userId, role, content) {
    try {
      const data = this._readJSON(this.messagesFile, {});
      if (!data[userId]) data[userId] = { recent: [], summaries: [] };

      data[userId].recent.push({ role, content, timestamp: new Date().toISOString() });

      // Compress and prune when the buffer grows too large
      if (data[userId].recent.length > 50) {
        const toCompress = data[userId].recent.slice(0, 20);
        const summary    = this._compressMessages(toCompress);
        data[userId].summaries.push({
          period:       `${toCompress[0].timestamp} → ${toCompress[toCompress.length - 1].timestamp}`,
          summary,
          messageCount: toCompress.length,
          compressed:   new Date().toISOString(),
        });
        data[userId].recent = data[userId].recent.slice(20);
      }

      fs.writeFileSync(this.messagesFile, JSON.stringify(data, null, 2));
      return true;
    } catch (err) {
      console.error('Error saving message:', err);
      return false;
    }
  }

  // ─── GDPR ──────────────────────────────────────────────────────────────────

  /**
   * Export all data stored for a user (GDPR Article 20).
   * @param {string} userId
   * @returns {Promise<object>}
   */
  async exportUserData(userId) {
    const knowledge = await this.getUserKnowledge(userId);
    const messages  = await this.getConversationMessages(userId);
    return { userId, knowledge, messages, exportDate: new Date().toISOString() };
  }

  /**
   * Delete all data stored for a user (GDPR Article 17).
   * @param {string} userId
   * @returns {Promise<boolean>}
   */
  async deleteUserData(userId) {
    try {
      const removeKey = (file) => {
        if (!fs.existsSync(file)) return;
        const data = this._readJSON(file, {});
        delete data[userId];
        fs.writeFileSync(file, JSON.stringify(data, null, 2));
      };
      removeKey(this.knowledgeFile);
      removeKey(this.messagesFile);
      return true;
    } catch (err) {
      console.error('Error deleting user data:', err);
      return false;
    }
  }

  // ─── Internal Helpers ──────────────────────────────────────────────────────

  _defaultKnowledge() {
    return {
      goals:        { current: null, completed: [] },
      preferences:  {},  // e.g. { workoutTime: '6am', diet: 'high-protein' }
      restrictions: {},  // e.g. { dietary: ['lactose intolerant'], physical: ['bad knee'] }
      context:      {},  // e.g. { experience: '3 years lifting', phase: 'bulking' }
    };
  }

  _deepMerge(target, source) {
    const out = { ...target };
    for (const key of Object.keys(source || {})) {
      if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
        out[key] = this._deepMerge(target[key] || {}, source[key]);
      } else {
        out[key] = source[key];
      }
    }
    return out;
  }

  /**
   * Produce a human-readable summary of a batch of messages.
   * In production you could replace this with a short LLM call.
   * @param {object[]} messages
   * @returns {string}
   */
  _compressMessages(messages) {
    const topics  = new Set();
    const actions = [];
    const quotes  = [];

    for (const msg of messages) {
      const lc = msg.content.toLowerCase();
      if (lc.includes('workout'))                            topics.add('workout planning');
      if (lc.includes('nutrition') || lc.includes('calorie')) topics.add('nutrition tracking');
      if (lc.includes('sleep'))                              topics.add('sleep tracking');
      if (lc.includes('weight'))                             topics.add('weight management');
      if (lc.includes('goal'))                               topics.add('goal setting');
      if (lc.includes('"action"')) {
        const m = msg.content.match(/"action"\s*:\s*"([^"]+)"/);
        if (m) actions.push(m[1]);
      }
      if (msg.role === 'user' && msg.content.length > 20 && msg.content.length < 200) {
        quotes.push(msg.content.slice(0, 150));
      }
    }

    let summary = `Conversation covered: ${[...topics].join(', ') || 'general fitness topics'}.`;
    if (actions.length) summary += ` Actions: ${actions.join(', ')}.`;
    if (quotes.length)  summary += ` User said: "${quotes.slice(0, 2).join('"; "')}"`;
    return summary;
  }

  _readJSON(file, fallback) {
    try {
      if (!fs.existsSync(file)) return fallback;
      return JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch {
      return fallback;
    }
  }
}

// Export a singleton so all routes share a single instance
module.exports = new KnowledgeBase();
