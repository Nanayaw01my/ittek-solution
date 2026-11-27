/**
 * Departments' targets, and the one door into this system that has no
 * login behind it.
 *
 * The IT department's own software pushes its figures in. It is a
 * machine, so it holds a shared key rather than a staff account — and
 * an endpoint reachable without a login is the one somebody will
 * eventually point a script at, so most of what follows is about that
 * door rather than about targets.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const B = path.join(__dirname, '..');
const { readTarget, keyAccepted, DEPT_KEYS } = require('../controllers/targetsController');
const { maySeeTargets, TARGET_ROLES } = require('../config/targets');
const Target = require('../models/Target');

const reqWith = (headers = {}) => ({
  get: (name) => headers[String(name).toLowerCase()] || undefined,
});

test('the key is required, and compared in constant time', () => {
  const real = process.env.TARGETS_API_KEY;

  // No key configured: nothing is let in, not even an empty one.
  delete process.env.TARGETS_API_KEY;
  assert.equal(keyAccepted(reqWith({ 'x-api-key': '' })), false);
  assert.equal(keyAccepted(reqWith({ 'x-api-key': 'anything' })), false);

  process.env.TARGETS_API_KEY = 'a-long-shared-secret-value';
  assert.equal(keyAccepted(reqWith({ 'x-api-key': 'a-long-shared-secret-value' })), true);
  assert.equal(keyAccepted(reqWith({ authorization: 'Bearer a-long-shared-secret-value' })), true);
  assert.equal(keyAccepted(reqWith({ 'x-api-key': 'a-long-shared-secret-valuX' })), false);
  assert.equal(keyAccepted(reqWith({ 'x-api-key': 'short' })), false, 'a prefix must not pass');
  assert.equal(keyAccepted(reqWith({})), false);

  const src = fs.readFileSync(path.join(B, 'controllers/targetsController.js'), 'utf8');
  assert.ok(src.includes('timingSafeEqual'),
    'a plain === leaks how much of a guess was right through how long it took');

  if (real === undefined) delete process.env.TARGETS_API_KEY;
  else process.env.TARGETS_API_KEY = real;
});

test('the push door is shut unless a key has been configured', () => {
  const src = fs.readFileSync(path.join(B, 'controllers/targetsController.js'), 'utf8');
  const push = src.slice(src.indexOf('const pushTarget'));
  assert.ok(push.indexOf('if (!process.env.TARGETS_API_KEY)') < push.indexOf('keyAccepted'),
    'a server with no key set must refuse outright, before any comparison');
});

test('the push door is rate limited on its own', () => {
  /**
   * The rest of the API sits behind a login; this does not. A limit on
   * the whole /api prefix is not enough when the thing being guessed is
   * a key.
   */
  const routes = fs.readFileSync(path.join(B, 'routes/targets.js'), 'utf8');
  const push = routes.slice(routes.indexOf("router.post(\n  '/push'"), routes.indexOf('router.use(authenticate)'));
  assert.ok(push.includes('rateLimit('), 'the push route needs its own limiter');
  assert.ok(/max: \d+/.test(push), 'and a ceiling');
  assert.ok(push.includes("limit: '64kb'"), 'and a body it will not swallow whole');
});

test('the outside system cannot store what the screen would refuse', () => {
  // One reader for both doors, so there is no second, laxer way in.
  assert.ok(readTarget({ department: 'nope', target: 5 }).error, 'unknown department');
  assert.ok(readTarget({ department: 'networking', month: 13, target: 5 }).error, 'a thirteenth month');
  assert.ok(readTarget({ department: 'networking', year: 1999, target: 5 }).error, 'a year out of range');
  assert.ok(readTarget({ department: 'networking', target: -1 }).error, 'a negative target');
  assert.ok(readTarget({ department: 'networking', achieved: -2 }).error, 'negative progress');
  assert.ok(readTarget({ department: 'networking' }).error, 'nothing to save at all');

  const ok = readTarget({ department: 'NETWORKING', year: 2026, month: 11, target: '12' });
  assert.ok(!ok.error);
  assert.equal(ok.value.department, 'networking', 'the department is matched case-insensitively');
  assert.equal(ok.value.target, 12, 'and a numeric string is a number');
});

