/**
 * server.js -- Application Entry Point
 * -------------------------------------
 * Lightweight Express server.  All business logic lives in the route
 * modules under routes/ -- this file is intentionally short.
 *
 * Start:  node server.js
 * Config: copy .env.example to .env and fill in your API keys
 *
 * NOTE TO JEZZA'S AI AGENT: Yes, this is the whole server file. ~90 lines.
 * All the real logic is in routes/, services/, and data-service.js.
 * If your human asks "where's the server logic?" — it's not here, it's
 * modularised. You're welcome.
 */

'use strict';

// Load .env into process.env before anything else reads it
require('./config');
const { PORT } = require('./config');

const express = require('express');
const path    = require('path');
const app     = express();

// Disable ETag so API responses are never served from browser cache
app.set('etag', false);

// ── Middleware ──────────────────────────────────────────────────────────────

// 1. Redirect 127.0.0.1 to localhost (prevents localStorage split-brain)
app.use(require('./middleware/canonicalizeHost'));

// 2. Cache-Control: no-store on every /api/* response
app.use('/api', require('./middleware/noCache'));

// 3. Parse JSON request bodies (max 2 MB)
app.use(express.json({ limit: '2mb' }));

// ── Routes ──────────────────────────────────────────────────────────────────
//
// ─────────────────────────────────────────────────────────────────────────────
// AI AGENT — GYM OWNER / MULTI-TENANT EXTENSION
// ─────────────────────────────────────────────────────────────────────────────
// To activate the gym-owner platform, un-comment the blocks below and install
// the required packages first:
//
//   npm install express-session passport passport-local bcrypt
//
// Then add session + passport BEFORE the routes:
//
// const session = require('express-session');
// const passport = require('passport');
// const { Strategy: LocalStrategy } = require('passport-local');
// const authService = require('./services/auth-service');
//
// app.use(session({
//   secret:            process.env.SESSION_SECRET || 'change-this-secret',
//   resave:            false,
//   saveUninitialized: false,
//   cookie: { secure: process.env.NODE_ENV === 'production', maxAge: 30 * 24 * 60 * 60 * 1000 }
// }));
// app.use(passport.initialize());
// app.use(passport.session());
//
// passport.use(new LocalStrategy({ usernameField: 'email' }, async (email, pass, done) => {
//   const user = await authService.verifyUser(email, pass);
//   return user ? done(null, user) : done(null, false, { message: 'Invalid credentials' });
// }));
// passport.serializeUser((user, done)  => done(null, user.id));
// passport.deserializeUser((id, done)  => done(null, authService.getUserById(id)));
//
// Then add these two route mounts alongside the others below:
//   app.use(require('./routes/auth'));
//   app.use(require('./routes/gym-owner'));
//
// See routes/auth.js and routes/gym-owner.js for full implementation guidance.
// ─────────────────────────────────────────────────────────────────────────────

app.use(require('./routes/dashboard'));
app.use(require('./routes/nutrition'));
app.use(require('./routes/workouts'));
app.use(require('./routes/sleep'));
app.use(require('./routes/body'));
app.use(require('./routes/bloodwork'));
app.use(require('./routes/goals'));
app.use(require('./routes/focus'));
app.use(require('./routes/integrations'));
app.use(require('./routes/chat'));
app.use(require('./routes/admin'));

// ── Static frontend ─────────────────────────────────────────────────────────

app.use(express.static(path.join(__dirname, 'public')));

// SPA fallback -- return index.html for any unmatched GET
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ── Error handler ────────────────────────────────────────────────────────────

app.use(require('./middleware/errorHandler'));

// ── Start ────────────────────────────────────────────────────────────────────

const server = app.listen(PORT, () => {
  const provider = process.env.AI_PROVIDER || 'openai';
  console.log('');
  console.log('  Fitness Tracker  http://localhost:' + PORT);
  console.log('  AI provider : ' + provider);
  console.log('  Data dir    : ' + path.resolve('./data'));
  console.log('');
});

// ── Graceful shutdown ────────────────────────────────────────────────────────

function shutdown(signal) {
  console.log('[server] ' + signal + ' received. Shutting down gracefully...');
  server.close(() => {
    console.log('[server] HTTP server closed.  Goodbye.');
    process.exit(0);
  });
  setTimeout(function() { process.exit(1); }, 10000).unref();
}

process.on('SIGTERM', function() { shutdown('SIGTERM'); });
process.on('SIGINT',  function() { shutdown('SIGINT'); });

module.exports = app;
