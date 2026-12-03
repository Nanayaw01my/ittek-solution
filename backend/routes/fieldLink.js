const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { requireLevel } = require('../middleware/rbac');
const { listDispatches, syncFromAppSales, lastSync, linkConfigured } = require('../utils/fieldLink');

/**
 * The link with the Dan & Dor phone app (see utils/fieldLink.js).
 * The sheet list is for the app and takes its key; the other two are for the
 * shop's own screen and take a signed-in manager.
 */
router.get('/dispatches', listDispatches);
router.get('/status', authenticate, requireLevel(2), (req, res) => res.json({ success: true, data: { configured: linkConfigured(), last: lastSync() } }));
router.post('/sync', authenticate, requireLevel(2), async (req, res) => {
  const report = await syncFromAppSales();
  res.status(report.ok ? 200 : 502).json({ success: report.ok, data: report, message: report.reason });
});

module.exports = router;
