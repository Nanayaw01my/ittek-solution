const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { departmentOfSeller, departmentOfHead } = require('../utils/departmentEarnings');

const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'myDsrsController.js'), 'utf8'
);
const routes = fs.readFileSync(
  path.join(__dirname, '..', 'routes', 'myDsrs.js'), 'utf8'
);
const auth = fs.readFileSync(
  path.join(__dirname, '..', 'middleware', 'auth.js'), 'utf8'
);
const model = fs.readFileSync(
  path.join(__dirname, '..', 'models', 'User.js'), 'utf8'
);
const pages = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'Layout.jsx'), 'utf8'
);
const app = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'App.jsx'), 'utf8'
);

const HEAD = '65f000000000000000000001';

// ── whose target a seller builds ────────────────────────────────────

test('a DSR registered under a head builds that head’s target', () => {
  assert.equal(
    departmentOfSeller({ role: 'Field Agent', departments: ['solar'], registered_by: HEAD }),
    'solar'
  );
});

/**
 * registered_by is what counts, not the department on its own. A field
 * agent the CEO took on directly has no head behind them.
 */
test('a field agent nobody registered still builds nobody’s target', () => {
  assert.equal(
    departmentOfSeller({ role: 'Field Agent', departments: ['solar'], registered_by: null }),
    null
  );
});

test('the head’s own trips still count, as before', () => {
  assert.equal(departmentOfHead({ role: 'Head of Department', departments: ['solar'] }), 'solar');
  assert.equal(departmentOfSeller({ role: 'Head of Department', departments: ['solar'] }), 'solar');
});

test('nobody else counts, however their account is set up', () => {
  for (const role of ['Sales', 'Manager', 'Engineer', 'CEO']) {
    assert.equal(
      departmentOfSeller({ role, departments: ['solar'], registered_by: HEAD }), null,
      `${role} must not build a department target`
    );
  }
});

test('a seller in two departments builds neither', () => {
  assert.equal(
    departmentOfSeller({
      role: 'Field Agent', departments: ['solar', 'networking'], registered_by: HEAD,
    }),
    null, 'there is no single target for the money to land in'
  );
});

// ── what a head may create ──────────────────────────────────────────

/**
 * The role and the department are decided on the server. A head able
 * to name either would be a head able to mint any account they liked.
 */
test('the role and department are fixed on the server, not sent by the screen', () => {
  const add = controller.slice(controller.indexOf('const addMyDsr'), controller.indexOf('PUT /api/my-dsrs'));
  assert.ok(add.includes("role: 'Field Agent',"));
  assert.ok(add.includes('departments: [department],'));
  assert.ok(add.includes('registered_by: req.user._id,'));
  assert.ok(!/req\.body\?\.(role|departments|registered_by)/.test(add),
    'nothing about the role or the department may come from the request');
});

/** Guessing would file somebody's selling under a target it is not. */
test('a head with no single department is refused, and told why', () => {
  const add = controller.slice(controller.indexOf('const addMyDsr'));
  assert.ok(add.includes('if (!department)'));
  assert.ok(add.includes('blockedBecause(req.user)'),
    'the refusal must carry the same reason the screen shows');
});

/** Everything a head touches here must be their own. */
test('a head reaches only the sellers they registered', () => {
  assert.ok(controller.includes("const mine = (req) => ({ role: 'Field Agent', registered_by: req.user._id });"));
  const update = controller.slice(controller.indexOf('const updateMyDsr'));
  assert.ok(update.includes('User.findOne({ _id: req.params.id, ...mine(req) })'),
    'the lookup itself must be scoped, not checked afterwards');
  assert.ok(update.includes('is not one of yours'));
});

/** Only two things, and the password is one of them. */
test('a head can only switch a seller on or off and reset the password', () => {
  const update = controller.slice(controller.indexOf('const updateMyDsr'));
  for (const field of ['role', 'departments', 'page_access', 'registered_by']) {
    assert.ok(!update.includes(`dsr.${field} =`), `a head must not change ${field}`);
  }
  assert.ok(update.includes('dsr.is_active =') && update.includes('dsr.password ='));
});

/**
 * Switching somebody off while they hold goods would leave stock on a
 * sheet nobody can settle, and it would quietly stop being anybody's
 * problem.
 */
test('a seller still carrying goods cannot be switched off', () => {
  const update = controller.slice(controller.indexOf('const updateMyDsr'));
  assert.ok(update.includes("Dispatch.countDocuments({"));
  assert.ok(update.includes("status: { $ne: 'closed' }"));
  assert.ok(update.includes('still has'));
});

// ── who may open it at all ──────────────────────────────────────────

test('the screen and the API are for heads of department only', () => {
  assert.ok(routes.includes("req.user?.role !== 'Head of Department'"));
  assert.ok(routes.includes('router.use(authenticate, headsOnly)'),
    'the guard must cover every route, not be repeated per route');
  assert.ok(auth.includes("'/api/my-dsrs'"), 'and a head must be allowed to reach it');
  assert.ok(pages.includes("'/my-dsrs'"), 'it must be on their page list');
  assert.ok(app.includes("allowedRoles={['Head of Department']}"),
    'and the route itself must say so');
});

/** The account record has to be able to say who took somebody on. */
test('the account records who registered it, apart from who typed it in', () => {
  assert.match(model, /registered_by: \{/);
  assert.ok(model.includes('created_by'),
    'created_by stays: whose hands typed it is a different fact from whose team they are on');
});

/**
 * "More than one department, or none at all" was one sentence covering
 * two problems with two different fixes, read by somebody standing in
 * front of the screen wanting to get on with it.
 */
test('a head who cannot register anybody is told which problem it is', () => {
  const why = new Function(`
    ${controller.slice(controller.indexOf('const departmentsOf'), controller.indexOf('const mine ='))}
    return blockedBecause;
  `)();

  const none = why({ departments: [] });
  assert.match(none, /No department is set on your account/);
  assert.match(none, /Ask the CEO/, 'and it must name the remedy');

  const many = why({ departments: ['solar', 'networking'] });
  assert.match(many, /runs 2 departments \(solar, networking\)/,
    'it should say which ones, so the CEO knows what to change');

  assert.equal(why({ departments: ['solar'] }), null, 'a head with one is not blocked');
});

/** The screen prints what the server worked out, rather than guessing. */
test('the screen shows the server’s reason', () => {
  const page = fs.readFileSync(
    path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'MyDsrs.jsx'), 'utf8'
  );
  assert.ok(page.includes('d.blocked_because'));
  assert.ok(!page.includes('runs more than one department, or none at all'),
    'the vague sentence must be gone, not merely unused');
});
