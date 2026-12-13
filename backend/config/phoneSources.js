/**
 * Every place in the system a phone number is written down.
 *
 * The contact book filled itself from sales alone, so the woman who
 * bought a bulb was in it and the man on a twelve-week credit
 * agreement was not — his number sat in one collection, the shop's
 * Christmas list was built from another, and nobody could see the gap.
 *
 * This is the list the sweep walks. Adding a kind of record that takes
 * a number means adding a line here, and the test below this file
 * fails until somebody does.
 *
 * `label` is what the contact book shows beside a number, in the
 * shop's own words rather than the model's.
 */
const PHONE_SOURCES = [
  // ── customers ────────────────────────────────────────────────────
  {
    model: 'Sale',
    label: 'sales',
    phone: 'customer_phone',
    name: 'customer_name',
    date: 'sale_date',
    /** The only source that counts as a visit and as money spent. A
     *  debt and the sale behind it are one visit, not two. */
    counts: true,
    amount: 'total_amount',
  },
  { model: 'Debt', label: 'debt', phone: 'customer_phone', name: 'customer_name', date: 'createdAt' },
  { model: 'Layaway', label: 'layaway', phone: 'customer_phone', name: 'customer_name', date: 'createdAt' },
  {
    model: 'CreditAgreement', label: 'credit', phone: 'customer_phone',
    name: 'customer_name', date: 'createdAt',
  },
  {
    // The person who stood for somebody else's credit. A real number
    // the shop holds, and the one it will ring if the deal goes bad.
    model: 'CreditAgreement', label: 'guarantor', phone: 'guarantor_phone',
    name: 'guarantor_name', date: 'createdAt',
  },
  { model: 'PhoneSale', label: 'phone credit', phone: 'customer_phone', name: 'customer_name', date: 'createdAt' },
  {
    model: 'PhoneSale', label: 'guarantor', phone: 'guarantor_phone',
    name: 'guarantor_name', date: 'createdAt',
  },
  { model: 'ServiceCharge', label: 'service', phone: 'customer_phone', name: 'customer_name', date: 'createdAt' },
  { model: 'Installation', label: 'installation', phone: 'customer_phone', name: 'customer_name', date: 'createdAt' },
  { model: 'Warranty', label: 'warranty', phone: 'customer_phone', name: 'customer_name', date: 'createdAt' },
  { model: 'Quotation', label: 'quotation', phone: 'customer_phone', name: 'customer_name', date: 'createdAt' },
  { model: 'PackagePlan', label: 'package', phone: 'customer_phone', name: 'customer_name', date: 'createdAt' },
  { model: 'Complaint', label: 'complaint', phone: 'customer_phone', name: 'customer_name', date: 'createdAt' },
  { model: 'Refund', label: 'refund', phone: 'customer_phone', name: 'customer_name', date: 'refund_date' },
  { model: 'Reminder', label: 'reminder', phone: 'customer_phone', name: 'customer_name', date: 'createdAt' },
  { model: 'Customer', label: 'credit file', phone: 'phone', name: 'full_name', date: 'createdAt' },
  {
    // Nested on the credit file. Dotted paths are read the same way.
    model: 'Customer', label: 'guarantor', phone: 'guarantor.phone',
    name: 'guarantor.full_name', date: 'createdAt',
  },
  { model: 'LoyaltyAccount', label: 'loyalty', phone: 'phone', name: 'name', date: 'createdAt' },

  // ── the shop's own people and the trade ──────────────────────────
  {
    model: 'Dispatch', label: 'field agent', phone: 'agent_phone',
    name: 'agent_name', date: 'createdAt',
  },
  { model: 'WorkerPayment', label: 'worker', phone: 'worker_phone', name: 'worker_name', date: 'createdAt' },
  { model: 'Supplier', label: 'supplier', phone: 'phone', name: 'name', date: 'createdAt' },
  { model: 'Payable', label: 'supplier', phone: 'supplier_phone', name: 'supplier_name', date: 'createdAt' },
];

/**
 * Deliberately left out, so nobody adds them by accident later:
 *
 *  - Settings.company_phone — the shop's own line.
 *  - Sale.loyalty_phone — the same customer, already counted by sales.
 *  - HeldSale, ReceiptApproval — a cart nobody finished and a receipt
 *    waiting on a decision. Neither is a person the shop has served.
 *  - User.phone — staff sign-in accounts are managed on Users, and a
 *    contact book is for people the shop rings, not for its own logins.
 */
const EXCLUDED = [
  'Settings.company_phone',
  'Sale.loyalty_phone',
  'HeldSale.customer_phone',
  'ReceiptApproval.customer_phone',
];

module.exports = { PHONE_SOURCES, EXCLUDED };
