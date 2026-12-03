const crypto = require('crypto');
const Dispatch = require('../models/Dispatch');
const Product = require('../models/Product');
const Debt = require('../models/Debt');
const Sale = require('../models/Sale');
const AppFieldSale = require('../models/AppFieldSale');
const { createSaleWithInvoice } = require('./generateInvoice');
const { normaliseGhanaPhone } = require('./phone');

/**
 * The field link with the phone app (dandorsolar.site).
 *
 * Field agents now sell from the Dan & Dor app on their phones. The goods
 * still go out on a dispatch sheet here, and that sheet stays the truth about
 * what each agent is holding. Two things cross between the systems:
 *
 *  1. OUT: the sheets. The phone app reads GET /api/field-link/dispatches with
 *     a key, and sets each agent's stock in the app to what is still out on
 *     their sheets. Returns at the counter therefore come off the agent's
 *     stock in the app as well.
 *
 *  2. IN: what the agent sold. Every ten minutes this pulls the app's product
 *     sales and the money recorded against them, and puts each sale on the
 *     agent's sheet the way the Pay button would: the goods are marked sold,
 *     a real sale is written (so it is in the day's takings), and anything not
 *     yet paid — an installment plan — becomes a debt here. Later installments
 *     the agent records in the app are added to that debt as they come in.
 *
 * Nothing is applied twice: each app sale and each app payment is remembered
 * in AppFieldSale.
 */

const APP_BASE = () => (process.env.PHONE_APP_API_URL || 'https://dandorsolar.site/api/v1').replace(/\/+$/, '');
const APP_KEY = () => String(process.env.FIELD_LINK_APP_KEY || process.env.PHONE_APP_API_KEY || '').trim();
const r2 = (n) => Number((Number(n) || 0).toFixed(2));

// ── 1. The sheets, for the phone app ───────────────────────────────────────

