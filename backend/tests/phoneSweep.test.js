const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { sweepPhones } = require('../utils/phoneSweep');
const { PHONE_SOURCES, EXCLUDED } = require('../config/phoneSources');

/**
 * Stand-in models. The sweep only ever calls find().select().lean(),
 * so this is the whole surface it touches — no database needed, and
 * the folding logic is what is actually under test.
 */
const rowsFor = {
  Sale: [
    { customer_phone: '0244123456', customer_name: 'Kofi Mensah', sale_date: new Date('2026-12-01'), total_amount: 1200 },
    { customer_phone: '+233244123456', customer_name: 'Kofi A. Mensah', sale_date: new Date('2026-12-10'), total_amount: 800 },
  ],
  CreditAgreement: [
    { customer_phone: '244998877', customer_name: 'Kwame Asante', createdAt: new Date('2026-11-02') },
    { guarantor_phone: '0201987654', guarantor_name: 'Ama Serwaa', createdAt: new Date('2026-11-02') },
  ],
  Layaway: [{ customer_phone: '0277445566', customer_name: 'Yaw Boateng', createdAt: new Date('2026-10-20') }],
  Debt: [{ customer_phone: '0244123456', customer_name: '', createdAt: new Date('2026-12-12') }],
  Supplier: [{ phone: '0302123456', name: 'Accra Solar Supplies', createdAt: new Date('2026-05-01') }],
  WorkerPayment: [{ worker_phone: '0501112222', worker_name: 'Mason crew', createdAt: new Date('2026-09-09') }],
  Customer: [{
    phone: '0241110000', full_name: 'Esi Owusu',
    guarantor: { phone: '0599887766', full_name: 'Nana Adjei' }, createdAt: new Date('2026-08-08'),
  }],
  Dispatch: [{ agent_phone: 'not a number', agent_name: 'Typo', createdAt: new Date('2026-07-07') }],
};

const fake = (name) => ({
  find: () => ({ select: () => ({ lean: async () => rowsFor[name] || [] }) }),
});

const sweep = () => sweepPhones({ models: fake });

/** 0244…, +233 244… and 244… are one customer, not three. */
test('every spelling of a number folds to one person', async () => {
  const { people } = await sweep();
  assert.ok(people.has('233244123456'));
  assert.equal([...people.keys()].filter((k) => k.endsWith('244123456')).length, 1);
});

test('the fullest name wins, and a blank never replaces a name', async () => {
  const { people } = await sweep();
  // 'Kofi A. Mensah' from one sale, '' from the debt.
  assert.equal(people.get('233244123456').name, 'Kofi A. Mensah');
});

/**
 * A debt, the sale behind it and the receipt for it are one visit, not
 * three — counting them separately would tell the shop a customer
 * comes in three times as often as they do.
 */
test('only sales count as visits and as money spent', async () => {
  const { people } = await sweep();
  const kofi = people.get('233244123456');
  assert.equal(kofi.visits, 2, 'two sales, and the debt adds nothing');
  assert.equal(kofi.total_spent, 2000);

  const guarantor = people.get('233201987654');
  assert.equal(guarantor.visits, 0);
  assert.equal(guarantor.total_spent, 0);
});

test('last seen is the newest date from any source', async () => {
  const { people } = await sweep();
  assert.equal(
    people.get('233244123456').last_seen.toISOString().slice(0, 10), '2026-12-12',
    'the debt is newer than either sale'
  );
});

/** The whole point: numbers that are not on a sale. */
test('it finds numbers nothing used to read', async () => {
  const { people } = await sweep();
  for (const [number, who] of [
    ['233201987654', 'a guarantor on a credit agreement'],
    ['233599887766', 'a guarantor nested inside a credit file'],
    ['233244998877', 'someone on credit who never bought over the counter'],
    ['233277445566', 'a layaway customer'],
    ['233302123456', 'a supplier'],
    ['233501112222', 'a worker'],
  ]) {
    assert.ok(people.has(number), `${who} must be in the book`);
  }
});

test('each person carries where their number was found', async () => {
  const { people } = await sweep();
  assert.deepEqual([...people.get('233244123456').sources].sort(), ['debt', 'sales']);
});

/** A number nobody could be rung on is not worth a row. */
test('unusable numbers are dropped, not stored', async () => {
  const { people } = await sweep();
  for (const p of people.keys()) {
    assert.match(p, /^233\d{9}$/, `${p} is not a usable Ghana number`);
  }
});

/** One broken source must not stop the other twenty. */
test('a source that fails is reported and stepped over', async () => {
  const breaking = (name) => (name === 'Layaway'
    ? { find: () => ({ select: () => ({ lean: async () => { throw new Error('collection gone'); } }) }) }
    : fake(name));

  const { people, perSource } = await sweepPhones({ models: breaking });
  assert.ok(people.has('233244123456'), 'the rest of the sweep still ran');
  const failed = perSource.find((r) => r.error);
  assert.ok(failed, 'and the failure is reported rather than swallowed');
  assert.match(failed.error, /collection gone/);
});

// ── the map of sources itself ───────────────────────────────────────

test('every source names a real field on a real model', () => {
  for (const source of PHONE_SOURCES) {
    const Model = require(`../models/${source.model}`);
    assert.ok(Model.schema.path(source.phone),
      `${source.model} has no field ${source.phone}`);
    if (source.date !== 'createdAt') {
      assert.ok(Model.schema.path(source.date),
        `${source.model} has no date field ${source.date}`);
    } else {
      assert.ok(Model.schema.options.timestamps,
        `${source.model} has no timestamps, so createdAt is not there`);
    }
    if (source.counts) {
      assert.ok(Model.schema.path(source.amount),
        `${source.model} counts money but has no ${source.amount}`);
    }
  }
});

/** Sales are the only thing that may claim a visit or a cedi. */
test('exactly one source counts visits and money', () => {
  const counting = PHONE_SOURCES.filter((s) => s.counts);
  assert.equal(counting.length, 1);
  assert.equal(counting[0].model, 'Sale');
});

/**
 * The shop's own line, and a cart nobody finished, are not people the
 * shop has served. Listed so nobody adds them back by accident.
 */
test('what is left out is written down, and stays out', () => {
  assert.ok(EXCLUDED.includes('Settings.company_phone'));
  for (const entry of EXCLUDED) {
    const [model, field] = entry.split('.');
    assert.ok(!PHONE_SOURCES.some((s) => s.model === model && s.phone === field),
      `${entry} is both excluded and swept`);
  }
});

/** The button and the nightly job must do the same thing. */
test('the screen and the scheduler share one sweep', () => {
  const controller = fs.readFileSync(
    path.join(__dirname, '..', 'controllers', 'contactsController.js'), 'utf8'
  );
  const scheduler = fs.readFileSync(
    path.join(__dirname, '..', 'utils', 'scheduler.js'), 'utf8'
  );
  assert.ok(controller.includes('await sweepIntoContacts()'));
  assert.ok(scheduler.includes("require('./phoneSweep').sweepIntoContacts()"));
  assert.ok(scheduler.includes("name: 'gather_phone_numbers'"));
});
