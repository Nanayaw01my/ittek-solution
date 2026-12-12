const mongoose = require('mongoose');
const Sale = require('../models/Sale');
const Refund = require('../models/Refund');
const Dispatch = require('../models/Dispatch');
const Installation = require('../models/Installation');
const User = require('../models/User');
const { ASPECT_KEYS } = require('../config/aspects');

/**
 * What each side of the business actually brought in, in a month.
 *
 * Worked out from the shop's own records rather than typed in, because
 * a target somebody has to keep updating by hand is a target that is
 * out of date by Wednesday.
 *
 * Only what the head of the department sold, on the road, counts.
 *
 * Two rules, and between them they decide every cedi on this screen.
 *
 * First: goods sold over the counter are not part of a target. Walk-in
 * trade is trade the shop would have had anyway.
 *
 * Second: of what is sold on the road, a department is credited with
 * the sheets ITS OWN HEAD took out, and nothing else. The product does
 * not decide. A sales attendant who takes a sheet out and sells a
 * solar panel builds nobody's target — the head of solar did not make
 * that trip, and crediting him for it was the thing that made these
 * figures untrustworthy.
 *
 * So this reads the sales that came off a field dispatch sheet and no
 * others. Those are real Sale records — taking a rep's money with the
 * Pay button writes one, with the products on it — and each dispatch
 * keeps the id of every sale raised against it. Following those ids is
 * what separates "sold on the road" from "sold at the counter", which
 * nothing on the sale itself says.
 *
 * Refunds come off, as they do everywhere else in the system now. A
 * department does not keep credit for a battery that came back.
 *
 * Goods still out on a sheet and not yet paid for are reported
 * separately and deliberately not counted. No money has come in, and a
 * target met with stock sitting in somebody's boot is not met.
 */

const money = (n) => Number((Number(n) || 0).toFixed(2));

const monthRange = (year, month) => ({
  from: new Date(year, month - 1, 1),
  to: new Date(year, month, 1),
});

const blank = () => ({ revenue: 0, refunded: 0, net: 0, pieces: 0, sales: new Set() });

/**
 * Whose target a field sheet's takings belong to.
 *
 * The shop's rule: when a head of department goes out on the road
 * himself, everything he sells that trip is his, whatever it was. If
 * the head of IT takes a sheet out and sells a solar panel, that
 * GH₵1,200 counts towards IT — he went out and he sold it. Goods taken
 * out by anybody else are credited the usual way, to the department
 * the product belongs to.
 *
 * It only applies to a head who runs exactly one department. Somebody
 * running two has no single target for the money to land in, and
 * guessing between them would put a figure in a place nobody could
 * account for — those sheets fall back to the product.
 *
 * @returns Map of dispatch id -> department key
 */
/**
 * The one department a head runs, or null.
 *
 * Null for somebody running two: there is no single target for the
 * money to land in, and guessing between them puts a figure somewhere
 * nobody can account for. Null for a head running none, and null for
 * 'other', which is a bookkeeping bucket rather than a department
 * anybody is measured on.
 */
/** The departments on an account, tidied and sifted of 'other'. */
const departmentsOn = (user) => (user?.departments || [])
  .map((d) => String(d).toLowerCase().trim())
  .filter((d) => ASPECT_KEYS.includes(d) && d !== 'other');

const departmentOfHead = (user) => {
  if (!user) return null;
  if (user.role !== 'Head of Department') return null;
  const runs = departmentsOn(user);
  return runs.length === 1 ? runs[0] : null;
};

/**
 * Whose target this person's selling builds.
 *
 * Two kinds of people have one, and nobody else does:
 *
 *  - a head of department, for the sheets they take out themselves;
 *  - a DSR a head registered under their own department, for the
 *    sheets that DSR takes out. Their selling is the head's team's
 *    selling, which is the point of taking them on.
 *
 * `registered_by` is what makes the second kind count, not the
 * department on its own. A field agent the CEO took on directly has no
 * head behind them, so their selling builds nobody's target — the same
 * safe default as before, rather than quietly crediting whichever
 * department somebody once typed on the account.
 */
