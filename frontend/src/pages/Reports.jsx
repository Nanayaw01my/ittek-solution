import React, { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts'
import { FiPrinter, FiFileText, FiTag, FiSunset, FiBookOpen, FiPackage } from 'react-icons/fi'
import {
  getDailySalesReport, getSalesByUserReport, getTopProductsReport,
  getProfitLossReport, getDebtorsReport, getStockValuationReport, exportReportPdf
} from '../api/reports'
import { formatCurrency, formatDate, getRoleLevel } from '../utils/helpers'
import useAuthStore from '../store/authStore'
import PageHeader from '../components/PageHeader'
import { getPriceList, getDayEndReport, getCatalogue, getSalesSheet, getProductsSold } from '../api/reports'
import { maySeeSalesSheet } from '../config/pageAccess'
import { openPdfInNewTab } from '../utils/openPdf'
import DateRangePicker from '../components/DateRangePicker'
import Table from '../components/Table'
import RefreshButton from '../components/RefreshButton'
import { format, startOfMonth } from 'date-fns'
import toast from 'react-hot-toast'

const TABS = ['Daily Sales', 'By User', 'Top Products', 'Profit & Loss', 'Debtors', 'Stock Valuation']

function ExportBtn({ type, params, label = 'Export PDF' }) {
  const [loading, setLoading] = useState(false)
  const handleExport = async () => {
    setLoading(true)
    try {
      // Opened rather than downloaded: these get looked at and printed, and a
      // file dropped in Downloads is a step further from the printer.
      await openPdfInNewTab(
        () => exportReportPdf(type, params),
        `${type}-report-${format(new Date(), 'yyyy-MM-dd')}.pdf`
      )
    } catch (err) {
      toast.error(err.message || 'Export failed')
    } finally {
      setLoading(false)
    }
  }
  return (
    <button
      onClick={handleExport}
      disabled={loading}
      className="flex items-center gap-2 px-3 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-sm font-semibold disabled:opacity-60"
    >
      <FiPrinter size={14} /> {loading ? 'Preparing…' : label}
    </button>
  )
}

function DailySalesTab({ startDate, endDate }) {
  const { data, isLoading } = useQuery({
    queryKey: ['daily-sales-report', startDate, endDate],
    queryFn: () => getDailySalesReport({ startDate, endDate }).then(r => r.data),
  })
  const rows = data?.daily || []
  const columns = [
    { header: 'Date', key: '_id', render: v => formatDate(v) },
    { header: 'Transactions', key: 'total_transactions' },
    { header: 'Cost of Goods', key: 'total_cost', render: v => formatCurrency(v || 0) },
    { header: 'Total Revenue', key: 'total_revenue', render: v => <span className="font-bold text-orange-600">{formatCurrency(v || 0)}</span> },
  ]
  const grandTotal = rows.reduce((s, r) => s + (r.total_revenue || 0), 0)
  const grandCount = rows.reduce((s, r) => s + (r.total_transactions || 0), 0)
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-bold text-gray-800">Daily Sales Report</h3>
        <ExportBtn type="daily-sales" params={{ startDate, endDate }} />
      </div>
      {rows.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={rows}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
              <XAxis dataKey="_id" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} tickFormatter={v => `₵${(v/1000).toFixed(0)}k`} />
              <Tooltip formatter={v => formatCurrency(v)} />
              <Bar dataKey="total_revenue" fill="#F97316" radius={[4, 4, 0, 0]} name="Sales" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      <Table columns={columns} data={rows} loading={isLoading} emptyMessage="No sales data" />
      {rows.length > 0 && (
        <div className="bg-orange-50 border border-orange-200 rounded-xl p-4 text-sm font-semibold text-orange-800">
          TOTAL: {formatCurrency(grandTotal)} | Transactions: {grandCount}
        </div>
      )}
    </div>
  )
}

function ByUserTab({ startDate, endDate }) {
  const { data, isLoading } = useQuery({
    queryKey: ['sales-by-user-report', startDate, endDate],
    queryFn: () => getSalesByUserReport({ startDate, endDate }).then(r => r.data),
  })
  const rows = Array.isArray(data) ? data : []
  const columns = [
    { header: 'User', key: 'username', render: (v, row) => (
      <div>
        <p className="font-semibold">{row.username || '—'}</p>
        <p className="text-xs text-gray-500 capitalize">{row.email || ''}</p>
      </div>
    )},
    { header: 'Transactions', key: 'transactions' },
    { header: 'Total Sales', key: 'total_revenue', render: v => <span className="font-bold text-orange-600">{formatCurrency(v || 0)}</span> },
  ]
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-bold text-gray-800">Sales by User</h3>
        <ExportBtn type="sales-by-user" params={{ startDate, endDate }} />
      </div>
      <Table columns={columns} data={rows} loading={isLoading} emptyMessage="No data" />
    </div>
  )
}

