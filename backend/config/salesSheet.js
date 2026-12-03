/**
 * Who may print the sales sheet.
 *
 * Every sale over a chosen stretch of days, with the customer, the
 * amount, the discount and the name of whoever rang it up. That is the
 * shop's whole trading record for a period on one document, and the
 * shop named two people for it: the CEO and the Super Admin.
 *
 * Deliberately a list rather than a level. Level 3 would quietly take
 * in the COO and the Managing Director, and the shop did not say
 * either of them — a document like this gains readers by accident
 * exactly once, and then it is normal.
 */
const SALES_SHEET_ROLES = ['CEO', 'Super Admin'];

const maySeeSalesSheet = (role) => SALES_SHEET_ROLES.includes(role);

module.exports = { SALES_SHEET_ROLES, maySeeSalesSheet };