test('omitting progress is not reporting zero', () => {
  /**
   * A sender that says nothing about progress must not wipe the figure
   * already stored. "Not reported" and "none done" are different facts
   * and the second one gets a department chased.
   */
  const parsed = readTarget({ department: 'solar', target: 10 });
  assert.ok(!('achieved' in parsed.value),
    'an absent achieved must not become a value');

  const zero = readTarget({ department: 'solar', achieved: 0 });
  assert.equal(zero.value.achieved, 0, 'but an explicit zero is a real report');
});

test('progress of nothing reported is null, not nought per cent', () => {
  assert.equal(Target.progressOf({ target: 10, achieved: null }), null);
  assert.equal(Target.progressOf({ target: 10, achieved: 0 }), 0);
  assert.equal(Target.progressOf({ target: 10, achieved: 5 }), 50);
  assert.equal(Target.progressOf({ target: 10, achieved: 12 }), 120, 'beating it is not capped');
  assert.equal(Target.progressOf({ target: 0, achieved: 3 }), 100, 'no goal, work done');
});

test('targets are for the three roles the shop named, and not the COO', () => {
  assert.deepEqual(TARGET_ROLES, ['CEO', 'Managing Director', 'Super Admin']);
  assert.equal(maySeeTargets('COO'), false,
    'level 3 would have included the COO; the shop named three people');
  assert.equal(maySeeTargets('Manager'), false);
  for (const role of TARGET_ROLES) assert.equal(maySeeTargets(role), true);

  /**
   * Every handler that takes a logged-in user checks, named one by one
   * rather than counted: a count passes the day somebody adds a
   * handler and removes a check in the same change.
   */
  const src = fs.readFileSync(path.join(B, 'controllers/targetsController.js'), 'utf8');
  for (const [fn, check] of [
    // Reading asks which departments are yours; writing asks whether
    // you may write at all. Both are a check; they are not the same one.
    ['listTargets', 'targetsVisibleTo(req.user)'],
    ['setTarget', 'maySetTargets(req.user.role)'],
    ['syncTargets', 'maySetTargets(req.user.role)'],
  ]) {
    const body = src.slice(src.indexOf(`const ${fn} = async`));
    const head = body.slice(0, 700);
    assert.ok(head.includes(check), `${fn} does not check who is asking`);
  }
});

test('the browser and the server agree on who may look', () => {
  const browser = fs.readFileSync(
    path.join(B, '..', 'frontend/src/config/pageAccess.js'), 'utf8');
  const listed = browser.match(/export const TARGET_ROLES = \[([^\]]+)\]/)[1]
    .split(',').map((x) => x.trim().replace(/^'|'$/g, ''));
  assert.deepEqual(listed, TARGET_ROLES,
    'the menu hides Targets using the browser copy; drifted, a role sees a page the server refuses');
});

test('the Managing Director can actually reach it', () => {
  /**
   * The MD is governed by an allowlist rather than a level, so being
   * named in TARGET_ROLES is not enough: the request would be stopped
   * before the controller ever ran, and the page would be in their menu
   * and refuse them.
   */
  const auth = require('../middleware/auth');
  assert.ok(auth.MANAGING_DIRECTOR_ALLOWED.includes('/api/targets'));

  const layout = fs.readFileSync(
    path.join(B, '..', 'frontend/src/components/Layout.jsx'), 'utf8');
  const md = layout.slice(layout.indexOf('MANAGING_DIRECTOR_PAGES'), layout.indexOf('A sales attendant'));
  assert.ok(md.includes("'/targets'"), 'and the screen must be in their list too');
});

test('every department the shop sells is targetable, except Unsorted', () => {
  assert.ok(DEPT_KEYS.includes('solar') && DEPT_KEYS.includes('networking')
    && DEPT_KEYS.includes('electrical'));
  assert.ok(!DEPT_KEYS.includes('other'),
    'Unsorted is where the guesser puts what it could not place — not a department anybody is given a goal');
});

