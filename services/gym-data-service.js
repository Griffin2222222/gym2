/**
 * services/gym-data-service.js — Gym Business Data Layer
 * ────────────────────────────────────────────────────────
 * Manages gym-scoped data that the GYM OWNER cares about, as distinct from the
 * personal fitness data each MEMBER tracks.  All files live in gym-data/:
 *
 *   gym-data/equipment.json   — inventory of every piece of equipment
 *   gym-data/gym-profile.json — name, logo, brand colours
 *   gym-data/usage-stats.json — hourly visit counts + per-equipment use counts
 *
 * For per-user member records (login credentials, roles) see services/auth-service.js.
 * For check-in history see services/check-in-service.js.
 *
 * ── Equipment record schema ───────────────────────────────────────────────────
 *
 *   {
 *     id:          String (8-byte hex),
 *     name:        String,            // e.g. 'Leg Press'
 *     category:    String,            // 'cardio' | 'strength' | 'free-weights' | 'stretching' | 'other'
 *     description: String,
 *     photo_url:   String,            // URL or relative path to image
 *     video_url:   String,            // optional tutorial video
 *     notes:       String,            // maintenance notes etc.
 *     usage_count: Number,
 *     last_used:   ISO string | null,
 *     created_at:  ISO string,
 *     updated_at:  ISO string | null
 *   }
 *
 * ── Usage stats schema ────────────────────────────────────────────────────────
 *
 *   {
 *     hourly:         { '6': 42, '7': 87, ... },   // keyed by hour-of-day (0-23)
 *     equipmentUsage: { '<equipment_id>': 17, ... } // total use counts
 *   }
 *
 * ── Gym profile schema ────────────────────────────────────────────────────────
 *
 *   {
 *     name:            String,
 *     location:        String,
 *     logo_url:        String,
 *     primary_color:   String,   // hex colour, default '#c9a227'
 *     secondary_color: String,   // hex colour, default '#1a1a1a'
 *     contact_email:   String,
 *     phone:           String,
 *     website:         String
 *   }
 *
 * ── AI AGENT — IMPLEMENTATION GUIDE ─────────────────────────────────────────
 *
 *   The patterns are simple: read JSON array, push/splice, write back.
 *   Every method is scaffolded; just fill in the TODOs.
 *
 *   EXAMPLE — addEquipment():
 *     addEquipment(data) {
 *       const all = this._read(this.equipmentFile, []);
 *       const item = {
 *         id:          crypto.randomBytes(8).toString('hex'),
 *         name:        data.name,
 *         category:    data.category    || 'other',
 *         description: data.description || '',
 *         photo_url:   data.photo_url   || '',
 *         video_url:   data.video_url   || '',
 *         notes:       data.notes       || '',
 *         usage_count: 0,
 *         last_used:   null,
 *         created_at:  new Date().toISOString(),
 *         updated_at:  null,
 *       };
 *       all.push(item);
 *       this._write(this.equipmentFile, all);
 *       return item;
 *     }
 *
 *   EXAMPLE — getDashboardStats():
 *     getDashboardStats() {
 *       const equipment = this.getAllEquipment();
 *       const stats     = this._read(this.usageFile, { hourly: {}, equipmentUsage: {} });
 *       const today     = new Date().toISOString().split('T')[0];
 *       // "active today" would need check-in data — wire in check-in-service if needed
 *       return {
 *         totalEquipment:  equipment.length,
 *         topEquipment:    this.getMostUsedEquipment(5),
 *         peakHour:        this.getPeakHours()[0] || null,
 *       };
 *     }
 */

'use strict';

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');

class GymDataService {
  constructor(dataDir = path.join(__dirname, '..', 'gym-data')) {
    this.dataDir       = dataDir;
    this.equipmentFile = path.join(dataDir, 'equipment.json');
    this.profileFile   = path.join(dataDir, 'gym-profile.json');
    this.usageFile     = path.join(dataDir, 'usage-stats.json');
    this._ensureFiles();
  }

  // ─── Equipment ─────────────────────────────────────────────────────────────

  getAllEquipment() {
    return this._read(this.equipmentFile, []);
  }

  /**
   * Add a new piece of equipment.
   * AI AGENT: see EXAMPLE in file header above.
   */
  addEquipment(data) {
    // TODO
    throw new Error('GymDataService.addEquipment() not yet implemented');
  }