const departmentOfSeller = (user) => {
  const head = departmentOfHead(user);
  if (head) return head;

  if (user?.role !== 'Field Agent') return null;
  if (!user.registered_by) return null;
  const runs = departmentsOn(user);
  return runs.length === 1 ? runs[0] : null;
};

const sheetOwners = async (sheets) => {
  const agentIds = [...new Set(
    sheets.map((d) => d.agent_user_id).filter(Boolean).map(String)
  )].filter((id) => mongoose.isValidObjectId(id));

  if (agentIds.length === 0) return new Map();

  const sellers = await User.find({
    _id: { $in: agentIds },
    role: { $in: ['Head of Department', 'Field Agent'] },
  }).select('role departments registered_by').lean();

  const deptOf = new Map();
  for (const seller of sellers) {
    const dept = departmentOfSeller(seller);
    if (dept) deptOf.set(String(seller._id), dept);
  }

  const owners = new Map();
  for (const sheet of sheets) {
    const dept = sheet.agent_user_id ? deptOf.get(String(sheet.agent_user_id)) : null;
    if (dept) owners.set(String(sheet._id), dept);
  }
  return owners;
};



/**
 * Everything, per department, for one month.
 *
 * One pass over the month's sales, which is the same work the Business
 * Lines screen does — the products and categories are fetched for what
 * actually sold rather than for the whole catalogue.
 */
const earningsFor = async (year, month) => {
  const { from, to } = monthRange(year, month);

  /**
   * Every sale ever raised against a dispatch sheet.
   *
   * Read from the sheets rather than from the sales, because a Sale
   * does not record that it came from the road — the link is kept on
   * the sheet, and it is the only thing that tells counter trade from
   * field trade.
   */
  const sheets = await Dispatch.find({ 'sales.0': { $exists: true } })
    .select('sales.sale_id agent_user_id')
    .lean();

  const fieldSaleIds = sheets
    .flatMap((d) => (d.sales || []).map((x) => x.sale_id))
    .filter(Boolean);

  /**
   * Sheets a head of department took out himself, and which department
   * each belongs to. Everything sold off one of those is that head's,
   * whatever the goods were.
   */
  const owners = await sheetOwners(sheets);

  /** Which sheet each sale came off, so the rule can be applied to it. */
  const saleOwner = new Map();
  for (const sheet of sheets) {
    const dept = owners.get(String(sheet._id));
    if (!dept) continue;
    for (const entry of sheet.sales || []) {
      if (entry.sale_id) saleOwner.set(String(entry.sale_id), dept);
    }
  }

  const sales = fieldSaleIds.length === 0 ? [] : await Sale.find({
    _id: { $in: fieldSaleIds },
    sale_date: { $gte: from, $lt: to },
    // Money against goods counted on the day they were sold. Counting
    // it again here would put the same panel in Solar twice.
    payment_status: { $ne: 'debt_payment' },
  }).select('_id items sale_date').lean();

  /*
   * No products or categories are read here any more. The sheet's head
   * decides which department a sale belongs to, so what the goods were
   * does not come into it — and two collections were being fetched on
   * every page load to answer a question nobody asks now.
   */

  const byAspect = new Map(ASPECT_KEYS.map((k) => [k, blank()]));

  /**
   * Field money that belongs to no department, and why it might not.
   *
   * `named_accounts` are sheets carrying a real account whose owner
   * the rule still would not place — almost always a head with no
   * department set, or with two. `typed_names` are sheets where
   * somebody typed a name at the counter instead of picking the
   * person, which leaves the sheet belonging to nobody at all.
   */
  const unattributed = {
    amount: 0,
    sales: new Set(),
    named_accounts: new Set(),
    typed_names: 0,
  };
  /** Which sale fell on which side, so refunds can be put back. */
  const saleAspect = new Map();

  for (const sale of sales) {
    /**
     * A head of department out on the road owns the whole sheet, so
     * every line on this sale is his department's and the product is
     * not consulted.
     */
    const ownedBy = saleOwner.get(String(sale._id)) || null;

    /**
     * Nobody's sheet, nobody's target. The sale is still a sale
     * everywhere else in the system — it is on the day's takings, the
     * sales sheet and the P&L — it simply builds no department's
     * figure here.
     *
     * Counted all the same, under `unattributed`. A head who sold
     * GH₵2,200 on the road and sees nothing on their row deserves to
     * be told the money was found and could not be placed, rather
     * than left to guess between an empty month and a broken screen.
     */
    if (!ownedBy) {
      for (const item of sale.items || []) {
        unattributed.amount += Number(item.total) || 0;
      }
      unattributed.sales.add(String(sale._id));
      for (const sheet of sheets) {
        if ((sheet.sales || []).some((e) => String(e.sale_id) === String(sale._id))) {
          if (sheet.agent_user_id) unattributed.named_accounts.add(String(sheet.agent_user_id));
          else unattributed.typed_names += 1;
          break;
        }
      }
      continue;
    }

    for (const item of sale.items || []) {
      const row = byAspect.get(ownedBy) || byAspect.get('other');
      row.revenue += Number(item.total) || 0;
      row.pieces += Number(item.quantity) || 0;
      row.sales.add(String(sale._id));

      /**
       * A refund goes back where the money went. Nothing to decide
       * any more: the sheet's head was credited with every line, so
       * every refund against it comes off him.
       */
      saleAspect.set(String(sale._id), { aspect: ownedBy });
    }
  }

  // Refunds given in this month, charged to the side the sale was on.
  const refunds = await Refund.find({
    status: 'approved',
    refund_date: { $gte: from, $lt: to },
  }).select('sale_id refund_amount').lean();

  for (const r of refunds) {
    const held = saleAspect.get(String(r.sale_id));
    const row = byAspect.get(held?.aspect || 'other') || byAspect.get('other');
    row.refunded += Number(r.refund_amount) || 0;
  }

  for (const row of byAspect.values()) {
    row.revenue = money(row.revenue);
    row.refunded = money(row.refunded);
    row.net = money(row.revenue - row.refunded);
    row.sales = row.sales.size;
  }

  byAspect.set('__unattributed', {
    amount: money(unattributed.amount),
    sales: unattributed.sales.size,
    named_accounts: unattributed.named_accounts.size,
    typed_names: unattributed.typed_names,
  });

  return byAspect;
};

