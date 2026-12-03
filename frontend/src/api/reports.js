import api from './axios'

export const getDailySalesReport = (params) => api.get('/reports/daily-sales', { params })
export const getSalesByUserReport = (params) => api.get('/reports/sales-by-user', { params })
export const getTopProductsReport = (params) => api.get('/reports/top-products', { params })
export const getProfitLossReport = (params) => api.get('/reports/profit-loss', { params })
export const getDebtorsReport = (params) => api.get('/reports/debtors', { params })
export const getStockValuationReport = () => api.get('/reports/stock-valuation')
export const getDashboardStats = () => api.get('/reports/dashboard-stats')
export const getSalesTrend = (params) => api.get('/reports/sales-trend', { params })
export const getFinancialOverview = (params) => api.get('/reports/financial-overview', { params })
export const getCashFlow = (params) => api.get('/reports/cash-flow', { params })
// Any report as a printable A4 PDF. The spreadsheet export this replaces was
// broken at both ends: the path did not exist, and the handler behind it
// returned JSON rather than a workbook.
export const exportReportPdf = (type, params) =>
  api.get(`/reports/export/pdf/${type}`, { params, responseType: 'blob' })

// The closing sheet: everything sold and refunded on one day, by whom.
export const getDayEndReport = (date) =>
  api.get('/reports/day-end', { params: { date }, responseType: 'blob' })

/** Printable price list — selling prices only, safe to hand to a customer. */
export const getPriceList = (params) =>
  api.get('/reports/price-list', { params, responseType: 'blob' })

/**
 * The customer catalogue: photographs, names and selling prices,
 * grouped by the side of the business. Safe to send on to a customer.
 */
export const getCatalogue = (params) =>
  api.get('/reports/catalogue', { params, responseType: 'blob' })

/** Products being sold too cheaply, judged on what was actually paid. */
export const getMargins = (params) => api.get('/reports/margins', { params })
/** What each person sold over a period. */
export const getStaffPerformance = (params) => api.get('/reports/staff', { params })

/**
 * Everything the owner's dashboard draws, in one request.
 *
 * Fourteen panels fetched one at a time is fourteen round trips on a
 * mobile connection before anything appears. See
 * backend/controllers/dashboardOverviewController.js.
 */
export const getDashboardOverview = () => api.get('/reports/overview')

/**
 * Every sale between two chosen dates, as a printable A4 sheet.
 * The CEO and the Super Admin only — the server checks again.
 */
export const getSalesSheet = (params) =>
  api.get('/reports/sales-sheet', { params, responseType: 'blob' })

/**
 * The goods sold between two chosen dates — products rather than
 * receipts, with returns netted off. Same two roles as the sales sheet.
 */
export const getProductsSold = (params) =>
  api.get('/reports/products-sold', { params, responseType: 'blob' })
