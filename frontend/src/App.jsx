import React from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import useAuthStore from './store/authStore'
import useDocumentTitle from './hooks/useDocumentTitle'
import { canAccessPage, ROLE_LEVELS } from './config/pageAccess'
import Layout, { FIELD_AGENT_PAGES, FIELD_AGENT_HOME, pagesFor, pageAllowed, homeFor } from './components/Layout'
import LoadingSpinner from './components/LoadingSpinner'

// Pages
import Login from './pages/Login'
import Welcome from './pages/Welcome'
import Signage from './pages/Signage'
import Meetings from './pages/Meetings'
import Targets from './pages/Targets'
import MeetingRoom from './pages/MeetingRoom'
import Showcase from './pages/Showcase'
import Dashboard from './pages/Dashboard'
import POS from './pages/POS'
import Products from './pages/Products'
import Categories from './pages/Categories'
import Suppliers from './pages/Suppliers'
import Expenses from './pages/Expenses'
import Debts from './pages/Debts'
import Workers from './pages/Workers'
import Purchases from './pages/Purchases'
import StockRequests from './pages/StockRequests'
import CreditAgreements from './pages/CreditAgreements'
import Financial from './pages/Financial'
import Reports from './pages/Reports'
import Users from './pages/Users'
import AuditLogs from './pages/AuditLogs'
import Backup from './pages/Backup'
import StaffSales from './pages/StaffSales'
import BusinessLines from './pages/BusinessLines'
import Settings from './pages/Settings'
import Notifications from './pages/Notifications'
import Search from './pages/Search'
import Refunds from './pages/Refunds'
import SalesHistory from './pages/SalesHistory'
import PublicReceipt from './pages/PublicReceipt'
import Layaways from './pages/Layaways'
import PackagePlans from './pages/PackagePlans'
import DirectorPortal from './pages/DirectorPortal'
import MyDepartment from './pages/MyDepartment'
import MyWeek from './pages/MyWeek'
import FieldDispatch from './pages/FieldDispatch'
import PhoneSales from './pages/PhoneSales'
import ServiceCharges from './pages/ServiceCharges'
import DamagedGoods from './pages/DamagedGoods'
import CashUp from './pages/CashUp'
import CustomerProfile from './pages/CustomerProfile'
import Warranties from './pages/Warranties'
import Quotations from './pages/Quotations'
import Reorder from './pages/Reorder'
import ReceiptApprovals from './pages/ReceiptApprovals'
import Reminders from './pages/Reminders'
import ContactBook from './pages/ContactBook'
import Installations from './pages/Installations'
import SystemHealth from './pages/SystemHealth'
import Payables from './pages/Payables'
import MarginWatch from './pages/MarginWatch'
import MyDsrs from './pages/MyDsrs'
import FraudAlerts from './pages/FraudAlerts'
import DeleteRecords from './pages/DeleteRecords'
import ReceiptForms from './pages/ReceiptForms'
import PackagesReceipt from './pages/PackagesReceipt'


/**
 * `page` names a grantable screen (see config/pageAccess). When given, a user
 * the CEO granted that page reaches the route even if their role level is
 * below minLevel. The server checks again on every request.
 */
function ProtectedRoute({ children, minLevel = 1, allowedRoles = null, page = null, path = null }) {
  const { user, token } = useAuthStore()
  const location = useLocation()
  const isAuthenticated = !!token && !!user

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />
  }

  /**
   * Roles whose screens are a list, not a level.
   *
   * Typing a route into the address bar lands them back on their own home
   * rather than on the dashboard, which they are not allowed to see
   * either. One table, shared with the menu — this was three near-identical
   * blocks, and a fourth role would have been a fourth.
   */
  const confinedTo = pagesFor(user)
  if (confinedTo && !pageAllowed(user, path || location.pathname)) {
    return <Navigate to={homeFor(user)} replace />
  }

  const userLevel = ROLE_LEVELS[user?.role] || 0

  // Turned away? Go to THIS user's own home, not a hardcoded /dashboard.
  // Sending someone to a page they are also barred from is what turns one
  // wrong permission into an endless redirect loop and a frozen white screen.
  const home = homeFor(user)
  // Barred from their own home page? Say so on screen. Rendering nothing would
  // be a white page, which is the same failure this guard exists to prevent —
  // it just looks like the app is broken rather than like a permission.
  const turnAway = location.pathname === home
    ? <NoAccess role={user?.role} />
    : <Navigate to={home} replace />

  if (allowedRoles && !allowedRoles.includes(user?.role)) {
    return turnAway
  }

  /**
   * A confined role's list has already decided, so a level must not
   * overrule it: Cash Up is level two and a sales attendant is level one,
   * and the shop put Cash Up on their list deliberately — they are the
   * ones counting the till at the end of the day.
   */
  if (!confinedTo && minLevel && userLevel < minLevel && !(page && canAccessPage(user, page))) {
    return turnAway
  }

  return children
}

