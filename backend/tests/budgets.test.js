const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { EXPENSE_CATEGORIES } = require('../config/expenseCategories');

const controller = fs.readFileSync(
  path.join(__dirname, '..', 'controllers', 'financialController.js'), 'utf8'
);
const routes = fs.readFileSync(
  path.join(__dirname, '..', 'routes', 'financial.js'), 'utf8'
);
const model = fs.readFileSync(
  path.join(__dirname, '..', 'models', 'Budget.js'), 'utf8'
);
const panel = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'ExecutiveDashboard.jsx'), 'utf8'
);
const sheet = fs.readFileSync(
  path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'BudgetSheet.jsx'), 'utf8'
);

/** The month-walking helper, lifted out and run. */
const monthsBetween = new Function(`
  ${controller.slice(controller.indexOf('const monthsBetween ='), controller.indexOf('const budgetVsActual'))}
  return monthsBetween;
`)();

test('a range inside one month touches that month only', () => {
  const got = monthsBetween(new Date(2026, 10, 3), new Date(2026, 10, 28));
  assert.deepEqual(got, [{ year: 2026, month: 11 }]);
});

test('a range across a year end walks every month it reaches', () => {
  const got = monthsBetween(new Date(2025, 10, 20), new Date(2026, 1, 4));
  assert.deepEqual(got, [
    { year: 2025, month: 11 }, { year: 2025, month: 12 },
    { year: 2026, month: 1 }, { year: 2026, month: 2 },
  ]);
});

/**
 * Variance is budget less actual, so a positive number is money still
 * in hand. The other way round reads as a saving when you are over.
 */
test('variance is money left, so overspending is negative', () => {
  const block = controller.slice(controller.indexOf('const budgetVsActual'));
  assert.ok(block.includes('money(budget - actual)'),
    'budget minus actual, not the reverse');
});

/**
 * Nothing budgeted and a budget of zero are different decisions, and
 * reporting the first as the second turns every cedi into an overspend.
 */
test('a heading with no budget is null, never zero', () => {
  const block = controller.slice(
    controller.indexOf('const budgetVsActual'),
    controller.indexOf('GET /api/financial/budgets')
  );
  assert.ok(block.includes('budgetByCategory.has(category) ? budgetByCategory.get(category) : null'));
  assert.ok(block.includes("state = 'No budget'"));
  assert.ok(/percent = budget \?/.test(block), 'no percentage against a budget that is not there');
});

test('a period with no budgets at all is reported as such', () => {
  const block = controller.slice(controller.indexOf('const budgetVsActual'));
  assert.ok(/any: budgetByCategory\.size > 0/.test(block));
  assert.ok(panel.includes('nothingSet'), 'the screen must say so rather than show an empty table');
});

/** Clearing a budget and setting it to zero are different requests. */
test('an empty amount clears the budget instead of setting zero', () => {
  const block = controller.slice(controller.indexOf('const setBudget'));
  assert.ok(block.includes('Budget.deleteOne({ category, year, month })'));
  assert.ok(/clearing = raw === null \|\| raw === undefined \|\| raw === ''/.test(block));
});

test('a budget cannot be negative, and the heading must be a real one', () => {
  const block = controller.slice(controller.indexOf('const setBudget'));
  assert.ok(block.includes('EXPENSE_CATEGORIES.includes(category)'));
  assert.ok(block.includes('amount < 0'));
});

/** Every heading the shop files expenses under must be budgetable. */
test('the budget sheet offers every expense heading there is', () => {
  assert.ok(EXPENSE_CATEGORIES.length >= 5);
  const block = controller.slice(controller.indexOf('const getBudgets'));
  assert.ok(block.includes('EXPENSE_CATEGORIES.map'),
    'the editor lists the whole enum, so a heading nobody budgeted is visible rather than absent');
});

test('one budget per heading per month, enforced by the database', () => {
  assert.match(model, /index\(\{ category: 1, year: 1, month: 1 \}, \{ unique: true \}\)/);
});

/** Looking is the Financial page's right; setting is the owners'. */
test('only owners may set a budget, though anyone on the page may see one', () => {
  assert.match(routes, /router\.get\('\/budgets', getBudgets\)/);
  assert.match(routes, /router\.put\('\/budgets', requireLevel\(3\), setBudget\)/);
  assert.ok(panel.includes('maySet'), 'the buttons follow the same rule the server enforces');
});

/**
 * Last month's figure is offered, never written. A budget that copies
 * itself forward is one nobody rereads.
 */
test('last month is a suggestion the user has to accept', () => {
  assert.ok(sheet.includes('last_month'));
  assert.ok(sheet.includes("Use last month's figure"));
  const block = controller.slice(controller.indexOf('const getBudgets'));
  assert.ok(!/upsert[\s\S]{0,120}last/i.test(block), 'nothing may be saved from last month on its own');
});
