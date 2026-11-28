const Target = require('../models/Target');
const { PHONE_DEPARTMENT } = require('./phoneAppSync');

/**
 * The phone side of the business, as the rest of the system sees it.
 *
 * The phones are sold on dandorsolar.site and their money never passes
 * through this till. The shop wants it counted towards profit and never
 * towards sales, so every screen that reports a profit asks this one
 * helper — one implementation, so two screens cannot quote the owners
 * different profits for the same month.
 *
 * The figure is money RECEIVED: down payments and the weekly payments
 * that follow, never the value of handsets signed for.
 *
 * It is read from what the Targets sync last stored rather than fetched
 * from that system on every page load, so a dashboard still opens when
 * that system is down — at the cost of being as fresh as the last sync.
 *
 * NO COST PRICE comes across. The takings are therefore counted into
 * profit in full, which flatters profit by whatever the handsets cost.
 * The shop asked for it this way; every screen that uses this says so
 * beside the figure rather than leaving somebody to find out.
 */

/**
 * The months a range touches, as {year, month} pairs.
 *
 * The phone figure belongs to a calendar month, and a range picked on a
 * screen rarely lines up with one. Capped so a range typed in wrong
 * cannot walk for ever.
 */
const monthsBetween = (start, end) => {
  const out = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  while (cursor <= end && out.length < 60) {
    out.push({ year: cursor.getFullYear(), month: cursor.getMonth() + 1 });
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return out;
};

/**
 * What the phone business took over a range.
 *
 * @returns {{amount:number, months_reported:number, months_in_range:number,
 *            last_reported:Date|null}}
 */
const phoneIncomeFor = async (start, end) => {
  const months = monthsBetween(start, end);
  if (months.length === 0) {
    return { amount: 0, months_reported: 0, months_in_range: 0, last_reported: null };
  }

  const rows = await Target.find({
    department: PHONE_DEPARTMENT,
    $or: months.map((m) => ({ year: m.year, month: m.month })),
    external_amount: { $ne: null },
  }).select('year month external_amount external_set_at').lean();

  const amount = Number(
    rows.reduce((s, r) => s + (Number(r.external_amount) || 0), 0).toFixed(2)
  );
  const reported = rows
    .map((r) => r.external_set_at)
    .filter(Boolean)
    .sort((a, b) => new Date(b) - new Date(a))[0] || null;

  return {
    amount,
    /**
     * How many of the months in the range that system has reported. A
     * month missing is a month nobody has synced, not a month of no
     * trade, and the screens say which.
     */
    months_reported: rows.length,
    months_in_range: months.length,
    last_reported: reported,
  };
};

/**
 * The whole of a month, for a screen that reports "this month" rather
 * than a range the user picked.
 */
const phoneIncomeForMonth = (date = new Date()) => phoneIncomeFor(
  new Date(date.getFullYear(), date.getMonth(), 1),
  new Date(date.getFullYear(), date.getMonth() + 1, 0, 23, 59, 59, 999)
);

/**
 * The one sentence every screen prints beside the figure. Kept here so
 * it cannot drift from one screen to the next.
 */
const PHONE_NOTE = 'Money received on the phone system. Counted in profit, '
  + 'never in sales. That system sends no cost price, so it is counted in full.';

module.exports = { monthsBetween, phoneIncomeFor, phoneIncomeForMonth, PHONE_NOTE };
