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

/** The sheet is credited to whoever carried it, not whoever issued it. */
test('ownership is read off the agent on the sheet', () => {
  assert.ok(src.includes('sheet.agent_user_id'),
    'the agent is who went out; issued_by is whoever handed the goods over');
  assert.ok(src.includes("role: { $in: ['Head of Department', 'Field Agent'] }"),
    'heads carry sheets, and so do the DSRs they register');
});

/** The head who took the sheet out decides; the goods never do. */
test('an owned sheet credits its head, whatever the goods were', () => {
  const earnings = src.slice(src.indexOf('const earningsFor'), src.indexOf('const stillOutFor'));
  assert.ok(earnings.includes('const ownedBy = saleOwner.get(String(sale._id)) || null;'));
  assert.ok(earnings.includes('const row = byAspect.get(ownedBy) || byAspect.get(\'other\');'));
  assert.ok(!earnings.includes('classify('),
    'the product must play no part in who a field sale is credited to');
});

/**
 * The complaint this rule exists for: a sales attendant took a sheet
 * out, sold a solar panel, and the head of solar was credited with a
 * trip he never made.
 */
test('a sheet nobody heads builds nobody\u2019s target', () => {
  const earnings = src.slice(src.indexOf('const earningsFor'), src.indexOf('const stillOutFor'));
  assert.ok(earnings.includes('if (!ownedBy) {'),
    'a sale off an unowned sheet must contribute to no department at all');
  assert.ok(/if \(!ownedBy\) \{[\s\S]{0,700}continue;/.test(earnings),
    'and the loop must move on rather than fall through to the crediting below');
  assert.ok(earnings.includes('unattributed.amount'),
    'though it is counted, so a head can be told the money was found');
});

/** It stops being a target sale; it does not stop being a sale. */
test('an unowned field sale is still a sale everywhere else', () => {
  const earnings = src.slice(src.indexOf('const earningsFor'), src.indexOf('const stillOutFor'));
  assert.ok(!/Sale\.(deleteOne|updateOne|findOneAndUpdate)/.test(earnings),
    'this file reports; it must never alter a sale');
});

/** A refund has to come off wherever the money went. */
test('a refund comes off the head who was credited with the sale', () => {
  const earnings = src.slice(src.indexOf('const earningsFor'), src.indexOf('const stillOutFor'));
  assert.ok(earnings.includes("saleAspect.set(String(sale._id), { aspect: ownedBy })"),
    'otherwise a refunded panel would be charged to Solar while its sale was credited to IT');
});

/**
 * Both halves of the row have to agree. A head seeing stock out
 * against Solar and money against IT for the one trip would be right
 * to think the screen was broken.
 */
test('goods still out follow the same rule as the takings', () => {
  const stillOut = src.slice(src.indexOf('const stillOutFor'), src.indexOf('const installationsFor'));
  assert.ok(stillOut.includes('await sheetOwners(sheets)'));
  assert.ok(stillOut.includes('const aspect = owners.get(String(sheet._id));'));
  assert.ok(stillOut.includes('if (!aspect) continue;'),
    'stock in somebody else\u2019s boot belongs to no department, as its money does');
  assert.ok(stillOut.includes("select('items agent_user_id')"),
    'the agent has to be fetched for the rule to be applied');
});

/** A figure nobody can explain is a figure nobody trusts. */
test('the screen explains the rule rather than leaving it to be discovered', () => {
  assert.ok(/by the head of the\s+department and by the sellers registered under them/.test(screen),
    'whose selling counts');
  assert.ok(/whatever goods were on\s+them/.test(screen), 'and that the goods do not decide');
  assert.ok(/builds nobody's target/.test(screen),
    'the case that caused the complaint has to be spelled out');
});
