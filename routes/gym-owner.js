/**
 * routes/gym-owner.js — Gym Owner Management Routes
 * ──────────────────────────────────────────────────
 * All routes here require the user to be logged in with role = 'gym_owner'
 * (or 'trainer' for read-only member paths).
 *
 * Endpoints:
 *
 *   Gym Profile
 *   GET  /api/gym-owner/profile              → get gym name, logo, colours
 *   PUT  /api/gym-owner/profile              → update gym name, logo, colours
 *
 *   Members
 *   GET  /api/gym-owner/members              → list all members in this gym
 *   POST /api/gym-owner/members              → add a new member
 *   PUT  /api/gym-owner/members/:id          → update member (incl. gym_tag_id)
 *   DELETE /api/gym-owner/members/:id        → deactivate member
 *
 *   Trainers
 *   GET  /api/gym-owner/trainers             → list trainers
 *   POST /api/gym-owner/trainers             → add trainer
 *   POST /api/gym-owner/trainers/:id/assign  → assign member to trainer
 *
 *   Equipment
 *   GET  /api/gym-owner/equipment            → list all equipment
 *   POST /api/gym-owner/equipment            → add equipment
 *   PUT  /api/gym-owner/equipment/:id        → edit equipment
 *   DELETE /api/gym-owner/equipment/:id      → remove equipment
 *
 *   Check-ins & Analytics
 *   GET  /api/gym-owner/check-ins            → paginated check-in history
 *   GET  /api/gym-owner/stats                → dashboard KPIs (today, peak hours)
 *   GET  /api/gym-owner/analytics/peak-hours → hourly traffic chart data
 *
 *   AI Coach (gym-owner flavour)
 *   POST /api/gym-owner/chat                 → AI chat with gym business context
 *
 * ── Tag Scan Endpoint ─────────────────────────────────────────────────────────
 *
 *   POST /api/checkin/tag
 *   Body: { gymTagId: 'ABC123' }
 *   Use case: a Raspberry Pi / tablet at the gym door scans a member's NFC card
 *   and hits this endpoint.  No auth required (the tag IS the auth).
 *
 * ── AI AGENT — IMPLEMENTATION GUIDE ─────────────────────────────────────────
 *
 *   Every route is stubbed with a TODO comment and example code.
 *   Work through them in order:
 *     1. Profile GET/PUT  — simplest, no auth complexity
 *     2. Equipment CRUD   — straightforward data operations
 *     3. Members CRUD     — calls authService
 *     4. Check-ins        — calls checkInService
 *     5. AI chat          — calls gymOwnerContext + AIProvider
 *
 *   Auth pattern for all gym-owner routes:
 *     const { requireAuth, requireRole } = require('./auth');
 *     router.get('/api/gym-owner/...', requireAuth, requireRole(['gym_owner']), handler);
 *
 *   Getting the gym_id from the current user:
 *     const gymId = req.user.gym_id;
 *
 *   EXAMPLE — GET /api/gym-owner/members:
 *     router.get('/api/gym-owner/members', requireAuth, requireRole(['gym_owner', 'trainer']), (req, res) => {
 *       const members = authService.getGymMembers(req.user.gym_id);
 *       res.json({ members });
 *     });
 *
 *   EXAMPLE — POST /api/gym-owner/equipment:
 *     router.post('/api/gym-owner/equipment', requireAuth, requireRole(['gym_owner']), (req, res) => {
 *       const item = gymDataService.addEquipment(req.body);
 *       res.status(201).json({ equipment: item });
 *     });
 *
 *   EXAMPLE — POST /api/gym-owner/chat (AI with gym context):
 *     router.post('/api/gym-owner/chat', requireAuth, requireRole(['gym_owner']), async (req, res) => {
 *       const { messages } = req.body;                         // array of { role, content }
 *       const ctx      = await gymOwnerContext.buildContext(req.user.gym_id);
 *       const sysPrompt = gymOwnerContext.getSystemPrompt(ctx);
 *       const history  = [{ role: 'system', content: sysPrompt }, ...messages];
 *       const ai       = new AIProvider(process.env.AI_PROVIDER || 'openai');
 *       let full = '';
 *       res.setHeader('Content-Type', 'text/plain');
 *       await ai.chat(history,
 *         chunk  => { full += chunk; res.write(chunk); },
 *         ()     => {
 *           // parse any JSON action blocks from `full`
 *           const actionMatch = full.match(/```json\s*(\{[\s\S]*?\})\s*```/);
 *           if (actionMatch) gymOwnerContext.processAction(JSON.parse(actionMatch[1]).action, JSON.parse(actionMatch[1]));
 *           res.end();
 *         },
 *         err    => res.status(500).json({ error: err.message })
 *       );
 *     });
 */

'use strict';

const express              = require('express');
const router               = express.Router();
const { requireAuth, requireRole } = require('./auth');
const authService          = require('../services/auth-service');
const gymDataService       = require('../services/gym-data-service');
const checkInService       = require('../services/check-in-service');
const gymOwnerContext      = require('../services/gym-owner-context-manager');
const AIProvider           = require('../services/ai-provider');

// ─── Gym Profile ──────────────────────────────────────────────────────────────

