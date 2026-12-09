/**
 * What a department actually brought in.
 *
 * The figure a target is measured against, so the things that can go
 * wrong with it are the things that make a head of department look like
 * they met a goal they did not, or missed one they met.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const B = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(B, 'utils/departmentEarnings.js'), 'utf8');

test('only what was sold on the road counts', () => {
  /**
   * The shop's rule: goods sold over the counter are not part of a
   * target. A head of department is measured on what their people took
   * out and sold, not on walk-in trade the shop would have had anyway.
   *
   * Nothing on a Sale says it came from the road — the link lives on
   * the dispatch sheet, which keeps the id of every sale raised
   * against it. Following those ids is the whole of what separates the
   * two, so a version that queried sales by date alone would silently
   * count the counter as well.
   */
  const earnings = src.slice(src.indexOf('const earningsFor'), src.indexOf('const stillOutFor'));
  assert.ok(earnings.includes("Dispatch.find({ 'sales.0': { $exists: true } })"),
    'the sheets name which sales came off the road');
  assert.ok(earnings.includes('_id: { $in: fieldSaleIds }'),
    'and only those sales may be counted');
  assert.ok(earnings.includes('fieldSaleIds.length === 0 ? []'),
    'no sheets means no field sales, not every sale in the shop');
});

test('what is still out is reported beside the figure, never inside it', () => {
  const out = src.slice(src.indexOf('const stillOutFor'), src.indexOf('const installationsFor'));
  // Issued, less what came back, less what was paid for: the rest is
  // stock in somebody's boot.
  assert.ok(out.includes('quantity_issued') && out.includes('quantity_returned')
    && out.includes('quantity_sold'),
    'still-out is what went out less what came back and less what was sold');

  const controller = fs.readFileSync(path.join(B, 'controllers/targetsController.js'), 'utf8');
  const row = controller.slice(controller.indexOf('const fromField ='), controller.indexOf('still_out:'));
  assert.ok(!row.includes('stillOut.get'),
    'the percentage must not include stock nobody has paid for');
});

test('refunds come off a department’s figure', () => {
  // As everywhere else in the system now. A department does not keep
  // credit for a battery that came back.
  assert.ok(src.includes("status: 'approved'"), 'approved refunds only');
  assert.ok(src.includes('row.net = money(row.revenue - row.refunded)'),
    'and they are taken off');
});

test('a refund goes back to whoever was credited with the sale', () => {
  /**
   * There used to be a rule about mixed sales: panels and a router on
   * one receipt, so the largest line decided where the refund landed.
   * It is gone, and nothing replaces it — a sheet belongs to the head
   * who took it out, every line on it was credited to him, so every
   * refund against it comes off him. Nothing is left to decide.
   */
  assert.ok(src.includes("saleAspect.set(String(sale._id), { aspect: ownedBy })"),
    'the refund follows the sheet, not the goods');
  assert.ok(!src.includes('value > held.value'),
    'the biggest-line rule has no job now and must not linger');
});

test('debt payments are not counted as a second sale', () => {
  assert.ok(src.includes("payment_status: { $ne: 'debt_payment' }"),
    'money against goods already counted must not put the same panel in Solar twice');
});

test('installations are a count, because they carry no money', () => {
  /**
   * An installation record has a customer, a date and the work, and no
   * amount anywhere. The money for the job is on the sale that goes
   * with it and is already counted there.
   */
  const inst = src.slice(src.indexOf('const installationsFor'));
  assert.ok(inst.includes('countDocuments'), 'counted, not summed');
  assert.ok(!/\$sum/.test(inst), 'there is no amount on an installation to sum');
});

test('the percentage is worked out, never stored', () => {
  const model = fs.readFileSync(path.join(B, 'models/Target.js'), 'utf8');
  assert.ok(model.includes('target_amount'), 'the goal in cedis is stored');
  assert.ok(!model.includes('earned_amount') && !model.includes('percent:'),
    'progress must not be a stored figure somebody has to keep updating');

  const controller = fs.readFileSync(path.join(B, 'controllers/targetsController.js'), 'utf8');
  assert.ok(controller.includes('Math.round((total / goal) * 100)'),
    'it is what came in divided by the goal');
});
