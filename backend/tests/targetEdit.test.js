const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { DEPARTMENT_KEYS } = require('../config/targets');

const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'targetsController.js'), 'utf8'
);
const screen = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'Targets.jsx'), 'utf8'
);

/** The reader both the screen and the nightly sync go through. */
const readTarget = new Function('DEPT_KEYS', `
  ${controller.slice(controller.indexOf('const readTarget ='), controller.indexOf('/** Upsert, stamping'))}
  return readTarget;
`)(DEPARTMENT_KEYS);

const base = { department: 'solar', year: 2026, month: 12 };

test('a plain amount sets the target', () => {
  const { value, error } = readTarget({ ...base, target_amount: 70000 });
  assert.equal(error, undefined);
  assert.equal(value.target_amount, 70000);
});

/** Lowering it is just a smaller number — there is nothing to unlock. */
test('a smaller amount lowers the target', () => {
  const { value } = readTarget({ ...base, target_amount: 45000 });
  assert.equal(value.target_amount, 45000);
});

/**
 * An empty box takes the target off. Said with an empty string, not
 * null: null and undefined already mean "saying nothing about the
 * target", because the nightly sync sends progress on its own and must
 * not wipe a goal somebody typed.
 */
test('an empty amount removes the target', () => {
  const { value, error } = readTarget({ ...base, target_amount: '' });
  assert.equal(error, undefined);
  assert.strictEqual(value.target_amount, null);
});

test('the sync saying nothing about the target leaves it alone', () => {
  for (const quiet of [undefined, null]) {
    const { value, error } = readTarget({ ...base, target_amount: quiet, achieved: 12 });
    assert.equal(error, undefined, 'progress on its own must still be accepted');
    assert.equal(value.target_amount, undefined,
      'a goal somebody typed must survive a sync that only reports progress');
  }
});

/**
 * No target and a target of zero are different facts. Zero would read
 * as 100% of nothing and sit on the screen looking like success.
 */
test('removing a target is not the same as setting it to zero', () => {
  assert.strictEqual(readTarget({ ...base, target_amount: '' }).value.target_amount, null);
  assert.strictEqual(readTarget({ ...base, target_amount: 0 }).value.target_amount, 0);
});

test('a negative target is refused', () => {
  const { error } = readTarget({ ...base, target_amount: -500 });
  assert.match(error, /zero or more/);
});

test('nonsense in the box is refused rather than stored as zero', () => {
  assert.match(readTarget({ ...base, target_amount: 'lots' }).error, /amount in cedis/);
});

/** Only the owners, as before. */
test('setting or removing stays with the owners', () => {
  const handler = controller.slice(controller.indexOf('const setTarget'), controller.indexOf('const readTarget'));
  assert.ok(handler.includes('if (!maySetTargets(req.user.role))'));
  assert.ok(handler.includes('res.status(403)'));
});

/** "Saved" after clearing a box leaves somebody wondering what happened. */
test('the reply says which of the two it did', () => {
  const handler = controller.slice(controller.indexOf('const setTarget'), controller.indexOf('const readTarget'));
  assert.ok(handler.includes("removed ? 'Target removed.' : 'Target saved.'"));
});

/** The row must stay: it also carries the phone figure and progress. */
test('removing the goal does not delete the row', () => {
  const write = controller.slice(controller.indexOf('const writeTarget'));
  assert.ok(!/deleteOne|deleteMany|findOneAndDelete/.test(write),
    'the row holds external_amount and achieved; deleting it would lose both');
});

/** Taking somebody's target off is not a click to make by accident. */
test('the screen asks before removing, and only offers it when there is one', () => {
  assert.ok(screen.includes('window.confirm('));
  assert.ok(screen.includes("target_amount: ''"), 'and must send the empty string, not 0');
  assert.ok(/\{row\.target_amount \? \(\s*<button onClick=\{remove\}/.test(screen)
    || screen.includes('{row.target_amount ? ('),
    'Remove should not appear on a department that has no target');
});