function TopProductsTab({ startDate, endDate }) {
  const { data, isLoading } = useQuery({
    queryKey: ['top-products-report', startDate, endDate],
    queryFn: () => getTopProductsReport({ startDate, endDate, limit: 20 }).then(r => r.data),
  })
  const products = Array.isArray(data) ? data : []
  const columns = [
    { header: '#', key: '_id', render: (_, __, i) => i + 1 },
    { header: 'Product', key: 'product_name' },
    { header: 'Units Sold', key: 'total_quantity', render: v => <span className="font-bold">{v}</span> },
    { header: 'Revenue', key: 'total_revenue', render: v => <span className="font-bold text-orange-600">{formatCurrency(v || 0)}</span> },
  ]
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-bold text-gray-800">Top Products</h3>
        <ExportBtn type="top-products" params={{ startDate, endDate }} />
      </div>
      {products.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={products.slice(0, 10)} layout="vertical">
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis type="number" tick={{ fontSize: 11 }} />
              <YAxis type="category" dataKey="product_name" tick={{ fontSize: 10 }} width={120} />
              <Tooltip formatter={v => v} />
              <Bar dataKey="total_quantity" fill="#F97316" radius={[0, 4, 4, 0]} name="Units Sold" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      <Table columns={columns} data={products} loading={isLoading} emptyMessage="No data" />
    </div>
  )
}

function ProfitLossTab({ startDate, endDate }) {
  const { data, isLoading } = useQuery({
    queryKey: ['profit-loss-report', startDate, endDate],
    queryFn: () => getProfitLossReport({ startDate, endDate }).then(r => r.data),
  })
  if (isLoading) return <div className="h-40 bg-gray-100 animate-pulse rounded-xl" />
  const pl = data || {}
  const items = [
    { label: 'Gross Revenue', value: pl.revenue, bold: false, positive: true },
    { label: 'Cost of Goods Sold (COGS)', value: pl.cogs, bold: false, positive: false },
    { label: 'Gross Profit', value: pl.gross_profit, bold: true, positive: (pl.gross_profit || 0) >= 0 },
    { label: '', value: null },
    { label: 'Total Expenses', value: pl.total_expenses, bold: false, positive: false },
    { label: '', value: null },
    { label: 'Net Profit', value: pl.net_profit, bold: true, positive: (pl.net_profit || 0) >= 0, highlight: true },
  ]
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-bold text-gray-800">Profit & Loss Statement</h3>
        <ExportBtn type="profit-loss" params={{ startDate, endDate }} />
      </div>
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        {items.map((item, i) => {
          if (!item.label) return <div key={i} className="h-px bg-gray-100" />
          return (
            <div key={i} className={`flex justify-between px-5 py-3 text-sm
              ${item.highlight ? 'bg-orange-50 border-t border-orange-200' : i % 2 === 0 ? 'bg-white' : 'bg-gray-50/50'}
              ${item.sub ? 'text-gray-500' : ''}`}>
              <span className={`${item.bold ? 'font-black text-gray-900' : 'text-gray-700'} ${item.sub ? 'pl-4' : ''}`}>
                {item.label}
              </span>
              {item.value !== null && item.value !== undefined && (
                <span className={`font-semibold ${item.bold ? 'font-black text-base' : ''} ${item.positive ? 'text-green-700' : 'text-red-600'}`}>
                  {item.positive ? '' : item.value > 0 ? '(' : ''}{formatCurrency(Math.abs(item.value || 0))}{!item.positive && item.value > 0 ? ')' : ''}
                </span>
              )}
            </div>
          )
        })}
      </div>
      <div className="grid grid-cols-2 gap-3 text-sm">
        <div className="bg-gray-50 rounded-xl p-3 border">
          <p className="text-gray-500">Transactions</p>
          <p className="text-xl font-black text-gray-800">{pl.transactions || 0}</p>
        </div>
        <div className="bg-gray-50 rounded-xl p-3 border">
          <p className="text-gray-500">Net Margin</p>
          <p className={`text-xl font-black ${(pl.net_margin || 0) >= 0 ? 'text-green-700' : 'text-red-600'}`}>{pl.net_margin || 0}%</p>
        </div>
      </div>
    </div>
  )
}

