/**
 * Page access grants — the browser's copy of backend/config/pageAccess.js.
 *
 * A screen opens for a user when their role level reaches it, or when the CEO
 * granted it to them individually. Some pages can be granted in a limited
 * form: Products as 'inventory' lets someone add products and correct stock
 * counts without ever seeing a cost price, a selling price or a margin.
 *
 * This decides what the sidebar shows and how a page renders. It is not the
 * security boundary — the server checks every request again. Keep the page
 * ids and modes here in step with the backend file.
 */

export const GRANTABLE_PAGES = {
  products: {
    label: 'Products',
    defaultLevel: 3,
    modes: ['inventory', 'full'],
    modeLabels: {
      inventory: 'Inventory only — add products and adjust stock, no prices',
      full: 'Full access',
    },
  },
  categories: { label: 'Categories', defaultLevel: 3, modes: ['view', 'full'] },
  suppliers: { label: 'Suppliers', defaultLevel: 3, modes: ['view', 'full'] },
  purchases: { label: 'Purchases', defaultLevel: 2, modes: ['view', 'full'] },
  workers: { label: 'Worker Payments', defaultLevel: 3, modes: ['view', 'full'] },
  'sales-history': { label: 'Sales History', defaultLevel: 3, modes: ['view'] },
  // Who sold what, to whom, at what discount. Owners by default; a CEO can
  // grant it to a manager who is chasing something specific.
  'staff-sales': { label: 'Who Sold What', defaultLevel: 3, modes: ['view'] },
  // Everybody's own week, printable. Scoped to the person asking.
  'my-week': { label: 'My Week', defaultLevel: 1, modes: ['view'] },
  // A head of department's own stock, and sorting new goods into it.
  'my-department': { label: 'My Department', defaultLevel: 2, modes: ['view'] },
  // The owners' one screen: the day, the queue, and what is off.
  director: { label: "Director's Portal", defaultLevel: 3, modes: ['view'] },
  'business-lines': { label: 'Business Lines', defaultLevel: 3, modes: ['view'] },
  reports: { label: 'Reports', defaultLevel: 3, modes: ['view'] },
  financial: { label: 'Financial', defaultLevel: 3, modes: ['view'] },
  search: { label: 'Search', defaultLevel: 3, modes: ['view'] },
  debts: { label: 'Debts', defaultLevel: 2, modes: ['view', 'full'] },
  // Any member of staff may ask for stock; only an owner may approve it.
  'stock-requests': { label: 'Stock Requests', defaultLevel: 1, modes: ['view', 'full'] },
  // Instalments on a package: any attendant may take one, because the
  // person the customer hands the money to is whoever is on the counter.
  'package-plans': { label: 'Package Plans', defaultLevel: 1, modes: ['view', 'full'] },
  'credit-agreements': { label: 'Credit Agreements', defaultLevel: 2, modes: ['view', 'full'] },
}

export const MODE_LABELS = {
  view: 'View only',
  inventory: 'Inventory only',
  full: 'Full access',
}

/**
 * The one role table in the browser. Everything that needs a role level
 * imports it from here.
 *
 * There used to be four copies of this object, and adding a role meant
 * remembering all four. The copy in App.jsx was missed, so a Field Agent
 * scored level 0 there, failed the page's minimum, and was redirected to the
 * dashboard — which the field-agent guard bounced straight back, looping
 * thousands of times a second until the page froze white.
 */
export const ROLE_LEVELS = {
  'Field Agent': 1, Sales: 1, Engineer: 1,
  Manager: 2, 'Head of Department': 2,
  COO: 3, CEO: 3, 'Managing Director': 3,
  'Super Admin': 4,
}

/**
 * Who carries a field dispatch sheet — mirroring carriesFieldSheets on the
 * server. Being out on the road is a duty, not a rank: a head of department
 * can spend Tuesday selling panels in a village without a second account.
 */
export const carriesFieldSheets = (user) => user?.role === 'Field Agent' || user?.field_duty === true

/**
 * Who may take the money for goods sold on the field, mirroring
 * maySettleFieldSheet on the server.
 *
 * Whoever carried the sheet settles it themselves, wherever they are,
 * plus Manager and above for everyone's. This screen used to spell the
 * rule out as a list of three role names and the list drifted: the
 * server accepted a head of department's payment while the screen drew
 * them no button, so somebody holding the shop's goods in a village had
 * to carry the money back for a senior to enter on their behalf.
 *
 * backend/tests/fieldSettlement.test.js reads this very line and checks
 * it against the server's, so the two cannot part company again.
 */
