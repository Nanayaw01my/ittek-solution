const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const earnings = fs.readFileSync(
  path.join(__dirname, '..', 'utils', 'departmentEarnings.js'), 'utf8'
);
const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'targetsController.js'), 'utf8'
);
const screen = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'Targets.jsx'), 'utf8'
);


const noteFor = (stray) => new Function('stray', `
  ${controller.slice(controller.indexOf('const strayNote ='), controller.indexOf('const targets = mine.map'))}
  return strayNote;
`)(stray);

/**
 * A head who sold GH₵2,200 on the road and sees nothing deserves to be
 * told the money was found and could not be placed, rather than left
 * to guess between a quiet month and a broken screen.
 */
test('field money that belongs nowhere is counted rather than dropped', () => {
  assert.ok(earnings.includes('unattributed.amount += Number(item.total) || 0;'));
  assert.ok(earnings.includes("byAspect.set('__unattributed'"));
});

test('a quiet month says nothing at all', () => {
  assert.equal(noteFor({ amount: 0, sales: 0, named_accounts: 0, typed_names: 0 }), null,
    'no warning when there is no stray money');
});

/** The two causes have two different remedies, so they read differently. */
test('a sheet naming a real account points at that account’s department', () => {
  const said = noteFor({ amount: 2200, sales: 1, named_accounts: 1, typed_names: 0 });
  assert.match(said, /GH₵2,200 was sold on field sheets this month that belong to no department/);
  assert.match(said, /One of those sheets names a real account/, 'singular, for one sheet');
  assert.match(said, /exactly one department set on them, under Users/);
  assert.ok(!/typed name/.test(said), 'it must not raise a cause that does not apply');
});

test('a sheet issued to a typed name says so instead', () => {
  const said = noteFor({ amount: 500, sales: 1, named_accounts: 0, typed_names: 1 });
  assert.match(said, /1 sheet was issued to a typed name rather than a picked account/);
  assert.ok(!/under Users/.test(said), 'the remedy there is at the counter, not on Users');
});

test('both causes at once are both named', () => {
  const said = noteFor({ amount: 900, sales: 3, named_accounts: 2, typed_names: 1 });
  assert.match(said, /2 of those sheets name real accounts/);
  assert.match(said, /1 sheet was issued to a typed name/);
});

test('the note is only sent when there is something to say', () => {
  assert.ok(controller.includes('unplaced: stray.amount > 0 ? { ...stray, note: strayNote } : null'));
});

/** A head reading a zero should meet this before anything else. */
test('the screen shows it above the rows, not under them', () => {
  const block = screen.slice(screen.indexOf('data?.unplaced'));
  assert.ok(block.includes('{data.unplaced.note}'));
  assert.ok(screen.indexOf('data?.unplaced') < screen.indexOf('rows.map('),
    'it must come before the departments it explains');
});
