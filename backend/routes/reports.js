const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { requireLevel, requirePage } = require('../middleware/rbac');
const {
  getDashboardStats,
  getPriceList, getCatalogue, getSalesTrend,
  getDailySales, getSalesByUser, getTopProducts, getProfitLoss,
  getDebtors, getStockValuation, getExpenseBreakdown, exportData, exportReportPdf,
  getDayEndReport, getSalesSheet, getProductsSold,
  getFinancialOverview, getCashFlow,
} = require('../controllers/reportsController');

// All authenticated users can access dashboard stats
router.get('/dashboard-stats', authenticate, getDashboardStats);
// Whole-shop takings over time — owners only. The dashboard already asks for
// it only at CEO level; this is the matching check on the server.
router.get('/sales-trend', authenticate, requireLevel(3), getSalesTrend);
// Everything the owner's dashboard draws, in one request rather than
// fourteen — see controllers/dashboardOverviewController.js.
router.get('/overview', authenticate, requireLevel(3),
  require('../controllers/dashboardOverviewController').getOverview);

// Price list carries selling prices only — no cost or margin — so any signed-in
// staff member can print one for a customer without needing admin rights.
router.get('/price-list', authenticate, getPriceList);
// The picture book for customers. Selling prices only, so anyone who may
// stand at the till may produce one.
router.get('/catalogue', authenticate, getCatalogue);

// Super Admin (4) and CEO (3) only
// Reading a report can be granted to an individual user by the CEO.
router.use(authenticate, requirePage('reports'));

// Costs, margins and what each person sold — the owner's numbers, so they
// sit behind the reports page like everything else below.
router.get('/margins', require('../controllers/marginsController').getMargins);
router.get('/staff', require('../controllers/staffReportController').getStaffPerformance);

router.get('/daily-sales', getDailySales);
router.get('/sales-by-user', getSalesByUser);
router.get('/top-products', getTopProducts);
router.get('/profit-loss', getProfitLoss);
router.get('/debtors', getDebtors);
router.get('/stock-valuation', getStockValuation);
router.get('/expense-breakdown', getExpenseBreakdown);
// These two back the Financial page, which is granted separately.
router.get('/financial-overview', requirePage('financial'), getFinancialOverview);
router.get('/cash-flow', requirePage('financial'), getCashFlow);
router.get('/export/excel/:reportType', exportData);
// Any report as a printable A4 PDF.
router.get('/export/pdf/:reportType', exportReportPdf);
// The closing sheet names each cashier against their takings — owners only.
router.get('/day-end', authenticate, requireLevel(3), getDayEndReport);

// Every sale between two chosen dates. Named roles rather than a level —
// the handler checks it again, because this one document is the shop's
// whole trading record for a period.
router.get('/sales-sheet', authenticate, requireLevel(3), getSalesSheet);

// The goods themselves over the same stretch of days, rather than the
// receipts. Same two roles, checked again in the handler.
router.get('/products-sold', authenticate, requireLevel(3), getProductsSold);

module.exports = router;
