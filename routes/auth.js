/**
 * routes/auth.js — Authentication Routes
 * ────────────────────────────────────────
 * Login, signup, logout and session middleware for all user roles.
 *
 * Endpoints:
 *   POST /api/auth/signup/owner    → Register a new gym + owner account
 *   POST /api/auth/signup/member   → Register a member (gym owner only)
 *   POST /api/auth/login           → Authenticate any user, start session
 *   POST /api/auth/logout          → Destroy session
 *   GET  /api/auth/me              → Return current session user (or 401)
 *
 * Middleware exported for use in other routes:
 *   requireAuth        → 401 if not logged in
 *   requireRole(roles) → 403 if user role not in allowed list
 *
 * ── Session setup (add to server.js) ─────────────────────────────────────────
 *
 *   AI AGENT: add these lines to server.js BEFORE app.use(require('./routes/auth')):
 *
 *   const session  = require('express-session');       // npm install express-session
 *   const passport = require('passport');               // npm install passport passport-local
 *   const { Strategy: LocalStrategy } = require('passport-local');
 *   const authService = require('./services/auth-service');
 *
 *   app.use(session({
 *     secret:            process.env.SESSION_SECRET || 'change-this-secret',
 *     resave:            false,
 *     saveUninitialized: false,
 *     cookie: { secure: process.env.NODE_ENV === 'production', maxAge: 30 * 24 * 60 * 60 * 1000 }
 *   }));
 *   app.use(passport.initialize());
 *   app.use(passport.session());
 *
 *   passport.use(new LocalStrategy({ usernameField: 'email' }, async (email, pass, done) => {
 *     const user = await authService.verifyUser(email, pass);
 *     return user ? done(null, user) : done(null, false, { message: 'Invalid credentials' });
 *   }));
 *   passport.serializeUser((user, done) => done(null, user.id));
 *   passport.deserializeUser((id, done) => done(null, authService.getUserById(id)));
 *
 * ── Frontend login page ───────────────────────────────────────────────────────
 *
 *   Create public/login.html with a form that POSTs to /api/auth/login:
 *
 *   <form id="loginForm">
 *     <input type="email"    name="email"    placeholder="Email"    required>
 *     <input type="password" name="password" placeholder="Password" required>
 *     <button type="submit">Log in</button>
 *   </form>
 *   <script>
 *     document.getElementById('loginForm').addEventListener('submit', async e => {
 *       e.preventDefault();
 *       const res  = await fetch('/api/auth/login', {
 *         method: 'POST',
 *         headers: { 'Content-Type': 'application/json' },
 *         body: JSON.stringify(Object.fromEntries(new FormData(e.target)))
 *       });
 *       const data = await res.json();
 *       if (data.user.role === 'gym_owner') window.location = '/gym-owner-dashboard.html';
 *       else                               window.location = '/';
 *     });
 *   </script>
 *
 * ── AI AGENT — IMPLEMENTATION GUIDE ─────────────────────────────────────────
 *
 *   1. Install dependencies:  npm install express-session passport passport-local
 *   2. Fill in the TODO sections below
 *   3. Update server.js with the session + passport setup shown above
 *   4. Protect other routes by importing { requireAuth, requireRole } from this file:
 *        const { requireAuth, requireRole } = require('./auth');
 *        router.get('/api/gym-owner/members', requireAuth, requireRole(['gym_owner']), handler);
 */

'use strict';

const express     = require('express');
const router      = express.Router();
const authService = require('../services/auth-service');

// ─── Exported Middleware ──────────────────────────────────────────────────────

/**
 * Middleware: block unauthenticated requests.
 *
 * AI AGENT: with passport.js, req.isAuthenticated() returns true if the session
 *           is active.  Without passport, check req.session.userId instead:
 *
 *   function requireAuth(req, res, next) {
 *     if (req.isAuthenticated()) return next();
 *     res.status(401).json({ error: 'Login required' });
 *   }
 */
function requireAuth(req, res, next) {
  // TODO: replace with real passport / session check
  if (req.user || req.session?.userId) return next();
  res.status(401).json({ error: 'Login required' });
}

/**
 * Middleware factory: restrict to specific roles.
 * @param {string[]} roles — e.g. ['gym_owner', 'trainer']
 *
 * AI AGENT:
 *   function requireRole(roles) {
 *     return (req, res, next) => {
 *       if (!req.user) return res.status(401).json({ error: 'Login required' });
 *       if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Forbidden' });
 *       next();
 *     };
 *   }
 */
function requireRole(roles) {
  return (req, res, next) => {
    // TODO: check req.user.role
    next(); // remove this line once requireAuth is real
  };
}

module.exports.requireAuth = requireAuth;
module.exports.requireRole = requireRole;

// ─── Routes ───────────────────────────────────────────────────────────────────

/**
 * POST /api/auth/signup/owner
 * Body: { email, password, gymName, gymLocation? }
 *
 * AI AGENT:
 *   router.post('/api/auth/signup/owner', async (req, res) => {
 *     try {
 *       const { email, password, gymName, gymLocation } = req.body;
 *       const { user, gym } = await authService.createGymOwner(email, password, gymName, gymLocation);
 *       req.login(user, err => {       // passport
 *         if (err) return res.status(500).json({ error: 'Session error' });
 *         res.status(201).json({ user, gym });
 *       });
 *     } catch (err) {
 *       res.status(400).json({ error: err.message });
 *     }
 *   });
 */
router.post('/api/auth/signup/owner', async (req, res) => {
  // TODO
  res.status(501).json({ error: 'Not yet implemented — see routes/auth.js AI AGENT comments' });
});

/**
 * POST /api/auth/signup/member
 * Body: { email, password, name, metadata? }
 * Requires: requireAuth + requireRole(['gym_owner'])
 *
 * AI AGENT: call authService.createMember(req.user.gym_id, email, password, name, metadata)
 */
router.post('/api/auth/signup/member', requireAuth, requireRole(['gym_owner']), async (req, res) => {
  // TODO
  res.status(501).json({ error: 'Not yet implemented — see routes/auth.js AI AGENT comments' });
});

/**
 * POST /api/auth/login
 * Body: { email, password }
 * Response: { user: { id, email, role, gym_id, name } }
 *
 * AI AGENT: use passport.authenticate('local') or manually call authService.verifyUser():
 *
 *   router.post('/api/auth/login', async (req, res) => {
 *     const user = await authService.verifyUser(req.body.email, req.body.password);
 *     if (!user) return res.status(401).json({ error: 'Invalid credentials' });
 *     req.login(user, err => {
 *       if (err) return res.status(500).json({ error: 'Session error' });
 *       res.json({ user });
 *     });
 *   });
 */
router.post('/api/auth/login', async (req, res) => {
  // TODO
  res.status(501).json({ error: 'Not yet implemented — see routes/auth.js AI AGENT comments' });
});

/**
 * POST /api/auth/logout
 *
 * AI AGENT:
 *   router.post('/api/auth/logout', (req, res) => {
 *     req.logout(err => {
 *       if (err) return res.status(500).json({ error: 'Logout failed' });
 *       res.json({ ok: true });
 *     });
 *   });
 */
router.post('/api/auth/logout', (req, res) => {
  // TODO
  res.json({ ok: true });
});

/**
 * GET /api/auth/me
 * Returns the current session user, or 401.
 *
 * AI AGENT:
 *   router.get('/api/auth/me', requireAuth, (req, res) => {
 *     res.json({ user: req.user });
 *   });
 */
router.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user || null });
});

module.exports = router;
module.exports.requireAuth = requireAuth;
module.exports.requireRole = requireRole;