/** Same rule as the targets key: compared in constant time, never logged. */
const keyAccepted = (req) => {
  // Trimmed on both sides: a space pasted with the key on Render gave a 401.
  const expected = String(process.env.FIELD_LINK_API_KEY || '').trim();
  if (!expected) return false;
  const header = String(req.get('x-api-key') || (req.get('authorization') || '').replace(/^Bearer\s+/i, '')).trim();
  if (!header) return false;
  const a = Buffer.from(String(header));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/**
 * GET /api/field-link/dispatches
 *
 * Every sheet still open, plus the ones closed in the last 30 days (so the app
 * sees a sheet close). Per line: issued, returned, sold here, and still out.
 */
const listDispatches = async (req, res) => {
  if (!String(process.env.FIELD_LINK_API_KEY || '').trim()) {
    return res.status(503).json({ success: false, message: 'The field link is not switched on. Set FIELD_LINK_API_KEY on the server.' });
  }
  if (!keyAccepted(req)) return res.status(401).json({ success: false, message: 'Bad or missing API key.' });
  try {
    const recent = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const sheets = await Dispatch.find({ $or: [{ status: { $ne: 'closed' } }, { updatedAt: { $gte: recent } }] })
      .populate({ path: 'agent_user_id', select: 'username email' })
      .sort({ issued_at: 1 })
      .lean();
    const ids = [...new Set(sheets.flatMap((d) => d.items.map((i) => String(i.product_id || ''))).filter(Boolean))];
    const products = await Product.find({ _id: { $in: ids } }).select('sku barcode category').lean();
    const pmap = new Map(products.map((p) => [String(p._id), p]));
    return res.json({
      success: true,
      data: sheets.map((d) => ({
        id: String(d._id),
        dispatch_no: d.dispatch_no,
        status: d.status,
        updated_at: d.updatedAt,
        agent: {
          name: d.agent_name,
          phone: d.agent_phone || null,
          email: d.agent_user_id?.email || null,
          username: d.agent_user_id?.username || null,
          staff_id: d.agent_staff_id || null,
        },
        app_sale_ids: (d.sales || []).map((s) => s.app_sale_id).filter(Boolean),
        items: d.items.map((i) => {
          const p = pmap.get(String(i.product_id || '')) || {};
          return {
            product_id: i.product_id ? String(i.product_id) : null,
            line_key: `${i.product_id || i.product_name}|${i.variant_sku || ''}`,
            name: i.variant_name ? `${i.product_name} (${i.variant_name})` : i.product_name,
            sku: i.variant_sku || p.sku || null,
            barcode: i.barcode || p.barcode || null,
            category: p.category || null,
            unit_price: i.unit_price || 0,
            quantity_issued: i.quantity_issued,
            quantity_returned: i.quantity_returned || 0,
            quantity_sold: i.quantity_sold || 0,
            // A closed sheet has nothing out, whatever the numbers say: closing
            // writes the remainder off.
            out: d.status === 'closed' ? 0 : Math.max(0, i.quantity_issued - (i.quantity_returned || 0) - (i.quantity_sold || 0)),
          };
        }),
      })),
    });
  } catch (err) {
    console.error('Field link list error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ── 2. What agents sold in the app, onto their sheets ──────────────────────

const appGet = async (path, params) => {
  const url = new URL(`${APP_BASE()}${path}`);
  Object.entries(params || {}).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url, {
    headers: { 'X-API-Key': APP_KEY(), Authorization: `Bearer ${APP_KEY()}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.success) {
    const why = body?.error?.message || body?.message || `HTTP ${res.status}`;
    throw new Error(`${path}: ${why}`);
  }
  return body;
};
const appAll = async (path, from) => {
  const out = [];
  for (let page = 1; page <= 25; page++) {
    // eslint-disable-next-line no-await-in-loop
    const b = await appGet(path, { from, page, limit: 200 });
    out.push(...(b.data || []));
    if (!b.has_more) break;
  }
  return out;
};

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const METHOD = { cash: 'cash', momo: 'mobile_money', paystack: 'mobile_money', bank: 'mobile_money' };

/** The sheet line this app sale came off: the agent's, with that product, enough still out. */
const findLine = (sheets, sale) => lineSearch(sheets, sale).hit;

/**
 * The same search, also saying why nothing fitted: the shop needs to know
 * whether it is the DSR, the product or the quantity that does not match.
 */
const lineSearch = (sheets, sale) => {
  const phone = normaliseGhanaPhone(sale.dsr?.phone || '') || null;
  const name = norm(sale.dsr?.name);
  const email = norm(sale.dsr?.email);
  const sid = norm(sale.dsr?.staff_id);
  const isAgent = (d) => {
    // The shared Staff ID settles it when both sides have one.
    if (sid && d.agent_staff_id) return norm(d.agent_staff_id) === sid;
    return Boolean((phone && normaliseGhanaPhone(d.agent_phone || '') === phone)
      || (name && norm(d.agent_name) === name)
      || (email && norm(d.agent_user_id?.email) === email));
  };
  const isProduct = (i) => (sale.product_external_id && String(i.product_id) === String(sale.product_external_id))
    || (sale.sku && (i.variant_sku === sale.sku || i.barcode === sale.sku))
    || norm(i.variant_name ? `${i.product_name} (${i.variant_name})` : i.product_name) === norm(sale.product)
    || norm(i.product_name) === norm(sale.product);
  const who = sale.dsr ? `${sale.dsr.name || 'the DSR'}${sale.dsr.staff_id ? ` (${sale.dsr.staff_id})` : ''}` : null;
  if (!sale.dsr) return { hit: null, reason: 'Sold from the Dan & Dor office, not by a DSR, so there is no sheet to put it on.' };
  const mine = sheets.filter((d) => d.status !== 'closed' && isAgent(d));
  if (!mine.length) {
    return { hit: null, reason: `No open Field Dispatch sheet for ${who}. Issue their goods as "Dan & Dor DSR" so the sheet carries their Staff ID.` };
  }
  let most = 0;
  let listed = false;
  for (const d of mine) {
    for (const i of d.items) {
      if (!isProduct(i)) continue;
      listed = true;
      const out = i.quantity_issued - (i.quantity_returned || 0) - (i.quantity_sold || 0);
      if (out >= sale.qty) return { hit: { dispatch: d, item: i }, reason: null };
      most = Math.max(most, out);
    }
  }
  if (!listed) return { hit: null, reason: `${sale.product} is not on ${who}'s sheet ${mine.map((d) => d.dispatch_no).join(', ')}.` };
  return { hit: null, reason: `Only ${most} ${sale.product} still out on ${who}'s sheet; the app sold ${sale.qty}.` };
};

// ── 3. The app's DSRs, for the "Issue goods" screen ────────────────────────

let staffCache = { at: 0, list: null };
/**
 * Dan & Dor's active DSRs with their Staff IDs, from the app. Kept for five
 * minutes so opening the issue screen does not call the app every time.
 */
const appStaff = async ({ fresh = false } = {}) => {
  if (!APP_KEY()) {
    const e = new Error('The Dan & Dor link has no key. Set FIELD_LINK_APP_KEY on the server.'); e.status = 503; throw e;
  }
  if (!fresh && staffCache.list && Date.now() - staffCache.at < 5 * 60 * 1000) return staffCache.list;
  const body = await appGet('/staff');
  staffCache = { at: Date.now(), list: Array.isArray(body.data) ? body.data : [] };
  return staffCache.list;
};

/** GET /api/dispatches/dandor-staff */
const listAppStaff = async (req, res) => {
  try {
    return res.json({ success: true, data: await appStaff({ fresh: req.query.fresh === '1' }) });
  } catch (err) {
    let why = err.message;
    if (/No such API endpoint/i.test(why)) why = 'the Dan & Dor app (dandorsolar.site) needs redeploying to share its DSR list.';
    else if (/needs "products:read"/i.test(why)) why = 'the Dan & Dor key on this server needs "Read products" ticked in the app\'s API keys.';
    else if (/not valid|switched off/i.test(why)) why = 'the Dan & Dor key on this server (FIELD_LINK_APP_KEY or PHONE_APP_API_KEY) is wrong or switched off.';
    return res.status(err.status || 502).json({ success: false, message: `Could not load the Dan & Dor DSRs: ${why}` });
  }
};

const statusFor = (d) => {
  const issued = d.items.reduce((s, i) => s + i.quantity_issued, 0);
  const settled = d.items.reduce((s, i) => s + (i.quantity_returned || 0) + (i.quantity_sold || 0), 0);
  if (settled <= 0) return 'issued';
  return settled >= issued ? 'closed' : 'partly_returned';
};

/** A payment against the debt, the way the Debts screen records one. */
const payDebt = async (debtId, pay, userId, saleNo) => {
  const debt = await Debt.findById(debtId);
  if (!debt || debt.status === 'paid') return false;
  const amount = Math.min(r2(pay.amount), r2(debt.amount_owed - debt.amount_paid));
  if (!(amount > 0)) return false;
  debt.payments.push({ amount, payment_date: new Date(pay.date || Date.now()), receipt_no: `APP-${pay.id}`, recorded_by: userId });
  debt.amount_paid = r2(debt.amount_paid + amount);
  await debt.save();
  await createSaleWithInvoice({
    user_id: userId,
    customer_name: debt.customer_name,
    customer_phone: debt.customer_phone,
    subtotal: amount, discount: 0, total_amount: amount, cart_total: amount, debt_amount: 0,
    payment_status: 'debt_payment',
    payment_method: METHOD[pay.method] || 'cash',
    payments: [{ method: METHOD[pay.method] || 'cash', amount }],
    client_ref: `ddapp-pay:${pay.id}`,
    dispatch_ref: saleNo,
    items: [],
  });
  return true;
};

/**
 * Pull and apply. Returns a report for the screen; never throws for one bad
 * sale — that one is listed and tried again next time.
 */
const syncFromAppSales = async () => {
  if (!APP_KEY()) {
    lastReport = { ok: false, reason: 'No key. Set FIELD_LINK_APP_KEY (a Dan & Dor key with "Read products") on the server.', at: new Date(), applied: 0, payments_added: 0, waiting: [], errors: [] };
    return lastReport;
  }
  const from = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const report = { ok: true, applied: 0, payments_added: 0, waiting: [], errors: [] };
  let sales; let payments;
  try {
    [sales, payments] = await Promise.all([appAll('/product-sales', from), appAll('/product-payments', from)]);
  } catch (err) {
    lastReport = { ok: false, reason: err.message, at: new Date(), applied: 0, payments_added: 0, waiting: [], errors: [] };
    return lastReport;
  }
  const paysBySale = new Map();
  for (const p of payments) {
    if (!paysBySale.has(p.sale_id)) paysBySale.set(p.sale_id, []);
    paysBySale.get(p.sale_id).push(p);
  }
  const sheets = await Dispatch.find({ status: { $ne: 'closed' } }).populate({ path: 'agent_user_id', select: 'email' }).sort({ issued_at: 1 });

  for (const s of sales.sort((a, b) => new Date(a.date) - new Date(b.date))) {
    if (s.status === 'cancelled') continue;
    try {
      const pays = (paysBySale.get(String(s.id)) || []).sort((a, b) => new Date(a.date) - new Date(b.date));
      const done = await AppFieldSale.findOne({ app_sale_id: String(s.id) });
      if (done) {
        // Installments recorded in the app since: onto the debt here.
        const fresh = pays.filter((p) => !done.applied_payment_ids.includes(String(p.id)));
        for (const p of fresh) {
          // eslint-disable-next-line no-await-in-loop
          if (done.debt_id) await payDebt(done.debt_id, p, done.user_id, s.sale_no);
          done.applied_payment_ids.push(String(p.id));
          report.payments_added += 1;
        }
        if (fresh.length) await done.save();
        continue;
      }

      const { hit, reason } = lineSearch(sheets, s);
      if (!hit) {
        report.waiting.push({ sale: s.sale_no, date: s.date, dsr: s.dsr?.name || null, staff_id: s.dsr?.staff_id || null, product: s.product, qty: s.qty, total: s.total, reason });
        continue;
      }
      const { dispatch, item } = hit;
      const total = r2(s.total);
      const paidSplits = new Map();
      for (const p of pays) {
        const m = METHOD[p.method] || 'cash';
        paidSplits.set(m, r2((paidSplits.get(m) || 0) + Number(p.amount)));
      }
      const paid = Math.min(total, r2([...paidSplits.values()].reduce((a, b) => a + b, 0)));
      const debtAmount = r2(total - paid);
      const splits = [...paidSplits.entries()].map(([method, amount]) => ({ method, amount }));
      // Price before the DSR's discount, and the discount, as the till records them.
      const listTotal = r2(Number(s.list_total) > 0 ? s.list_total : total);
      const off = r2(Math.max(0, listTotal - total));
      const unit = r2(listTotal / s.qty);

      item.quantity_sold = (item.quantity_sold || 0) + s.qty;
      const sale = await createSaleWithInvoice({
        user_id: dispatch.issued_by,
        customer_name: s.customer?.name || `Field sale — ${dispatch.agent_name}`,
        customer_phone: s.customer?.phone,
        subtotal: listTotal, discount: off, discount_type: 'fixed',
        total_amount: paid, cart_total: total, debt_amount: debtAmount,
        payment_status: debtAmount > 0 ? 'partial' : 'paid',
        payment_method: splits.length > 1 ? 'split' : (splits[0]?.method || 'cash'),
        payments: splits,
        dispatch_ref: dispatch.dispatch_no,
        client_ref: `ddapp:${s.id}`,
        items: [{
          product_id: item.product_id, product_name: item.product_name, variant_sku: item.variant_sku,
          variant_name: item.variant_name, barcode: item.barcode, quantity: s.qty, unit_price: unit,
          cost_price: item.cost_price || 0, total: listTotal,
        }],
      });
      let debt = null;
      if (debtAmount > 0) {
        debt = await Debt.create({
          sale_id: sale._id,
          customer_name: s.customer?.name || 'Field customer',
          customer_phone: s.customer?.phone,
          amount_owed: debtAmount,
          amount_paid: 0,
          // No date: the phone app texts the customer and the agent collects.
          // A date here would set the shop's debt chaser texting them too.
          due_date: null,
          created_by: dispatch.issued_by,
          notes: `Dan & Dor app sale ${s.sale_no} (${s.mode === 'installment' ? 'installments' : 'part paid'}). Paid to agent ${dispatch.agent_name}; payments arrive from the app.`,
        });
      }
      dispatch.sales.push({ sale_id: sale._id, invoice_no: sale.invoice_no, amount: paid, customer_name: s.customer?.name, paid_at: new Date(s.date || Date.now()), app_sale_id: String(s.id) });
      dispatch.status = statusFor(dispatch);
      if (dispatch.status === 'closed') { dispatch.closed_at = new Date(); dispatch.closed_by = dispatch.issued_by; }
      await dispatch.save();
      await AppFieldSale.create({
        app_sale_id: String(s.id), app_sale_no: s.sale_no, dispatch_id: dispatch._id, sale_id: sale._id,
        debt_id: debt?._id || null, user_id: dispatch.issued_by, applied_payment_ids: pays.map((p) => String(p.id)),
      });
      report.applied += 1;
    } catch (err) {
      report.errors.push(`${s.sale_no}: ${err.message}`);
    }
  }
  report.waiting = report.waiting.slice(0, 40);
  report.errors = report.errors.slice(0, 20);
  report.at = new Date();
  lastReport = report;
  if (report.applied || report.payments_added) console.log(`[field-link] ${report.applied} app sale(s), ${report.payments_added} payment(s) applied.`);
  return report;
};

let lastReport = null;
const lastSync = () => lastReport;

/** Every ten minutes while the key is set. */
const startFieldLink = () => {
  if (!APP_KEY() || process.env.FIELD_LINK_PULL === 'off') return;
  const tick = () => syncFromAppSales().catch((e) => console.error('[field-link]', e.message));
  setTimeout(tick, 60 * 1000);
  setInterval(tick, 10 * 60 * 1000);
  console.log('[field-link] pulling Dan & Dor app sales every 10 minutes.');
};

const linkConfigured = () => Boolean(APP_KEY());

module.exports = { listDispatches, syncFromAppSales, startFieldLink, lastSync, linkConfigured, keyAccepted, findLine, lineSearch, appStaff, listAppStaff };
