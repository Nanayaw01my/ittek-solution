const Sale = require('../models/Sale');
const Expense = require('../models/Expense');
const Product = require('../models/Product');
const Debt = require('../models/Debt');
const User = require('../models/User');
const StockRequest = require('../models/StockRequest');
const WorkerPayment = require('../models/WorkerPayment');
const Purchase = require('../models/Purchase');
const Refund = require('../models/Refund');
const Layaway = require('../models/Layaway');
const {
  generateReport, generatePriceList, generateTableReport, generateDayEndReport,
  generateCatalogue,
} = require('../utils/pdfGenerator');
const Settings = require('../models/Settings');
const Category = require('../models/Category');
const { ASPECTS, classify } = require('../config/aspects');

/** The shop's name for a side of the business, from its key. */
const labelOf = (key) => (ASPECTS.find((a) => a.key === key) || {}).label || key;
const { DEFAULT_RETURNS_POLICY } = require('../config/receiptPolicy');
const { phoneIncomeFor, PHONE_NOTE } = require('../utils/phoneIncome');
const { maySeeSalesSheet } = require('../config/salesSheet');

/**
 * The window a report covers, as real dates, for the phone figure.
 *
 * The report filters take an open-ended range; the phone money is
 * stored per calendar month, so it needs two concrete ends. An open
 * start is taken from the beginning of the shop's records.
 */
const phoneWindow = (startDate, endDate) => [
  startDate ? new Date(startDate) : new Date(2000, 0, 1),
  endDate ? new Date(new Date(endDate).setHours(23, 59, 59, 999)) : new Date(),
];
const mongoose = require('mongoose');

/**
 * GET /api/reports/dashboard-stats
 * Accessible to all authenticated roles.
 */
