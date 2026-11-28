const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { requireLevel, requirePage } = require('../middleware/rbac');
const { getDashboard, getExecutive, getBudgets, setBudget, getProfitLoss, getBalanceSheet, getCashFlow } = require('../controllers/financialController');

router.use(authenticate, requirePage('financial'));

router.get('/dashboard', getDashboard);
// The one-page decision screen: the headline, the lines of goods that need
// attention, and what to do about each.
router.get('/executive', getExecutive);

// Budgets. Anyone who may open the Financial screen may see what was
// budgeted; setting one is the owners' decision, so the write carries a
// level of its own on top of the page right above.
router.get('/budgets', getBudgets);
router.put('/budgets', requireLevel(3), setBudget);
router.get('/profit-loss', getProfitLoss);
router.get('/balance-sheet', getBalanceSheet);
router.get('/cash-flow', getCashFlow);

module.exports = router;