export const maySettleFieldSheet = (user) => carriesFieldSheets(user)
  /**
   * The counter takes money for field goods too — a rep back from
   * Tarkwa hands the cash to whoever is on the till, which is a sales
   * attendant rather than a manager. Barred, the money sat unrecorded
   * until somebody senior was free.
   */
  || maySell(user?.role)
  || roleLevel(user?.role) >= 2

/**
 * Who may ring up a sale, mirroring SELLING_ROLES on the server.
 *
 * Selling is a job, not a rank, so it is not a level: a Manager outranks a
 * sales attendant and still has no business taking money. It lives here
 * with the other role rules rather than in the layout, so the till can ask
 * the question without importing a piece of the menu.
 */
export const SELLING_ROLES = ['Sales', 'CEO', 'COO', 'Super Admin']
export const maySell = (role) => SELLING_ROLES.includes(role)

export const roleLevel = (role) => ROLE_LEVELS[role] || 0

/**
 * Who may see how many of a thing the shop is holding, at the till.
 *
 * The shop's decision, and a narrow one: the CEO and nobody else. A
 * sales attendant does not need the figure to sell — the till already
 * refuses to add what is not there, and it refuses in the same way
 * whether the cashier can read the count or not. What the figure does
 * do, printed beside every line, is tell anyone who can see the screen
 * exactly what the shop is holding: staff, a customer leaning over the
 * counter, a photograph of the till taken over somebody's shoulder.
 *
 * Deliberately not a level. Level 2 and above would quietly include
 * every Manager and head of department, and level 3 the COO and the
 * Managing Director. The shop asked for one person.
 *
 * This hides a figure on a screen. It is not a security boundary: the
 * stock figures still reach the browser, because the till needs them to
 * know what it may sell. Anyone who can open the Products screen can
 * read them there, and anyone who can open the developer tools can read
 * them here. Keeping them off the counter screen is what was asked for
 * and what this does.
 */
export const seesStockCounts = (role) => role === 'CEO'

/**
 * The roles that run the business.
 *
 * One list, because half a dozen screens were each carrying their own
 * ['CEO', 'Super Admin'] — and a role added to the levels but not to those
 * lists can open a page and then find half of it missing.
 */
export const OWNER_ROLES = ['CEO', 'COO', 'Managing Director', 'Super Admin']

/**
 * Who may see the departments' targets — the browser's copy of
 * backend/config/targets.js, kept in step by a test that reads both.
 *
 * Three named roles, not a level: level 3 would quietly include the
 * COO, and the shop named the CEO, the Managing Director and the Super
 * Admin. A rule that reaches one person more than was asked for is the
 * kind nobody notices until the figures turn up somewhere they were not
 * meant to.
 */
export const TARGET_ROLES = ['CEO', 'Managing Director', 'Super Admin']
export const maySeeTargets = (role) => TARGET_ROLES.includes(role)

/**
 * Who may open the Targets screen at all.
 *
 * The three above see every department. A head of department sees the
 * ones they run — somebody told to reach GH₵70,000 who cannot see how
 * far along they are is being asked to aim in the dark. What they
 * cannot do is set the figure, which the server refuses and the screen
 * therefore does not offer.
 */
export const mayOpenTargets = (role) => maySeeTargets(role) || role === 'Head of Department'
export const isOwner = (role) => OWNER_ROLES.includes(role)

/**
 * Who may print the sales sheet — the browser's copy of
 * backend/config/salesSheet.js.
 *
 * Every sale over a chosen stretch of days, with customers, amounts,
 * discounts and the name of whoever rang each one up. A list rather
 * than a level, because level 3 would quietly take in the COO and the
 * Managing Director and the shop named neither.
 */
export const SALES_SHEET_ROLES = ['CEO', 'Super Admin']
export const maySeeSalesSheet = (role) => SALES_SHEET_ROLES.includes(role)

/**
 * Who may not sign in by scanning a card — the browser's copy of
 * backend/config/badges.js. A card can be photographed and copied, and these
 * accounts reach every screen in the shop.
 */
export const BADGE_BLOCKED_ROLES = ['CEO', 'COO', 'Managing Director', 'Super Admin']
export const badgeLoginAllowed = (role) => !BADGE_BLOCKED_ROLES.includes(role)

/** What a user can do on a page: 'full' by role, else the granted mode, else null. */
export function effectiveMode(user, page) {
  const def = GRANTABLE_PAGES[page]
  if (!def) return null
  if ((ROLE_LEVELS[user?.role] || 0) >= def.defaultLevel) return 'full'
  const mode = user?.page_access?.[page]
  return mode && def.modes.includes(mode) ? mode : null
}

export function canAccessPage(user, page) {
  return effectiveMode(user, page) !== null
}