const getDashboardStats = async (req, res) => {
  try {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const isLimitedRole = ['Sales', 'Engineer', 'Manager'].includes(req.user.role);
    // Cast rather than trusted. find() casts a string id against the schema
    // and an aggregation does not — so a string here would match nothing,
    // silently, and a member of staff would be told they had sold nothing all
    // day while every other screen showed their sales. Making that impossible
    // costs one line.
    const userId = new mongoose.Types.ObjectId(String(req.user._id));

    if (isLimitedRole) {
      // Anyone below CEO sees only the day they had: their own sales, their
      // own expenses, their own Pay & Pick Later collections. How much stock
      // the shop holds and what is running low is the owners' business, so it
      // is not computed here at all rather than sent and hidden in the browser.
      const [
        myTodaySalesAgg, myTodayExpensesAgg, myTodayLayawayAgg,
        outstandingDebtsCount, pendingStockCount, myTodaySalesList,
      ] = await Promise.all([
        // Sales they rang up today, EXCLUDING one written when a Pay & Pick
        // Later plan was collected — every cedi of that was already counted as
        // an instalment on the day it came in, so counting it again here would
        // double it.
        Sale.aggregate([
          { $match: { user_id: userId, sale_date: { $gte: startOfToday }, layaway_ref: { $in: [null, undefined] } } },
          { $group: { _id: null, total: { $sum: '$total_amount' } } },
        ]),
        Expense.aggregate([
          { $match: { user_id: userId, expense_date: { $gte: startOfToday } } },
          { $group: { _id: null, total: { $sum: '$amount' } } },
        ]),
        // Pay & Pick Later instalments taken by this user today. No Sale is
        // written until the goods are released, so these would otherwise be
        // missing from the day's takings entirely.
        Layaway.aggregate([
          { $unwind: '$payments' },
          { $match: { 'payments.received_by': userId, 'payments.paid_at': { $gte: startOfToday } } },
          { $group: { _id: null, total: { $sum: '$payments.amount' } } },
        ]),
        Debt.countDocuments({ status: { $in: ['active', 'overdue'] } }),
        StockRequest.countDocuments({ status: 'pending' }),
        // The sales themselves, not just their total. A number on its own
        // cannot be checked: a member of staff who believes they sold
        // something and is shown GHC 0.00 has no way to tell whether the
        // figure is wrong or the sale went somewhere else.
        Sale.find({ user_id: userId, sale_date: { $gte: startOfToday } })
          .select('invoice_no total_amount sale_date customer_name payment_status layaway_ref')
          .sort({ sale_date: -1 })
          .limit(10)
          .lean(),
      ]);
      // What they actually took today: sales over the counter plus instalments
      // paid in on Pay & Pick Later plans. The money is the money.
      const myLayaway = myTodayLayawayAgg[0]?.total || 0;
      return res.status(200).json({
        success: true,
        data: {
          myTodaySales: (myTodaySalesAgg[0]?.total || 0) + myLayaway,
          myTodayExpenses: myTodayExpensesAgg[0]?.total || 0,
          myTodayLayawayCollections: myTodayLayawayAgg[0]?.total || 0,
          outstandingDebts: outstandingDebtsCount,
          pendingStockRequests: pendingStockCount,
          myTodaySalesCount: myTodaySalesList.length,
          myTodaySalesList: myTodaySalesList.map((x) => ({
            _id: String(x._id),
            invoice_no: x.invoice_no,
            total_amount: x.total_amount,
            sale_date: x.sale_date,
            customer_name: x.customer_name || '',
            // Released layaways are left out of the takings on purpose — the
            // money was counted as it came in — so the row says why rather
            // than appearing to be missing from the total.
            counted: !x.layaway_ref,
          })),
        },
      });
    }

    // CEO / Super Admin — full stats
    const [
      todaySalesAgg, monthlySalesAgg, monthlyCOGSAgg,
      totalProducts, lowStockProducts,
      todayExpensesAgg, monthlyExpensesAgg,
      outstandingDebts, activeUsers,
      todayRefundsAgg, monthlyRefundsAgg,
      todayLayawayAgg, monthlyLayawayAgg,
      todaySalesCountAgg,
      todayLayawaySalesCount,
      todayFieldSalesAgg,
      todayServiceAgg,
    ] = await Promise.all([
      // Takings exclude a sale written when a Pay & Pick Later plan was
      // collected: that money was counted as instalments as it arrived, and
      // the instalment totals are added in below.
      Sale.aggregate([{ $match: { sale_date: { $gte: startOfToday }, layaway_ref: { $in: [null, undefined] } } }, { $group: { _id: null, total: { $sum: '$total_amount' } } }]),
      Sale.aggregate([{ $match: { sale_date: { $gte: startOfMonth }, layaway_ref: { $in: [null, undefined] } } }, { $group: { _id: null, total: { $sum: '$total_amount' } } }]),
      Sale.aggregate([
        { $match: { sale_date: { $gte: startOfMonth } } },
        { $group: { _id: null, total: { $sum: { $reduce: { input: '$items', initialValue: 0, in: { $add: ['$$value', { $multiply: ['$$this.cost_price', '$$this.quantity'] }] } } } } } },
      ]),
      Product.countDocuments({ is_active: true }),
      Product.find({ is_active: true, $expr: { $lte: ['$quantity', '$low_stock_level'] } })
        .populate('category_id', 'name').sort({ quantity: 1 }).limit(10),
      Expense.aggregate([{ $match: { expense_date: { $gte: startOfToday } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
      Expense.aggregate([{ $match: { expense_date: { $gte: startOfMonth } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
      Debt.find({ status: { $in: ['active', 'overdue'] } }, 'amount_owed amount_paid'),
      User.countDocuments({ is_active: true }),
      // Only an approved refund reduces the day's sales; a pending request has not
      // given any money back yet.
      Refund.aggregate([{ $match: { status: 'approved', refund_date: { $gte: startOfToday } } }, { $group: { _id: null, total: { $sum: '$refund_amount' } } }]),
      Refund.aggregate([{ $match: { status: 'approved', refund_date: { $gte: startOfMonth } } }, { $group: { _id: null, total: { $sum: '$refund_amount' } } }]),
      // Pay & Pick Later instalments — cash in hand that no Sale records yet.
      // The Sale is written when the goods are collected, so a plan's money
      // reaches the day's sales then, not as it comes in.
      Layaway.aggregate([
        { $unwind: '$payments' },
        { $match: { 'payments.paid_at': { $gte: startOfToday } } },
        { $group: { _id: null, total: { $sum: '$payments.amount' } } },
      ]),
      Layaway.aggregate([
        { $unwind: '$payments' },
        { $match: { 'payments.paid_at': { $gte: startOfMonth } } },
        { $group: { _id: null, total: { $sum: '$payments.amount' } } },
      ]),
      // Counted the same way the money is, or the card can read "5 sales"
      // beside a total that excluded every one of them.
      Sale.countDocuments({ sale_date: { $gte: startOfToday }, layaway_ref: { $in: [null, undefined] } }),
      // The ones deliberately left out: goods leaving on a Pay & Pick Later
      // plan, whose money was counted when the instalments came in. Reported
      // so a zero on the card can say which kind of zero it is.
      Sale.countDocuments({ sale_date: { $gte: startOfToday }, layaway_ref: { $nin: [null, undefined] } }),
      // Money paid in against a field dispatch sheet. Already inside
      // todaySales — this only separates out how much of the day came from
      // agents on the field rather than over the counter.
      Sale.aggregate([
        { $match: { sale_date: { $gte: startOfToday }, dispatch_ref: { $exists: true, $ne: null } } },
        { $group: { _id: null, total: { $sum: '$total_amount' }, count: { $sum: 1 } } },
      ]),
      // Money taken for work rather than goods. Already inside todaySales —
      // this only separates out how much of the day came from jobs.
      Sale.aggregate([
        { $match: { sale_date: { $gte: startOfToday }, service_ref: { $exists: true, $ne: null } } },
        { $group: { _id: null, total: { $sum: '$total_amount' }, count: { $sum: 1 } } },
      ]),
    ]);

    const todayRefunds = todayRefundsAgg[0]?.total || 0;
    const monthlyRefunds = monthlyRefundsAgg[0]?.total || 0;
    // Money taken, counted once each: sales over the counter and in the field,
    // plus Pay & Pick Later instalments on the day they were handed over.
    const todayLayaway = todayLayawayAgg[0]?.total || 0;
    const monthlyLayaway = monthlyLayawayAgg[0]?.total || 0;
    /**
     * Money taken today, and refunds given today, kept apart.
     *
     * These used to be one figure: sales minus refunds, clamped at zero. A
     * refund is dated the day it is paid out, not the day of the sale it
     * reverses, so refunding a large sale from last week wiped out today's
     * takings — and the clamp turned the negative into a clean GHC 0.00, so
     * the card read "no sales" on a day with plenty. Cash Up keeps the two
     * apart and was right; the dashboard was the one lying.
     *
     * The card now shows what was taken. The refund is shown beside it, where
     * it can be read, and netting is left to the profit figures where it
     * belongs.
     */
    const todaySalesGross = (todaySalesAgg[0]?.total || 0) + todayLayaway;
    const monthlySalesGross = (monthlySalesAgg[0]?.total || 0) + monthlyLayaway;
    const todaySales = todaySalesGross;
    // Profit is genuinely net of refunds, and may legitimately be negative.
    const monthlySales = monthlySalesGross - monthlyRefunds;
    const monthlyCOGS = monthlyCOGSAgg[0]?.total || 0;
    const todayExpenses = todayExpensesAgg[0]?.total || 0;
    const monthlyExpenses = monthlyExpensesAgg[0]?.total || 0;
    const netProfit = monthlySales - monthlyCOGS - monthlyExpenses;
    const outstandingDebtAmount = outstandingDebts.reduce((sum, d) => sum + Math.max(0, (d.amount_owed || 0) - (d.amount_paid || 0)), 0);

    return res.status(200).json({
      success: true,
      data: {
        todaySales,
        monthlySales,
        // Shown beside the takings rather than quietly deducted from them.
        todayRefunds,
        monthlyRefunds,
        todaySalesNet: Number((todaySalesGross - todayRefunds).toFixed(2)),
        monthlySalesGross,
        // How many sales were counted, and the window they were counted in.
        // A zero on a money card is ambiguous — a quiet morning and a failed
        // request look identical — so the screen is given enough to say which
        // it is, and the day boundary the server actually used.
        todaySalesCount: todaySalesCountAgg,
        todayLayawaySalesCount,
        dayStart: startOfToday.toISOString(),
        serverTime: now.toISOString(),
        totalProducts,
        lowStockCount: lowStockProducts.length,
        todayExpenses,
        netProfit,
        todayFieldSales: todayFieldSalesAgg[0]?.total || 0,
        todayFieldSalesCount: todayFieldSalesAgg[0]?.count || 0,
        todayServiceCharges: todayServiceAgg[0]?.total || 0,
        todayServiceChargesCount: todayServiceAgg[0]?.count || 0,
        todayLayawayCollections: todayLayaway,
        monthlyLayawayCollections: monthlyLayaway,
        outstandingDebtAmount,
        activeUsers,
        lowStockProducts: lowStockProducts.map(p => ({
          _id: p._id,
          name: p.name,
          quantity: p.quantity,
          low_stock_level: p.low_stock_level,
          category: p.category_id,
        })),
      },
    });
  } catch (err) {
    console.error('Dashboard stats error:', err.stack || err.message);
    return res.status(500).json({ success: false, message: `Could not work out the figures: ${err.message}` });
  }
};

/**
 * GET /api/reports/sales-trend?days=7
 * Accessible to all authenticated roles.
 */
const getSalesTrend = async (req, res) => {
  try {
    const days = Math.min(parseInt(req.query.days) || 7, 30);
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - (days - 1));
    startDate.setHours(0, 0, 0, 0);

    const trend = await Sale.aggregate([
      { $match: { sale_date: { $gte: startDate } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$sale_date' } }, total: { $sum: '$total_amount' }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]);

    const result = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(startDate);
      d.setDate(startDate.getDate() + i);
      const dateStr = d.toISOString().slice(0, 10);
      const found = trend.find(t => t._id === dateStr);
      result.push({ date: dateStr.slice(5), total: found?.total || 0, count: found?.count || 0 });
    }

    return res.status(200).json({ success: true, data: { trend: result } });
  } catch (err) {
    console.error('Sales trend error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

const getDateFilter = (startDate, endDate) => {
  const filter = {};
  if (startDate || endDate) {
    filter.$gte = startDate ? new Date(startDate) : new Date('2000-01-01');
    filter.$lte = endDate ? new Date(new Date(endDate).setHours(23, 59, 59, 999)) : new Date();
  }
  return Object.keys(filter).length > 0 ? filter : null;
};

/**
 * GET /api/reports/daily-sales
 */
const getDailySales = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const dateFilter = getDateFilter(startDate, endDate);
    const match = {};
    if (dateFilter) match.sale_date = dateFilter;

    const dailySales = await Sale.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$sale_date' } },
          total_revenue: { $sum: '$total_amount' },
          total_transactions: { $sum: 1 },
          total_cost: { $sum: { $reduce: { input: '$items', initialValue: 0, in: { $add: ['$$value', { $multiply: ['$$this.cost_price', '$$this.quantity'] }] } } } },
        },
      },
      { $sort: { _id: -1 } },
    ]);

    const salesByUser = await Sale.aggregate([
      { $match: match },
      { $group: { _id: '$user_id', total_revenue: { $sum: '$total_amount' }, count: { $sum: 1 } } },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
      { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
      { $project: { username: '$user.username', total_revenue: 1, count: 1 } },
    ]);

    return res.status(200).json({ success: true, data: { daily: dailySales, by_user: salesByUser } });
  } catch (err) {
    console.error('Daily sales report error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/reports/sales-by-user
 */
const getSalesByUser = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const dateFilter = getDateFilter(startDate, endDate);
    const match = {};
    if (dateFilter) match.sale_date = dateFilter;

    const data = await Sale.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$user_id',
          total_revenue: { $sum: '$total_amount' },
          transactions: { $sum: 1 },
          avg_sale: { $avg: '$total_amount' },
        },
      },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
      { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
      { $project: { username: '$user.username', email: '$user.email', total_revenue: 1, transactions: 1, avg_sale: 1 } },
      { $sort: { total_revenue: -1 } },
    ]);

    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('Sales by user report error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/reports/top-products
 */
const getTopProducts = async (req, res) => {
  try {
    const { startDate, endDate, limit = 10 } = req.query;
    const dateFilter = getDateFilter(startDate, endDate);
    const match = {};
    if (dateFilter) match.sale_date = dateFilter;

    const data = await Sale.aggregate([
      { $match: match },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.product_id',
          product_name: { $first: '$items.product_name' },
          total_quantity: { $sum: '$items.quantity' },
          total_revenue: { $sum: '$items.total' },
          total_cost: { $sum: { $multiply: ['$items.cost_price', '$items.quantity'] } },
        },
      },
      { $addFields: { profit: { $subtract: ['$total_revenue', '$total_cost'] } } },
      { $sort: { total_quantity: -1 } },
      { $limit: Number(limit) },
    ]);

    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('Top products report error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/reports/profit-loss
 */
const getProfitLoss = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const dateFilter = getDateFilter(startDate, endDate);
    const saleMatch = {};
    const expenseMatch = {};
    if (dateFilter) {
      saleMatch.sale_date = dateFilter;
      expenseMatch.expense_date = dateFilter;
    }

    const [salesAgg, expensesAgg, phone] = await Promise.all([
      Sale.aggregate([
        { $match: saleMatch },
        {
          $group: {
            _id: null,
            total_revenue: { $sum: '$total_amount' },
            total_cogs: { $sum: { $reduce: { input: '$items', initialValue: 0, in: { $add: ['$$value', { $multiply: ['$$this.cost_price', '$$this.quantity'] }] } } } },
            transactions: { $sum: 1 },
          },
        },
      ]),
      Expense.aggregate([
        { $match: expenseMatch },
        { $group: { _id: null, total_expenses: { $sum: '$amount' } } },
      ]),
      phoneIncomeFor(...phoneWindow(startDate, endDate)),
    ]);

    const revenue = salesAgg[0]?.total_revenue || 0;
    const cogs = salesAgg[0]?.total_cogs || 0;

    /**
     * The till's own gross, kept apart from the total because both
     * margins below are worked out on it: the phone money has no cost
     * and no sales line, so dividing it into turnover would invent a
     * percentage out of two unrelated figures.
     */
    const shop_gross_profit = revenue - cogs;
    const gross_profit = shop_gross_profit + phone.amount;
    const total_expenses = expensesAgg[0]?.total_expenses || 0;
    const net_profit = gross_profit - total_expenses;

    return res.status(200).json({
      success: true,
      data: {
        revenue,
        cogs,
        shop_gross_profit,
        phone_income: phone.amount,
        phone,
        phone_note: PHONE_NOTE,
        gross_profit,
        gross_margin: revenue > 0 ? ((shop_gross_profit / revenue) * 100).toFixed(2) : 0,
        total_expenses,
        net_profit,
        net_margin: revenue > 0 ? (((shop_gross_profit - total_expenses) / revenue) * 100).toFixed(2) : 0,
        transactions: salesAgg[0]?.transactions || 0,
      },
    });
  } catch (err) {
    console.error('Profit loss report error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/reports/debtors
 */
const getDebtors = async (req, res) => {
  try {
    const debts = await Debt.find({ status: { $in: ['active', 'overdue'] } })
      .populate('sale_id', 'invoice_no sale_date')
      .populate('created_by', 'username')
      .sort({ due_date: 1 });

    const total_outstanding = debts.reduce((sum, d) => sum + (d.amount_owed - d.amount_paid), 0);
    return res.status(200).json({ success: true, data: { debts, total_outstanding } });
  } catch (err) {
    console.error('Debtors report error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/reports/stock-valuation
 */
const getStockValuation = async (req, res) => {
  try {
    const products = await Product.find({ is_active: true })
      .populate('category_id', 'name')
      .sort({ name: 1 });

    const items = products.map((p) => ({
      name: p.name,
      quantity: p.quantity,
      cost_price: p.cost_price,
      selling_price: p.selling_price,
      cost_value: p.quantity * p.cost_price,
      selling_value: p.quantity * p.selling_price,
      potential_profit: p.quantity * (p.selling_price - p.cost_price),
      category: p.category_id?.name || 'Uncategorized',
    }));

    const total_cost_value = items.reduce((sum, i) => sum + i.cost_value, 0);
    const total_selling_value = items.reduce((sum, i) => sum + i.selling_value, 0);
    const total_potential_profit = items.reduce((sum, i) => sum + i.potential_profit, 0);

    return res.status(200).json({
      success: true,
      data: { items, total_cost_value, total_selling_value, total_potential_profit },
    });
  } catch (err) {
    console.error('Stock valuation error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/reports/expense-breakdown
 */
const getExpenseBreakdown = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const dateFilter = getDateFilter(startDate, endDate);
    const match = {};
    if (dateFilter) match.expense_date = dateFilter;

    const data = await Expense.aggregate([
      { $match: match },
      { $group: { _id: '$category', total: { $sum: '$amount' }, count: { $sum: 1 } } },
      { $sort: { total: -1 } },
    ]);

    const grand_total = data.reduce((sum, d) => sum + d.total, 0);
    return res.status(200).json({ success: true, data: { by_category: data, grand_total } });
  } catch (err) {
    console.error('Expense breakdown error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/reports/export/excel/:reportType
 */
const exportData = async (req, res) => {
  try {
    const { reportType } = req.params;
    const { startDate, endDate } = req.query;
    const dateFilter = getDateFilter(startDate, endDate);

    let data = [];

    if (reportType === 'sales') {
      const match = {};
      if (dateFilter) match.sale_date = dateFilter;
      data = await Sale.find(match).populate('user_id', 'username').lean();
    } else if (reportType === 'expenses') {
      const match = {};
      if (dateFilter) match.expense_date = dateFilter;
      data = await Expense.find(match).populate('user_id', 'username').lean();
    } else if (reportType === 'products') {
      data = await Product.find({ is_active: true }).populate('category_id', 'name').lean();
    } else if (reportType === 'debts') {
      data = await Debt.find().lean();
    }

    return res.status(200).json({ success: true, data, report_type: reportType });
  } catch (err) {
    console.error('Export error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/reports/export/pdf/:reportType?startDate=&endDate=
 *
 * Any report on the Reports screen as an A4 PDF.
 *
 * This replaces a spreadsheet export that never worked: the client asked for
 * /reports/export/:type while the route was /reports/export/excel/:reportType,
 * and the handler behind it returned raw JSON rather than a workbook — so even
 * a matching path would have saved a JSON file named .xlsx that Excel refuses
 * to open. A PDF is also the more useful thing here: these get printed and
 * filed, not edited.
 *
 * Each report is turned into columns and rows here rather than in the browser,
 * so the printed figures come from the same queries the screen shows.
 */
const exportReportPdf = async (req, res) => {
  try {
    const { reportType } = req.params;
    const { startDate, endDate } = req.query;
    const dateFilter = getDateFilter(startDate, endDate);

    const money = (v) => 'GHC' + Number(v || 0).toLocaleString('en-GB', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
    const plain = (v) => Number(v || 0).toLocaleString('en-GB');
    const day = (v) => (v ? new Date(v).toLocaleDateString('en-GB') : '—');

    const period = startDate || endDate
      ? `${startDate ? day(startDate) : 'the beginning'} to ${endDate ? day(endDate) : 'today'}`
      : 'All time';

    const saleMatch = {};
    if (dateFilter) saleMatch.sale_date = dateFilter;

    let spec;

    if (reportType === 'daily-sales') {
      const rows = await Sale.aggregate([
        { $match: saleMatch },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$sale_date' } },
            total_revenue: { $sum: '$total_amount' },
            total_transactions: { $sum: 1 },
            total_cost: { $sum: { $reduce: { input: '$items', initialValue: 0, in: { $add: ['$$value', { $multiply: ['$$this.cost_price', '$$this.quantity'] }] } } } },
          },
        },
        { $sort: { _id: -1 } },
      ]);
      const revenue = rows.reduce((s, r) => s + r.total_revenue, 0);
      const cost = rows.reduce((s, r) => s + r.total_cost, 0);
      const txns = rows.reduce((s, r) => s + r.total_transactions, 0);

      spec = {
        title: 'DAILY SALES REPORT',
        columns: [
          { key: '_id', label: 'DATE', weight: 2, format: day },
          { key: 'total_transactions', label: 'SALES', weight: 1.2, align: 'right', format: plain },
          { key: 'total_revenue', label: 'REVENUE', weight: 2, align: 'right', format: money, bold: true },
          { key: 'total_cost', label: 'COST', weight: 2, align: 'right', format: money },
          { key: 'profit', label: 'PROFIT', weight: 2, align: 'right', bold: true,
            format: (_v, r) => money(r.total_revenue - r.total_cost) },
        ],
        rows,
        summary: [
          { label: 'Days', value: plain(rows.length) },
          { label: 'Transactions', value: plain(txns) },
          { label: 'Revenue', value: money(revenue) },
          { label: 'Gross profit', value: money(revenue - cost) },
        ],
      };
    } else if (reportType === 'sales-by-user') {
      const rows = await Sale.aggregate([
        { $match: saleMatch },
        { $group: { _id: '$user_id', total_revenue: { $sum: '$total_amount' }, transactions: { $sum: 1 }, avg_sale: { $avg: '$total_amount' } } },
        { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
        { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
        { $project: { username: '$user.username', total_revenue: 1, transactions: 1, avg_sale: 1 } },
        { $sort: { total_revenue: -1 } },
      ]);
      spec = {
        title: 'SALES BY USER',
        columns: [
          { key: 'username', label: 'USER', weight: 3, format: (v) => v || 'Unknown' },
          { key: 'transactions', label: 'SALES', weight: 1.2, align: 'right', format: plain },
          { key: 'total_revenue', label: 'REVENUE', weight: 2, align: 'right', format: money, bold: true },
          { key: 'avg_sale', label: 'AVERAGE SALE', weight: 2, align: 'right', format: money },
        ],
        rows,
        summary: [
          { label: 'Users', value: plain(rows.length) },
          { label: 'Transactions', value: plain(rows.reduce((s, r) => s + r.transactions, 0)) },
          { label: 'Revenue', value: money(rows.reduce((s, r) => s + r.total_revenue, 0)) },
        ],
      };
    } else if (reportType === 'top-products') {
      const rows = await Sale.aggregate([
        { $match: saleMatch },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.product_id',
            product_name: { $first: '$items.product_name' },
            total_quantity: { $sum: '$items.quantity' },
            total_revenue: { $sum: '$items.total' },
            total_cost: { $sum: { $multiply: ['$items.cost_price', '$items.quantity'] } },
          },
        },
        { $addFields: { profit: { $subtract: ['$total_revenue', '$total_cost'] } } },
        { $sort: { total_quantity: -1 } },
        { $limit: Number(req.query.limit) || 50 },
      ]);
      spec = {
        title: 'TOP PRODUCTS',
        columns: [
          { key: 'product_name', label: 'PRODUCT', weight: 4, format: (v) => v || 'Unknown' },
          { key: 'total_quantity', label: 'QTY SOLD', weight: 1.4, align: 'right', format: plain },
          { key: 'total_revenue', label: 'REVENUE', weight: 2, align: 'right', format: money, bold: true },
          { key: 'total_cost', label: 'COST', weight: 2, align: 'right', format: money },
          { key: 'profit', label: 'PROFIT', weight: 2, align: 'right', format: money, bold: true },
        ],
        rows,
        summary: [
          { label: 'Products', value: plain(rows.length) },
          { label: 'Units sold', value: plain(rows.reduce((s, r) => s + r.total_quantity, 0)) },
          { label: 'Revenue', value: money(rows.reduce((s, r) => s + r.total_revenue, 0)) },
          { label: 'Profit', value: money(rows.reduce((s, r) => s + r.profit, 0)) },
        ],
      };
    } else if (reportType === 'profit-loss') {
      const expenseMatch = {};
      if (dateFilter) expenseMatch.expense_date = dateFilter;
      const [salesAgg, expenseAgg, byCategory, phoneByRange] = await Promise.all([
        Sale.aggregate([
          { $match: saleMatch },
          {
            $group: {
              _id: null,
              revenue: { $sum: '$total_amount' },
              transactions: { $sum: 1 },
              cogs: { $sum: { $reduce: { input: '$items', initialValue: 0, in: { $add: ['$$value', { $multiply: ['$$this.cost_price', '$$this.quantity'] }] } } } },
            },
          },
        ]),
        Expense.aggregate([{ $match: expenseMatch }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
        Expense.aggregate([
          { $match: expenseMatch },
          { $group: { _id: '$category', total: { $sum: '$amount' } } },
          { $sort: { total: -1 } },
        ]),
        phoneIncomeFor(...phoneWindow(startDate, endDate)),
      ]);
      const revenue = salesAgg[0]?.revenue || 0;
      const cogs = salesAgg[0]?.cogs || 0;
      const expenses = expenseAgg[0]?.total || 0;
      const shopGross = revenue - cogs;
      const phoneAmount = phoneByRange.amount;
      const gross = shopGross + phoneAmount;
      const net = gross - expenses;

      // A profit and loss is a statement, not a list, so it is laid out as
      // labelled lines rather than forced into a table of records.
      const rows = [
        { line: 'Revenue', amount: revenue, strong: true },
        { line: 'Less: Cost of goods sold', amount: -cogs },
        { line: 'Shop gross profit', amount: shopGross, strong: true },
        // On its own line, always, so the total can be traced back and
        // nobody reading the statement has to wonder where it came from.
        ...(phoneAmount > 0
          ? [{ line: 'Add: Phone business received (no cost price available)', amount: phoneAmount }]
          : []),
        { line: 'GROSS PROFIT', amount: gross, strong: true },
        { line: '', amount: null },
        { line: 'OPERATING EXPENSES', amount: null, strong: true },
        ...byCategory.map((c) => ({ line: '   ' + (c._id || 'Uncategorised'), amount: -c.total })),
        { line: 'Total expenses', amount: -expenses, strong: true },
        { line: '', amount: null },
        { line: 'NET PROFIT / (LOSS)', amount: net, strong: true },
      ];

      spec = {
        title: 'PROFIT & LOSS STATEMENT',
        columns: [
          { key: 'line', label: 'ITEM', weight: 5, format: (v, r) => (r.strong ? String(v).toUpperCase() : v) },
          {
            key: 'amount', label: 'AMOUNT', weight: 2, align: 'right', bold: true,
            format: (v) => (v === null || v === undefined ? ''
              : v < 0 ? '(' + money(Math.abs(v)) + ')' : money(v)),
          },
        ],
        rows,
        summary: [
          { label: 'Revenue', value: money(revenue) },
          { label: 'Gross profit', value: money(gross) },
          { label: 'Expenses', value: money(expenses) },
          { label: 'Net profit', value: money(net) },
        ],
      };
    } else if (reportType === 'debtors') {
      const debts = await Debt.find({ status: { $in: ['active', 'overdue'] } })
        .sort({ due_date: 1 })
        .lean();
      const rows = debts.map((d) => ({
        customer_name: d.customer_name,
        customer_phone: d.customer_phone || '—',
        amount_owed: d.amount_owed,
        amount_paid: d.amount_paid,
        remaining: Math.max(0, (d.amount_owed || 0) - (d.amount_paid || 0)),
        due_date: d.due_date,
        status: d.status,
      }));
      spec = {
        title: 'DEBTORS REPORT',
        subtitle: 'Customers with an outstanding balance',
        columns: [
          { key: 'customer_name', label: 'CUSTOMER', weight: 3 },
          { key: 'customer_phone', label: 'PHONE', weight: 2 },
          { key: 'amount_owed', label: 'OWED', weight: 2, align: 'right', format: money },
          { key: 'amount_paid', label: 'PAID', weight: 2, align: 'right', format: money },
          { key: 'remaining', label: 'REMAINING', weight: 2, align: 'right', format: money, bold: true },
          { key: 'due_date', label: 'DUE', weight: 1.6, align: 'right', format: day },
          { key: 'status', label: 'STATUS', weight: 1.4, align: 'right', format: (v) => String(v || '').toUpperCase() },
        ],
        rows,
        landscape: true,
        summary: [
          { label: 'Debtors', value: plain(rows.length) },
          { label: 'Overdue', value: plain(rows.filter((r) => r.status === 'overdue').length) },
          { label: 'Total outstanding', value: money(rows.reduce((s, r) => s + r.remaining, 0)) },
        ],
        // Dates only, no time: this gets read against a wall calendar.
        note: 'Outstanding balances as at ' + new Date().toLocaleDateString('en-GB') + '.',
      };
    } else if (reportType === 'stock-valuation') {
      const products = await Product.find({ is_active: true })
        .populate('category_id', 'name')
        .sort({ name: 1 })
        .lean();
      const rows = products.map((p) => ({
        name: p.name,
        category: p.category_id?.name || 'Uncategorised',
        quantity: p.quantity,
        cost_price: p.cost_price,
        selling_price: p.selling_price,
        cost_value: (p.quantity || 0) * (p.cost_price || 0),
        selling_value: (p.quantity || 0) * (p.selling_price || 0),
      }));
      spec = {
        title: 'STOCK VALUATION',
        // No date range on this one: it is what is on the shelf right now, and
        // printing a period against it invites the figures being read as a
        // month's movement.
        subtitle: 'Stock currently on hand',
        columns: [
          { key: 'name', label: 'PRODUCT', weight: 3.4 },
          { key: 'category', label: 'CATEGORY', weight: 2 },
          { key: 'quantity', label: 'QTY', weight: 1, align: 'right', format: plain },
          { key: 'cost_price', label: 'COST', weight: 1.6, align: 'right', format: money },
          { key: 'selling_price', label: 'SELLING', weight: 1.6, align: 'right', format: money },
          { key: 'cost_value', label: 'COST VALUE', weight: 2, align: 'right', format: money },
          { key: 'selling_value', label: 'SELLING VALUE', weight: 2, align: 'right', format: money, bold: true },
        ],
        rows,
        landscape: true,
        summary: [
          { label: 'Products', value: plain(rows.length) },
          { label: 'Units in stock', value: plain(rows.reduce((s, r) => s + (r.quantity || 0), 0)) },
          { label: 'Cost value', value: money(rows.reduce((s, r) => s + r.cost_value, 0)) },
          { label: 'Selling value', value: money(rows.reduce((s, r) => s + r.selling_value, 0)) },
        ],
        note: 'Stock on hand as at ' + new Date().toLocaleString('en-GB') + '.',
      };
    } else if (reportType === 'price-list' || reportType === 'low-stock') {
      // Two views of the same rows. The price list is what a customer may see;
      // low stock is the buying list. Neither carries a cost price — the first
      // goes out of the building, and the second is read at a supplier's
      // counter where the shop's margins are nobody's business.
      const lowOnly = reportType === 'low-stock';
      const products = await Product.find({
        is_active: true,
        ...(lowOnly ? { $expr: { $lte: ['$quantity', '$low_stock_level'] } } : {}),
      })
        .populate('category_id', 'name')
        .sort(lowOnly ? { quantity: 1 } : { name: 1 })
        .lean();

      const rows = products.map((p) => ({
        name: p.name,
        category: p.category_id?.name || 'Uncategorised',
        quantity: p.quantity || 0,
        low_stock_level: p.low_stock_level ?? 0,
        selling_price: p.selling_price,
        shortfall: Math.max(0, (p.low_stock_level ?? 0) - (p.quantity || 0)),
      }));

      spec = {
        title: lowOnly ? 'LOW STOCK' : 'PRODUCT PRICE & STOCK LIST',
        subtitle: lowOnly
          ? 'Products at or below their re-order level, lowest first.'
          : 'Every product, what is in stock and what it sells for.',
        columns: [
          { key: 'name', label: 'PRODUCT', weight: 4 },
          { key: 'category', label: 'CATEGORY', weight: 2 },
          { key: 'quantity', label: 'QTY', weight: 1.1, align: 'right', format: plain, bold: true },
          ...(lowOnly ? [
            { key: 'low_stock_level', label: 'RE-ORDER AT', weight: 1.4, align: 'right', format: plain },
            { key: 'shortfall', label: 'SHORT BY', weight: 1.3, align: 'right', format: plain, bold: true },
          ] : []),
          { key: 'selling_price', label: 'SELLING PRICE', weight: 1.9, align: 'right', format: money },
        ],
        rows,
        summary: lowOnly
          ? [
            { label: 'Products to re-order', value: plain(rows.length) },
            { label: 'Units short', value: plain(rows.reduce((s, r) => s + r.shortfall, 0)) },
            { label: 'Out of stock', value: plain(rows.filter((r) => r.quantity <= 0).length) },
          ]
          : [
            { label: 'Products', value: plain(rows.length) },
            { label: 'Units in stock', value: plain(rows.reduce((s, r) => s + r.quantity, 0)) },
          ],
        note: lowOnly
          ? 'Stock at or below the re-order level as at ' + new Date().toLocaleString('en-GB') + '.'
          : 'Prices as at ' + new Date().toLocaleString('en-GB') + '. Subject to change without notice.',
      };
    } else if (reportType === 'stock-count') {
      // A sheet to carry round the shop and write on. Deliberately carries no
      // money: it goes onto the shop floor, and a counter does not need the
      // shop's cost prices in their hand to count boxes.
      const products = await Product.find({ is_active: true })
        .populate('category_id', 'name')
        .sort({ name: 1 })
        .lean();

      const rows = products.map((p) => ({
        name: p.name,
        category: p.category_id?.name || 'Uncategorised',
        barcode: p.barcode || '',
        quantity: p.quantity || 0,
      }));

      spec = {
        title: 'STOCK COUNT SHEET',
        subtitle: 'Count what is on the shelf and write it in the blank column.',
        columns: [
          { key: 'name', label: 'PRODUCT', weight: 4 },
          { key: 'category', label: 'CATEGORY', weight: 2 },
          { key: 'barcode', label: 'BARCODE', weight: 1.8 },
          { key: 'quantity', label: 'IN SYSTEM', weight: 1.2, align: 'right', format: plain, bold: true },
          { key: 'counted', label: 'COUNTED', weight: 1.6, blank: true },
          { key: 'difference', label: 'DIFFERENCE', weight: 1.6, blank: true },
        ],
        rows,
        // Room to write, and ruled columns so a pencil figure stays in its box.
        rowHeight: 24,
        grid: true,
        summary: [
          { label: 'Products to count', value: plain(rows.length) },
          { label: 'Units in system', value: plain(rows.reduce((s, r) => s + r.quantity, 0)) },
        ],
        note: 'Counted by ______________________   Checked by ______________________   Date __________',
      };
    } else {
      return res.status(404).json({
        success: false,
        message: 'Unknown report. Try one of: daily-sales, sales-by-user, top-products, '
          + 'profit-loss, debtors, stock-valuation, stock-count, price-list, low-stock.',
      });
    }

    const settings = (await Settings.findOne().lean()) || {};
    const pdf = await generateTableReport({
      logoUrl: settings.logo_url,
      company: {
        name: settings.company_name,
        address: settings.company_address,
        phone: settings.company_phone,
      },
      subtitle: spec.subtitle || `Period: ${period}`,
      rowHeight: spec.rowHeight,
      grid: spec.grid,
      ...spec,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition',
      `inline; filename="${reportType}-${new Date().toISOString().slice(0, 10)}.pdf"`);
    return res.end(pdf);
  } catch (err) {
    console.error('Report PDF export error:', err.message);
    return res.status(500).json({ success: false, message: 'Could not generate the report.' });
  }
};

/**
 * GET /api/reports/financial-overview
 */
const getFinancialOverview = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const dateFilter = getDateFilter(startDate, endDate);
    const saleMatch = {};
    const expenseMatch = {};
    const purchaseMatch = {};
    const workerMatch = {};
    if (dateFilter) {
      saleMatch.sale_date = dateFilter;
      expenseMatch.expense_date = dateFilter;
      purchaseMatch.createdAt = dateFilter;
      workerMatch.payment_date = dateFilter;
    }

    const layawayMatch = dateFilter ? [{ $match: { 'payments.paid_at': dateFilter } }] : [];

    const [salesAgg, expensesAgg, expensesByCategory, purchasesAgg, workerAgg, layawayAgg, phone] = await Promise.all([
      Sale.aggregate([
        { $match: saleMatch },
        {
          $group: {
            _id: null,
            total_revenue: { $sum: '$total_amount' },
            total_discount: { $sum: { $ifNull: ['$discount_amount', 0] } },
            total_cogs: { $sum: { $reduce: { input: '$items', initialValue: 0, in: { $add: ['$$value', { $multiply: ['$$this.cost_price', '$$this.quantity'] }] } } } },
          },
        },
      ]),
      Expense.aggregate([
        { $match: expenseMatch },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      Expense.aggregate([
        { $match: expenseMatch },
        { $group: { _id: '$category', total: { $sum: '$amount' } } },
        { $sort: { total: -1 } },
        { $project: { category: '$_id', total: 1, _id: 0 } },
      ]),
      Purchase.aggregate([
        { $match: purchaseMatch },
        { $group: { _id: null, total: { $sum: '$total_amount' } } },
      ]),
      WorkerPayment.aggregate([
        { $match: workerMatch },
        { $group: { _id: null, total: { $sum: '$amount_paid' } } },
      ]),
      Layaway.aggregate([
        { $unwind: '$payments' },
        ...layawayMatch,
        { $group: { _id: null, total: { $sum: '$payments.amount' } } },
      ]),
      phoneIncomeFor(...phoneWindow(startDate, endDate)),
    ]);

    const totalRevenue = salesAgg[0]?.total_revenue || 0;
    const grossRevenue = totalRevenue;
    const discounts = salesAgg[0]?.total_discount || 0;
    const cogs = salesAgg[0]?.total_cogs || 0;
    /**
     * The till's own gross, and the total with the phone side of the
     * business in it. Both are sent: the statement shows the phone
     * money on a line of its own so the total can be traced.
     */
    const shopGrossProfit = totalRevenue - cogs;
    const grossProfit = shopGrossProfit + phone.amount;
    const totalExpenses = expensesAgg[0]?.total || 0;
    const purchases = purchasesAgg[0]?.total || 0;
    const workerPayments = workerAgg[0]?.total || 0;
    // Money received against Pay & Pick Later agreements. Reported separately
    // rather than folded into revenue: the goods have not been released, so
    // there is no matching cost of sale and adding it to revenue would
    // overstate both turnover and profit. It becomes revenue as a normal sale
    // when the goods are collected.
    const layawayCollections = layawayAgg[0]?.total || 0;
    const netProfit = grossProfit - totalExpenses;
    /** On the shop alone — the phone money is in neither revenue nor
     *  any cost, so it cannot honestly make a percentage. */
    const profitMargin = totalRevenue > 0
      ? ((shopGrossProfit - totalExpenses) / totalRevenue) * 100
      : 0;

    return res.status(200).json({
      success: true,
      data: {
        totalRevenue,
        grossRevenue,
        discounts,
        cogs,
        shopGrossProfit,
        phoneIncome: phone.amount,
        phone,
        phoneNote: PHONE_NOTE,
        grossProfit,
        totalExpenses,
        netProfit,
        profitMargin,
        purchases,
        workerPayments,
        layawayCollections,
        expensesByCategory,
      },
    });
  } catch (err) {
    console.error('Financial overview error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/reports/cash-flow
 */
const getCashFlow = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const dateFilter = getDateFilter(startDate, endDate);
    const saleMatch = {};
    const expenseMatch = {};
    const debtPaymentMatch = {};
    if (dateFilter) {
      saleMatch.sale_date = dateFilter;
      expenseMatch.expense_date = dateFilter;
    }

    // Pay & Pick Later money is taken over the counter like any other cash, but
    // no Sale is written until the goods are released — so without this the
    // day's takings were understated by every instalment collected.
    const layawayPaymentStage = dateFilter ? [{ $match: { 'payments.paid_at': dateFilter } }] : [];

    const [salesAgg, expensesAgg, debtPayments, layawayPayments, dailySales, dailyExpenses, dailyLayaway] = await Promise.all([
      Sale.aggregate([
        { $match: { ...saleMatch, payment_status: { $in: ['paid', 'partial'] } } },
        { $group: { _id: null, total: { $sum: '$total_amount' } } },
      ]),
      Expense.aggregate([
        { $match: expenseMatch },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      Debt.aggregate([
        { $unwind: '$payments' },
        ...(dateFilter ? [{ $match: { 'payments.payment_date': dateFilter } }] : []),
        { $group: { _id: null, total: { $sum: '$payments.amount' } } },
      ]),
      Layaway.aggregate([
        { $unwind: '$payments' },
        ...layawayPaymentStage,
        { $group: { _id: null, total: { $sum: '$payments.amount' } } },
      ]),
      Sale.aggregate([
        { $match: saleMatch },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$sale_date' } }, inflow: { $sum: '$total_amount' } } },
        { $sort: { _id: 1 } },
      ]),
      Expense.aggregate([
        { $match: expenseMatch },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$expense_date' } }, outflow: { $sum: '$amount' } } },
        { $sort: { _id: 1 } },
      ]),
      Layaway.aggregate([
        { $unwind: '$payments' },
        ...layawayPaymentStage,
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$payments.paid_at' } }, inflow: { $sum: '$payments.amount' } } },
        { $sort: { _id: 1 } },
      ]),
    ]);

    const salesInflow = salesAgg[0]?.total || 0;
    const expenseOutflow = expensesAgg[0]?.total || 0;
    const debtCollections = debtPayments[0]?.total || 0;
    const layawayCollections = layawayPayments[0]?.total || 0;
    const netCashFlow = salesInflow + debtCollections + layawayCollections - expenseOutflow;

    // Merge daily inflow/outflow
    const dateMap = {};
    const bucket = (d) => (dateMap[d] ||= { date: d, inflow: 0, outflow: 0 });
    dailySales.forEach(d => { bucket(d._id).inflow += d.inflow; });
    dailyLayaway.forEach(d => { bucket(d._id).inflow += d.inflow; });
    dailyExpenses.forEach(d => { bucket(d._id).outflow += d.outflow; });
    const trend = Object.values(dateMap).sort((a, b) => a.date.localeCompare(b.date));

    return res.status(200).json({
      success: true,
      data: { salesInflow, debtCollections, layawayCollections, expenseOutflow, netCashFlow, trend },
    });
  } catch (err) {
    console.error('Cash flow error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};


/**
 * GET /api/reports/price-list
 *
 * A printable list of what the shop sells and what it costs the customer.
 * Selling prices only — cost price, margin and supplier are deliberately never
 * read here, so the sheet is safe to hand to a customer.
 *
 * Query: ?category=<id>&in_stock_only=true
 */
const getPriceList = async (req, res) => {
  try {
    const { category, in_stock_only } = req.query;

    const filter = { is_active: true };
    if (category) filter.category_id = category;
    if (in_stock_only === 'true') filter.quantity = { $gt: 0 };

    const products = await Product.find(filter)
      .select('name selling_price quantity category_id has_variants variants')
      .populate('category_id', 'name')
      .sort({ name: 1 })
      .lean();

    // Group by category so the printed sheet is easy to scan.
    const byCategory = new Map();
    for (const p of products) {
      const cat = p.category_id?.name || 'Uncategorised';
      if (!byCategory.has(cat)) byCategory.set(cat, []);
      const bucket = byCategory.get(cat);

      if (p.has_variants && p.variants?.length) {
        // A product with variants is sold as its variants, each with its own price.
        p.variants
          .filter((v) => v.is_active !== false)
          .forEach((v) => bucket.push({
            name: `${p.name} — ${v.name}`,
            price: v.selling_price,
            in_stock: v.quantity > 0,
          }));
      } else {
        bucket.push({ name: p.name, price: p.selling_price, in_stock: p.quantity > 0 });
      }
    }

    const groups = [...byCategory.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([cat, list]) => ({ category: cat, products: list.sort((a, b) => a.name.localeCompare(b.name)) }));

    const settings = (await Settings.findOne().lean()) || {};
    const pdf = await generatePriceList(groups, {
      logoUrl: settings.logo_url,
      company: {
        name: settings.company_name,
        address: settings.company_address,
        phone: settings.company_phone,
      },
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="price-list.pdf"');
    return res.end(pdf);
  } catch (err) {
    console.error('Price list error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error generating the price list.' });
  }
};


/**
 * GET /api/reports/catalogue
 *
 * The picture book: every product the shop sells, with its photograph
 * and its price, grouped by the side of the business.
 *
 * For a customer. It reads selling price only — cost price, margin and
 * supplier are never fetched, so there is nothing here that could leak
 * even if the file is forwarded on, which it will be.
 *
 * Query: ?aspect=solar|networking|electrical  ?in_stock_only=true
 */
const getCatalogue = async (req, res) => {
  try {
    const { aspect, in_stock_only } = req.query;

    const filter = { is_active: true };
    if (in_stock_only === 'true') filter.quantity = { $gt: 0 };

    const [products, categories, settings] = await Promise.all([
      Product.find(filter)
        .select('name selling_price quantity image_url aspect category_id has_variants variants')
        .sort({ name: 1 })
        .lean(),
      Category.find({}).select('name aspect').lean(),
      Settings.findOne().lean(),
    ]);
    const catById = new Map(categories.map((c) => [String(c._id), c]));

    /**
     * A product with variants is sold as its variants, each at its own
     * price, so each gets its own tile. The photograph is the parent's
     * unless the variant carries one of its own.
     */
    const tilesOf = (p) => {
      if (p.has_variants && p.variants?.length) {
        return p.variants
          .filter((v) => v.is_active !== false)
          .map((v) => ({
            name: `${p.name} — ${v.name}`,
            price: v.selling_price,
            image_url: v.image_url || p.image_url || '',
            in_stock: Number(v.quantity) > 0,
          }));
      }
      return [{
        name: p.name,
        price: p.selling_price,
        image_url: p.image_url || '',
        in_stock: Number(p.quantity) > 0,
      }];
    };

    const buckets = new Map(ASPECTS.map((a) => [a.key, []]));
    for (const p of products) {
      const category = p.category_id ? catById.get(String(p.category_id)) : null;
      const { aspect: key } = classify(p, category);
      if (aspect && key !== aspect) continue;
      buckets.get(key)?.push(...tilesOf(p));
    }

    /**
     * "Unsorted" is dropped rather than printed. It is a bookkeeping
     * bucket — the products the system could not place — and a customer
     * opening a catalogue should not be shown a section that only means
     * something to us. When the whole catalogue would otherwise be
     * empty it is let through, because showing nothing is worse.
     */
    const named = ASPECTS
      .filter((a) => a.key !== 'other')
      .map((a) => ({ key: a.key, label: a.label, products: buckets.get(a.key) || [] }));
    const anyNamed = named.some((g) => g.products.length);
    const groups = anyNamed
      ? named
      : [{ key: 'other', label: 'Our products', products: buckets.get('other') || [] }];

    const pdf = await generateCatalogue(groups, {
      logoUrl: settings?.logo_url,
      company: {
        name: settings?.company_name,
        address: settings?.company_address,
        phone: settings?.company_phone,
      },
      policy: (settings?.returns_policy || '').trim() || DEFAULT_RETURNS_POLICY,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="catalogue.pdf"');
    return res.end(pdf);
  } catch (err) {
    console.error('Catalogue error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error generating the catalogue.' });
  }
};


/**
 * GET /api/reports/sales-sheet?startDate=&endDate=&user=
 *
 * Every sale between two chosen dates, on paper.
 *
 * The end-of-day sheet closes one day. This answers the other
 * question — "show me what we sold last week", or over a month, or
 * across the two weeks an owner was away — and it is the document that
 * gets checked against the bank, handed to an accountant, or read
 * through line by line when a figure looks wrong.
 *
 * One row per sale, in the order they were rung up, under a heading
 * for each day with that day's subtotal. Refunds are listed at the
 * foot and taken off the total, because a sheet that shows only what
 * went through the till overstates what the shop kept.
 *
 * The CEO and the Super Admin, and nobody else: see config/salesSheet.
 */
const getSalesSheet = async (req, res) => {
  try {
    if (!maySeeSalesSheet(req.user?.role)) {
      return res.status(403).json({
        success: false,
        message: 'The sales sheet is for the CEO and the Super Admin.',
      });
    }

    const { startDate, endDate, user } = req.query;

    const now = new Date();
    const start = startDate
      ? new Date(new Date(startDate).setHours(0, 0, 0, 0))
      : new Date(now.getFullYear(), now.getMonth(), 1);
    const end = endDate
      ? new Date(new Date(endDate).setHours(23, 59, 59, 999))
      : new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return res.status(400).json({ success: false, message: 'Those dates could not be read.' });
    }
    if (start > end) {
      return res.status(400).json({
        success: false,
        message: 'The first date is after the last one.',
      });
    }

    const saleFilter = { sale_date: { $gte: start, $lte: end } };
    if (user && mongoose.isValidObjectId(user)) saleFilter.user_id = user;

    const [sales, refunds, settings, staff] = await Promise.all([
      Sale.find(saleFilter)
        .populate('user_id', 'username')
        .select('invoice_no sale_date total_amount discount_amount payment_method payment_status customer_name user_id items')
        .sort({ sale_date: 1 })
        .limit(6000)
        .lean(),
      /**
       * Only approved refunds. One still waiting on a decision has
       * given nobody their money back, and showing it against the
       * total would understate what the shop holds.
       */
      Refund.find({ refund_date: { $gte: start, $lte: end }, status: 'approved' })
        .populate('requested_by', 'username')
        .select('refund_date invoice_ref customer_name refund_amount reason requested_by')
        .sort({ refund_date: 1 })
        .limit(2000)
        .lean(),
      Settings.findOne().lean(),
      user && mongoose.isValidObjectId(user)
        ? User.findById(user).select('username').lean()
        : null,
    ]);

    const hhmm = (d) => new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    /**
     * The day's heading, short enough to survive the time column.
     *
     * Written in full first — "Wednesday, 02 December 2026" — and the
     * column cut it at "02 DECEMBE…", which is the one row on the
     * sheet that has to be legible. The short month fits.
     */
    const dayLabel = (d) => new Date(d).toLocaleDateString('en-GB', {
      weekday: 'long', day: '2-digit', month: 'short', year: 'numeric',
    }).replace(',', '');

    /** The period, where there is room for the long form. */
    const longDay = (d) => new Date(d).toLocaleDateString('en-GB', {
      weekday: 'long', day: '2-digit', month: 'long', year: 'numeric',
    });
    const dayKey = (d) => {
      const x = new Date(d);
      return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    };

    const METHODS = {
      cash: 'Cash',
      mobile_money: 'MoMo',
      card: 'Card',
      split: 'Split',
      bank_transfer: 'Transfer',
    };

    /**
     * A debt payment is an older sale being paid for, not a new one.
     * It is listed — the money came in that day and an owner checking
     * the bank needs to see it — but it is counted separately, or a
     * week of collections reads as a week of trading.
     */
    const isCollection = (s) => s.payment_status === 'debt_payment';

    const rows = [];
    let soldTotal = 0;
    let collectedTotal = 0;
    let discountTotal = 0;
    let saleCount = 0;

    let currentDay = null;
    let dayTotal = 0;
    let dayCount = 0;

    const closeDay = () => {
      if (currentDay === null) return;
      rows.push({
        subtotal: true,
        when: `${dayCount} sale${dayCount === 1 ? '' : 's'}`,
        invoice_no: '',
        customer_name: '',
        seller: '',
        method: '',
        discount: null,
        amount: dayTotal,
      });
    };

    for (const s of sales) {
      const key = dayKey(s.sale_date);
      if (key !== currentDay) {
        closeDay();
        currentDay = key;
        dayTotal = 0;
        dayCount = 0;
        rows.push({
          heading: true,
          when: dayLabel(s.sale_date),
          invoice_no: '', customer_name: '', seller: '', method: '',
          discount: null, amount: null,
        });
      }

      const amount = Number(s.total_amount) || 0;
      const discount = Number(s.discount_amount) || 0;

      rows.push({
        when: hhmm(s.sale_date),
        invoice_no: s.invoice_no || '',
        customer_name: s.customer_name || 'Walk-in',
        seller: s.user_id?.username || 'Unknown',
        method: isCollection(s)
          ? 'Debt paid'
          : (METHODS[s.payment_method] || s.payment_method || 'Cash'),
        discount: discount > 0 ? discount : null,
        amount,
      });

      dayTotal = Number((dayTotal + amount).toFixed(2));
      dayCount += 1;
      discountTotal += discount;

      if (isCollection(s)) {
        collectedTotal += amount;
      } else {
        soldTotal += amount;
        saleCount += 1;
      }
    }
    closeDay();

    // ── refunds, at the foot ─────────────────────────────────────────
    const refundTotal = refunds.reduce((t, r) => t + (Number(r.refund_amount) || 0), 0);
    if (refunds.length) {
      rows.push({
        heading: true,
        when: 'Refunds in this period',
        invoice_no: '', customer_name: '', seller: '', method: '',
        discount: null, amount: null,
      });
      for (const r of refunds) {
        rows.push({
          when: `${dayKey(r.refund_date).slice(8)}/${dayKey(r.refund_date).slice(5, 7)} ${hhmm(r.refund_date)}`,
          invoice_no: r.invoice_ref || '',
          customer_name: r.customer_name || '',
          seller: r.requested_by?.username || '',
          method: r.reason ? String(r.reason).slice(0, 28) : 'Refund',
          discount: null,
          // Negative, so it reads as money leaving on the same column
          // the money arrived in.
          amount: -(Number(r.refund_amount) || 0),
        });
      }
      rows.push({
        subtotal: true,
        when: `${refunds.length} refund${refunds.length === 1 ? '' : 's'}`,
        invoice_no: '', customer_name: '', seller: '', method: '',
        discount: null,
        amount: -refundTotal,
      });
    }

    const money2 = (n) => Number((Number(n) || 0).toFixed(2));
    const cash = (n) => `GHC ${money2(n).toLocaleString('en-GH', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    })}`;

    const kept = money2(soldTotal + collectedTotal - refundTotal);

    const sameDay = dayKey(start) === dayKey(end);
    const period = sameDay
      ? longDay(start)
      : `${longDay(start)} to ${longDay(end)}`;

    const pdf = await generateTableReport({
      landscape: true,
      logoUrl: settings?.logo_url,
      company: {
        name: settings?.company_name,
        address: settings?.company_address,
        phone: settings?.company_phone,
      },
      title: staff ? `SALES SHEET — ${String(staff.username).toUpperCase()}` : 'SALES SHEET',
      subtitle: period,
      summary: [
        { label: 'Sales', value: String(saleCount) },
        { label: 'Sold', value: cash(soldTotal) },
        { label: 'Debts collected', value: cash(collectedTotal) },
        { label: 'Refunded', value: cash(refundTotal) },
        { label: 'Discounts given', value: cash(discountTotal) },
        { label: 'Kept', value: cash(kept) },
      ],
      columns: [
        {
          key: 'when', label: 'TIME', weight: 3.2,
          // The day's heading row carries the date and nothing else, so
          // it reads as a heading rather than as a sale with blanks.
          format: (v, r) => (r.heading ? String(v).toUpperCase() : v),
        },
        { key: 'invoice_no', label: 'INVOICE', weight: 2.4 },
        { key: 'customer_name', label: 'CUSTOMER', weight: 3 },
        { key: 'seller', label: 'SOLD BY', weight: 2 },
        { key: 'method', label: 'PAID BY', weight: 2 },
        {
          key: 'discount', label: 'DISCOUNT', weight: 1.8, align: 'right',
          format: (v) => (v ? cash(v) : ''),
        },
        {
          key: 'amount', label: 'AMOUNT', weight: 2.2, align: 'right', bold: true,
          /** Money going out is bracketed, on every row that shows it —
           *  the refunds subtotal printed "GHC -436.00" while the rows
           *  above it were bracketed, which reads as two conventions on
           *  one sheet. */
          format: (v) => {
            if (v === null || v === undefined) return '';
            return v < 0 ? `(${cash(Math.abs(v))})` : cash(v);
          },
        },
      ],
      rows,
      note: 'Every sale rung up between the dates shown, in the order they were made. '
        + 'Approved refunds are listed at the foot and taken off the total. '
        + 'Prepared from the system records for the owners.',
    });

    const stamp = `${dayKey(start)}_${dayKey(end)}`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="sales-sheet-${stamp}.pdf"`);
    return res.end(pdf);
  } catch (err) {
    console.error('Sales sheet error:', err.message);
    return res.status(500).json({ success: false, message: 'Could not generate the sheet.' });
  }
};

/**
 * GET /api/reports/products-sold?startDate=&endDate=
 *
 * What the shop actually sold between two chosen dates — the goods
 * themselves, not the transactions.
 *
 * The sales sheet lists sales: one row per till receipt, which answers
 * "what went through on Tuesday". This answers the other question an
 * owner asks at the end of a period: how many panels did we move, how
 * many bulbs, and what did each line bring in. It is the sheet read
 * before an order goes to a supplier.
 *
 * Returns are netted off by the piece. A line showing forty sold when
 * six came back is a line somebody will order forty of again.
 *
 * Deliberately no cost price and no margin: this is the trading
 * record, and the shop's margins live on the Financial screen behind
 * their own rights.
 */
const getProductsSold = async (req, res) => {
  try {
    if (!maySeeSalesSheet(req.user?.role)) {
      return res.status(403).json({
        success: false,
        message: 'The products-sold sheet is for the CEO and the Super Admin.',
      });
    }

    const { startDate, endDate } = req.query;

    const now = new Date();
    const start = startDate
      ? new Date(new Date(startDate).setHours(0, 0, 0, 0))
      : new Date(now.getFullYear(), now.getMonth(), 1);
    const end = endDate
      ? new Date(new Date(endDate).setHours(23, 59, 59, 999))
      : new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return res.status(400).json({ success: false, message: 'Those dates could not be read.' });
    }
    if (start > end) {
      return res.status(400).json({
        success: false,
        message: 'The first date is after the last one.',
      });
    }

    const [sales, refunds, settings, categories] = await Promise.all([
      /**
       * A debt payment carries no goods — it is an older sale being
       * paid for. Counting its items, if it has any, would sell the
       * same panel twice.
       */
      Sale.find({
        sale_date: { $gte: start, $lte: end },
        payment_status: { $ne: 'debt_payment' },
      })
        .select('items sale_date')
        .limit(8000)
        .lean(),
      Refund.find({ refund_date: { $gte: start, $lte: end }, status: 'approved' })
        .select('items')
        .limit(3000)
        .lean(),
      Settings.findOne().lean(),
      Category.find({}).select('name aspect').lean(),
    ]);

    const catById = new Map(categories.map((c) => [String(c._id), c]));

    /**
     * Keyed on the product where there is one, and on the printed name
     * where there is not. A product deleted since it was sold still
     * sold, and dropping it would quietly shrink the totals.
     */
    const rows = new Map();
    const keyOf = (item) => (item.product_id
      ? `id:${String(item.product_id)}`
      : `name:${item.variant_name ? `${item.product_name} — ${item.variant_name}` : item.product_name}`);

    const bucket = (item) => {
      const key = keyOf(item);
      if (!rows.has(key)) {
        rows.set(key, {
          key,
          product_id: item.product_id ? String(item.product_id) : null,
          name: item.variant_name
            ? `${item.product_name} — ${item.variant_name}`
            : item.product_name,
          pieces: 0,
          value: 0,
          returned: 0,
          returned_value: 0,
          sales: 0,
        });
      }
      return rows.get(key);
    };

    for (const s of sales) {
      for (const item of s.items || []) {
        if (!item?.product_name) continue;
        const row = bucket(item);
        row.pieces += Number(item.quantity) || 0;
        row.value += Number(item.total) || 0;
        row.sales += 1;
      }
    }

    for (const r of refunds) {
      for (const item of r.items || []) {
        if (!item?.product_name) continue;
        const row = bucket(item);
        row.returned += Number(item.quantity) || 0;
        row.returned_value += Number(item.total) || 0;
      }
    }

    // Which side of the business each line belongs to, for the grouping.
    const ids = [...rows.values()].map((r) => r.product_id).filter(Boolean);
    const products = ids.length
      ? await Product.find({ _id: { $in: ids } }).select('name aspect category_id').lean()
      : [];
    const prodById = new Map(products.map((p) => [String(p._id), p]));

    const money2 = (n) => Number((Number(n) || 0).toFixed(2));

    const list = [...rows.values()].map((row) => {
      const product = row.product_id ? prodById.get(row.product_id) : null;
      const category = product?.category_id ? catById.get(String(product.category_id)) : null;
      const { aspect } = classify(
        product || { name: row.name, product_name: row.name }, category
      );
      return {
        ...row,
        aspect,
        aspect_label: labelOf(aspect),
        net_pieces: row.pieces - row.returned,
        value: money2(row.value),
        returned_value: money2(row.returned_value),
        net_value: money2(row.value - row.returned_value),
      };
    });

    /**
     * Biggest earner first within each side of the business. Pieces
     * would put a box of bulbs above a roof of panels, which is true
     * of the shelf and useless to somebody deciding what to reorder.
     */
    const ORDER = ASPECTS.map((a) => a.key);
    list.sort((a, b) => (ORDER.indexOf(a.aspect) - ORDER.indexOf(b.aspect))
      || (b.net_value - a.net_value));

    const sheetRows = [];
    let currentAspect = null;
    let groupPieces = 0;
    let groupValue = 0;

    const closeGroup = () => {
      if (currentAspect === null) return;
      sheetRows.push({
        subtotal: true,
        name: `${groupPieces} piece${groupPieces === 1 ? '' : 's'}`,
        pieces: null, returned: null, net_pieces: null, sales: null,
        net_value: groupValue,
      });
    };

    for (const row of list) {
      if (row.aspect !== currentAspect) {
        closeGroup();
        currentAspect = row.aspect;
        groupPieces = 0;
        groupValue = 0;
        sheetRows.push({
          heading: true,
          name: row.aspect_label,
          pieces: null, returned: null, net_pieces: null, sales: null, net_value: null,
        });
      }
      sheetRows.push(row);
      groupPieces += row.net_pieces;
      groupValue = money2(groupValue + row.net_value);
    }
    closeGroup();

    const totalPieces = list.reduce((t, r) => t + r.net_pieces, 0);
    const totalValue = money2(list.reduce((t, r) => t + r.net_value, 0));
    const totalReturned = list.reduce((t, r) => t + r.returned, 0);

    const cash = (n) => `GHC ${money2(n).toLocaleString('en-GH', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    })}`;
    const longDay = (d) => new Date(d).toLocaleDateString('en-GB', {
      weekday: 'long', day: '2-digit', month: 'long', year: 'numeric',
    });
    const sameDay = start.toDateString() === end.toDateString();

    const pdf = await generateTableReport({
      logoUrl: settings?.logo_url,
      company: {
        name: settings?.company_name,
        address: settings?.company_address,
        phone: settings?.company_phone,
      },
      title: 'PRODUCTS SOLD',
      subtitle: sameDay ? longDay(start) : `${longDay(start)} to ${longDay(end)}`,
      summary: [
        { label: 'Products', value: String(list.length) },
        { label: 'Pieces sold', value: String(totalPieces) },
        { label: 'Pieces returned', value: String(totalReturned) },
        { label: 'Value', value: cash(totalValue) },
      ],
      columns: [
        {
          key: 'name', label: 'PRODUCT', weight: 6.2,
          format: (v, r) => (r.heading ? String(v).toUpperCase() : v),
        },
        {
          key: 'pieces', label: 'SOLD', weight: 1.3, align: 'right',
          format: (v) => (v === null || v === undefined ? '' : String(v)),
        },
        {
          key: 'returned', label: 'BACK', weight: 1.3, align: 'right',
          format: (v) => (v ? `(${v})` : ''),
        },
        {
          key: 'net_pieces', label: 'NET', weight: 1.3, align: 'right',
          format: (v) => (v === null || v === undefined ? '' : String(v)),
        },
        {
          key: 'sales', label: 'TIMES', weight: 1.4, align: 'right',
          format: (v) => (v === null || v === undefined ? '' : String(v)),
        },
        {
          key: 'net_value', label: 'VALUE', weight: 2.4, align: 'right', bold: true,
          format: (v) => (v === null || v === undefined ? ''
            : (v < 0 ? `(${cash(Math.abs(v))})` : cash(v))),
        },
      ],
      rows: sheetRows,
      note: 'Every product sold between the dates shown, grouped by the side of '
        + 'the business. "Back" is pieces returned on an approved refund, already '
        + 'taken off the net and the value. Selling prices only.',
    });

    const stamp = `${start.toISOString().slice(0, 10)}_${end.toISOString().slice(0, 10)}`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="products-sold-${stamp}.pdf"`);
    return res.end(pdf);
  } catch (err) {
    console.error('Products sold error:', err.message);
    return res.status(500).json({ success: false, message: 'Could not generate the sheet.' });
  }
};

/**
 * GET /api/reports/day-end?date=YYYY-MM-DD
 *
 * The sheet printed at closing: every sale and every refund for one day, set
 * out under the person responsible for it.
 *
 * Owners only. It names each cashier against their takings, which is the point
 * of it and also why it is not for the shop floor.
 */
const getDayEndReport = async (req, res) => {
  try {
    const asked = req.query.date ? new Date(req.query.date) : new Date();
    if (Number.isNaN(asked.getTime())) {
      return res.status(400).json({ success: false, message: 'That date could not be read.' });
    }
    const dayStart = new Date(asked.getFullYear(), asked.getMonth(), asked.getDate());
    const dayEnd = new Date(asked.getFullYear(), asked.getMonth(), asked.getDate(), 23, 59, 59, 999);

    const [sales, refunds, settings] = await Promise.all([
      Sale.find({ sale_date: { $gte: dayStart, $lte: dayEnd } })
        .populate('user_id', 'username')
        .sort({ sale_date: 1 })
        .lean(),
      // Every refund raised on the day, approved or not — a request still
      // waiting is part of what happened and the owner is the one who decides.
      Refund.find({ refund_date: { $gte: dayStart, $lte: dayEnd } })
        .populate('processed_by', 'username')
        .populate('requested_by', 'username')
        .populate('approved_by', 'username')
        .sort({ refund_date: 1 })
        .lean(),
      Settings.findOne().lean(),
    ]);

    const hhmm = (d) => new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

    // Group the sales under whoever rang them up.
    const byUser = new Map();
    sales.forEach((sale) => {
      const name = sale.user_id?.username || 'Unknown user';
      if (!byUser.has(name)) byUser.set(name, { username: name, count: 0, total: 0, sales: [] });
      const bucket = byUser.get(name);
      bucket.count += 1;
      bucket.total += sale.total_amount || 0;
      bucket.sales.push({
        time: hhmm(sale.sale_date),
        invoice_no: sale.invoice_no,
        customer_name: sale.customer_name,
        amount: sale.total_amount || 0,
        items: (sale.items || []).map((i) => ({
          product_name: i.variant_name ? `${i.product_name} (${i.variant_name})` : i.product_name,
          quantity: i.quantity,
        })),
      });
    });

    const sellers = [...byUser.values()].sort((a, b) => b.total - a.total);

    const refundRows = refunds.map((r) => ({
      time: hhmm(r.refund_date),
      invoice_ref: r.invoice_ref,
      customer_name: r.customer_name,
      amount: r.refund_amount || 0,
      reason: r.reason,
      refunded_by: r.requested_by?.username || r.processed_by?.username || null,
      approved_by: r.status === 'approved' ? (r.approved_by?.username || 'unknown') : null,
      items: (r.items || []).map((i) => ({ product_name: i.product_name, quantity: i.quantity })),
    }));

    // Only an approved refund has actually given money back, so only those come
    // off the day's takings. A pending one is listed but not deducted.
    const refundsTotal = refunds
      .filter((r) => r.status === 'approved')
      .reduce((sum, r) => sum + (r.refund_amount || 0), 0);

    const pdf = await generateDayEndReport({
      logoUrl: settings?.logo_url,
      company: {
        name: settings?.company_name,
        address: settings?.company_address,
        phone: settings?.company_phone,
      },
      date: dayStart.toLocaleDateString('en-GB', {
        weekday: 'long', day: '2-digit', month: 'long', year: 'numeric',
      }),
      sellers,
      refunds: refundRows,
      totals: {
        sale_count: sales.length,
        sales_total: sales.reduce((sum, s) => sum + (s.total_amount || 0), 0),
        refunds_total: refundsTotal,
      },
    });

    const stamp = dayStart.toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="day-end-${stamp}.pdf"`);
    return res.end(pdf);
  } catch (err) {
    console.error('Day end report error:', err.message);
    return res.status(500).json({ success: false, message: 'Could not generate the report.' });
  }
};

module.exports = {
  exportReportPdf, getDayEndReport, getSalesSheet, getProductsSold,
  getPriceList,
  getCatalogue,
  getDashboardStats, getSalesTrend,
  getDailySales, getSalesByUser, getTopProducts, getProfitLoss,
  getDebtors, getStockValuation, getExpenseBreakdown, exportData,
  getFinancialOverview, getCashFlow,
};