/**
 * Stock out on field sheets and not yet paid for, per department.
 *
 * Reported beside the figure, never inside it. It is the honest answer
 * to "how are we doing" — a department two thousand short with eight
 * thousand sitting in a rep's boot is in a different position from one
 * two thousand short with nothing out — but it is not money the shop
 * has, and a target is about money the shop has.
 */
const stillOutFor = async () => {
  const sheets = await Dispatch.find({ status: { $ne: 'closed' } })
    .select('items agent_user_id')
    .lean();

  /**
   * The same rule as the takings, for the same reason: the two halves
   * of a row have to agree. A sheet belongs to the head who took it
   * out; stock in anybody else's boot belongs to no department, just
   * as the money from it counts towards no target.
   */
  const owners = await sheetOwners(sheets);

  const out = new Map(ASPECT_KEYS.map((k) => [k, 0]));

  for (const sheet of sheets) {
    const aspect = owners.get(String(sheet._id));
    // Nobody's sheet, nobody's row. The stock is still out, and Field
    // Dispatch is the screen that says so.
    if (!aspect) continue;

    for (const item of sheet.items || []) {
      const left = (Number(item.quantity_issued) || 0)
        - (Number(item.quantity_returned) || 0)
        - (Number(item.quantity_sold) || 0);
      if (left <= 0) continue;

      out.set(aspect, (out.get(aspect) || 0) + left * (Number(item.unit_price) || 0));
    }
  }

  for (const [k, v] of out) out.set(k, money(v));
  return out;
};

/**
 * Installations booked in the month, as a count.
 *
 * A count and not a figure, because an installation record carries a
 * customer, a date and the work, and no amount anywhere. The money for
 * the job is on the sale that goes with it and is already counted
 * there; counting it twice because it also appears here would be the
 * field-dispatch mistake by another route.
 */
const installationsFor = async (year, month) => {
  const { from, to } = monthRange(year, month);
  return Installation.countDocuments({
    scheduled_for: { $gte: from, $lt: to },
    status: { $nin: ['cancelled'] },
  });
};

module.exports = {
  earningsFor, stillOutFor, installationsFor, monthRange, money,
  departmentOfHead, departmentOfSeller,
};
