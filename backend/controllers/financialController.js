const Sale = require('../models/Sale');
const Expense = require('../models/Expense');
const Debt = require('../models/Debt');
const Product = require('../models/Product');
const Category = require('../models/Category');
const Refund = require('../models/Refund');
const Budget = require('../models/Budget');
const { EXPENSE_CATEGORIES } = require('../config/expenseCategories');
const { monthsBetween, phoneIncomeFor, PHONE_NOTE } = require('../utils/phoneIncome');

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

    const [todaySales, monthSales, monthExpenses, totalDebts, stockValue, phone] = await Promise.all([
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
      phoneIncomeFor(startOfMonth, endOfMonth),
    ]);

    const monthRevenue = monthSales[0]?.revenue || 0;
    const monthCOGS = monthSales[0]?.cogs || 0;
    /** The till's own, and the total with the phone business in it. */
    const monthShopGross = monthRevenue - monthCOGS;
    const monthGrossProfit = monthShopGross + phone.amount;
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
          /** The till alone. The phone money is never a sale here. */
          revenue: monthRevenue,
          cogs: monthCOGS,
          shop_gross_profit: monthShopGross,
          phone_income: phone.amount,
          phone,
          phone_note: phone.amount > 0 ? PHONE_NOTE : '',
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
 * Budget against what was actually spent, per expense category.
 *
 * Both halves matter and neither is assumed. A category with a budget
 * and no spending is reported, because money set aside and not used is
 * as much a fact as money overspent; a category with spending and no
 * budget is reported too, with a null budget, because that is the line
 * somebody forgot to plan for.
 */
const budgetVsActual = async (start, end) => {
  const months = monthsBetween(start, end);

  const [budgets, actuals] = await Promise.all([
    Budget.find({
      $or: months.map((m) => ({ year: m.year, month: m.month })),
    }).lean(),
    Expense.aggregate([
      { $match: { expense_date: { $gte: start, $lte: end } } },
      { $group: { _id: '$category', spent: { $sum: '$amount' } } },
    ]),
  ]);

  const budgetByCategory = new Map();
  for (const b of budgets) {
    budgetByCategory.set(b.category, money((budgetByCategory.get(b.category) || 0) + b.amount));
  }
  const spentByCategory = new Map(actuals.map((a) => [a._id, money(a.spent)]));

  const names = [...new Set([...budgetByCategory.keys(), ...spentByCategory.keys()])];

  const rows = names.map((category) => {
    const budget = budgetByCategory.has(category) ? budgetByCategory.get(category) : null;
    const actual = spentByCategory.get(category) || 0;

    /**
     * Variance is budget less actual, so a positive number is money
     * still in hand. The opposite convention reads as a saving when
     * you are over, which is exactly the wrong way round.
     */
    const variance = budget === null ? null : money(budget - actual);
    const percent = budget ? Number(((actual / budget) * 100).toFixed(1)) : null;

    let state = 'No budget';
    if (budget !== null) {
      if (percent > 100) state = 'Over';
      else if (percent >= 90) state = 'Close';
      else state = 'Within';
    }

    return { category, budget, actual, variance, percent, state };
  }).sort((a, b) => b.actual - a.actual);

  const budgeted = money([...budgetByCategory.values()].reduce((s, v) => s + v, 0));
  const spent = money([...spentByCategory.values()].reduce((s, v) => s + v, 0));

  return {
    rows,
    months: months.length,
    /** No budget set anywhere in the range: the screen says so rather
     *  than reporting every cedi spent as an overspend. */
    any: budgetByCategory.size > 0,
    total_budget: budgeted,
    total_actual: spent,
    total_variance: budgetByCategory.size > 0 ? money(budgeted - spent) : null,
  };
};

/**
 * GET /api/financial/budgets?year=&month=
 *
 * Every expense heading for one month, with whatever is budgeted
 * against it and what was spent — the editing view behind the panel.
 * Headings with nothing set come back with a null amount, so the form
 * shows the whole list rather than only what somebody has got to.
 */
