const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { SALES_SHEET_ROLES, maySeeSalesSheet } = require('../config/salesSheet');

const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'reportsController.js'), 'utf8'
);
const routes = fs.readFileSync(
  path.join(__dirname, '..', 'routes', 'reports.js'), 'utf8'
);
const browserRules = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'config', 'pageAccess.js'), 'utf8'
);
const page = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'Reports.jsx'), 'utf8'
);

/**
 * Each handler on its own. Ending a slice at a comment further down
 * the file means the next handler somebody writes above that comment
 * silently joins the slice — which is exactly how the catalogue test
 * started failing on this one's code.
 */
const sliceHandler = (name) => {
  const from = controller.indexOf(`const ${name} = async`);
  const after = controller.indexOf('\n};', from);
  return controller.slice(from, after === -1 ? undefined : after + 3);
};

const handler = sliceHandler('getSalesSheet');

/**
 * The shop named two people. A level would have taken in the COO and
 * the Managing Director, who were not named.
 */
test('the CEO and the Super Admin may print it, nobody else', () => {
  assert.deepEqual(SALES_SHEET_ROLES, ['CEO', 'Super Admin']);
  for (const role of ['CEO', 'Super Admin']) {
    assert.equal(maySeeSalesSheet(role), true, `${role} should be able to print it`);
  }
  for (const role of ['COO', 'Managing Director', 'Manager', 'Head of Department',
    'Sales', 'Engineer', 'Field Agent', undefined, null, '']) {
    assert.equal(maySeeSalesSheet(role), false, `${role} must not`);
  }
});

