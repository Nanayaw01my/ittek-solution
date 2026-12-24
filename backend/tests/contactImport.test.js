const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { normaliseGhanaPhone } = require('../utils/phone');

const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'contactsController.js'), 'utf8'
);
const routes = fs.readFileSync(
  path.join(__dirname, '..', 'routes', 'contacts.js'), 'utf8'
);
const page = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'ContactBook.jsx'), 'utf8'
);

/** The line reader, lifted out and run against real pasted lines. */
const readLine = new Function('normaliseGhanaPhone', `
  ${controller.slice(
    controller.indexOf('    const readLine = (line) => {'),
    controller.indexOf('    const wanted = new Map();')
  )}
  return readLine;
`)(normaliseGhanaPhone);

test('a number reads however it is written', () => {
  for (const written of [
    '050 276 3209', '0502763209', '233 50 276 3209', '233502763209',
    '+233 50 276 3209', '+233-50-276-3209', '00233 50 276 3209',
    '(050) 276 3209', '502763209',
  ]) {
    assert.deepEqual(readLine(written).phones, ['233502763209'], `failed on "${written}"`);
  }
});

/**
 * A list pasted out of a spreadsheet often has the same person in two
 * columns, tab-separated. With \s in the digit class the whole row was
 * swallowed as one twenty-one digit number and reported unreadable.
 */
test('a two-column row is one person, not an unreadable line', () => {
  const { phones } = readLine('050 276 3209\t233 50 276 3209');
  assert.deepEqual(phones, ['233502763209'],
    'both columns are the same subscriber and fold to one');
});

test('two different numbers on one line are both taken', () => {
  const { phones } = readLine('0244123456, 0201987654');
  assert.deepEqual(phones, ['233244123456', '233201987654']);
});

test('a name is read whichever side of the number it sits', () => {
  assert.equal(readLine('Kofi Mensah, 0244123456').name, 'Kofi Mensah');
  assert.equal(readLine('0244123456 Kofi Mensah').name, 'Kofi Mensah');
  assert.equal(readLine('Ama Serwaa  -  054 852 6386').name, 'Ama Serwaa');
});

/** "(059) 844 8695" was leaving the opening bracket as somebody's name. */
test('punctuation left by the number is not a name', () => {
  assert.equal(readLine('(059) 844 8695').name, '');
  assert.equal(readLine('+233 54 271 6673').name, '');
  assert.equal(readLine('050 276 3209').name, '');
});

test('a line with no number in it is not silently dropped', () => {
  assert.deepEqual(readLine('no number on this line').phones, []);
  assert.deepEqual(readLine('12345').phones, [], 'too short to be anybody');
  const handler = controller.slice(controller.indexOf('const importContacts'));
  assert.ok(handler.includes('unreadable.push(line.slice(0, 60))'),
    'and it is handed back, so nobody is quietly missing from the book');
});

// ── what the import does with them ──────────────────────────────────

const handler = controller.slice(
  controller.indexOf('const importContacts'),
  controller.indexOf('\n};', controller.indexOf('const importContacts'))
);

/**
 * A pasted list is somebody else's data. The one thing worse than not
 * importing it is importing it wrong.
 */
test('nothing is written until the list has been shown back', () => {
  assert.ok(handler.includes('const preview = req.body?.preview === true;'));
  assert.ok(/if \(preview\) \{[\s\S]*?return res\.status\(200\)/.test(handler));
  const beforePreview = handler.slice(0, handler.indexOf('if (preview)'));
  assert.ok(!/findOneAndUpdate|updateOne/.test(beforePreview),
    'a preview must not touch the database');
  assert.ok(page.includes("importContacts(text, true)"), 'and the screen asks for it first');
});

test('a number already in the book is left alone, not duplicated', () => {
  assert.ok(handler.includes('const toAdd = numbers.filter((p) => !knownBy.has(p));'));
  assert.ok(handler.includes('$setOnInsert'),
    'an existing row keeps its visits and what it has spent');
});

/** A name on the list is worth having where the book has none. */
test('an existing contact with no name gets one from the list', () => {
  assert.ok(handler.includes('const namesToFill'));
  assert.ok(handler.includes("!String(known.name || '').trim() && wanted.get(p)"));
});

test('a pasted list cannot be unbounded', () => {
  assert.ok(handler.includes('lines.length > 2000'));
});

test('the import is reachable, and behind the same rights as the book', () => {
  assert.match(routes, /router\.post\('\/import', auditLog\('IMPORT_CONTACTS'\), importContacts\)/);
  assert.match(routes, /router\.use\(authenticate, requireLevel\(2\)\)/);
  assert.ok(controller.includes('importContacts,'), 'and exported');
});

test('the screen shows what was read before it writes anything', () => {
  assert.ok(page.includes('Check the list'));
  assert.ok(page.includes('The first few, as read'));
  assert.ok(page.includes('Not added'), 'the lines it could not read are shown back');
});