router.get('/api/gym-owner/profile',
  requireAuth, requireRole(['gym_owner']),
  (req, res) => {
    try {
      res.json(gymDataService.getProfile());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

router.put('/api/gym-owner/profile',
  requireAuth, requireRole(['gym_owner']),
  (req, res) => {
    try {
      const updated = gymDataService.updateProfile(req.body);
      res.json({ profile: updated });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

// ─── Members ──────────────────────────────────────────────────────────────────

router.get('/api/gym-owner/members',
  requireAuth, requireRole(['gym_owner', 'trainer']),
  (req, res) => {
    // TODO
    // const members = authService.getGymMembers(req.user.gym_id);
    // res.json({ members });
    res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js AI AGENT comments' });
  }
);

router.post('/api/gym-owner/members',
  requireAuth, requireRole(['gym_owner']),
  async (req, res) => {
    // TODO: destructure req.body, call authService.createMember(...)
    // Body: { email, password, name, metadata? }
    res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js' });
  }
);

router.put('/api/gym-owner/members/:id',
  requireAuth, requireRole(['gym_owner']),
  (req, res) => {
    // TODO: authService.updateUser(req.params.id, req.body)
    // Note: setting gym_tag_id here enables NFC tag check-in for this member
    res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js' });
  }
);

router.delete('/api/gym-owner/members/:id',
  requireAuth, requireRole(['gym_owner']),
  (req, res) => {
    // TODO: authService.deactivateUser(req.params.id)
    res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js' });
  }
);

// ─── Trainers ─────────────────────────────────────────────────────────────────

router.get('/api/gym-owner/trainers',
  requireAuth, requireRole(['gym_owner']),
  (req, res) => {
    // TODO: authService.getGymTrainers(req.user.gym_id)
    res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js' });
  }
);

router.post('/api/gym-owner/trainers',
  requireAuth, requireRole(['gym_owner']),
  async (req, res) => {
    // TODO: authService.createTrainer(req.user.gym_id, email, password, name)
    res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js' });
  }
);

router.post('/api/gym-owner/trainers/:id/assign',
  requireAuth, requireRole(['gym_owner']),
  (req, res) => {
    // Body: { memberId }
    // TODO: authService.assignMemberToTrainer(req.params.id, req.body.memberId)
    res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js' });
  }
);

// ─── Equipment ────────────────────────────────────────────────────────────────

router.get('/api/gym-owner/equipment',
  requireAuth, requireRole(['gym_owner', 'trainer', 'member']),
  (req, res) => {
    try {
      res.json({ equipment: gymDataService.getAllEquipment() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

router.post('/api/gym-owner/equipment',
  requireAuth, requireRole(['gym_owner']),
  (req, res) => {
    // TODO: gymDataService.addEquipment(req.body)
    // Body: { name, category, description?, photo_url?, video_url?, notes? }
    res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js' });
  }
);

router.put('/api/gym-owner/equipment/:id',
  requireAuth, requireRole(['gym_owner']),
  (req, res) => {
    // TODO: gymDataService.updateEquipment(req.params.id, req.body)
    res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js' });
  }
);

router.delete('/api/gym-owner/equipment/:id',
  requireAuth, requireRole(['gym_owner']),
  (req, res) => {
    try {
      gymDataService.deleteEquipment(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

// ─── Check-ins & Analytics ────────────────────────────────────────────────────

router.get('/api/gym-owner/check-ins',
  requireAuth, requireRole(['gym_owner', 'trainer']),
  (req, res) => {
    // Query params: userId, startDate, endDate
    // TODO: checkInService.getGymCheckIns(req.user.gym_id, req.query)
    res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js' });
  }
);

router.get('/api/gym-owner/stats',
  requireAuth, requireRole(['gym_owner']),
  (req, res) => {
    try {
      const equipStats = gymDataService.getDashboardStats();
      res.json({ ok: true, ...equipStats });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

router.get('/api/gym-owner/analytics/peak-hours',
  requireAuth, requireRole(['gym_owner']),
  (req, res) => {
    try {
      res.json({ peakHours: gymDataService.getPeakHours() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

// ─── Tag Scan Check-in (no auth — tag IS the credential) ─────────────────────

/**
 * POST /api/checkin/tag
 * Body: { gymTagId: 'ABC123' }
 *
 * AI AGENT: This endpoint is designed to be called by a door-side device
 * (Raspberry Pi, tablet) that scans NFC cards.  The gymTagId maps to a user
 * via user.gym_tag_id set by PUT /api/gym-owner/members/:id.
 *
 * Implementation:
 *   router.post('/api/checkin/tag', (req, res) => {
 *     try {
 *       const record = checkInService.tagCheckIn(req.body.gymTagId, req.body.gymId);
 *       res.json({ ok: true, record });
 *     } catch (err) {
 *       res.status(400).json({ error: err.message });
 *     }
 *   });
 */
router.post('/api/checkin/tag', (req, res) => {
  // TODO
  res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js' });
});

// ─── Gym Owner AI Chat ────────────────────────────────────────────────────────

/**
 * POST /api/gym-owner/chat
 * Body: { messages: Array<{ role: 'user'|'assistant', content: string }> }
 *
 * AI AGENT: see the full implementation example in the file header above.
 */
router.post('/api/gym-owner/chat',
  requireAuth, requireRole(['gym_owner']),
  async (req, res) => {
    // TODO — follow the EXAMPLE in the file header.
    res.status(501).json({ error: 'Not yet implemented — see routes/gym-owner.js AI AGENT comments' });
  }
);

module.exports = router;