  /**
   * Update fields on an equipment record.
   * AI AGENT: findIndex by id, spread updates + updated_at, write, return item.
   */
  updateEquipment(id, updates) {
    // TODO
    throw new Error('GymDataService.updateEquipment() not yet implemented');
  }

  deleteEquipment(id) {
    const all = this.getAllEquipment().filter(e => e.id !== id);
    this._write(this.equipmentFile, all);
    return true;
  }

  // ─── Usage Tracking ───────────────────────────────────────────────────────

  /**
   * Increment the hourly visit count for the current hour.
   * Called by check-in-service or directly from the workout route.
   *
   * AI AGENT:
   *   const stats = this._read(this.usageFile, { hourly: {}, equipmentUsage: {} });
   *   const hour  = String(new Date().getHours());
   *   stats.hourly[hour] = (stats.hourly[hour] || 0) + 1;
   *   this._write(this.usageFile, stats);
   */
  recordVisit() {
    // TODO
    throw new Error('GymDataService.recordVisit() not yet implemented');
  }

  /**
   * Increment the use counter for a specific equipment item.
   * @param {string} equipmentId
   *
   * AI AGENT: update stats.equipmentUsage[equipmentId] and call
   *           this.updateEquipment(id, { usage_count: newCount, last_used: now }).
   */
  recordEquipmentUse(equipmentId) {
    // TODO
    throw new Error('GymDataService.recordEquipmentUse() not yet implemented');
  }

  /**
   * Returns hourly visit counts sorted by count descending.
   * @returns {Array<{ hour: number, count: number }>}
   */
  getPeakHours() {
    const stats = this._read(this.usageFile, { hourly: {} });
    return Object.entries(stats.hourly)
      .map(([h, c]) => ({ hour: parseInt(h), count: c }))
      .sort((a, b) => b.count - a.count);
  }

  /**
   * @param {number} [limit]
   * @returns {object[]} equipment sorted by usage_count desc
   */
  getMostUsedEquipment(limit = 5) {
    return this.getAllEquipment()
      .sort((a, b) => (b.usage_count || 0) - (a.usage_count || 0))
      .slice(0, limit);
  }

  /**
   * @param {number} [limit]
   * @returns {object[]} equipment sorted by usage_count asc (candidates for removal)
   */
  getLeastUsedEquipment(limit = 5) {
    return this.getAllEquipment()
      .sort((a, b) => (a.usage_count || 0) - (b.usage_count || 0))
      .slice(0, limit);
  }

  // ─── Gym Profile ──────────────────────────────────────────────────────────

  getProfile() {
    return this._read(this.profileFile, {
      name: 'My Gym', location: '', logo_url: '',
      primary_color: '#c9a227', secondary_color: '#1a1a1a',
    });
  }

  updateProfile(updates) {
    const updated = { ...this.getProfile(), ...updates };
    this._write(this.profileFile, updated);
    return updated;
  }

  // ─── Dashboard Summary ────────────────────────────────────────────────────

  /**
   * Single call to power the gym owner dashboard overview card.
   * AI AGENT: see getDashboardStats() EXAMPLE in file header above.
   * Wire in check-in-service.getGymStats(gymId) for live check-in numbers.
   *
   * Expected return shape:
   * {
   *   totalEquipment:     number,
   *   categoryBreakdown:  { cardio: 3, strength: 12, ... },
   *   topEquipment:       equipment[],
   *   leastUsed:          equipment[],
   *   peakHours:          { hour, count }[],
   * }
   */
  getDashboardStats() {
    // TODO
    const equipment = this.getAllEquipment();
    const categories = {};
    for (const e of equipment) {
      const c = e.category || 'other';
      categories[c] = (categories[c] || 0) + 1;
    }
    return {
      totalEquipment:    equipment.length,
      categoryBreakdown: categories,
      topEquipment:      this.getMostUsedEquipment(5),
      leastUsed:         this.getLeastUsedEquipment(3),
      peakHours:         this.getPeakHours().slice(0, 5),
    };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  _ensureFiles() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (!fs.existsSync(this.equipmentFile)) this._write(this.equipmentFile, []);
    if (!fs.existsSync(this.usageFile))     this._write(this.usageFile, { hourly: {}, equipmentUsage: {} });
    if (!fs.existsSync(this.profileFile))   this._write(this.profileFile, { name: 'My Gym', primary_color: '#c9a227' });
  }

  _read(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return fallback; }
  }

  _write(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  }
}

module.exports = new GymDataService();