function DebtorsTab() {
  const { data, isLoading } = useQuery({
    queryKey: ['debtors-report'],
    queryFn: () => getDebtorsReport().then(r => r.data),
  })
  const debtors = data?.debts || []
  const columns = [
    { header: 'Customer', key: 'customer_name', render: (v, row) => (
      <div>
        <p className="font-semibold">{v || '—'}</p>
        <p className="text-xs text-gray-500">{row.customer_phone}</p>
      </div>
    )},
    { header: 'Total Owed', key: 'amount_owed', render: v => <span className="font-bold text-red-600">{formatCurrency(v || 0)}</span> },
    { header: 'Paid', key: 'amount_paid', render: v => formatCurrency(v || 0) },
    { header: 'Remaining', key: '_id', render: (_, row) => <span className="font-bold text-orange-600">{formatCurrency(Math.max(0, (row.amount_owed || 0) - (row.amount_paid || 0)))}</span> },
    { header: 'Due Date', key: 'due_date', render: v => formatDate(v) },
  ]
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-bold text-gray-800">Debtors Report</h3>
        <ExportBtn type="debtors" params={{}} />
      </div>
      {data?.total_outstanding !== undefined && (
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-red-50 rounded-xl p-4 border border-red-200">
            <p className="text-sm text-red-700">Total Outstanding</p>
            <p className="text-2xl font-black text-red-600">{formatCurrency(data.total_outstanding || 0)}</p>
          </div>
          <div className="bg-orange-50 rounded-xl p-4 border border-orange-200">
            <p className="text-sm text-orange-700">Active Debtors</p>
            <p className="text-2xl font-black text-orange-600">{debtors.length}</p>
          </div>
        </div>
      )}
      <Table columns={columns} data={debtors} loading={isLoading} emptyMessage="No active debts" />
    </div>
  )
}

function StockValuationTab() {
  const { data, isLoading } = useQuery({
    queryKey: ['stock-valuation-report'],
    queryFn: () => getStockValuationReport().then(r => r.data),
  })
  const items = data?.items || []
  const columns = [
    { header: 'Product', key: 'name' },
    { header: 'Category', key: 'category', render: v => v || '—' },
    { header: 'Qty', key: 'quantity' },
    { header: 'Cost Price', key: 'cost_price', render: v => formatCurrency(v || 0) },
    { header: 'Selling Price', key: 'selling_price', render: v => formatCurrency(v || 0) },
    { header: 'Cost Value', key: 'cost_value', render: v => formatCurrency(v || 0) },
    { header: 'Selling Value', key: 'selling_value', render: v => formatCurrency(v || 0) },
  ]
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-bold text-gray-800">Stock Valuation</h3>
        <div className="flex gap-2">
          <ExportBtn type="stock-valuation" params={{}} />
          {/* The sheet that goes round the shop with a pen. */}
          <ExportBtn type="stock-count" params={{}} label="Count Sheet" />
        </div>
      </div>
      {data?.total_cost_value !== undefined && (
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-blue-50 rounded-xl p-4 border border-blue-200">
            <p className="text-sm text-blue-700">Total Cost Value</p>
            <p className="text-xl font-black text-blue-600">{formatCurrency(data.total_cost_value || 0)}</p>
          </div>
          <div className="bg-green-50 rounded-xl p-4 border border-green-200">
            <p className="text-sm text-green-700">Total Selling Value</p>
            <p className="text-xl font-black text-green-600">{formatCurrency(data.total_selling_value || 0)}</p>
          </div>
        </div>
      )}
      <Table columns={columns} data={items} loading={isLoading} emptyMessage="No products" />
    </div>
  )
}

