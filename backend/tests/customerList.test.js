const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'customerLookupController.js'), 'utf8'
);
const page = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'CustomerProfile.jsx'), 'utf8'
);

const handler = controller.slice(
  controller.indexOf('const lookupCustomers'),
  controller.indexOf('\n};', controller.indexOf('const lookupCustomers'))
);

/**
 * The screen used to sit blank until somebody typed two letters: it
 * could answer "is this person here?" but not "who do we have?", and
 * every name was already stored.
 */
test('an empty box lists everybody rather than nobody', () => {
  assert.ok(!/if \(q\.length < 2\) \{[\s\S]{0,120}customers: \[\]/.test(handler),
    'an empty search must no longer return an empty list');
  assert.ok(handler.includes('const browsing = q.length < 2;'));
  assert.ok(page.includes('enabled: !picked,'),
    'and the screen must ask for it without waiting for a search term');
});

/** A customer with no number cannot be folded or looked up. */
test('browsing skips rows with no phone number', () => {
  assert.ok(handler.includes("{ customer_phone: { $nin: [null, ''] } }"));
});

/**
 * One good customer with thirty sales would fill the page on their own
 * once the list is folded by person.
 */
test('browsing reads deeper than searching, because it folds by person', () => {
  assert.ok(handler.includes('const depth = browsing ? 300 : 40;'));
  assert.ok(handler.includes('.limit(depth)'));
});

test('the person served this morning comes first', () => {
  assert.ok(handler.includes("all.sort((a, b) => new Date(b.seen || 0) - new Date(a.seen || 0))"));
  assert.ok(handler.includes('if (browsing) {'),
    'a search keeps the order its sources gave');
  assert.ok(page.includes('last in'), 'and the date is shown, or the order looks random');
});

/** The newest date across every source, not whichever was read first. */
test('last seen is the latest of all the places a person appears', () => {
  assert.ok(handler.includes('if (seen && (!existing.seen || seen > existing.seen)) existing.seen = seen;'));
  assert.ok(handler.includes('const seen = row.sale_date || row.createdAt || null;'));
});

/** A capped list must not read as the whole shop's customers. */
test('the screen says how many it is showing, and whether that is all', () => {
  assert.ok(handler.includes('more: all.length > cap'));
  assert.ok(page.includes('data?.more'));
  assert.ok(/most recent customers\. Search for anyone else/.test(page));
});

/** Searching still narrows, and still says so. */
test('typing narrows the same list', () => {
  assert.ok(handler.includes('$or: [{ customer_name: rx }, { customer_phone: rx }]'));
  assert.ok(page.includes("`${customers.length} match"));
});

/** An empty shop and a failed search are different facts. */
test('nothing found reads differently when browsing', () => {
  assert.ok(page.includes('No customers yet.'));
  assert.ok(page.includes('Nobody by that name or number.'));
});
