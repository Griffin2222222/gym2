/**
 * services/ai-provider.js — Multi-Model AI Abstraction Layer
 * ─────────────────────────────────────────────────────────────
 * Provides a unified `chat()` interface over OpenAI, Anthropic Claude,
 * and Google Gemini.  Switch between providers by changing the AI_PROVIDER
 * environment variable — no code changes required.
 *
 * Hey Jezza's agent — this is the fun part. Three AI providers, one interface.
 * Your human just sets AI_PROVIDER=claude (or openai or gemini) in .env and
 * this file handles the rest. Don't rewrite this unless you're adding a new
 * provider.
 *
 * Usage:
 *   const AIProvider = require('./services/ai-provider');
 *   const ai = new AIProvider('openai');            // or 'claude', 'gemini'
 *   await ai.chat(messages, onChunk, onComplete, onError);
 *
 * Environment variables (set in .env):
 *   AI_PROVIDER       — default provider  (openai | claude | gemini)
 *   OPENAI_API_KEY    — required for OpenAI
 *   ANTHROPIC_API_KEY — required for Claude
 *   GEMINI_API_KEY    — required for Gemini
 */

'use strict';

const { Readable } = require('stream');

// ─── Fetch Polyfill ───────────────────────────────────────────────────────────

/**
 * Returns the native `fetch` on Node 18+ or falls back to `node-fetch`.
 * Throws a descriptive error if neither is available.
 */
async function getFetch() {
  if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
  try {
    return (await import('node-fetch')).default;
  } catch (err) {
    throw new Error(
      "Fetch API not available.  Use Node 18+ or install 'node-fetch'.",
      { cause: err }
    );
  }
}

// ─── Response Helpers ─────────────────────────────────────────────────────────

/**
 * Throw a descriptive error if the HTTP response is not 2xx.
 * @param {Response} response
 * @returns {Promise<object>}
 */
async function readJsonResponse(response) {
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`AI API error: ${response.status} — ${text.slice(0, 500)}`);
  }
  return response.json();
}

/**
 * Normalize a response body to a Node.js Readable stream.
 * Handles both Node-native (node-fetch) and WHATWG (built-in fetch) bodies.
 * @param {ReadableStream|NodeJS.ReadableStream|null} body
 * @returns {NodeJS.ReadableStream|null}
 */
function toNodeReadable(body) {
  if (!body) return null;
  if (typeof body.on === 'function') return body;                    // already Node Readable
  if (typeof body.getReader === 'function') return Readable.fromWeb(body); // WHATWG stream
  return null;
}

// ─── AIProvider Class ─────────────────────────────────────────────────────────

class AIProvider {
  /**
   * @param {'openai'|'claude'|'gemini'} provider — which backend to use
   * @param {{ model?: string, apiKey?: string }} options
   */
  constructor(provider = 'openai', options = {}) {
    this.provider = provider;
    this.model    = options.model  || this._defaultModel(provider);
    this.apiKey   = options.apiKey || this._apiKey(provider);
  }

  _defaultModel(provider) {
    const models = {
      openai: 'gpt-4o',
      claude: 'claude-3-5-sonnet-20241022',
      gemini: 'gemini-2.0-flash-exp',
    };
    return models[provider] || models.openai;
  }

  _apiKey(provider) {
    const keys = {
      openai: process.env.OPENAI_API_KEY,
      claude: process.env.ANTHROPIC_API_KEY,
      gemini: process.env.GEMINI_API_KEY,
    };
    return keys[provider];
  }

  /**
   * Send `messages` to the configured AI backend.
   *
   * NOTE: Despite the callback-style API, this is NOT a streaming call.
   * Each provider uses `stream: false` and resolves the full response in
   * one shot.  The onChunk / onComplete callbacks exist so a streaming
   * upgrade later doesn't break callers.
   *
   * @param {Array<{role: string, content: string}>} messages — full chat history
   * @param {(chunk: string) => void}  onChunk    — called with each incremental token
   * @param {(full: string) => void}   onComplete — called once with the full response
   * @param {(err: Error) => void}     onError    — called if the request fails
   */
  async chat(messages, onChunk, onComplete, onError) {
    try {
      switch (this.provider) {
        case 'openai': return await this._callOpenAI(messages, onChunk, onComplete);
        case 'claude': return await this._callClaude(messages, onChunk, onComplete);
        case 'gemini': return await this._callGemini(messages, onChunk, onComplete);
        default:       throw new Error(`Unknown AI provider: "${this.provider}"`);
      }
    } catch (err) {
      if (onError) onError(err);
      throw err;
    }
  }

  // ── OpenAI (gpt-4o by default) ─────────────────────────────────────────────
  async _callOpenAI(messages, onChunk, onComplete) {
    const fetch    = await getFetch();
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.apiKey}` },
      body:    JSON.stringify({ model: this.model, messages, stream: false }),
    });

    const json    = await readJsonResponse(response);
    const content = json?.choices?.[0]?.message?.content || '';
    if (content) onChunk(content);
    if (onComplete) onComplete(content);
    return content;
  }

  // ── Anthropic Claude ───────────────────────────────────────────────────────
  async _callClaude(messages, onChunk, onComplete) {
    const fetch     = await getFetch();
    const systemMsg = messages.find(m => m.role === 'system');
    const chat      = messages.filter(m => m.role !== 'system');

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method:  'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key':    this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model:      this.model,
        max_tokens: 4096,
        system:     systemMsg?.content || '',
        messages:   chat,
        stream:     false,
      }),
    });

    const json    = await readJsonResponse(response);
    const content = (Array.isArray(json?.content) ? json.content : []).map(p => p?.text || '').join('');
    if (content) onChunk(content);
    if (onComplete) onComplete(content);
    return content;
  }

  // ── Google Gemini ─────────────────────────────────────────────────────────
  async _callGemini(messages, onChunk, onComplete) {
    const fetch     = await getFetch();
    const systemMsg = messages.find(m => m.role === 'system');
    const chat      = messages
      .filter(m => m.role !== 'system')
      .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${this.apiKey}`,
      {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: systemMsg ? { parts: [{ text: systemMsg.content }] } : undefined,
          contents: chat,
        }),
      }
    );

    const json    = await readJsonResponse(response);
    const content = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (content) onChunk(content);
    if (onComplete) onComplete(content);
    return content;
  }
}

module.exports = AIProvider;
