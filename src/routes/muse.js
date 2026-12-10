const express = require('express');
const db = require('../repositories/db');
const museService = require('../services/museService');

// Read-only API for personal AI agent Muse.
// Endpoint: GET /api/muse/summary?month=YYYY-MM (or ?start=YYYY-MM-DD&end=YYYY-MM-DD)
// Auth: X-Muse-Api-Key header compared against process.env.MUSE_API_KEY.
const router = express.Router();

router.get('/summary', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  if (!museService.isAuthorized(req.get('X-Muse-Api-Key'))) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }

  const today = db.todaySeoul();
  const period = museService.resolvePeriod(req.query || {}, today);
  if (!period) {
    res.status(400).json({ error: 'invalid period' });
    return;
  }

  try {
    const state = await db.fetchStateAsService();
    const payload = museService.buildSummary(state, period, today);
    res.status(200).json(payload);
  } catch (err) {
    console.error('muse summary error:', err.code || err.message);
    res.status(500).json({ error: 'internal error' });
  }
});

router.all('/summary', (req, res) => {
  res.status(405).json({ error: 'method not allowed' });
});

// Read-only: yesterday (or ?date=YYYY-MM-DD) spending for Muse.
// Endpoint: GET /api/muse/daily?date=YYYY-MM-DD
router.get('/daily', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  if (!museService.isAuthorized(req.get('X-Muse-Api-Key'))) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }

  const today = db.todaySeoul();
  const date = museService.resolveDailyDate(req.query || {}, today);
  if (!date) {
    res.status(400).json({ error: 'invalid date' });
    return;
  }

  try {
    const state = await db.fetchStateAsService();
    res.status(200).json(museService.buildDaily(state, date));
  } catch (err) {
    console.error('muse daily error:', err.code || err.message);
    res.status(500).json({ error: 'internal error' });
  }
});

router.all('/daily', (req, res) => {
  res.status(405).json({ error: 'method not allowed' });
});

module.exports = router;