/** Shown instead of a blank screen when someone has nowhere they may go. */
function NoAccess({ role }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 p-6">
      <div className="max-w-sm text-center">
        <h1 className="text-lg font-black text-gray-900">No screens are open to you</h1>
        <p className="mt-2 text-sm text-gray-600">
          Your account is set to <span className="font-bold">{role || 'an unknown role'}</span>,
          which has no pages enabled. Ask the CEO to check your role.
        </p>
        <a href="/login" className="inline-block mt-4 px-4 py-2 text-sm font-bold text-white bg-orange-600 rounded-xl">
          Back to sign in
        </a>
      </div>
    </div>
  )
}

function RootRedirect() {
  const { user, token } = useAuthStore()
  const isAuthenticated = !!token && !!user
  if (!isAuthenticated) return <Navigate to="/login" replace />
  return <Navigate to={homeFor(user)} replace />
}

export default function App() {
  // Window/tab title follows the current screen
  useDocumentTitle()

  return (
    <Routes>
      {/* Public */}
      <Route path="/login" element={<Login />} />
      {/* Public receipt — the link sent to a customer over WhatsApp. No login. */}
      <Route path="/r/:token" element={<PublicReceipt />} />

      {/*
        The price board for the shop wall.

        Outside Layout, like Welcome, because it is a whole screen with
        no sidebar and no header — a customer must not be one stray tap
        from the till. Still behind the guard: what it shows is public
        by nature, but the whole catalogue with stock levels should not
        be enumerable by anyone who finds the URL.
      */}
      <Route
        path="/signage"
        element={<ProtectedRoute path="/signage"><Signage /></ProtectedRoute>}
      />

      {/*
        Inside a meeting.

        Outside Layout, like the price board, because a call is a whole
        screen: the controls have to be reachable with a thumb and the
        sidebar would push the Leave button off a phone. The guard still
        applies, and the server checks the invitation again before it
        hands out the room.
      */}
      <Route
        path="/meetings/:id/room"
        element={<ProtectedRoute path="/meetings"><MeetingRoom /></ProtectedRoute>}
      />

      {/* Root redirect */}
      <Route path="/" element={<RootRedirect />} />

      {/* The greeting after signing in. Outside Layout because it is a full
          screen with no sidebar, but still behind the guard — it shows the
          person's own name and photo. */}
      <Route
        path="/welcome"
        element={<ProtectedRoute path="/welcome"><Welcome /></ProtectedRoute>}
      />

      {/* Protected routes inside Layout */}
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="expenses" element={<Expenses />} />
        <Route path="notifications" element={<Notifications />} />
        {/* Everyone may walk into a meeting they were invited to; only an
            owner may call one, which the server refuses rather than the door. */}
        <Route path="meetings" element={<Meetings />} />
        {/* The CEO, the MD and the Super Admin. The server checks the
            role again and names who may look. */}
        <Route path="targets" element={<ProtectedRoute minLevel={3}><Targets /></ProtectedRoute>} />
        {/* A head of department's own sellers. Theirs alone — the CEO
            takes staff on through Users. */}
        <Route path="my-dsrs" element={
          <ProtectedRoute allowedRoles={['Head of Department']}><MyDsrs /></ProtectedRoute>} />
        {/* Open to anyone who may reach it: a Manager checking a price or
            a stock level has every reason to be here. Finishing a sale is
            the part that is restricted, and the restriction lives in the
            screen and on the server rather than on the door. */}
        <Route path="pos" element={<ProtectedRoute minLevel={1}><POS /></ProtectedRoute>} />
        <Route path="refunds" element={<ProtectedRoute minLevel={1}><Refunds /></ProtectedRoute>} />
        {/* Field dispatch is open to every signed-in user. */}
        <Route path="field-dispatch" element={<ProtectedRoute minLevel={1}><FieldDispatch /></ProtectedRoute>} />
        {/* Standalone: its own records, wired into nothing else.
            Anyone may take an application; only an owner reads it back. */}
        <Route path="phone-sales" element={<ProtectedRoute minLevel={1}><PhoneSales /></ProtectedRoute>} />
        <Route path="service-charges" element={<ProtectedRoute minLevel={1}><ServiceCharges /></ProtectedRoute>} />
        {/* What the shop shows of its own work on the board in the window.
            A Manager's: choosing the shop's face is not a counter task. */}
        <Route path="showcase" element={<ProtectedRoute minLevel={2}><Showcase /></ProtectedRoute>} />
        {/* Whoever finds the broken thing writes it down; it comes off stock. */}
        <Route path="damaged-goods" element={<ProtectedRoute minLevel={1}><DamagedGoods /></ProtectedRoute>} />
        {/* Somebody other than whoever took the money counts it. */}
        <Route path="cash-up" element={<ProtectedRoute minLevel={2}><CashUp /></ProtectedRoute>} />
        {/* One person's money, gathered from the six places it lives. */}
        <Route path="customers" element={<ProtectedRoute minLevel={2}><CustomerProfile /></ProtectedRoute>} />
        {/* Counter work: the customer is standing there with the unit. */}
        <Route path="warranties" element={<ProtectedRoute minLevel={1}><Warranties /></ProtectedRoute>} />
        {/* Quoting is selling; ordering shows cost prices, so it is not. */}
        <Route path="quotations" element={<ProtectedRoute minLevel={1}><Quotations /></ProtectedRoute>} />
        <Route path="reorder" element={<ProtectedRoute minLevel={2}><Reorder /></ProtectedRoute>} />
        {/* The requester sees their own; the CEO sees everybody's. */}
        <Route path="receipt-approvals" element={<ProtectedRoute minLevel={2}><ReceiptApprovals /></ProtectedRoute>} />
        {/* Chasing what is owed shows what everybody owes — manager and above. */}
        <Route path="reminders" element={<ProtectedRoute minLevel={2}><Reminders /></ProtectedRoute>} />
        {/* The book the reminders draw on, and the only place to add to it. */}
        <Route path="contacts" element={<ProtectedRoute minLevel={2}><ContactBook /></ProtectedRoute>} />
        {/* A fitter needs their own jobs, so this is open to everybody signed
            in — the server shows them only what they are on. */}
        <Route path="installations" element={<ProtectedRoute minLevel={1}><Installations /></ProtectedRoute>} />
        {/* Backups, keys and credits — the owners'. */}
        <Route path="system-health" element={<ProtectedRoute minLevel={3}><SystemHealth /></ProtectedRoute>} />
        <Route path="payables" element={<ProtectedRoute minLevel={3}><Payables /></ProtectedRoute>} />
        <Route path="margins" element={<ProtectedRoute minLevel={3} page="reports"><MarginWatch /></ProtectedRoute>} />
        {/* Not a document: printing one records money. */}
        <Route path="packages-receipt" element={<ProtectedRoute minLevel={2}><PackagesReceipt /></ProtectedRoute>} />
        <Route path="search" element={<ProtectedRoute minLevel={3} page="search"><Search /></ProtectedRoute>} />

        {/* CEO+ */}
        <Route path="debts" element={<ProtectedRoute minLevel={2} page="debts"><Debts /></ProtectedRoute>} />
        <Route path="stock-requests" element={<ProtectedRoute minLevel={1} page="stock-requests"><StockRequests /></ProtectedRoute>} />
        <Route path="credit-agreements" element={<ProtectedRoute minLevel={2} page="credit-agreements"><CreditAgreements /></ProtectedRoute>} />
        <Route path="layaways" element={<ProtectedRoute minLevel={2}><Layaways /></ProtectedRoute>} />
        {/* Any member of staff can take an instalment over the counter. */}
        <Route path="package-plans" element={<ProtectedRoute minLevel={1} page="package-plans"><PackagePlans /></ProtectedRoute>} />
        <Route path="director" element={<ProtectedRoute minLevel={3} page="director"><DirectorPortal /></ProtectedRoute>} />
        <Route path="my-department" element={<ProtectedRoute minLevel={2} page="my-department"><MyDepartment /></ProtectedRoute>} />
        <Route path="my-week" element={<ProtectedRoute minLevel={1}><MyWeek /></ProtectedRoute>} />
        {/* Staff conduct alerts — owners only; they name individual staff */}
        <Route path="fraud-alerts" element={<ProtectedRoute minLevel={3}><FraudAlerts /></ProtectedRoute>} />

        {/* CEO+ */}
        <Route
          path="products"
          element={
            <ProtectedRoute minLevel={3} page="products">
              <Products />
            </ProtectedRoute>
          }
        />
        <Route
          path="categories"
          element={
            <ProtectedRoute minLevel={3} page="categories">
              <Categories />
            </ProtectedRoute>
          }
        />
        <Route
          path="suppliers"
          element={
            <ProtectedRoute minLevel={3} page="suppliers">
              <Suppliers />
            </ProtectedRoute>
          }
        />
        {/* Receiving a delivery is the manager's job, not only the CEO's. */}
        <Route
          path="purchases"
          element={
            <ProtectedRoute minLevel={2} page="purchases">
              <Purchases />
            </ProtectedRoute>
          }
        />
        <Route
          path="workers"
          element={
            <ProtectedRoute minLevel={3} page="workers">
              <Workers />
            </ProtectedRoute>
          }
        />
        <Route
          path="financial"
          element={
            <ProtectedRoute minLevel={3} page="financial">
              <Financial />
            </ProtectedRoute>
          }
        />
        <Route
          path="reports"
          element={
            <ProtectedRoute minLevel={3} page="reports">
              <Reports />
            </ProtectedRoute>
          }
        />
        <Route
          path="users"
          element={
            <ProtectedRoute minLevel={3}>
              <Users />
            </ProtectedRoute>
          }
        />
        <Route
          path="sales-history"
          element={
            <ProtectedRoute minLevel={3} page="sales-history">
              <SalesHistory />
            </ProtectedRoute>
          }
        />
        <Route
          path="audit-logs"
          element={
            <ProtectedRoute minLevel={3}>
              <AuditLogs />
            </ProtectedRoute>
          }
        />
        <Route
          path="backup"
          element={
            <ProtectedRoute minLevel={3}>
              <Backup />
            </ProtectedRoute>
          }
        />
        {/* Who sold what, to whom, at what discount. Owners only. */}
        <Route
          path="staff-sales"
          element={
            <ProtectedRoute minLevel={3}>
              <StaffSales />
            </ProtectedRoute>
          }
        />
        {/* Which side of the business the day's money came from. */}
        <Route
          path="business-lines"
          element={
            <ProtectedRoute minLevel={3}>
              <BusinessLines />
            </ProtectedRoute>
          }
        />
        <Route path="documents" element={<ProtectedRoute minLevel={2}><ReceiptForms /></ProtectedRoute>} />
        {/* The page was called Receipt Forms before it grew past receipts.
            Anyone with the old address bookmarked still lands in the right place. */}
        <Route path="receipt-forms" element={<Navigate to="/documents" replace />} />
        <Route
          path="delete-records"
          element={
            <ProtectedRoute minLevel={3}>
              <DeleteRecords />
            </ProtectedRoute>
          }
        />
        <Route
          path="settings"
          element={
            <ProtectedRoute minLevel={3}>
              <Settings />
            </ProtectedRoute>
          }
        />
      </Route>

      {/* Catch all */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
