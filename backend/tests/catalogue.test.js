const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { generateCatalogue } = require('../utils/pdfGenerator');

const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'reportsController.js'), 'utf8'
);
const routes = fs.readFileSync(
  path.join(__dirname, '..', 'routes', 'reports.js'), 'utf8'
);
const generator = fs.readFileSync(
  path.join(__dirname, '..', 'utils', 'pdfGenerator.js'), 'utf8'
);

/** Just the catalogue's own source, so a match elsewhere cannot pass for it. */
const catalogueSource = generator.slice(generator.indexOf('const generateCatalogue'));
/**
 * Just this handler. The end boundary was the day-end comment, which
 * sat several handlers further down the file — so when two more were
 * added above it, this slice quietly grew to cover them and the test
 * started failing on somebody else's code. It now stops at the end of
 * getCatalogue itself.
 */
const sliceHandler = (src, name) => {
  const from = src.indexOf(`const ${name} = async`);
  const after = src.indexOf('\n};', from);
  return src.slice(from, after === -1 ? undefined : after + 3);
};
const catalogueHandler = sliceHandler(controller, 'getCatalogue');

test('the catalogue produces a PDF', async () => {
  const pdf = await generateCatalogue([
    { key: 'solar', label: 'Solar', products: [
      { name: 'Panel', price: 1200, image_url: '', in_stock: true },
      { name: 'Battery', price: 3400, image_url: '', in_stock: false },
    ] },
  ], { company: {} });

  assert.ok(Buffer.isBuffer(pdf));
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  assert.ok(pdf.length > 1000, 'a catalogue with products should not be near-empty');
});

test('an empty catalogue still produces a readable PDF rather than throwing', async () => {
  const pdf = await generateCatalogue([], { company: {} });
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
});

/**
 * The whole point of the thing is that it can be forwarded on. A
 * catalogue that carried a cost price would leak the shop's margin to
 * every customer it was sent to, and nobody would notice for months.
 */
test('the catalogue never reads cost price, margin or supplier', () => {
  for (const word of ['cost_price', 'supplier', 'margin', 'profit']) {
    assert.ok(!catalogueHandler.includes(word),
      `the catalogue handler must not touch ${word}`);
  }
  const select = catalogueHandler.match(/\.select\('([^']+)'\)/);
  assert.ok(select, 'the catalogue should select named fields, not the whole product');
  assert.ok(!/cost/i.test(select[1]), 'cost price must not be selected');
});

/** Stock counts are ours. "To order" is the one stock fact a customer gets. */
test('the catalogue tells a customer "to order", never how many are left', () => {
  assert.ok(catalogueSource.includes('TO ORDER'));
  assert.ok(!/quantity/i.test(catalogueSource),
    'no shelf count should reach the page');
});

test('the cedi is spelled GHC, because Helvetica draws a mu for the sign', () => {
  const cash = catalogueSource.slice(catalogueSource.indexOf('const cash ='));
  assert.ok(cash.startsWith("const cash = (n) => 'GHC "),
    'the sign ₵ has no glyph here and comes out as µ');
});

/** The route has to exist and be behind a login, or none of the above matters. */
test('the catalogue is served, and only to somebody signed in', () => {
  assert.match(routes, /router\.get\('\/catalogue', authenticate, getCatalogue\)/);
  assert.ok(controller.includes('getCatalogue,'), 'the handler must be exported');
});

/**
 * Re-attaching the watermark on every page stacked a handler per page,
 * printed the mark twice over and left the footer in 52pt type.
 */
test('the catalogue attaches the watermark once, not on every page', () => {
  const attaches = catalogueSource.match(/attachWatermark\(/g) || [];
  assert.equal(attaches.length, 1,
    'attachWatermark registers a pageAdded handler; calling it per page stacks them');
});
