const test = require('node:test');
const assert = require('node:assert');
const { findLine } = require('../utils/fieldLink');

const sheet = (o) => ({
  status: 'issued', agent_name: 'Wassah Samuel', agent_phone: '0244 000 111',
  items: [
    { product_id: 'p1', product_name: '100W Solar Panel', quantity_issued: 5, quantity_returned: 1, quantity_sold: 1 },
    { product_id: 'p2', product_name: 'Solar lamp', variant_sku: 'LMP-W', variant_name: 'White', quantity_issued: 10 },
  ],
  ...o,
});

test('an app sale finds the agent\'s sheet by phone and the product by id', () => {
  const hit = findLine([sheet()], { dsr: { phone: '+233244000111' }, product_external_id: 'p1', qty: 3 });
  assert.ok(hit);
  assert.strictEqual(hit.item.product_id, 'p1');
});

test('not when more is sold than is still out on the sheet', () => {
  assert.strictEqual(findLine([sheet()], { dsr: { phone: '0244000111' }, product_external_id: 'p1', qty: 4 }), null);
});

test('by agent name and variant sku', () => {
  const hit = findLine([sheet()], { dsr: { name: 'wassah  samuel' }, sku: 'LMP-W', product: 'x', qty: 2 });
  assert.strictEqual(hit.item.product_id, 'p2');
});

test('another agent\'s sheet and closed sheets are never used', () => {
  assert.strictEqual(findLine([sheet({ agent_name: 'Kofi', agent_phone: '0209999999' })], { dsr: { name: 'Wassah Samuel', phone: '0244000111' }, product_external_id: 'p1', qty: 1 }), null);
  assert.strictEqual(findLine([sheet({ status: 'closed' })], { dsr: { phone: '0244000111' }, product_external_id: 'p1', qty: 1 }), null);
});

test('the shared Staff ID finds the sheet even when the name and phone differ', () => {
  const hit = findLine([sheet({ agent_staff_id: 'Tri004', agent_name: 'Sammy', agent_phone: '0200000000' })],
    { dsr: { staff_id: 'TRI004', name: 'Wassah Samuel', phone: '0244000111' }, product_external_id: 'p1', qty: 1 });
  assert.ok(hit);
});

test('a different Staff ID is never matched by name', () => {
  assert.strictEqual(findLine([sheet({ agent_staff_id: 'Tri009' })],
    { dsr: { staff_id: 'Tri004', name: 'Wassah Samuel' }, product_external_id: 'p1', qty: 1 }), null);
});
