const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'financialController.js'), 'utf8'
);
const helper = fs.readFileSync(
  path.join(__dirname, '..', 'utils', 'phoneIncome.js'), 'utf8'
);
const reports = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'reportsController.js'), 'utf8'
);
const director = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'directorController.js'), 'utf8'
);
const screen = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'ExecutiveDashboard.jsx'), 'utf8'
);

const executive = controller.slice(controller.indexOf('const getExecutive'));
const headline = executive.slice(executive.indexOf('── the headline'));

/**
 * The shop's instruction, in one line: phone money counts towards
 * profit and never towards sales.
 */
test('the phone takings are added into gross profit', () => {
  assert.ok(headline.includes('money(shopGross + phone.amount)'),
    'gross profit must carry the phone side of the business');
});

test('the sales figure is the till alone', () => {
  const revenue = headline.slice(headline.indexOf('const revenue ='), headline.indexOf('const cogs ='));
  assert.ok(!revenue.includes('phone'),
    'sales is what the till rang up; the phone money has no sales line here');
});

/**
 * Margin is gross over revenue. With the phone money in the numerator
 * and nothing of it in the denominator, the figure would be invented.
 */
test('margin is worked out on the shop alone', () => {
  assert.ok(headline.includes('Number(((shopGross / revenue) * 100).toFixed(1))'),
    'the phone money must not reach the margin');
  assert.ok(/label="Margin \(shop\)"/.test(screen), 'and the screen must say which margin it is');
});

/** An arrow comparing a total to a part is a lie about the direction. */
test('the gross-profit arrow compares like with like', () => {
  assert.ok(headline.includes('prevPhone.amount'),
    'the period before must include its own phone takings');
});

/**
 * No cost price comes across, so profit carries the whole figure. That
 * is what the shop asked for, and the screen has to admit it.
 */
test('the screen states that no cost price comes with the phone money', () => {
  assert.ok(/no cost price/i.test(screen));
  assert.ok(/higher than it truly is/i.test(screen));
  assert.ok(/never in sales/i.test(screen));
});

/** A month nobody synced is not a month of no trade. */
test('unreported months are counted and shown, not treated as zero', () => {
  assert.ok(helper.includes('months_reported'));
  assert.ok(helper.includes('months_in_range'));
  assert.ok(helper.includes("external_amount: { $ne: null }"),
    'a month with nothing reported must not be read as a month of nothing');
  assert.ok(screen.includes('not yet reported'));
});

/**
 * Read from what the Targets sync last stored, not by calling the other
 * system — the dashboard still opens when that system is down.
 */
test('the figure is read from storage, not fetched on every page load', () => {
  assert.ok(helper.includes('Target.find('));
  assert.ok(!/syncFromPhoneApp|fetch\(|axios/.test(helper),
    'the dashboards must not depend on the other system being up');
  assert.ok(helper.includes('PHONE_DEPARTMENT'), 'and must read the department the sync writes');
});

/**
 * The whole point of the shared helper: two screens must not be able
 * to quote the owners different profits for the same month.
 */
test('every screen that reports a profit uses the one helper', () => {
  for (const [name, src] of [
    ['financialController', controller],
    ['reportsController', reports],
    ['directorController', director],
  ]) {
    assert.match(src, /require\('\.\.\/utils\/phoneIncome'\)/,
      `${name} must take the phone figure from the shared helper`);
  }
  // and nobody keeps a second copy of the sum
  for (const [name, src] of [['reportsController', reports], ['directorController', director]]) {
    assert.ok(!src.includes("department: PHONE_DEPARTMENT,"),
      `${name} must not query the phone figure itself`);
  }
});

test('the Director\u2019s monthly profit carries the phone money, its takings do not', () => {
  const month = director.slice(director.indexOf('month: {'), director.indexOf('owed_to_us: {'));
  assert.ok(month.includes('+ phone.amount'), 'profit must include it');
  assert.ok(/takings: monthRevenue,/.test(month), 'takings must stay the till\u2019s own');
  assert.ok(month.includes('shop_profit'), 'and the shop-only figure must still be available');
});

test('the P&L statement shows the phone money on a line of its own', () => {
  assert.ok(reports.includes("line: 'Shop gross profit'"));
  assert.ok(/Add: Phone business received \(no cost price available\)/.test(reports),
    'a total nobody can trace is a total nobody trusts');
});

/** Margins everywhere are the shop's, for the same reason as on the dashboard. */
test('no screen divides the phone money into a margin', () => {
  assert.ok(reports.includes('((shopGrossProfit - totalExpenses) / totalRevenue)'));
  assert.ok(reports.includes('((shop_gross_profit / revenue) * 100)'));
  assert.ok(controller.includes('((shop_gross_profit / revenue) * 100)'));
});
