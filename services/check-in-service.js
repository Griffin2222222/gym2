/**
 * services/check-in-service.js — Gym Visit Tracking
 * ───────────────────────────────────────────────────
 * Records every gym visit for every member.  Three sources of check-in exist:
 *
 *   'workout'  — automatically called by routes/workouts.js when a session starts
 *   'manual'   — gym staff manually checks a member in at the front desk
 *   'tag-scan' — member taps a physical NFC / barcode tag at the door
 *
 * Check-in records are stored in data/check-ins.json.
 *
 * ── Check-in record schema ────────────────────────────────────────────────────
 *
 *   {
 *     id:               'checkin_<timestamp>_<random>',
 *     user_id:          String,
 *     gym_id:           String,
 *     check_in_time:    ISO string,
 *     check_out_time:   ISO string | null,
 *     duration_minutes: Number   | null,   // filled on check-out
 *     source:           'workout' | 'manual' | 'tag-scan',
 *     gym_tag_id:       String   | null,   // only for tag-scan
 *     created_at:       ISO string
 *   }
 *
 * ── How it integrates with workouts ──────────────────────────────────────────
 *
 *   In routes/workouts.js POST /api/log-workout:
 *     const checkInService = require('../services/check-in-service');
 *     checkInService.checkIn(req.user.id, req.user.gym_id, new Date().toISOString());
 *     // ... save workout ...
 *     checkInService.checkOut(req.user.id, new Date().toISOString());
 *
 * ── How gym owners use this data ─────────────────────────────────────────────
 *
 *   GET /api/gym-owner/check-ins      → getGymCheckIns(gymId, filters)
 *   GET /api/gym-owner/stats          → getGymStats(gymId)  (peak hours etc.)
 *   GET /api/member/check-ins         → getUserCheckIns(userId)
 *
 * ── AI AGENT — IMPLEMENTATION GUIDE ─────────────────────────────────────────
 *
 *   All methods below have TODO markers.  Implement them top-to-bottom.
 *   Key patterns:
 *
 *   EXAMPLE — checkIn():
 *     checkIn(userId, gymId, time = new Date().toISOString()) {
 *       const records = this._read();
 *       const record = {
 *         id:             `checkin_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
 *         user_id:        userId,
 *         gym_id:         gymId,
 *         check_in_time:  time,
 *         check_out_time: null,
 *         duration_minutes: null,
 *         source:         'workout',
 *         created_at:     new Date().toISOString(),
 *       };
 *       records.push(record);
 *       this._write(records);
 *       return record;
 *     }
 *
 *   EXAMPLE — checkOut():
 *     checkOut(userId, time = new Date().toISOString()) {
 *       const records = this._read();
 *       // find the most recent open check-in for this user
 *       const open = records
 *         .filter(r => r.user_id === userId && !r.check_out_time)
 *         .sort((a, b) => new Date(b.check_in_time) - new Date(a.check_in_time))[0];
 *       if (!open) return null;
 *       const idx = records.findIndex(r => r.id === open.id);
 *       records[idx].check_out_time    = time;
 *       records[idx].duration_minutes  = Math.round((new Date(time) - new Date(open.check_in_time)) / 60000);
 *       this._write(records);
 *       return records[idx];
 *     }
 */

'use strict';

const fs   = require('fs');
const path = require('path');

class CheckInService {
  constructor(dataDir = path.join(__dirname, '..', 'data')) {
    this.dataDir       = dataDir;
    this.checkInsFile  = path.join(dataDir, 'check-ins.json');
    fs.mkdirSync(dataDir, { recursive: true });
    if (!fs.existsSync(this.checkInsFile)) fs.writeFileSync(this.checkInsFile, '[]');
  }

  // ─── Core Check-In / Check-Out ────────────────────────────────────────────

  /**
   * Create an open check-in record (source = 'workout').
   * Called automatically when a workout session starts.
   * @param {string} userId
   * @param {string} gymId
   * @param {string} [time] ISO timestamp (defaults to now)
   * @returns {object} check-in record
   *
   * AI AGENT: see EXAMPLE in header above.
   */
  checkIn(userId, gymId, time = new Date().toISOString()) {
    // TODO
    throw new Error('CheckInService.checkIn() not yet implemented');
  }

  /**
   * Close the most recent open check-in for a user (calculate duration).
   * @param {string} userId
   * @param {string} [time] ISO timestamp
   * @returns {object|null} updated record, or null if no open check-in found
   *
   * AI AGENT: see EXAMPLE in header above.
   */
  checkOut(userId, time = new Date().toISOString()) {
    // TODO
    throw new Error('CheckInService.checkOut() not yet implemented');
  }

  /**
   * Manual check-in from front desk (source = 'manual').
   * AI AGENT: same as checkIn() but source = 'manual'.
   */
  manualCheckIn(userId, gymId) {
    // TODO
    throw new Error('CheckInService.manualCheckIn() not yet implemented');
  }

  /**
   * Check in via physical NFC / barcode tag scan (source = 'tag-scan').
   *
   * AI AGENT: look up `gymTagId` in users.json to find the user,
   *           then call this.checkIn(user.id, gymId).
   *           The user.gym_tag_id field is set by PUT /api/gym-owner/members/:id.
   *
   * @param {string} gymTagId — physical tag identifier
   * @param {string} gymId
   * @returns {object} check-in record
   * @throws if tag not found
   */
  tagCheckIn(gymTagId, gymId) {
    // TODO
    throw new Error('CheckInService.tagCheckIn() not yet implemented');
  }

  // ─── Queries ──────────────────────────────────────────────────────────────

  /**
   * Get all check-ins for a gym, newest first.
   * @param {string} gymId
   * @param {{ userId?: string, startDate?: string, endDate?: string }} filters
   * @returns {object[]}
   *
   * AI AGENT: filter this._read() by gymId, then by each filter if provided.
   *           Parse dates with new Date() for comparisons.
   */
  getGymCheckIns(gymId, filters = {}) {
    // TODO
    return [];
  }

  /**
   * Aggregate stats for the gym owner dashboard.
   * @param {string} gymId
   * @returns {{
   *   total_check_ins: number,
   *   today_check_ins: number,
   *   peak_hours: Array<{ hour: number, count: number }>,
   *   avg_duration_minutes: number
   * }}
   *
   * AI AGENT:
   *   - today_check_ins: filter by check_in_time >= midnight today
   *   - peak_hours: group by new Date(check_in_time).getHours(), sort desc, take top 3
   *   - avg_duration_minutes: average of records where duration_minutes is set
   */
  getGymStats(gymId) {
    // TODO
    return { total_check_ins: 0, today_check_ins: 0, peak_hours: [], avg_duration_minutes: 0 };
  }

  /**
   * Get a user's recent check-ins (for their personal history view).
   * @param {string} userId
   * @param {number} [limit]
   * @returns {object[]}
   */
  getUserCheckIns(userId, limit = 10) {
    return this._read()
      .filter(r => r.user_id === userId)
      .sort((a, b) => new Date(b.check_in_time) - new Date(a.check_in_time))
      .slice(0, limit);
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  _read() {
    try { return JSON.parse(fs.readFileSync(this.checkInsFile, 'utf-8')); } catch { return []; }
  }

  _write(data) {
    fs.writeFileSync(this.checkInsFile, JSON.stringify(data, null, 2));
  }
}

module.exports = new CheckInService();
