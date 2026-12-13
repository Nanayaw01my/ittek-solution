const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'ChristmasGreeting.jsx'), 'utf8'
);
const layout = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'Layout.jsx'), 'utf8'
);

/**
 * The season rule, lifted out and run against real dates. Sliced to
 * where the component starts — an earlier boundary was a comment that
 * has since been deleted, and the slice silently swallowed the whole
 * component.
 */
const inSeason = new Function(`
  ${src.slice(src.indexOf('const SEASON ='), src.indexOf('export default function')).replace(/^export /gm, '')}
  return inSeason;
`)();

const on = (y, m, d) => inSeason(new Date(y, m - 1, d));

test('it shows from 13 December to the end of the month', () => {
  assert.equal(on(2026, 12, 13), true, 'the first day of the season');
  assert.equal(on(2026, 12, 25), true, 'Christmas Day itself');
  assert.equal(on(2026, 12, 31), true, "New Year's Eve");
});

test('it shows on 1 January and stops on the 2nd', () => {
  assert.equal(on(2027, 1, 1), true, 'the last day the shop asked for');
  assert.equal(on(2027, 1, 2), false, 'and it takes itself off after that');
});

/**
 * The window crosses the new year, so the obvious single comparison —
 * from >= 13 Dec and to <= 1 Jan — is false for every day in December.
 */
test('the turn of the year does not break it', () => {
  assert.equal(on(2026, 12, 31), true);
  assert.equal(on(2027, 1, 1), true);
  assert.equal(on(2027, 12, 13), true, 'and it comes back next year with nothing to renew');
});

test('it stays away the rest of the year', () => {
  for (const [m, d] of [[1, 2], [3, 15], [6, 30], [9, 1], [11, 30], [12, 1], [12, 12]]) {
    assert.equal(on(2026, m, d), false, `${d}/${m} must be an ordinary day`);
  }
});

/**
 * The shop wants it up for the season, on every screen, for everybody.
 * It was dismissible at first and they asked for that to go.
 */
test('there is no way to dismiss it', () => {
  assert.ok(!/localStorage/.test(src),
    'nothing is remembered about it, because there is nothing to remember');
  assert.ok(!/useState/.test(src), 'and it holds no state of its own');
  assert.ok(!/aria-label="Hide/.test(src), 'the × is gone');
});

/** The season is the only thing that takes it off. */
test('the season is the only thing that hides it', () => {
  const returns = src.match(/if \(.+?\) return null/g) || [];
  assert.deepEqual(returns, ['if (!inSeason()) return null'],
    'exactly one condition hides the greeting, and it is the date');
});

/** Every screen, from one place. */
test('it is mounted once, above the page content', () => {
  assert.ok(layout.includes('<ChristmasGreeting />'));
  assert.ok(layout.indexOf('<ChristmasGreeting />') < layout.indexOf('<Outlet />'),
    'it belongs above the page, not inside each one');
});

/** The tree is decoration; a screen reader should skip it. */
test('the tree is hidden from screen readers', () => {
  assert.ok(src.includes('aria-hidden="true"'),
    '"Christmas tree" read aloud before the greeting is noise');
});