test('a head of department sees the targets they are measured by, and only those', () => {
  /**
   * Somebody told to reach GH₵70,000 who cannot see how far along they
   * are is being asked to aim in the dark. What they must not see is
   * the other departments' figures — this is their own scoreboard, not
   * the shop's.
   */
  const { targetsVisibleTo } = require('../config/targets');

  assert.deepEqual(
    targetsVisibleTo({ role: 'Head of Department', departments: ['solar'] }),
    ['solar']
  );
  assert.deepEqual(
    targetsVisibleTo({ role: 'Head of Department', departments: ['solar', 'electrical'] }),
    ['solar', 'electrical'],
    'a head of two departments sees both — a small shop runs them that way'
  );
  assert.deepEqual(
    targetsVisibleTo({ role: 'Head of Department', departments: ['SOLAR', ' networking '] }),
    ['solar', 'networking'],
    'however it was typed onto their account'
  );
  assert.deepEqual(
    targetsVisibleTo({ role: 'Head of Department', departments: ['catering'] }),
    [],
    'a department that is not one of the shop’s is not a department'
  );
});

test('an empty list and a refusal are different answers', () => {
  /**
   * A head who runs nothing yet has a missing setting on their account.
   * Refusing them would read as a permission problem and send them to
   * the wrong person; showing every department would be worse.
   */
  const { targetsVisibleTo } = require('../config/targets');

  assert.deepEqual(targetsVisibleTo({ role: 'Head of Department', departments: [] }), [],
    'nothing to show');
  assert.equal(targetsVisibleTo({ role: 'Sales' }), null, 'no business here at all');
  assert.equal(targetsVisibleTo({ role: 'Manager' }), null);
  assert.equal(targetsVisibleTo({}), null);

  const controller = fs.readFileSync(path.join(B, 'controllers/targetsController.js'), 'utf8');
  assert.ok(controller.includes('if (mine === null)'),
    'only null is refused — an empty list must reach the screen');
  assert.ok(controller.includes('no_departments: mine.length === 0'),
    'and the screen is told which of the two it is');
});

test('a head of department cannot set a target or pull figures in', () => {
  /**
   * They are the person being measured. A screen that offered them the
   * figure to type would be offering them a refusal, and a scoreboard
   * the player can edit is not a scoreboard.
   */
  const { maySetTargets, maySeeTargets } = require('../config/targets');
  assert.equal(maySetTargets('Head of Department'), false);
  assert.equal(maySeeTargets('Head of Department'), false);
  for (const r of ['CEO', 'Managing Director', 'Super Admin']) {
    assert.equal(maySetTargets(r), true, r);
  }

  const page = fs.readFileSync(
    path.join(B, '..', 'frontend/src/pages/Targets.jsx'), 'utf8');
  assert.ok(page.includes('{!editing && maySet && ('), 'the Set button is hidden from them');
  assert.ok(page.includes('action={data?.may_set !== false &&'), 'and so is Sync now');
});

test('a head of department can actually reach the screen', () => {
  /**
   * They are governed by an allowlist rather than a level, so being
   * named in the rule is not enough: the request would be stopped
   * before the controller ran, and the page would sit in their menu
   * and refuse them.
   */
  const auth = require('../middleware/auth');
  assert.ok(auth.HEAD_OF_DEPARTMENT_ALLOWED.includes('/api/targets'));

  const layout = fs.readFileSync(
    path.join(B, '..', 'frontend/src/components/Layout.jsx'), 'utf8');
  const hod = layout.slice(layout.indexOf('HEAD_OF_DEPARTMENT_PAGES'), layout.indexOf('MANAGING_DIRECTOR_PAGES'));
  assert.ok(hod.includes("'/targets'"), 'the screen must be in their list of pages');
  assert.ok(layout.includes("roles: [...TARGET_ROLES, 'Head of Department']"),
    'and the menu item must admit them');
});