export default function Reports() {
  const [activeTab, setActiveTab] = useState(0)
  const [startDate, setStartDate] = useState(format(startOfMonth(new Date()), 'yyyy-MM-dd'))
  const [endDate, setEndDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [priceListLoading, setPriceListLoading] = useState(false)
  const [catalogueLoading, setCatalogueLoading] = useState(false)

  // The closing sheet. Its own date, defaulting to today, because it is run
  // at the end of a day rather than over the range the tabs are showing.
  const { user } = useAuthStore()
  const isOwner = getRoleLevel(user?.role) >= 3
  const [dayEndDate, setDayEndDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [dayEndLoading, setDayEndLoading] = useState(false)

  /**
   * The sales sheet: every sale between two chosen dates.
   *
   * Its own pair of dates rather than the tabs' range above. The tabs
   * analyse a period and get moved about while somebody is looking;
   * this one is printed, signed and filed, and the dates on it should
   * be the ones the person deliberately picked for it.
   */
  const maySheet = maySeeSalesSheet(user?.role)
  const [sheetFrom, setSheetFrom] = useState(format(startOfMonth(new Date()), 'yyyy-MM-dd'))
  const [sheetTo, setSheetTo] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [sheetLoading, setSheetLoading] = useState(false)

  /**
   * The same two dates for both sheets. They answer two halves of one
   * question — what went through the till, and what left the shelves —
   * and picking the dates twice to compare them would be a nuisance.
   */
  const [productsLoading, setProductsLoading] = useState(false)

  const printRange = async (fetcher, name, setBusy) => {
    if (sheetFrom > sheetTo) {
      toast.error('The first date is after the last one.')
      return
    }
    setBusy(true)
    try {
      await openPdfInNewTab(
        () => fetcher({ startDate: sheetFrom, endDate: sheetTo }),
        `${name}-${sheetFrom}_${sheetTo}.pdf`
      )
    } catch (err) {
      toast.error(err.message || 'Could not build the sheet.')
    } finally {
      setBusy(false)
    }
  }

  const handleSalesSheet = async () => {
    if (sheetFrom > sheetTo) {
      toast.error('The first date is after the last one.')
      return
    }
    setSheetLoading(true)
    try {
      await openPdfInNewTab(
        () => getSalesSheet({ startDate: sheetFrom, endDate: sheetTo }),
        `sales-sheet-${sheetFrom}_${sheetTo}.pdf`
      )
    } catch (err) {
      toast.error(err.message || 'Could not build the sheet.')
    } finally {
      setSheetLoading(false)
    }
  }

  const handleDayEnd = async () => {
    setDayEndLoading(true)
    try {
      await openPdfInNewTab(() => getDayEndReport(dayEndDate), `day-end-${dayEndDate}.pdf`)
    } catch (err) {
      toast.error(err.message || 'Could not generate the report.')
    } finally {
      setDayEndLoading(false)
    }
  }

  /**
   * Open the price list in a new tab for printing or saving.
   * openPdfInNewTab must be called synchronously here — it opens the tab
   * before awaiting, or the popup blocker kills it.
   */
  const handlePriceList = async () => {
    setPriceListLoading(true)
    try {
      await openPdfInNewTab(() => getPriceList(), 'price-list.pdf')
    } catch (err) {
      toast.error(err.message)
    } finally {
      setPriceListLoading(false)
    }
  }

  /**
   * The catalogue: the same prices as the list above, with the
   * photographs. For sending to a customer rather than pinning up.
   */
  const handleCatalogue = async () => {
    setCatalogueLoading(true)
    try {
      await openPdfInNewTab(() => getCatalogue(), 'catalogue.pdf')
    } catch (err) {
      toast.error(err.message)
    } finally {
      setCatalogueLoading(false)
    }
  }

  const tabComponents = [
    <DailySalesTab key="daily" startDate={startDate} endDate={endDate} />,
    <ByUserTab key="user" startDate={startDate} endDate={endDate} />,
    <TopProductsTab key="products" startDate={startDate} endDate={endDate} />,
    <ProfitLossTab key="pl" startDate={startDate} endDate={endDate} />,
    <DebtorsTab key="debtors" />,
    <StockValuationTab key="stock" />,
  ]

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto">
      <PageHeader
        title="Reports"
        subtitle="Business performance analysis"
        action={
          <div className="flex gap-2">
          <RefreshButton keys={['daily-sales-report', 'sales-by-user-report', 'top-products-report', 'profit-loss-report']} />
          <button
            onClick={handleCatalogue}
            disabled={catalogueLoading}
            title="Photos and prices, grouped by department — to send to a customer"
            className="flex items-center gap-1.5 px-4 py-2 border border-gray-200 hover:bg-gray-50 disabled:opacity-60 text-gray-700 rounded-xl font-bold text-sm transition-colors"
          >
            <FiBookOpen size={15} /> {catalogueLoading ? 'Building…' : 'Catalogue'}
          </button>
          <button
            onClick={handlePriceList}
            disabled={priceListLoading}
            title="Products and selling prices only — no cost or profit"
            className="flex items-center gap-1.5 px-4 py-2 bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white rounded-xl font-bold text-sm transition-colors"
          >
            <FiTag size={15} /> {priceListLoading ? 'Preparing…' : 'Print Price List'}
          </button>
          </div>
        }
      />

      {/* Closing up: one day, every sale and refund, named against whoever
          handled it. Set apart from the tabs because it is a different job —
          the tabs analyse a range, this one closes a day. */}
      {isOwner && (
        <div className="bg-white rounded-xl border border-orange-200 p-4 mb-5">
          <div className="flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
            <div className="flex items-start gap-3">
              <FiSunset className="text-orange-500 flex-shrink-0 mt-0.5" size={18} />
              <div>
                <h3 className="font-bold text-gray-800 text-sm">End of Day Report</h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Every sale and refund for one day on A4, grouped under the user who
                  handled it, with the day's totals and signature lines.
                </p>
              </div>
            </div>
            <div className="flex gap-2 flex-shrink-0">
              <input
                type="date"
                value={dayEndDate}
                onChange={e => setDayEndDate(e.target.value)}
                max={format(new Date(), 'yyyy-MM-dd')}
                className="px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
              <button
                onClick={handleDayEnd}
                disabled={dayEndLoading}
                className="flex items-center gap-1.5 px-4 py-2 bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white rounded-xl font-bold text-sm transition-colors"
              >
                <FiPrinter size={15} /> {dayEndLoading ? 'Preparing…' : 'Print'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Every sale over a stretch of days: the document checked against
          the bank, handed to an accountant, or read line by line when a
          figure looks wrong. The CEO and the Super Admin only. */}
      {maySheet && (
        <div className="bg-white rounded-xl border border-orange-200 p-4 mb-5">
          <div className="flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
            <div className="flex items-start gap-3">
              <FiFileText className="text-orange-500 flex-shrink-0 mt-0.5" size={18} />
              <div>
                <h3 className="font-bold text-gray-800 text-sm">Sheets for a date range</h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  <b>Products sold</b> — the goods themselves, grouped by side of
                  the business, with returns taken off.
                  <br />
                  <b>Sales</b> — one row per sale, day by day, with who sold it
                  and how it was paid.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 flex-shrink-0 items-center">
              <input
                type="date" value={sheetFrom} aria-label="Sales sheet from"
                onChange={(e) => setSheetFrom(e.target.value)}
                max={format(new Date(), 'yyyy-MM-dd')}
                className="px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
              <span className="text-xs font-bold text-gray-400">to</span>
              <input
                type="date" value={sheetTo} aria-label="Sales sheet to"
                onChange={(e) => setSheetTo(e.target.value)}
                max={format(new Date(), 'yyyy-MM-dd')}
                className="px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
              <button
                onClick={() => printRange(getProductsSold, 'products-sold', setProductsLoading)}
                disabled={productsLoading}
                title="What was sold, by product"
                className="flex items-center gap-1.5 px-4 py-2 bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white rounded-xl font-bold text-sm transition-colors"
              >
                <FiPackage size={15} /> {productsLoading ? 'Preparing…' : 'Products sold'}
              </button>
              <button
                onClick={handleSalesSheet}
                disabled={sheetLoading}
                title="Every sale, one row each"
                className="flex items-center gap-1.5 px-4 py-2 border border-gray-200 hover:bg-gray-50 disabled:opacity-60 text-gray-700 rounded-xl font-bold text-sm transition-colors"
              >
                <FiPrinter size={15} /> {sheetLoading ? 'Preparing…' : 'Sales'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Two lists off the catalogue rather than the sales figures, so they
          sit here rather than under a date range. Neither carries a cost
          price: one is handed to customers, the other read at a supplier's
          counter. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-5">
        <div className="bg-white rounded-xl border border-gray-200 p-4 flex items-start justify-between gap-3">
          <div>
            <h3 className="font-bold text-gray-800 text-sm">Price &amp; Stock List</h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Every product, what is in stock and what it sells for.
            </p>
          </div>
          <ExportBtn type="price-list" params={{}} label="Print" />
        </div>

        <div className="bg-white rounded-xl border border-gray-200 p-4 flex items-start justify-between gap-3">
          <div>
            <h3 className="font-bold text-gray-800 text-sm">Low Stock</h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Only what is at or below its re-order level, and how short it is.
            </p>
          </div>
          <ExportBtn type="low-stock" params={{}} label="Print" />
        </div>
      </div>

      {/* Date picker + tabs */}
      <div className="bg-white rounded-xl border border-gray-200 p-4 mb-5">
        <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between mb-4">
          <DateRangePicker startDate={startDate} endDate={endDate} onStartChange={setStartDate} onEndChange={setEndDate} />
        </div>
        <div className="flex flex-wrap gap-1">
          {TABS.map((tab, i) => (
            <button
              key={tab}
              onClick={() => setActiveTab(i)}
              className={`px-3 py-2 rounded-lg text-sm font-semibold transition-colors
                ${activeTab === i ? 'bg-orange-500 text-white' : 'text-gray-600 hover:bg-orange-50'}`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 p-5">
        {tabComponents[activeTab]}
      </div>
    </div>
  )
}