const getBudgets = async (req, res) => {
  try {
    const now = new Date();
    const year = Number(req.query.year) || now.getFullYear();
    const month = Number(req.query.month) || (now.getMonth() + 1);

    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return res.status(400).json({ success: false, message: 'That is not a month.' });
    }

    const start = new Date(year, month - 1, 1);
    const end = new Date(year, month, 0, 23, 59, 59, 999);

    const [rows, spent, lastMonth] = await Promise.all([
      Budget.find({ year, month }).lean(),
      Expense.aggregate([
        { $match: { expense_date: { $gte: start, $lte: end } } },
        { $group: { _id: '$category', total: { $sum: '$amount' } } },
      ]),
      /** Last month's figures, offered as a starting point — never
       *  written. A budget that renews itself is one nobody rereads. */
      Budget.find(
        month === 1
          ? { year: year - 1, month: 12 }
          : { year, month: month - 1 }
      ).lean(),
    ]);

    const byCategory = new Map(rows.map((r) => [r.category, r]));
    const spentBy = new Map(spent.map((s) => [s._id, money(s.total)]));
    const lastBy = new Map(lastMonth.map((r) => [r.category, money(r.amount)]));

    return res.status(200).json({
      success: true,
      data: {
        year,
        month,
        categories: EXPENSE_CATEGORIES.map((category) => ({
          category,
          amount: byCategory.has(category) ? money(byCategory.get(category).amount) : null,
          spent: spentBy.get(category) || 0,
          last_month: lastBy.has(category) ? lastBy.get(category) : null,
          set_by: byCategory.get(category)?.set_by || '',
          set_at: byCategory.get(category)?.set_at || null,
        })),
      },
    });
  } catch (err) {
    console.error('Budgets error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * PUT /api/financial/budgets
 *
 * Set one heading's budget for one month. An empty amount clears it,
 * which is not the same as setting it to zero: nothing budgeted and
 * nothing to be spent are different decisions, and the screen shows
 * them differently.
 */
const setBudget = async (req, res) => {
  try {
    const now = new Date();
    const { category } = req.body || {};
    const year = Number(req.body?.year) || now.getFullYear();
    const month = Number(req.body?.month) || (now.getMonth() + 1);

    if (!EXPENSE_CATEGORIES.includes(category)) {
      return res.status(400).json({
        success: false,
        message: `"${category}" is not an expense heading. Use one of: ${EXPENSE_CATEGORIES.join(', ')}.`,
      });
    }
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return res.status(400).json({ success: false, message: 'That is not a month.' });
    }
    if (!Number.isInteger(year) || year < 2020 || year > 2100) {
      return res.status(400).json({ success: false, message: 'That is not a year this shop trades in.' });
    }

    const raw = req.body?.amount;
    const clearing = raw === null || raw === undefined || raw === '';

    if (clearing) {
      await Budget.deleteOne({ category, year, month });
      return res.status(200).json({
        success: true,
        data: { category, year, month, amount: null, message: `Budget for ${category} removed.` },
      });
    }

    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0) {
      return res.status(400).json({ success: false, message: 'A budget cannot be a negative amount.' });
    }

    const saved = await Budget.findOneAndUpdate(
      { category, year, month },
      {
        $set: {
          amount: money(amount),
          set_by: req.user?.username || '',
          set_at: new Date(),
        },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();

    return res.status(200).json({
      success: true,
      data: {
        category: saved.category,
        year: saved.year,
        month: saved.month,
        amount: money(saved.amount),
        set_by: saved.set_by,
        set_at: saved.set_at,
        message: `Budget for ${category} set.`,
      },
    });
  } catch (err) {
    console.error('Set budget error:', err.message);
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
      current, previous, perProduct, expenseRows, debts, refunds, stock, cashMonths, budgets,
      phone, prevPhone,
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
      budgetVsActual(start, end),
      phoneIncomeFor(start, end),
      phoneIncomeFor(prevStart, prevEnd),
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

    /**
     * The till's own gross profit. Kept separate from the total because
     * the margin is worked out on it: the phone money has no cost and
     * no sales line, and dividing it into the shop's turnover would
     * invent a margin out of two unrelated numbers.
     */
    const shopGross = money(revenue - cogs);
    const margin = revenue > 0 ? Number(((shopGross / revenue) * 100).toFixed(1)) : 0;

    /**
     * Profit, with the phone side of the business in it.
     *
     * The shop asked for the phone takings to count towards profit but
     * never towards sales, and that is what this does: `revenue` above
     * is the till alone, and every per-line and daily-sales figure on
     * this screen and elsewhere is untouched.
     *
     * The phone money is added in full because that system sends no
     * cost price. Until it can, profit is overstated by whatever the
     * handsets cost, and the screen says so beside the figure rather
     * than leaving somebody to work it out.
     */
    const grossProfit = money(shopGross + phone.amount);

    const prevRevenue = money(previous[0]?.revenue || 0);
    const prevCogs = money(previous[0]?.cogs || 0);
    const prevGross = money((prevRevenue - prevCogs) + prevPhone.amount);
    const prevMargin = prevRevenue > 0 ? ((prevRevenue - prevCogs) / prevRevenue) * 100 : 0;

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
          /** The till's own, before the phone money is added. */
          shop_gross_profit: shopGross,
          /**
           * The phone side of the business: money received on
           * dandorsolar.site, counted into profit and never into sales.
           */
          phone,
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
        budgets,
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

    const [salesData, expensesData, phone] = await Promise.all([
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
      phoneIncomeFor(
        startDate ? new Date(startDate) : new Date(2000, 0, 1),
        endDate ? new Date(new Date(endDate).setHours(23, 59, 59, 999)) : new Date()
      ),
    ]);

    const revenue = salesData[0]?.revenue || 0;
    const cogs = salesData[0]?.cogs || 0;
    const shop_gross_profit = revenue - cogs;
    const gross_profit = shop_gross_profit + phone.amount;
    const total_expenses = expensesData.reduce((sum, e) => sum + e.amount, 0);
    const net_profit = gross_profit - total_expenses;

    return res.status(200).json({
      success: true,
      data: {
        revenue,
        cogs,
        shop_gross_profit,
        phone_income: phone.amount,
        phone,
        phone_note: phone.amount > 0 ? PHONE_NOTE : '',
        gross_profit,
        /** Both margins are the shop's: the phone money is in neither
         *  revenue nor any cost, so it cannot make a percentage. */
        gross_margin: revenue > 0 ? ((shop_gross_profit / revenue) * 100).toFixed(2) : 0,
        expenses: expensesData,
        total_expenses,
        net_profit,
        net_margin: revenue > 0 ? (((shop_gross_profit - total_expenses) / revenue) * 100).toFixed(2) : 0,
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

module.exports = { getDashboard, getExecutive, getBudgets, setBudget, getProfitLoss, getBalanceSheet, getCashFlow };