/** The browser's copy decides what is drawn; it must say the same thing. */
test('the screen and the server agree on who may print it', () => {
  const listed = /SALES_SHEET_ROLES = \[([^\]]+)\]/.exec(browserRules);
  assert.ok(listed, 'the browser copy must carry the list');
  const roles = listed[1].split(',').map((r) => r.trim().replace(/['"]/g, '')).filter(Boolean);
  assert.deepEqual(roles, SALES_SHEET_ROLES,
    'frontend/src/config/pageAccess.js has drifted from backend/config/salesSheet.js');
  assert.ok(page.includes('maySeeSalesSheet(user?.role)'),
    'and the panel must be drawn from that rule, not from a level');
});

/** A hidden button is not a permission. */
test('the handler refuses anybody else, whatever the screen drew', () => {
  assert.ok(handler.includes('if (!maySeeSalesSheet(req.user?.role))'));
  assert.ok(handler.includes('res.status(403)'));
  assert.match(routes, /router\.get\('\/sales-sheet', authenticate, requireLevel\(3\), getSalesSheet\)/);
});

/** Dates the wrong way round produce an empty sheet and a puzzled owner. */
test('a backwards date range is refused, and said plainly', () => {
  assert.ok(handler.includes('if (start > end)'));
  assert.ok(handler.includes('The first date is after the last one.'));
  assert.ok(page.includes('sheetFrom > sheetTo'),
    'the screen should say so before asking the server');
});

/**
 * A debt payment is an older sale being paid for. Counting it as a sale
 * would make a week of collections read as a week of trading.
 */
test('debt collections are listed but counted apart from selling', () => {
  assert.ok(handler.includes("const isCollection = (s) => s.payment_status === 'debt_payment'"));
  assert.ok(handler.includes('collectedTotal += amount;'));
  assert.ok(/label: 'Debts collected'/.test(handler),
    'and reported as their own figure');
});

/** Only money that actually left the drawer comes off the total. */
test('only approved refunds are taken off', () => {
  assert.ok(/Refund\.find\(\{ refund_date: \{[^}]+\}, status: 'approved' \}\)/.test(handler));
  assert.ok(handler.includes('soldTotal + collectedTotal - refundTotal'));
});

/**
 * Money out is bracketed on the rows; the subtotal printed a minus sign
 * instead, which is two conventions on one sheet.
 */
test('money going out is bracketed on every row that shows it', () => {
  const fmt = handler.slice(handler.indexOf("key: 'amount'"));
  assert.ok(fmt.includes('return v < 0 ? `(${cash(Math.abs(v))})` : cash(v);'));
  assert.ok(!/if \(r\.subtotal\) return cash\(v\);/.test(fmt),
    'the subtotal must not escape the bracket rule');
});

/** The one row on the sheet that has to be legible. */
test("the day heading is short enough not to be cut off", () => {
  const label = handler.slice(handler.indexOf('const dayLabel'), handler.indexOf('const longDay'));
  assert.ok(label.includes("month: 'short'"),
    'the long month was cut at "02 DECEMBE…" by the time column');
  assert.ok(handler.includes("key: 'when', label: 'TIME', weight: 3.2"),
    'and the column was widened to suit');
});

/** It is a sheet about money, so it says where the money ended up. */
test('the summary carries what was sold, collected, refunded and kept', () => {
  for (const label of ['Sales', 'Sold', 'Debts collected', 'Refunded', 'Discounts given', 'Kept']) {
    assert.ok(handler.includes(`label: '${label}'`), `the summary is missing "${label}"`);
  }
});

// ── the goods themselves, rather than the receipts ──────────────────

const products = sliceHandler('getProductsSold');

/** The same two people; a hidden button is still not a permission. */
test('the products-sold sheet is gated the same way, and checked again', () => {
  assert.ok(products.includes('if (!maySeeSalesSheet(req.user?.role))'));
  assert.ok(products.includes('res.status(403)'));
  assert.match(routes, /router\.get\('\/products-sold', authenticate, requireLevel\(3\), getProductsSold\)/);
});

/**
 * A debt payment is an older sale being paid for. If one carried items
 * they would be counted a second time — the same panel sold twice.
 */
test('debt payments contribute no goods', () => {
  assert.ok(products.includes("payment_status: { $ne: 'debt_payment' }"));
});

/**
 * Forty sold with six returned is a line somebody will reorder forty
 * of. Returns have to come off, in pieces and in money.
 */
test('returns are netted off, in pieces and in value', () => {
  assert.ok(products.includes("status: 'approved'"),
    'only an approved refund has actually brought goods back');
  assert.ok(products.includes('row.returned += Number(item.quantity) || 0'));
  assert.ok(products.includes('net_pieces: row.pieces - row.returned'));
  assert.ok(products.includes('net_value: money2(row.value - row.returned_value)'));
});

/** A product deleted since it sold still sold. */
test('a line survives its product record being deleted', () => {
  assert.ok(products.includes("? `id:${String(item.product_id)}`"));
  assert.ok(/name:\$\{item\.variant_name/.test(products) || products.includes('`name:${'),
    'a sold item with no product id must still get a row, keyed on its name');
});

/** This is the trading record, not the margin report. */
test('no cost price or margin reaches the products sheet', () => {
  for (const word of ['cost_price', 'margin', 'profit']) {
    assert.ok(!products.includes(word), `the products sheet must not read ${word}`);
  }
  assert.ok(products.includes('Selling prices only.'), 'and it should say so on the page');
});

/** Pieces would rank a box of bulbs above a roof of panels. */
test('lines are ranked by value within each side of the business', () => {
  assert.ok(products.includes('(b.net_value - a.net_value)'));
  assert.ok(products.includes('ORDER.indexOf(a.aspect) - ORDER.indexOf(b.aspect)'));
});

test('the summary says products, pieces sold, pieces returned and value', () => {
  for (const label of ['Products', 'Pieces sold', 'Pieces returned', 'Value']) {
    assert.ok(products.includes(`label: '${label}'`), `the summary is missing "${label}"`);
  }
});

/** Both sheets answer halves of one question, so they share the dates. */
test('both sheets print from the one pair of dates on the screen', () => {
  assert.ok(page.includes('printRange(getProductsSold'), 'the products button must use them');
  assert.ok(page.includes('startDate: sheetFrom, endDate: sheetTo'));
});
