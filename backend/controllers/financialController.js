const Sale = require('../models/Sale');
const Expense = require('../models/Expense');
const Debt = require('../models/Debt');
const Product = require('../models/Product');
const Category = require('../models/Category');
const Refund = require('../models/Refund');

/** Cedis, to the pesewa. Floating point adds up to 0.30000000000000004. */
const money = (n) => Number((Number(n) || 0).toFixed(2));

const getDateRange = (startDate, endDate) => {
  const range = {};
  if (startDate || endDate) {
    range.$gte = startDate ? new Date(startDate) : new Date('2000-01-01');
    range.$lte = endDate ? new Date(new Date(endDate).setHours(23, 59, 59, 999)) : new Date();
  }
  return Object.keys(range).length > 0 ? range : null;
};

/**
 * GET /api/financial/dashboard
 */
const getDashboard = async (req, res) => {
  try {
    const today = new Date();
    const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const endOfMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0, 23, 59, 59);
    const startOfToday = new Date(today.setHours(0, 0, 0, 0));
    const endOfToday = new Date(today.setHours(23, 59, 59, 999));

    const [todaySales, monthSales, monthExpenses, totalDebts, stockValue] = await Promise.all([
      Sale.aggregate([
        { $match: { sale_date: { $gte: startOfToday, $lte: endOfToday } } },
        { $group: { _id: null, revenue: { $sum: '$total_amount' }, count: { $sum: 1 } } },
      ]),
      Sale.aggregate([
        { $match: { sale_date: { $gte: startOfMonth, $lte: endOfMonth } } },
        {
          $group: {
            _id: null,
            revenue: { $sum: '$total_amount' },
            cogs: { $sum: { $reduce: { input: '$items', initialValue: 0, in: { $add: ['$$value', { $multiply: ['$$this.cost_price', '$$this.quantity'] }] } } } },
            count: { $sum: 1 },
          },
        },
      ]),
      Expense.aggregate([
        { $match: { expense_date: { $gte: startOfMonth, $lte: endOfMonth } } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      Debt.aggregate([
        { $match: { status: { $in: ['active', 'overdue'] } } },
        { $group: { _id: null, total: { $sum: { $subtract: ['$amount_owed', '$amount_paid'] } }, count: { $sum: 1 } } },
      ]),
      Product.aggregate([
        { $match: { is_active: true } },
        {
          $group: {
            _id: null,
            cost_value: { $sum: { $multiply: ['$quantity', '$cost_price'] } },
            selling_value: { $sum: { $multiply: ['$quantity', '$selling_price'] } },
          },
        },
      ]),
    ]);

    const monthRevenue = monthSales[0]?.revenue || 0;
    const monthCOGS = monthSales[0]?.cogs || 0;
    const monthGrossProfit = monthRevenue - monthCOGS;
    const monthExpense = monthExpenses[0]?.total || 0;
    const monthNetProfit = monthGrossProfit - monthExpense;

    return res.status(200).json({
      success: true,
      data: {
        today: {
          revenue: todaySales[0]?.revenue || 0,
          transactions: todaySales[0]?.count || 0,
        },
        this_month: {
          revenue: monthRevenue,
          cogs: monthCOGS,
          gross_profit: monthGrossProfit,
          expenses: monthExpense,
          net_profit: monthNetProfit,
          transactions: monthSales[0]?.count || 0,
        },
        outstanding_debts: {
          total: totalDebts[0]?.total || 0,
          count: totalDebts[0]?.count || 0,
        },
        inventory: {
          cost_value: stockValue[0]?.cost_value || 0,
          selling_value: stockValue[0]?.selling_value || 0,
        },
      },
    });
  } catch (err) {
    console.error('Financial dashboard error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/financial/executive?startDate=&endDate=
 *
 * The one screen an owner should be able to decide from.
 *
 * Everything here is worked out for the period asked for, and every
 * figure is paired with what to do about it. A dashboard that only
 * reports is a dashboard somebody has to interpret at the end of a long
 * day; the point of the signal, the status and the recommended action
 * on each row is that the interpretation is already done.
 *
 * The money is the shop's own till. The phone side of the business runs
 * on another system and is reported in Targets, not here.
 */
const getExecutive = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;

    const end = endDate ? new Date(new Date(endDate).setHours(23, 59, 59, 999)) : new Date();
    const start = startDate
      ? new Date(new Date(startDate).setHours(0, 0, 0, 0))
      : new Date(end.getFullYear(), end.getMonth(), 1);

    /**
     * The same length of time, immediately before, for the arrows.
     *
     * "Up 12% on last month" is only honest if the two periods are the
     * same length, so the comparison is built from the range the user
     * actually asked for rather than from a calendar month.
     */
    const span = Math.max(1, end.getTime() - start.getTime());
    const prevEnd = new Date(start.getTime() - 1);
    const prevStart = new Date(prevEnd.getTime() - span);

    /** Sales, with cost of sale, for a window. */
    const salesIn = (from, to) => Sale.aggregate([
      { $match: { sale_date: { $gte: from, $lte: to }, payment_status: { $ne: 'debt_payment' } } },
      {
        $group: {
          _id: null,
          revenue: { $sum: '$total_amount' },
          cogs: {
            $sum: {
              $reduce: {
                input: '$items',
                initialValue: 0,
                in: { $add: ['$$value', { $multiply: ['$$this.cost_price', '$$this.quantity'] }] },
              },
            },
          },
          count: { $sum: 1 },
        },
      },
    ]);

    /**
     * Money per product category, which is where a decision gets made.
     *
     * The shop does not run projects; it runs lines of goods, and the
     * question an owner has is which of them are earning and which are
     * being sold at a margin that does not cover the trouble.
     */
    const byCategory = Sale.aggregate([
      { $match: { sale_date: { $gte: start, $lte: end }, payment_status: { $ne: 'debt_payment' } } },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.product_id',
          revenue: { $sum: '$items.total' },
          cost: { $sum: { $multiply: ['$items.cost_price', '$items.quantity'] } },
          units: { $sum: '$items.quantity' },
        },
      },
    ]);

    const [
      current, previous, perProduct, expenseRows, debts, refunds, stock, cashMonths,
    ] = await Promise.all([
      salesIn(start, end),
      salesIn(prevStart, prevEnd),
      byCategory,
      Expense.aggregate([
        { $match: { expense_date: { $gte: start, $lte: end } } },
        { $group: { _id: '$category', amount: { $sum: '$amount' } } },
        { $sort: { amount: -1 } },
      ]),
      Debt.aggregate([
        { $match: { status: { $in: ['active', 'overdue'] } } },
        {
          $group: {
            _id: null,
            total: { $sum: { $subtract: ['$amount_owed', '$amount_paid'] } },
            count: { $sum: 1 },
            overdue: { $sum: { $cond: [{ $eq: ['$status', 'overdue'] }, 1, 0] } },
          },
        },
      ]),
      Refund.aggregate([
        { $match: { refund_date: { $gte: start, $lte: end }, status: 'approved' } },
        { $group: { _id: null, total: { $sum: '$refund_amount' }, count: { $sum: 1 } } },
      ]),
      Product.aggregate([
        { $match: { is_active: true } },
        {
          $group: {
            _id: null,
            cost_value: { $sum: { $multiply: ['$quantity', '$cost_price'] } },
            retail_value: { $sum: { $multiply: ['$quantity', '$selling_price'] } },
          },
        },
      ]),
      /** Six months of money in and money out, for the trend at the foot. */
      (async () => {
        const first = new Date(end.getFullYear(), end.getMonth() - 5, 1);
        const [inflow, outflow] = await Promise.all([
          Sale.aggregate([
            { $match: { sale_date: { $gte: first, $lte: end } } },
            {
              $group: {
                _id: { y: { $year: '$sale_date' }, m: { $month: '$sale_date' } },
                total: { $sum: '$total_amount' },
              },
            },
          ]),
          Expense.aggregate([
            { $match: { expense_date: { $gte: first, $lte: end } } },
            {
              $group: {
                _id: { y: { $year: '$expense_date' }, m: { $month: '$expense_date' } },
                total: { $sum: '$amount' },
              },
            },
          ]),
        ]);
        const key = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
        const inMap = new Map(inflow.map((r) => [key(r._id.y, r._id.m), r.total]));
        const outMap = new Map(outflow.map((r) => [key(r._id.y, r._id.m), r.total]));
        const out = [];
        for (let i = 5; i >= 0; i -= 1) {
          const d = new Date(end.getFullYear(), end.getMonth() - i, 1);
          const k = key(d.getFullYear(), d.getMonth() + 1);
          const inflowT = money(inMap.get(k) || 0);
          const outflowT = money(outMap.get(k) || 0);
          out.push({
            key: k,
            label: d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }),
            inflow: inflowT,
            outflow: outflowT,
            net: money(inflowT - outflowT),
          });
        }
        return out;
      })(),
    ]);

    // ── the rows, named by category ──────────────────────────────────
    const productIds = perProduct.map((r) => r._id).filter(Boolean);
    const [products, categories] = await Promise.all([
      Product.find({ _id: { $in: productIds } }).select('name category_id').lean(),
      Category.find({}).select('name').lean(),
    ]);
    const catNameById = new Map(categories.map((c) => [String(c._id), c.name]));
    const catOfProduct = new Map(products.map((p) => [
      String(p._id),
      (p.category_id && catNameById.get(String(p.category_id))) || 'Uncategorised',
    ]));

    const rows = new Map();
    for (const r of perProduct) {
      const name = catOfProduct.get(String(r._id)) || 'Uncategorised';
      const row = rows.get(name) || { category: name, revenue: 0, cost: 0, units: 0 };
      row.revenue += r.revenue || 0;
      row.cost += r.cost || 0;
      row.units += r.units || 0;
      rows.set(name, row);
    }

    /**
     * What to do about each line.
     *
     * The thresholds are the shop's, not accountancy's: below 10% a line
     * is not paying for the hands that sell it, and above 25% it is the
     * one to push. A line selling at a loss is the only thing here that
     * is always High.
     */
    const decide = (row) => {
      const margin = row.revenue > 0 ? (row.profit / row.revenue) * 100 : 0;
      if (row.profit < 0) {
        return {
          signal: 'Selling at a loss', status: 'High Risk', priority: 'High',
          action: 'Check cost price, discounts',
        };
      }
      if (row.revenue > 0 && margin < 10) {
        return {
          signal: 'Thin margin', status: 'Watch', priority: 'High',
          action: 'Raise price or cut discounts',
        };
      }
      if (margin >= 25) {
        return {
          signal: 'Earning well', status: 'Strong', priority: 'Low',
          action: 'Keep in stock, push it',
        };
      }
      return {
        signal: 'Steady', status: 'Steady', priority: 'Medium',
        action: 'Nothing needed',
      };
    };

    const categoryRows = [...rows.values()]
      .map((row) => {
        const revenue = money(row.revenue);
        const cost = money(row.cost);
        const profit = money(revenue - cost);
        const base = { ...row, revenue, cost, profit };
        return {
          ...base,
          margin: revenue > 0 ? Number(((profit / revenue) * 100).toFixed(1)) : 0,
          ...decide(base),
        };
      })
      .sort((a, b) => b.revenue - a.revenue);

    // ── the headline ─────────────────────────────────────────────────
    const revenue = money(current[0]?.revenue || 0);
    const cogs = money(current[0]?.cogs || 0);
    const grossProfit = money(revenue - cogs);
    const margin = revenue > 0 ? Number(((grossProfit / revenue) * 100).toFixed(1)) : 0;

    const prevRevenue = money(previous[0]?.revenue || 0);
    const prevCogs = money(previous[0]?.cogs || 0);
    const prevGross = money(prevRevenue - prevCogs);
    const prevMargin = prevRevenue > 0 ? (prevGross / prevRevenue) * 100 : 0;

    /**
     * Growth against nothing is not growth. A period with no sales
     * behind it gets null and the screen says "no figure to compare",
     * rather than an arrow pointing at infinity.
     */
    const delta = (now, before) => (before > 0
      ? Number((((now - before) / before) * 100).toFixed(1))
      : null);

    const expenses = money(expenseRows.reduce((s, e) => s + (e.amount || 0), 0));

    return res.status(200).json({
      success: true,
      data: {
        as_of: new Date(),
        range: { start, end },
        headline: {
          revenue,
          gross_profit: grossProfit,
          margin,
          expenses,
          net_profit: money(grossProfit - expenses),
          transactions: current[0]?.count || 0,
          debts: {
            amount: money(debts[0]?.total || 0),
            count: debts[0]?.count || 0,
            overdue: debts[0]?.overdue || 0,
          },
          refunds: {
            amount: money(refunds[0]?.total || 0),
            count: refunds[0]?.count || 0,
          },
          stock: {
            cost_value: money(stock[0]?.cost_value || 0),
            retail_value: money(stock[0]?.retail_value || 0),
          },
          deltas: {
            revenue: delta(revenue, prevRevenue),
            gross_profit: delta(grossProfit, prevGross),
            margin: prevMargin > 0 ? Number((margin - prevMargin).toFixed(1)) : null,
          },
        },
        categories: categoryRows,
        expenses_by_category: expenseRows.map((e) => ({
          category: e._id || 'Uncategorised',
          amount: money(e.amount),
          share: expenses > 0 ? Number(((e.amount / expenses) * 100).toFixed(1)) : 0,
        })),
        months: cashMonths,
      },
    });
  } catch (err) {
    console.error('Executive dashboard error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/financial/profit-loss
 */
const getProfitLoss = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const dateRange = getDateRange(startDate, endDate);

    const saleMatch = dateRange ? { sale_date: dateRange } : {};
    const expenseMatch = dateRange ? { expense_date: dateRange } : {};

    const [salesData, expensesData] = await Promise.all([
      Sale.aggregate([
        { $match: saleMatch },
        {
          $group: {
            _id: null,
            revenue: { $sum: '$total_amount' },
            cogs: { $sum: { $reduce: { input: '$items', initialValue: 0, in: { $add: ['$$value', { $multiply: ['$$this.cost_price', '$$this.quantity'] }] } } } },
          },
        },
      ]),
      Expense.aggregate([
        { $match: expenseMatch },
        { $group: { _id: '$category', amount: { $sum: '$amount' } } },
        { $sort: { amount: -1 } },
      ]),
    ]);

    const revenue = salesData[0]?.revenue || 0;
    const cogs = salesData[0]?.cogs || 0;
    const gross_profit = revenue - cogs;
    const total_expenses = expensesData.reduce((sum, e) => sum + e.amount, 0);
    const net_profit = gross_profit - total_expenses;

    return res.status(200).json({
      success: true,
      data: {
        revenue,
        cogs,
        gross_profit,
        gross_margin: revenue > 0 ? ((gross_profit / revenue) * 100).toFixed(2) : 0,
        expenses: expensesData,
        total_expenses,
        net_profit,
        net_margin: revenue > 0 ? ((net_profit / revenue) * 100).toFixed(2) : 0,
      },
    });
  } catch (err) {
    console.error('P&L error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/financial/balance-sheet
 */
const getBalanceSheet = async (req, res) => {
  try {
    const [stockValue, totalDebts, salesRevenue, totalExpenses] = await Promise.all([
      Product.aggregate([
        { $match: { is_active: true } },
        { $group: { _id: null, cost_value: { $sum: { $multiply: ['$quantity', '$cost_price'] } } } },
      ]),
      Debt.aggregate([
        { $match: { status: { $in: ['active', 'overdue'] } } },
        { $group: { _id: null, total: { $sum: { $subtract: ['$amount_owed', '$amount_paid'] } } } },
      ]),
      Sale.aggregate([{ $group: { _id: null, revenue: { $sum: '$total_amount' } } }]),
      Expense.aggregate([{ $group: { _id: null, total: { $sum: '$amount' } } }]),
    ]);

    const inventory = stockValue[0]?.cost_value || 0;
    const receivables = totalDebts[0]?.total || 0;
    const total_assets = inventory + receivables;

    const revenue = salesRevenue[0]?.revenue || 0;
    const expenses = totalExpenses[0]?.total || 0;
    const retained_earnings = revenue - expenses;

    return res.status(200).json({
      success: true,
      data: {
        assets: {
          inventory,
          receivables,
          total: total_assets,
        },
        liabilities: {
          total: 0, // No liability tracking currently
        },
        equity: {
          retained_earnings,
          total: retained_earnings,
        },
      },
    });
  } catch (err) {
    console.error('Balance sheet error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/financial/cash-flow
 */
const getCashFlow = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const dateRange = getDateRange(startDate, endDate);

    const saleMatch = dateRange ? { sale_date: dateRange } : {};
    const expenseMatch = dateRange ? { expense_date: dateRange } : {};

    const [salesInflow, expenseOutflow, debtInflow] = await Promise.all([
      Sale.aggregate([
        { $match: { ...saleMatch, payment_status: 'paid' } },
        { $group: { _id: null, total: { $sum: '$total_amount' } } },
      ]),
      Expense.aggregate([
        { $match: expenseMatch },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      Sale.aggregate([
        { $match: { ...saleMatch, payment_status: 'debt_payment' } },
        { $group: { _id: null, total: { $sum: '$total_amount' } } },
      ]),
    ]);

    const total_inflow = (salesInflow[0]?.total || 0) + (debtInflow[0]?.total || 0);
    const total_outflow = expenseOutflow[0]?.total || 0;
    const net_cash = total_inflow - total_outflow;

    return res.status(200).json({
      success: true,
      data: {
        inflows: {
          sales: salesInflow[0]?.total || 0,
          debt_collections: debtInflow[0]?.total || 0,
          total: total_inflow,
        },
        outflows: {
          expenses: total_outflow,
          total: total_outflow,
        },
        net_cash,
      },
    });
  } catch (err) {
    console.error('Cash flow error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

module.exports = { getDashboard, getExecutive, getProfitLoss, getBalanceSheet, getCashFlow };
