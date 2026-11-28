const mongoose = require('mongoose');
const { EXPENSE_CATEGORIES } = require('../config/expenseCategories');

/**
 * What the shop means to spend on something in a month.
 *
 * Budgets are set against the expense categories the shop already
 * uses — rent, transport, salaries — because a budget against a
 * heading nobody files expenses under is a budget nothing can ever be
 * compared to.
 *
 * One row per category per month. Deliberately not carried forward
 * automatically: a budget that renews itself is one nobody looks at
 * again, and "we have always spent this much on fuel" is the thing a
 * budget exists to interrupt. The screen offers last month's figure as
 * a starting point and somebody has to agree to it.
 *
 * A month with no row is not a budget of zero. It is a month nobody
 * budgeted, and the screen says so rather than reporting every cedi
 * spent as an overspend.
 */
const BudgetSchema = new mongoose.Schema(
  {
    category: {
      type: String,
      enum: EXPENSE_CATEGORIES,
      required: true,
      trim: true,
    },

    /** The month this is for. Two numbers, not a date: a budget belongs
     *  to November, not to a moment in it. */
    year: { type: Number, required: true, min: 2020, max: 2100 },
    month: { type: Number, required: true, min: 1, max: 12 },

    amount: { type: Number, required: true, min: 0 },

    note: { type: String, trim: true, default: '' },

    /** Who set it and when. A figure nobody can account for is worse
     *  than no figure at all. */
    set_by: { type: String, trim: true, default: '' },
    set_at: { type: Date, default: Date.now },
  },
  { timestamps: false }
);

/** One row per category per month, enforced by the database. */
BudgetSchema.index({ category: 1, year: 1, month: 1 }, { unique: true });
BudgetSchema.index({ year: -1, month: -1 });

module.exports = mongoose.model('Budget', BudgetSchema);
