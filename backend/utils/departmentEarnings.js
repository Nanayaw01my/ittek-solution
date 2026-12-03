const mongoose = require('mongoose');
const Sale = require('../models/Sale');
const Product = require('../models/Product');
const Category = require('../models/Category');
const Refund = require('../models/Refund');
const Dispatch = require('../models/Dispatch');
const Installation = require('../models/Installation');
const User = require('../models/User');
const { classify, ASPECT_KEYS } = require('../config/aspects');

/**
 * What each side of the business actually brought in, in a month.
 *
 * Worked out from the shop's own records rather than typed in, because
 * a target somebody has to keep updating by hand is a target that is
 * out of date by Wednesday.
 *
 * Only what was sold on the road counts.
 *
 * The shop's rule: goods sold over the counter are not part of a
 * target. A head of department is measured on what their people took
 * out and sold, not on walk-in trade the shop would have had anyway.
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
const departmentOfHead = (user) => {
  if (!user) return null;
  if (user.role !== 'Head of Department') return null;
  const runs = (user.departments || [])
    .map((d) => String(d).toLowerCase().trim())
    .filter((d) => ASPECT_KEYS.includes(d) && d !== 'other');
  return runs.length === 1 ? runs[0] : null;
};

const sheetOwners = async (sheets) => {
  const agentIds = [...new Set(
    sheets.map((d) => d.agent_user_id).filter(Boolean).map(String)
  )].filter((id) => mongoose.isValidObjectId(id));

  if (agentIds.length === 0) return new Map();

  const heads = await User.find({
    _id: { $in: agentIds },
    role: 'Head of Department',
  }).select('departments').lean();

  const deptOf = new Map();
  for (const head of heads) {
    const dept = departmentOfHead({ ...head, role: 'Head of Department' });
    if (dept) deptOf.set(String(head._id), dept);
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

  const ids = [...new Set(
    sales.flatMap((s) => (s.items || []).map((i) => i.product_id).filter(Boolean)).map(String)
  )].filter((id) => mongoose.isValidObjectId(id));

  const [products, categories] = await Promise.all([
    Product.find({ _id: { $in: ids } }).select('name aspect category_id').lean(),
    Category.find({}).select('name aspect').lean(),
  ]);

  const catById = new Map(categories.map((c) => [String(c._id), c]));
  const prodById = new Map(products.map((p) => [String(p._id), p]));

  const byAspect = new Map(ASPECT_KEYS.map((k) => [k, blank()]));
  /** Which sale fell on which side, so refunds can be put back. */
  const saleAspect = new Map();

  for (const sale of sales) {
    /**
     * A head of department out on the road owns the whole sheet, so
     * every line on this sale is his department's and the product is
     * not consulted.
     */
    const ownedBy = saleOwner.get(String(sale._id)) || null;

    for (const item of sale.items || []) {
      const product = prodById.get(String(item.product_id)) || { name: item.product_name };
      const category = product.category_id ? catById.get(String(product.category_id)) : null;
      const aspect = ownedBy
        || classify({ ...product, product_name: item.product_name }, category).aspect;

      const row = byAspect.get(aspect) || byAspect.get('other');
      row.revenue += Number(item.total) || 0;
      row.pieces += Number(item.quantity) || 0;
      row.sales.add(String(sale._id));

      /**
       * A sale of panels and a router belongs to both sides, so a
       * refund against it cannot simply be charged to one. The biggest
       * line decides, which is the best answer available without
       * asking the customer which half they brought back.
       */
      const held = saleAspect.get(String(sale._id));
      const value = Number(item.total) || 0;
      // A sheet with an owner needs no deciding: the refund goes back
      // where the money went, to him.
      if (ownedBy) {
        saleAspect.set(String(sale._id), { aspect: ownedBy, value: Infinity });
      } else if (!held || value > held.value) {
        saleAspect.set(String(sale._id), { aspect, value });
      }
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
   * The same rule as the takings: a head of department out on the road
   * owns the whole sheet. Goods in his boot are his department's,
   * whatever they are — the two halves of the screen have to agree, or
   * a head sees stock out against Solar and money against IT for the
   * one trip.
   */
  const owners = await sheetOwners(sheets);

  const ids = [...new Set(
    sheets.flatMap((d) => (d.items || []).map((i) => i.product_id).filter(Boolean)).map(String)
  )].filter((id) => mongoose.isValidObjectId(id));

  const [products, categories] = await Promise.all([
    Product.find({ _id: { $in: ids } }).select('name aspect category_id').lean(),
    Category.find({}).select('name aspect').lean(),
  ]);
  const catById = new Map(categories.map((c) => [String(c._id), c]));
  const prodById = new Map(products.map((p) => [String(p._id), p]));

  const out = new Map(ASPECT_KEYS.map((k) => [k, 0]));

  for (const sheet of sheets) {
    for (const item of sheet.items || []) {
      const left = (Number(item.quantity_issued) || 0)
        - (Number(item.quantity_returned) || 0)
        - (Number(item.quantity_sold) || 0);
      if (left <= 0) continue;

      const product = prodById.get(String(item.product_id)) || { name: item.product_name };
      const category = product.category_id ? catById.get(String(product.category_id)) : null;
      const aspect = owners.get(String(sheet._id))
        || classify({ ...product, product_name: item.product_name }, category).aspect;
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
  departmentOfHead,
};
