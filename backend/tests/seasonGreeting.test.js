const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const file = path.join(
  __dirname, '..', '..', 'frontend', 'src', 'components', 'SeasonGreeting.jsx'
);
const src = fs.readFileSync(file, 'utf8');
const layout = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'Layout.jsx'), 'utf8'
);

/**
 * The season rules, lifted out and run against real dates. Taken from
 * the top of the file down to the component, so the test exercises
 * the same code the screen does rather than a copy of it.
 */
const { SEASONS, seasonOn } = (() => {
  const body = src
    .slice(src.indexOf('export const SEASONS'), src.indexOf('export default function'))
    .replace(/export /g, '');
  return new Function(`${body} return { SEASONS, seasonOn };`)();
})();

const on = (y, m, d) => {
  const s = seasonOn(new Date(y, m - 1, d, 10, 0, 0));
  return s ? s.key : null;
};

test('Christmas runs from the 13th to Boxing Day', () => {
  assert.equal(on(2026, 12, 12), null, 'not yet on the 12th');
  assert.equal(on(2026, 12, 13), 'christmas', 'the first day');
  assert.equal(on(2026, 12, 25), 'christmas', 'Christmas Day itself');
  assert.equal(on(2026, 12, 26), 'christmas', 'Boxing Day, the last day');
});

/**
 * The handover is the point of two seasons rather than one card
 * somebody edits. By the 27th Christmas is behind the shop and the
 * card would be wishing people a season that has finished.
 */
test('the new year takes over on the 27th, with no gap', () => {
  assert.equal(on(2026, 12, 26), 'christmas');
  assert.equal(on(2026, 12, 27), 'new-year');
  assert.equal(on(2026, 12, 31), 'new-year', "new year's eve");
  assert.equal(on(2027, 1, 1), 'new-year', 'and the day itself');
});

/** A window that crosses the new year is two ranges, not one. */
test('the new year carries across into January', () => {
  assert.equal(on(2027, 1, 7), 'new-year', 'the last day');
  assert.equal(on(2027, 1, 8), null, 'and then it takes itself down');
});

test('an ordinary day shows nothing at all', () => {
  for (const [m, d] of [[1, 20], [3, 14], [6, 30], [9, 1], [11, 30], [12, 1]]) {
    assert.equal(on(2027, m, d), null, `expected nothing on ${d}/${m}`);
  }
});

test('every day of the year lands in at most one season', () => {
  for (let m = 1; m <= 12; m += 1) {
    for (let d = 1; d <= 28; d += 1) {
      const hits = SEASONS.filter((s) => {
        const found = seasonOn(new Date(2027, m - 1, d, 10));
        return found && found.key === s.key;
      });
      assert.ok(hits.length <= 1, `${d}/${m} matched ${hits.length} seasons`);
    }
  }
});

/**
 * No year anywhere in the rules. A greeting that needs editing each
 * December is a greeting that will one day be wrong.
 */
test('the seasons carry no year, so nothing needs renewing', () => {
  const rules = src.slice(src.indexOf('export const SEASONS'), src.indexOf('const covers'));
  assert.ok(!/20\d\d/.test(rules), 'a year in the rules would need changing');
  for (const year of [2027, 2028, 2031]) {
    assert.equal(on(year, 12, 25), 'christmas', `Christmas failed in ${year}`);
    assert.equal(on(year + 1, 1, 1), 'new-year', `the new year failed in ${year + 1}`);
  }
});

test('both greetings say the shop\'s name', () => {
  for (const season of SEASONS) {
    assert.ok(season.lines.join(' ').includes('DAN & DOR SOLAR COMPANY LIMITED'),
      `${season.key} does not say who it is from`);
    assert.ok(season.greeting && season.emoji, `${season.key} is missing its wording`);
  }
});

/**
 * Asked for and kept: the shop wants the greeting up for the season,
 * on every screen, for everybody. The season is the only thing that
 * takes it down.
 */
test('there is no way to dismiss it', () => {
  assert.ok(!src.includes('useState'), 'no dismissed flag');
  assert.ok(!src.includes('localStorage'), 'nothing remembered about hiding it');
  assert.ok(!/onClick/.test(src), 'nothing to click it away');
});

test('it is mounted once, above the page, so every screen carries it', () => {
  assert.ok(layout.includes("import SeasonGreeting from './SeasonGreeting'"));
  assert.equal((layout.match(/<SeasonGreeting \/>/g) || []).length, 1);
  assert.ok(!layout.includes('ChristmasGreeting'), 'the old card is gone');
});

/** A long name ran under the emblem on a phone: "Merry Christmas, lawrenc🎄". */
test('a long name cannot run under the emblem', () => {
  const greeting = src.slice(src.indexOf('{season.greeting}') - 400, src.indexOf('{season.greeting}'));
  assert.ok(/pr-20 sm:pr-24/.test(greeting), 'the name line keeps clear of it');
  const body = src.slice(src.indexOf('{season.lines.map') - 400, src.indexOf('{season.lines.map'));
  assert.ok(/pr-20 sm:pr-24/.test(body), 'and so does the message');
});

test('the emblem is hidden from a screen reader', () => {
  const emblem = src.slice(src.indexOf('{season.emoji}') - 400, src.indexOf('{season.emoji}'));
  assert.ok(emblem.includes('aria-hidden="true"'), 'it is decoration, not wording');
});
