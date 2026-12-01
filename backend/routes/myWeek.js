const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { requireLevel } = require('../middleware/rbac');
const { getMyWeek, getMyMonth, getMyToday } = require('../controllers/myWeekController');

/**
 * Everybody's own week. It reports the person asking and nobody else, so
 * there is nothing here to gate above level one.
 */
router.use(authenticate, requireLevel(1));
router.get('/', getMyWeek);
// The same figures over a month, for the sheet handed up at month end.
router.get('/month', getMyMonth);
// The attendant's own dashboard — their day and their week, nobody else's.
router.get('/today', getMyToday);

module.exports = router;
