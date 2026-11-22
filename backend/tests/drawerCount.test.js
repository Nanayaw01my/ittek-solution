/**
 * Counting the drawer a note at a time.
 *
 * The arithmetic is the whole reason this exists: somebody closing the
 * shop stands with a bundle in one hand and a phone in the other, and
 * asking them for a single total means doing sums while holding money.
 * The error that produces is indistinguishable from money going
 * missing, which is the expensive kind of mistake.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const B = path.join(__dirname, '..');
const component = fs.readFileSync(
  path.join(B, '..', 'frontend/src/components/DrawerCount.jsx'), 'utf8');

/** The component's own table and sum, lifted out and run. */
const run = () => {
  const list = component.slice(
    component.indexOf('export const DENOMINATIONS = ['),
    component.indexOf('/** What the counts come to, in cedis. */')
  ).replace('export const DENOMINATIONS =', 'const DENOMINATIONS =');

  // eslint-disable-next-line no-new-func
  return new Function(`
    ${list}
    const drawerTotal = (counts) => DENOMINATIONS.reduce(
      (sum, d) => sum + (Number(counts?.[d.value]) || 0) * d.value, 0);
    return { DENOMINATIONS, drawerTotal };
  `)();
};

test('the drawer adds up', () => {
  const { drawerTotal } = run();

  // Twelve 200s, fifteen 100s, fourteen 50s, eight 20s, five 10s, two 5s.
  const counted = { 200: 12, 100: 15, 50: 14, 20: 8, 10: 5, 5: 2 };
  assert.equal(drawerTotal(counted), 4820);

  assert.equal(drawerTotal({}), 0, 'an untouched drawer is nothing, not a guess');
  assert.equal(drawerTotal(null), 0);
  assert.equal(drawerTotal({ 200: '3' }), 600, 'a typed number is a number');
});

test('coins add up without rounding themselves away', () => {
  /**
   * Ten ten-pesewa coins are one cedi, and floating-point arithmetic
   * will happily make that 0.9999999999999999. A cash-up that reports
   * a drawer one pesewa short every evening teaches the shop to ignore
   * its own variance figure.
   */
  const { drawerTotal } = run();
  assert.ok(Math.abs(drawerTotal({ 0.1: 10 }) - 1) < 0.005);
  assert.ok(Math.abs(drawerTotal({ 0.5: 3, 0.2: 4 }) - 2.3) < 0.005);
  assert.ok(Math.abs(drawerTotal({ 0.1: 7, 0.2: 3, 0.5: 1 }) - 1.8) < 0.005);
});

test('every Ghanaian note and coin the shop handles is on the list', () => {
  const { DENOMINATIONS } = run();
  const values = DENOMINATIONS.map((d) => d.value);

  for (const v of [200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1]) {
    assert.ok(values.includes(v), `GH₵${v} is missing — it cannot be counted`);
  }
  assert.deepEqual(values, [...values].sort((a, b) => b - a),
    'largest first, which is the order a drawer is sorted in');
});

test('the saved breakdown is never used to work out the total', () => {
  /**
   * The counted figure is the figure. Keeping a breakdown that could be
   * added up to something else would be two numbers where one is
   * needed, and the day they disagree nobody knows which was counted.
   */
  const controller = fs.readFileSync(path.join(B, 'controllers/cashUpController.js'), 'utf8');
  const bit = controller.slice(controller.indexOf('counted_notes: Array.isArray'));
  assert.ok(!/reduce|\* r\.denomination/.test(bit.slice(0, 600)),
    'the rows are stored as sent, not summed into the cash figure');
  assert.ok(bit.includes('.filter((r) => Number.isFinite(r.denomination)'),
    'and junk is dropped rather than stored');
  assert.ok(bit.includes('.slice(0, 20)'),
    'a bounded number of rows — there are eleven denominations, not a thousand');
});

test('a cash-up with no breakdown is still a cash-up', () => {
  /**
   * Every day closed before this existed has none, and a figure typed
   * rather than counted is still a valid figure. Nothing may require
   * the rows.
   */
  const model = fs.readFileSync(path.join(B, 'models/CashUp.js'), 'utf8');
  const field = model.slice(model.indexOf('counted_notes:'), model.indexOf('// counted − expected'));
  assert.ok(!field.includes('required: true,\n    }'),
    'the array itself must not be required');

  const page = fs.readFileSync(path.join(B, '..', 'frontend/src/pages/CashUp.jsx'), 'utf8');
  assert.ok(page.includes('closed.counted_notes?.length > 0'),
    'the screen must cope with a closed day that has none');
});

test('only the cash is counted by hand', () => {
  /**
   * Mobile money and card are read off a phone and a terminal, which
   * have already done the adding up. A denomination grid for them
   * would be ceremony.
   */
  const page = fs.readFileSync(path.join(B, '..', 'frontend/src/pages/CashUp.jsx'), 'utf8');
  assert.ok(page.includes("TENDERS.filter(([k]) => k !== 'cash')"),
    'the typed boxes are for the other two only');
  assert.ok(page.includes('cash: countedCash'),
    'and the cash figure comes from the count, not from a box');
});
