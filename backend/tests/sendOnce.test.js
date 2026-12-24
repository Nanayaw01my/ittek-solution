const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'remindersController.js'), 'utf8'
);
const modal = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'MessageCustomersModal.jsx'), 'utf8'
);

/** The screen's rule, lifted out and run. */
const once = new Function(
  `${modal.slice(modal.indexOf('const once = (people)'), modal.indexOf('const gatherRecipients'))}
   return once;`
)();

/**
 * Every repeat is a credit spent and a customer reading the same
 * words twice. On a Christmas list of hundreds it is money and
 * goodwill both.
 */
test('one message per person, however the number is written', () => {
  const out = once([
    { phone: '233502763209' },
    { phone: '0502763209' },
    { phone: '+233 50 276 3209' },
    { phone: '233-50-276-3209' },
  ]);
  assert.equal(out.length, 1, 'four spellings of one subscriber is one message');
});

test('the same row twice is one message', () => {
  assert.equal(once([{ phone: '0244123456' }, { phone: '0244123456' }]).length, 1);
});

test('different people are all kept, in the order they came', () => {
  const out = once([
    { phone: '0244123456', name: 'A' },
    { phone: '0201987654', name: 'B' },
    { phone: '0277445566', name: 'C' },
  ]);
  assert.deepEqual(out.map((p) => p.name), ['A', 'B', 'C']);
});

test('a row with no number is dropped rather than messaged', () => {
  assert.equal(once([{ phone: '' }, { phone: null }, {}]).length, 0);
});

/** Both paths through the screen: the whole book, and a ticked few. */
test('both the whole book and a hand-picked list go through it', () => {
  assert.ok(modal.includes('if (!everyone) return once(ticked)'));
  assert.ok(modal.includes('return once(all)'));
});

// ── and again on the server ─────────────────────────────────────────

const handler = controller.slice(controller.indexOf('const sendBySms'));

/**
 * The server sees one batch at a time, so it cannot be the only
 * guard — but it must still hold, because the screen is not the only
 * thing that can call it.
 */
test('the server will not text one number twice in a run', () => {
  assert.ok(handler.includes('const alreadySent = new Set();'));
  assert.ok(handler.includes('if (key && alreadySent.has(key))'));
  assert.ok(handler.includes('normaliseGhanaPhone(customer_phone)'),
    'folded on the normalised number, as everywhere else');
});

test('a skipped repeat is reported, not dropped in silence', () => {
  assert.ok(handler.includes('skipped: true'));
  assert.ok(handler.includes('Already sent to this number in this run.'));
});

/**
 * The count is what somebody checks against their credit balance, so
 * a skipped repeat must not be counted as a message sent.
 */
test('a skipped repeat counts as neither sent nor failed', () => {
  assert.ok(handler.includes('const skipped = results.filter((r) => r.skipped).length;'));
  assert.ok(handler.includes('const sent = results.filter((r) => r.ok && !r.skipped).length;'));
  assert.ok(handler.includes('const failed = results.length - sent - skipped;'));
});

/** "Do not contact" still wins, and is checked before any of this. */
test('the do-not-contact switch is untouched by the change', () => {
  assert.ok(handler.includes('do_not_contact: true'));
  assert.ok(handler.indexOf('do_not_contact: true') < handler.indexOf('const alreadySent'),
    'opting out is settled before anything is sent or skipped');
});
