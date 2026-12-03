const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { departmentOfHead } = require('../utils/departmentEarnings');

const src = fs.readFileSync(
  path.join(__dirname, '..', 'utils', 'departmentEarnings.js'), 'utf8'
);
const screen = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'Targets.jsx'), 'utf8'
);

/**
 * The shop's rule: a head of department who goes out on the road
 * himself owns that sheet. If the head of IT sells a solar panel on a
 * sheet he took out, it is IT's money.
 */
test('a head who runs one department owns the sheets he takes out', () => {
  assert.equal(departmentOfHead({ role: 'Head of Department', departments: ['solar'] }), 'solar');
  assert.equal(departmentOfHead({ role: 'Head of Department', departments: [' Networking '] }),
    'networking', 'case and stray spaces must not decide whose money it is');
});

/**
 * Somebody running two departments has no single target for the money
 * to land in. Guessing between them puts a figure somewhere nobody can
 * account for, so those sheets fall back to the product.
 */
test('a head running two departments owns nothing — the product decides', () => {
  assert.equal(departmentOfHead({ role: 'Head of Department', departments: ['solar', 'networking'] }), null);
});

test('a head running no department, or only the unsorted bucket, owns nothing', () => {
  assert.equal(departmentOfHead({ role: 'Head of Department', departments: [] }), null);
  assert.equal(departmentOfHead({ role: 'Head of Department', departments: ['other'] }), null,
    '"other" is a bookkeeping bucket, not a department anybody is measured on');
});

/** The rule is about heads of department, not about anyone on the road. */
test('nobody else owns a sheet, whatever departments are on their account', () => {
  for (const role of ['Manager', 'Sales', 'Field Agent', 'CEO', 'Engineer', undefined]) {
    assert.equal(departmentOfHead({ role, departments: ['solar'] }), null,
      `${role} must not take a sheet's takings away from the product`);
  }
  assert.equal(departmentOfHead(null), null);
  assert.equal(departmentOfHead({}), null);
});

/** Only a sheet taken out by the head himself — not one he issued. */
test('ownership is read off the agent on the sheet', () => {
  assert.ok(src.includes('sheet.agent_user_id'),
    'the agent is who went out; issued_by is whoever handed the goods over');
  assert.ok(src.includes("role: 'Head of Department'"));
});

/** Where there is an owner, the product is not consulted at all. */
test('an owned sheet credits its head, whatever the goods were', () => {
  const earnings = src.slice(src.indexOf('const earningsFor'), src.indexOf('const stillOutFor'));
  assert.ok(earnings.includes('const ownedBy = saleOwner.get(String(sale._id)) || null;'));
  assert.ok(earnings.includes('const aspect = ownedBy\n        || classify('),
    'the product must only be classified when the sheet has no owner');
});

/** A refund has to come off wherever the money went. */
test('a refund on an owned sheet comes off that head, not the biggest line', () => {
  const earnings = src.slice(src.indexOf('const earningsFor'), src.indexOf('const stillOutFor'));
  assert.ok(earnings.includes("saleAspect.set(String(sale._id), { aspect: ownedBy, value: Infinity })"),
    'otherwise a refunded solar panel would be charged to Solar while its sale was credited to IT');
});

/**
 * Both halves of the row have to agree. A head seeing stock out
 * against Solar and money against IT for the one trip would be right
 * to think the screen was broken.
 */
test('goods still out follow the same rule as the takings', () => {
  const stillOut = src.slice(src.indexOf('const stillOutFor'));
  assert.ok(stillOut.includes('await sheetOwners(sheets)'));
  assert.ok(stillOut.includes("owners.get(String(sheet._id))\n        || classify("));
  assert.ok(stillOut.includes("select('items agent_user_id')"),
    'the agent has to be fetched for the rule to be applied');
});

/** A figure nobody can explain is a figure nobody trusts. */
test('the screen explains the rule rather than leaving it to be discovered', () => {
  assert.ok(/takes a sheet out\s+himself/.test(screen));
  assert.ok(/whatever the goods were/.test(screen));
  assert.ok(/Counter sales are not part of a target/.test(screen));
});
