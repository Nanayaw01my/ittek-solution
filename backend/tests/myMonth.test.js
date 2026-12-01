const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'myWeekController.js'), 'utf8'
);
const routes = fs.readFileSync(
  path.join(__dirname, '..', 'routes', 'myWeek.js'), 'utf8'
);
const auth = fs.readFileSync(
  path.join(__dirname, '..', 'middleware', 'auth.js'), 'utf8'
);
const sheet = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'MonthSheet.jsx'), 'utf8'
);
const page = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'MyWeek.jsx'), 'utf8'
);

const handler = controller.slice(
  controller.indexOf('const getMyMonth'),
  controller.indexOf('GET /api/my-week/today')
);

/**
 * The whole point of the screen: it reports the person asking and
 * nobody else. An attendant stands in front of it with customers on
 * the other side of the counter.
 */
test('every query is scoped to the person asking', () => {
  const finds = handler.match(/(Sale|Expense|Complaint)\.find\(\{[^}]*/g) || [];
  assert.ok(finds.length >= 3, 'expected the three collections to be queried');
  for (const f of finds) {
    assert.ok(/user_id: me|created_by: me|raised_by: me/.test(f),
      `a query in the month report is not scoped to the user: ${f}`);
  }
  assert.ok(handler.includes("$match: { 'sale.user_id': me }"),
    'refunds must be matched to this seller’s own sales');
});

/** Nothing on this sheet may come from cost price. */
test('no cost price, margin or profit reaches the attendant', () => {
  for (const word of ['cost_price', 'margin', 'profit', 'quantity:']) {
    assert.ok(!handler.includes(word),
      `the month report must not read ${word}`);
  }
  assert.ok(!/cost|margin|profit/i.test(sheet), 'nor may the sheet print it');
});

/**
 * A debt payment is last month's sale being paid for. Counting it as
 * selling would make a month of collections look like a month of trade.
 */
test('debt collections are kept apart from selling', () => {
  assert.ok(handler.includes("s.payment_status !== 'debt_payment'"));
  assert.ok(handler.includes("s.payment_status === 'debt_payment'"));
  assert.ok(sheet.includes('Debt payments collected'));
});

/** Rung up, handed back, kept: three facts, not one. */
test('refunds are shown, and netted off what was kept', () => {
  assert.ok(handler.includes('money(gross - refunded)'));
  assert.ok(/status: 'approved'/.test(handler),
    'a refund still awaiting a decision has returned nothing to anybody');
  for (const label of ['Rung up', 'Refunded', 'Kept']) {
    assert.ok(sheet.includes(label), `the sheet must show "${label}"`);
  }
});

/** An average flattened by days off says nothing about days worked. */
test('the daily average is over days traded, not days in the month', () => {
  assert.ok(handler.includes('const traded = days.filter((d) => d.sales > 0)'));
  assert.ok(handler.includes('traded.length ? money(takings / traded.length) : 0'));
});

/** Growth against nothing is not growth. */
test('a first month shows no comparison rather than dividing by zero', () => {
  assert.ok(handler.includes('prevTakings > 0'));
  assert.ok(sheet.includes('m.change !== null'));
});

test('a part week says so, so nobody reads it as a bad week', () => {
  assert.ok(handler.includes('part_week'));
  assert.ok(sheet.includes('w.part_week'));
});

/** "2026-11" is a month; parsing it as a date is how you land in October. */
test('the month is read as a month, not as a date', () => {
  assert.ok(handler.includes('/^(\\d{4})-(\\d{2})$/'),
    'the month parameter must be matched, not handed to new Date()');
  assert.ok(handler.includes('monthNo >= 1 && monthNo <= 12'));
  assert.ok(page.includes('shiftMonth'), 'and stepping months must not be done by adding days');
});

/** Reachable by the people it is for, on the rights they already have. */
test('the month report is served to anyone, about themselves only', () => {
  assert.match(routes, /router\.get\('\/month', getMyMonth\)/);
  assert.match(routes, /router\.use\(authenticate, requireLevel\(1\)\)/);
  assert.ok(auth.includes("'/api/my-week'"),
    'a sales attendant must be able to reach it');
  assert.ok(controller.includes('getMyMonth'), 'and it must be exported');
});

/** One sheet, one print stylesheet — the id is what ties them. */
test('the month sheet prints through the same stylesheet as the week', () => {
  assert.ok(sheet.includes('id="week-sheet"'),
    'the print rules are scoped to this id; a new one would print the whole app');
  assert.ok(page.includes('#week-sheet .sign-off'),
    'the sign-off must not orphan onto a second sheet of paper');
});
