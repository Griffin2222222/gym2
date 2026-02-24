/**
 * services/auth-service.js — Multi-Tenant Authentication
 * ─────────────────────────────────────────────────────────
 * Handles user accounts, password hashing, sessions, and role-based access for
 * a multi-tenant gym platform.  Three roles exist:
 *
 *   gym_owner — can manage members, trainers, equipment, and view analytics
 *   trainer   — can view and coach their assigned members
 *   member    — can log workouts, nutrition, sleep etc. (the default app user)
 *
 * ⚠️  THIS ENTIRE FILE IS STUBBED.  Every method throws "not yet implemented".
 * Read the JSDoc and implementation guides below, then build it out.
 * Hey Jezza — this is the first thing you need to implement if you want
 * multi-user support. The guide is thorough. Let your AI agent cook.
 *
 * Data files (all in data/):
 *   users.json    — all user accounts across all gyms
 *   gyms.json     — gym records (one per owner at minimum)
 *   sessions.json — active session tokens (if not using express-session)
 *
 * ── How authentication works in the full implementation ───────────────────────
 *
 *   1. Gym owner signs up → createGymOwner() → creates gym record + owner user
 *   2. Owner adds members → createMember()   → member linked to gym by gym_id
 *   3. Member logs in     → verifyUser()     → returns user object (no password)
 *   4. Every request carries a session cookie (express-session + passport) or
 *      a JWT.  The middleware (see routes/auth.js) reads req.user and injects
 *      it so downstream routes can do:
 *        const { role, gym_id, id } = req.user;
 *
 * ── Dependencies to install ───────────────────────────────────────────────────
 *
 *   npm install bcrypt express-session passport passport-local
 *   # or for JWT-based auth:
 *   npm install bcrypt jsonwebtoken
 *
 * ── AI AGENT — IMPLEMENTATION GUIDE ─────────────────────────────────────────
 *
 *   The class scaffold below is complete.  To implement:
 *
 *   1. Install bcrypt: `npm install bcrypt`
 *   2. Fill in every method marked // TODO
 *   3. Use the example implementations in the comments as a guide
 *   4. Wire up routes in routes/auth.js
 *   5. Add `requireAuth` and `requireRole` middleware to protected routes
 *
 *   EXAMPLE — verifyUser pattern:
 *     async verifyUser(email, password) {
 *       const users = this._readJSON(this.usersFile, []);
 *       const user = users.find(u => u.email === email && u.active);
 *       if (!user) return null;
 *       const ok = await bcrypt.compare(password, user.password);
 *       if (!ok) return null;
 *       const { password: _, ...safe } = user;   // never return the hash
 *       return safe;
 *     }
 *
 *   EXAMPLE — createGymOwner pattern:
 *     async createGymOwner(email, password, gymName, location) {
 *       const users = this._readJSON(this.usersFile, []);
 *       if (users.find(u => u.email === email)) throw new Error('Email taken');
 *       const gym   = await this.createGym({ name: gymName, location });
 *       const hash  = await bcrypt.hash(password, 10);
 *       const user  = {
 *         id:         crypto.randomBytes(16).toString('hex'),
 *         email, password: hash,
 *         role:       'gym_owner',
 *         gym_id:     gym.id,
 *         created_at: new Date().toISOString(),
 *         active:     true,
 *       };
 *       users.push(user);
 *       this._writeJSON(this.usersFile, users);
 *       return { user: this._safe(user), gym };
 *     }
 */

'use strict';

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');

// AI AGENT: uncomment after running `npm install bcrypt`
// const bcrypt = require('bcrypt');

class AuthService {
  /**
   * @param {string} dataDir — path to the data/ directory
   */
  constructor(dataDir = path.join(__dirname, '..', 'data')) {
    this.dataDir      = dataDir;
    this.usersFile    = path.join(dataDir, 'users.json');
    this.gymsFile     = path.join(dataDir, 'gyms.json');
    this.sessionsFile = path.join(dataDir, 'sessions.json');
    this._ensureFiles();
  }

  // ─── Gym Management ────────────────────────────────────────────────────────

  /**
   * Create a new gym record (called during owner registration).
   * @param {{ name: string, location?: string }} gymData
   * @returns {object} gym record
   *
   * AI AGENT: implement using the pattern in the file header above.
   */
  async createGym(gymData) {
    // TODO: read gyms.json, build a gym object with crypto.randomBytes id,
    //       push it, write back, return the new gym.
    //
    // Gym schema:
    // {
    //   id:         String (16-byte hex),
    //   name:       String,
    //   location:   String,
    //   created_at: ISO string,
    //   settings: {
    //     primary_color:   '#c9a227',
    //     secondary_color: '#1a1a1a',
    //     logo_url:        ''
    //   }
    // }
    throw new Error('AuthService.createGym() not yet implemented');
  }

