const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'financialController.js'), 'utf8'
);
const routes = fs.readFileSync(
  path.join(__dirname, '..', 'routes', 'financial.js'), 'utf8'
);
const screen = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'ExecutiveDashboard.jsx'), 'utf8'
);

const handler = controller.slice(
  controller.indexOf('const getExecutive'),
  controller.indexOf('GET /api/financial/profit-loss')
);

/** The rule the screen is built on, lifted out of the handler and run. */
const decide = new Function('row', `
  ${handler.slice(handler.indexOf('const decide ='), handler.indexOf('const categoryRows'))}
  return decide(row);
`);

test('a line selling at a loss is High Risk, whatever its margin looks like', () => {
  const d = decide({ revenue: 8200, profit: -700 });
  assert.equal(d.status, 'High Risk');
  assert.equal(d.priority, 'High');
});

test('a thin margin is a watch, and a high priority to fix', () => {
  const d = decide({ revenue: 41800, profit: 2200 }); // 5.3%
  assert.equal(d.status, 'Watch');
  assert.equal(d.priority, 'High');
});

test('a line earning over a quarter is the one to push', () => {
  const d = decide({ revenue: 96400, profit: 35200 }); // 36.5%
  assert.equal(d.status, 'Strong');
  assert.equal(d.priority, 'Low');
});

test('the middle ground is Steady rather than silently Strong', () => {
  const d = decide({ revenue: 72300, profit: 13400 }); // 18.5%
  assert.equal(d.status, 'Steady');
});

/** Every status the server can send has to have a colour on the screen. */
test('the screen can draw every status the server produces', () => {
  // Only the decide() block: a Mongo filter elsewhere says status
  // 'approved', which is a refund's state and not a traffic light.
  const rule = handler.slice(handler.indexOf('const decide ='), handler.indexOf('const categoryRows'));
  const sent = [...rule.matchAll(/status: '([^']+)'/g)].map((m) => m[1]);
  assert.ok(sent.length >= 4);
  for (const status of new Set(sent)) {
    assert.ok(screen.includes(`'${status}'`) || screen.includes(`${status}:`),
      `the dashboard has no styling for status "${status}"`);
  }
  const priorities = [...rule.matchAll(/priority: '([^']+)'/g)].map((m) => m[1]);
  for (const p of new Set(priorities)) {
    assert.ok(new RegExp(`${p}:`).test(screen), `no colour for priority "${p}"`);
  }
});

/**
 * Growth against a period with no sales is not growth. Dividing by it
 * would put "∞%" beside a perfectly ordinary first month of trading.
 */
test('a delta against an empty period is null, not infinity', () => {
  const delta = new Function(`
    ${handler.slice(handler.indexOf('const delta ='), handler.indexOf('const expenses ='))}
    return delta;
  `)();
  assert.equal(delta(500, 0), null);
  assert.equal(delta(110, 100), 10);
});

/** Debt collections are not sales; counting them would double the money. */
test('debt payments are excluded from the sales figure', () => {
  assert.ok(handler.includes("payment_status: { $ne: 'debt_payment' }"),
    'a debt payment is the collection of an older sale, not a new one');
});

test('only approved refunds are netted off', () => {
  assert.ok(/Refund\.aggregate[\s\S]{0,200}status: 'approved'/.test(handler),
    'a refund still waiting for approval has not left the till');
});

test('the dashboard is served, behind the financial page rights', () => {
  assert.match(routes, /router\.get\('\/executive', getExecutive\)/);
  assert.match(routes, /router\.use\(authenticate, requirePage\('financial'\)\)/);
  assert.ok(controller.includes('getExecutive,'), 'the handler must be exported');
});