  /** @returns {object|null} gym or null */
  getGym(gymId) {
    return this._readJSON(this.gymsFile, []).find(g => g.id === gymId) || null;
  }

  /** Deep-merge updates into the gym record. */
  updateGym(gymId, updates) {
    // TODO: find by id, merge, write back, return updated gym
    throw new Error('AuthService.updateGym() not yet implemented');
  }

  // ─── Account Creation ─────────────────────────────────────────────────────

  /**
   * Register a new gym owner and their gym.
   * @returns {{ user: object, gym: object }}
   *
   * AI AGENT: see createGymOwner example in the file header.
   */
  async createGymOwner(email, password, gymName, gymLocation = '') {
    // TODO
    throw new Error('AuthService.createGymOwner() not yet implemented');
  }

  /**
   * Add a member to an existing gym.
   *
   * User schema:
   * {
   *   id:          String,
   *   email:       String,
   *   password:    String (bcrypt hash — never expose this),
   *   name:        String,
   *   role:        'member' | 'trainer' | 'gym_owner',
   *   gym_id:      String,
   *   created_at:  ISO string,
   *   active:      Boolean,
   *   gym_tag_id:  String   (optional — for physical NFC/barcode check-in),
   *   metadata:    Object   (any extra fields the owner wants to store)
   * }
   *
   * AI AGENT: same pattern as createGymOwner but role='member', no gym creation.
   */
  async createMember(gymId, email, password, name, metadata = {}) {
    // TODO
    throw new Error('AuthService.createMember() not yet implemented');
  }

  /**
   * Add a trainer to an existing gym.
   * Role = 'trainer'.  Same schema as member plus `assigned_members: []`.
   */
  async createTrainer(gymId, email, password, name) {
    // TODO
    throw new Error('AuthService.createTrainer() not yet implemented');
  }

  // ─── Authentication ────────────────────────────────────────────────────────

  /**
   * Verify email + password.  Returns user object (no password) or null.
   *
   * AI AGENT: see verifyUser example in the file header.
   */
  async verifyUser(email, password) {
    // TODO
    throw new Error('AuthService.verifyUser() not yet implemented');
  }

  // ─── Queries ──────────────────────────────────────────────────────────────

  /** @returns {object|null} user (no password field) */
  getUserById(userId) {
    const u = this._readJSON(this.usersFile, []).find(u => u.id === userId);
    return u ? this._safe(u) : null;
  }

  /** @returns {object[]} members for a gym (no passwords) */
  getGymMembers(gymId) {
    return this._readJSON(this.usersFile, [])
      .filter(u => u.gym_id === gymId && u.role === 'member')
      .map(u => this._safe(u));
  }

  /** @returns {object[]} trainers for a gym (no passwords) */
  getGymTrainers(gymId) {
    return this._readJSON(this.usersFile, [])
      .filter(u => u.gym_id === gymId && u.role === 'trainer')
      .map(u => this._safe(u));
  }

  // ─── Trainer Assignment ───────────────────────────────────────────────────

  /**
   * Link a member to a trainer's assigned_members list.
   * AI AGENT: find trainer by id, push memberId into assigned_members[], write.
   */
  assignMemberToTrainer(trainerId, memberId) {
    // TODO
    throw new Error('AuthService.assignMemberToTrainer() not yet implemented');
  }

  getTrainerMembers(trainerId) {
    const users    = this._readJSON(this.usersFile, []);
    const trainer  = users.find(u => u.id === trainerId && u.role === 'trainer');
    if (!trainer?.assigned_members?.length) return [];
    return users
      .filter(u => trainer.assigned_members.includes(u.id))
      .map(u => this._safe(u));
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** Strip the password hash before returning a user object */
  _safe({ password, ...rest }) { return rest; }

  _readJSON(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return fallback; }
  }

  _writeJSON(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  }

  _ensureFiles() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    for (const f of [this.usersFile, this.gymsFile]) {
      if (!fs.existsSync(f)) this._writeJSON(f, []);
    }
    if (!fs.existsSync(this.sessionsFile)) this._writeJSON(this.sessionsFile, {});
  }
}

// Export a singleton
module.exports = new AuthService();
