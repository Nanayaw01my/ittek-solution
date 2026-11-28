import React, { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer, Legend, ReferenceLine,
} from 'recharts'
import {
  FiShoppingCart, FiDollarSign, FiTrendingUp, FiPieChart,
  FiCreditCard, FiAlertTriangle, FiRotateCcw, FiPackage,
  FiArrowUp, FiArrowDown, FiCheckCircle, FiEye, FiActivity, FiEdit2, FiSmartphone,
} from 'react-icons/fi'
import BudgetSheet from './BudgetSheet'
import { formatCurrency } from '../utils/helpers'

/**
 * One page an owner can decide from.
 *
 * The old Financial screen reported six numbers and left the thinking to
 * whoever was reading it at eight in the evening. This one does the
 * thinking first: every line of goods carries a signal, a status and the
 * thing to do about it, and the figures above are there to say whether
 * the month as a whole is going the right way.
 *
 * Laid out to be read top to bottom in one pass — headline, then what
 * needs attention, then the shape of it in charts, then the detail.
 */

/**
 * Plain numbers for the table.
 *
 * "GH₵" repeated down four columns of nine rows is thirty-six copies of
 * a fact the column heading already states, and it was what pushed
 * Priority off the right-hand edge. The headings carry the currency.
 */
const num = (n) => Number(n || 0).toLocaleString('en-GH', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
})

/** Short cedis for axes and tight cells: GH₵ 12.4k rather than the lot. */
const short = (n) => {
  const v = Number(n) || 0
  const sign = v < 0 ? '-' : ''
  const a = Math.abs(v)
  if (a >= 1_000_000) return `${sign}₵${(a / 1_000_000).toFixed(1)}m`
  if (a >= 1_000) return `${sign}₵${(a / 1_000).toFixed(0)}k`
  return `${sign}₵${a.toFixed(0)}`
}

/**
 * The eight tiles across the top.
 *
 * Deliberately not configurable. These are the eight questions the
 * owners actually ask, and a tile the shop can turn off is a tile
 * somebody turns off and then stops noticing.
 */
function Tile({ icon: Icon, tint, label, value, sub, delta, deltaGood }) {
  const up = delta !== null && delta !== undefined && delta >= 0
  // Which direction counts as good is not always "up" — refunds rising
  // is not a success, and the arrow has to agree with the colour.
  const good = delta === null || delta === undefined
    ? null
    : (deltaGood === 'down' ? !up : up)

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-3.5 flex items-center gap-3">
      <div className={`w-11 h-11 rounded-full grid place-items-center shrink-0 ${tint}`}>
        <Icon size={19} className="text-white" />
      </div>
      <div className="min-w-0">
        <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wide truncate">{label}</p>
        <p className="text-[19px] font-black text-gray-900 leading-tight truncate">{value}</p>
        {delta !== null && delta !== undefined ? (
          <p className={`text-[11px] font-bold flex items-center gap-1 ${
            good ? 'text-green-600' : 'text-red-600'}`}>
            {up ? <FiArrowUp size={11} /> : <FiArrowDown size={11} />}
            {Math.abs(delta)}% vs the period before
          </p>
        ) : (
          <p className="text-[11px] font-semibold text-gray-400 truncate">{sub}</p>
        )}
      </div>
    </div>
  )
}

/** The colours a status is allowed to be, and what each one means. */
const STATUS = {
  'High Risk': { chip: 'bg-red-100 text-red-700', row: 'bg-red-50/40', icon: FiAlertTriangle, ink: 'text-red-600' },
  Watch: { chip: 'bg-amber-100 text-amber-800', row: 'bg-amber-50/40', icon: FiEye, ink: 'text-amber-600' },
  Steady: { chip: 'bg-blue-100 text-blue-700', row: '', icon: FiActivity, ink: 'text-blue-600' },
  Strong: { chip: 'bg-green-100 text-green-700', row: '', icon: FiCheckCircle, ink: 'text-green-600' },
}
const PRIORITY = { High: 'text-red-600', Medium: 'text-orange-600', Low: 'text-green-600' }

function DecisionTable({ rows }) {
  if (!rows.length) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 p-10 text-center">
        <FiPieChart className="mx-auto text-gray-300 mb-2" size={30} />
        <p className="font-bold text-gray-500">Nothing sold in this period.</p>
      </div>
    )
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-gray-900 text-white text-left">
              {['Line of goods', 'Revenue GH₵', 'Cost GH₵', 'Profit GH₵', 'Margin', 'Signal', 'Status', 'What to do', 'Priority']
                .map((h, i) => (
                  <th key={h} className={`px-2.5 py-2.5 text-[11px] font-black uppercase tracking-wide whitespace-nowrap ${
                    i > 0 && i < 5 ? 'text-right' : ''}`}>
                    {h}
                  </th>
                ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const s = STATUS[r.status] || STATUS.Steady
              const Icon = s.icon
              return (
                <tr key={r.category} className={`border-b border-gray-100 last:border-0 ${s.row}`}>
                  <td className="px-2.5 py-2.5 font-bold text-gray-900 whitespace-nowrap">{r.category}</td>
                  <td className="px-2.5 py-2.5 text-right tabular-nums text-gray-700 whitespace-nowrap">
                    {num(r.revenue)}
                  </td>
                  <td className="px-2.5 py-2.5 text-right tabular-nums text-gray-700 whitespace-nowrap">
                    {num(r.cost)}
                  </td>
                  <td className={`px-2.5 py-2.5 text-right tabular-nums font-bold whitespace-nowrap ${
                    r.profit < 0 ? 'text-red-600' : 'text-gray-900'}`}>
                    {num(r.profit)}
                  </td>
                  <td className={`px-2.5 py-2.5 text-right tabular-nums font-bold whitespace-nowrap ${
                    r.margin < 0 ? 'text-red-600' : r.margin < 10 ? 'text-amber-600' : 'text-gray-900'}`}>
                    {r.margin}%
                  </td>
                  <td className="px-2.5 py-2.5 whitespace-nowrap">
                    <span className={`flex items-center gap-1.5 font-semibold text-gray-700 ${s.ink}`}>
                      <Icon size={14} /> <span className="text-gray-700">{r.signal}</span>
                    </span>
                  </td>
                  <td className="px-2.5 py-2.5">
                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-black whitespace-nowrap ${s.chip}`}>
                      {r.status}
                    </span>
                  </td>
                  <td className="px-2.5 py-2.5 text-gray-600 text-[13px]">{r.action}</td>
                  <td className={`px-2.5 py-2.5 font-black text-[12px] ${PRIORITY[r.priority] || ''}`}>
                    {r.priority}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Panel({ title, children, className = '' }) {
  return (
    <div className={`bg-white rounded-xl border border-gray-200 p-4 ${className}`}>
      <h3 className="text-[15px] font-black text-blue-900 mb-3">{title}</h3>
      {children}
    </div>
  )
}


/**
 * Budget against what was actually spent.
 *
 * Variance is budget less actual, so a positive figure is money still
 * in hand — the other way round reads as a saving when you are over,
 * which is exactly backwards.
 *
 * A heading with spending and no budget is shown with a dash rather
 * than hidden: that is the line somebody forgot to plan for, and it is
 * the most useful row on the panel.
 */

/**
 * The phone side of the business, said out loud.
 *
 * It is counted into profit and never into sales, and no cost price
 * comes across from the system that reports it — so profit carries the
 * whole of it. Both facts are printed here rather than left in a commit
 * message, because in six months somebody will be looking at this
 * screen wondering why profit does not tie back to the till.
 */
function PhoneIncome({ phone }) {
  if (!phone || phone.amount <= 0) return null

  const missing = Math.max(0, (phone.months_in_range || 0) - (phone.months_reported || 0))

  return (
    <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center gap-3">
      <div className="w-11 h-11 rounded-full bg-indigo-600 grid place-items-center shrink-0">
        <FiSmartphone size={19} className="text-white" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-bold text-indigo-700 uppercase tracking-wide">
          Phone business — money received
        </p>
        <p className="text-[19px] font-black text-indigo-950 leading-tight">
          {formatCurrency(phone.amount)}
        </p>
        <p className="text-[12px] font-semibold text-indigo-800/80">
          Down payments and weekly payments taken on the phone system. Counted
          in the profit above, never in sales — the sales figures are the
          till&rsquo;s own.
        </p>
      </div>
      <div className="sm:max-w-[290px] text-[11.5px] font-semibold text-indigo-900/70 sm:border-l sm:border-indigo-200 sm:pl-3">
        <p>
          That system sends no cost price, so this is counted in full. Profit is
          higher than it truly is by whatever the handsets cost.
        </p>
        {missing > 0 && (
          <p className="text-amber-700 font-bold mt-1">
            {missing} of {phone.months_in_range} months not yet reported.
          </p>
        )}
      </div>
    </div>
  )
}

function BudgetPanel({ budgets, maySet, onEdit }) {
  const rows = budgets?.rows || []
  const nothingSet = !budgets?.any

  return (
    <Panel title="Budget vs actual spending">
      <div className="flex items-start justify-between gap-2 -mt-2 mb-2">
        <p className="text-[12px] font-semibold text-gray-500">
          {budgets?.months > 1
            ? `Against ${budgets.months} months of budget`
            : 'Against this month\u2019s budget'}
        </p>
        {maySet && (
          <button onClick={onEdit}
            className="text-[12px] font-bold text-blue-700 hover:underline flex items-center gap-1 shrink-0">
            <FiEdit2 size={12} /> Set budgets
          </button>
        )}
      </div>

      {nothingSet ? (
        <div className="text-center py-7">
          <p className="font-bold text-gray-600">No budgets set for this period.</p>
          <p className="text-[13px] text-gray-500 mt-1">
            {maySet
              ? 'Set one for each heading and this fills in.'
              : 'An owner sets these.'}
          </p>
          {maySet && (
            <button onClick={onEdit}
              className="mt-3 px-4 py-2 bg-orange-500 hover:bg-orange-600 text-white rounded-xl font-bold text-sm">
              Set budgets
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-gray-500 text-left text-[11px] uppercase tracking-wide">
                <th className="pb-2 font-black">Heading</th>
                <th className="pb-2 font-black text-right">Budget</th>
                <th className="pb-2 font-black text-right">Spent</th>
                <th className="pb-2 font-black text-right">Left</th>
                <th className="pb-2 font-black text-right">Used</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.category} className="border-t border-gray-100">
                  <td className="py-1.5 font-semibold text-gray-800 whitespace-nowrap">{r.category}</td>
                  <td className="py-1.5 text-right tabular-nums text-gray-700">
                    {r.budget === null ? <span className="text-gray-300">&mdash;</span> : num(r.budget)}
                  </td>
                  <td className="py-1.5 text-right tabular-nums text-gray-700">{num(r.actual)}</td>
                  <td className={`py-1.5 text-right tabular-nums font-bold ${
                    r.variance === null ? '' : r.variance < 0 ? 'text-red-600' : 'text-green-700'}`}>
                    {r.variance === null ? <span className="text-gray-300">&mdash;</span> : num(r.variance)}
                  </td>
                  <td className="py-1.5 text-right tabular-nums font-bold text-gray-600 whitespace-nowrap">
                    {r.percent === null ? (
                      <span className="text-[11px] font-bold text-amber-600">no budget</span>
                    ) : (
                      <>
                        <span className={`inline-block w-1.5 h-1.5 rounded-full mr-1.5 align-middle ${
                          r.state === 'Over' ? 'bg-red-500'
                            : r.state === 'Close' ? 'bg-amber-500' : 'bg-green-500'}`} />
                        {r.percent}%
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-gray-200">
                <td className="pt-2 font-black text-gray-900">Total</td>
                <td className="pt-2 text-right tabular-nums font-black">{num(budgets.total_budget)}</td>
                <td className="pt-2 text-right tabular-nums font-black">{num(budgets.total_actual)}</td>
                <td className={`pt-2 text-right tabular-nums font-black ${
                  (budgets.total_variance ?? 0) < 0 ? 'text-red-600' : 'text-green-700'}`}>
                  {budgets.total_variance === null ? '—' : num(budgets.total_variance)}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Panel>
  )
}

export default function ExecutiveDashboard({ data, loading, asOfLabel, maySetBudgets, budgetYear, budgetMonth }) {
  const [editingBudgets, setEditingBudgets] = useState(false)
  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-20 bg-gray-100 animate-pulse rounded-xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {Array(8).fill(0).map((_, i) => <div key={i} className="h-20 bg-gray-100 animate-pulse rounded-xl" />)}
        </div>
        <div className="h-64 bg-gray-100 animate-pulse rounded-xl" />
      </div>
    )
  }

  const d = data || {}
  const h = d.headline || {}
  const rows = d.categories || []
  const months = d.months || []
  const spend = d.expenses_by_category || []
  const budgets = d.budgets || { rows: [], any: false }
  const phone = h.phone || { amount: 0, months_reported: 0, months_in_range: 0 }

  /** Only headings with a budget belong on the comparison chart —
   *  a bar against no bar is a bar with nothing to say. */
  const budgetChart = (budgets.rows || [])
    .filter((r) => r.budget !== null)
    .slice(0, 8)
    .map((r) => ({
      name: r.category.length > 14 ? `${r.category.slice(0, 13)}…` : r.category,
      Budget: r.budget,
      Spent: r.actual,
    }))

  // Eight at most, or the bars turn into a fence nobody can read.
  const chartRows = rows.slice(0, 8).map((r) => ({
    name: r.category.length > 14 ? `${r.category.slice(0, 13)}…` : r.category,
    Revenue: r.revenue,
    Cost: r.cost,
    Profit: r.profit,
    Margin: r.margin,
  }))

  const needsAttention = rows.filter((r) => r.status === 'High Risk').length

  return (
    <div className="space-y-4">
      {/* The band, so the page announces what it is and as at when. */}
      <div className="bg-blue-950 rounded-xl px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 className="text-white text-xl sm:text-2xl font-black tracking-tight">EXECUTIVE DASHBOARD</h2>
          <p className="text-blue-200 text-[12.5px] font-semibold">
            One page for sales, costs, margins and what needs doing.
          </p>
        </div>
        <div className="sm:text-right">
          <p className="text-blue-300 text-[11px] font-bold uppercase tracking-wide">Figures as at</p>
          <p className="text-white font-black">{asOfLabel}</p>
        </div>
      </div>

      {/* ── the eight ─────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <Tile icon={FiShoppingCart} tint="bg-blue-600" label="Sales"
              value={formatCurrency(h.revenue || 0)}
              sub={`${h.transactions || 0} sales — the till only`}
              delta={h.deltas?.revenue} deltaGood="up" />
        <Tile icon={FiDollarSign} tint="bg-green-600" label="Gross profit"
              value={formatCurrency(h.gross_profit || 0)}
              sub={phone.amount > 0
                ? `Shop ${formatCurrency(h.shop_gross_profit || 0)} + phones`
                : 'After cost of goods'}
              delta={h.deltas?.gross_profit} deltaGood="up" />
        {/* The shop's own margin. The phone money has no cost and no
            sales line, so dividing it in would invent a figure. */}
        <Tile icon={FiTrendingUp} tint="bg-emerald-600" label="Margin (shop)"
              value={`${h.margin ?? 0}%`}
              sub="Gross, on till sales"
              delta={h.deltas?.margin} deltaGood="up" />
        <Tile icon={FiPieChart} tint="bg-purple-600" label="Net profit"
              value={formatCurrency(h.net_profit || 0)}
              sub="After expenses" />

        <Tile icon={FiCreditCard} tint="bg-orange-500" label="Expenses"
              value={formatCurrency(h.expenses || 0)}
              sub="Paid out this period" />
        <Tile icon={FiAlertTriangle} tint="bg-amber-500" label="Owed to us"
              value={formatCurrency(h.debts?.amount || 0)}
              sub={`${h.debts?.count || 0} customers · ${h.debts?.overdue || 0} overdue`} />
        <Tile icon={FiRotateCcw} tint="bg-red-600" label="Refunds"
              value={formatCurrency(h.refunds?.amount || 0)}
              sub={`${h.refunds?.count || 0} approved`} />
        <Tile icon={FiPackage} tint="bg-slate-700" label="Stock on hand"
              value={formatCurrency(h.stock?.cost_value || 0)}
              sub={`${formatCurrency(h.stock?.retail_value || 0)} at retail`} />
      </div>

      {/* ── the phone side of the business ─────────────────────────── */}
      <PhoneIncome phone={phone} />

      {/* ── what needs a decision ─────────────────────────────────── */}
      <div>
        <div className="flex items-baseline justify-between mb-2">
          <h3 className="text-[15px] font-black text-blue-900">What needs a decision</h3>
          {needsAttention > 0 && (
            <span className="text-[12px] font-bold text-red-600">
              {needsAttention} line{needsAttention === 1 ? '' : 's'} selling at a loss
            </span>
          )}
        </div>
        <DecisionTable rows={rows} />
      </div>

      {/* ── the shape of it ───────────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel title="Revenue, cost and profit by line">
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={chartRows} margin={{ top: 5, right: 5, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
              <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-18} textAnchor="end" height={54} />
              <YAxis tick={{ fontSize: 10 }} tickFormatter={short} />
              <Tooltip formatter={(v) => formatCurrency(v)} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <ReferenceLine y={0} stroke="#cbd5e1" />
              <Bar dataKey="Revenue" fill="#2563eb" radius={[3, 3, 0, 0]} />
              <Bar dataKey="Cost" fill="#f97316" radius={[3, 3, 0, 0]} />
              <Bar dataKey="Profit" fill="#16a34a" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </Panel>

        <Panel title="Margin by line">
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={chartRows} margin={{ top: 5, right: 5, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
              <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-18} textAnchor="end" height={54} />
              <YAxis tick={{ fontSize: 10 }} tickFormatter={(v) => `${v}%`} />
              <Tooltip formatter={(v) => `${v}%`} />
              <ReferenceLine y={0} stroke="#cbd5e1" />
              {/* The shop's own floor: under this a line is not paying its way. */}
              <ReferenceLine y={10} stroke="#f59e0b" strokeDasharray="4 4"
                             label={{ value: '10%', fontSize: 10, fill: '#b45309', position: 'right' }} />
              <Bar dataKey="Margin" fill="#0f766e" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </Panel>
      </div>

      {/* ── the detail ────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Panel title="Where the money went">
          {spend.length === 0 ? (
            <p className="text-sm text-gray-500 font-semibold">No expenses recorded in this period.</p>
          ) : (
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-gray-500 text-left text-[11px] uppercase tracking-wide">
                  <th className="pb-2 font-black">Expense</th>
                  <th className="pb-2 font-black text-right">Amount</th>
                  <th className="pb-2 font-black text-right">Share</th>
                </tr>
              </thead>
              <tbody>
                {spend.slice(0, 9).map((e) => (
                  <tr key={e.category} className="border-t border-gray-100">
                    <td className="py-1.5 font-semibold text-gray-800">{e.category}</td>
                    <td className="py-1.5 text-right tabular-nums text-gray-700">{formatCurrency(e.amount)}</td>
                    <td className="py-1.5 text-right tabular-nums font-bold text-gray-600">
                      <span className={`inline-block w-1.5 h-1.5 rounded-full mr-1.5 align-middle ${
                        e.share >= 40 ? 'bg-red-500' : e.share >= 20 ? 'bg-amber-500' : 'bg-green-500'}`} />
                      {e.share}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title="Money in and out, by month">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-gray-500 text-left text-[11px] uppercase tracking-wide">
                <th className="pb-2 font-black">Month</th>
                <th className="pb-2 font-black text-right">In</th>
                <th className="pb-2 font-black text-right">Out</th>
                <th className="pb-2 font-black text-right">Net</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.key} className="border-t border-gray-100">
                  <td className="py-1.5 font-semibold text-gray-800 whitespace-nowrap">{m.label}</td>
                  <td className="py-1.5 text-right tabular-nums text-gray-700">{short(m.inflow)}</td>
                  <td className="py-1.5 text-right tabular-nums text-gray-700">{short(m.outflow)}</td>
                  <td className={`py-1.5 text-right tabular-nums font-black ${
                    m.net >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                    {short(m.net)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <Panel title="Profitability summary">
          <dl className="text-[13px] space-y-1.5">
            {[
              ['Sales', formatCurrency(h.revenue || 0), ''],
              ['Cost of goods sold', formatCurrency((h.revenue || 0) - (h.gross_profit || 0)), ''],
              ['Expenses', formatCurrency(h.expenses || 0), ''],
              ['Refunds', formatCurrency(h.refunds?.amount || 0), ''],
              ...(phone.amount > 0
                ? [['Phone business received', formatCurrency(phone.amount), '']]
                : []),
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between border-b border-gray-100 pb-1.5">
                <dt className="text-gray-600 font-semibold">{k}</dt>
                <dd className="tabular-nums font-bold text-gray-800">{v}</dd>
              </div>
            ))}
            {phone.amount > 0 && (
              <div className="flex justify-between">
                <dt className="text-gray-600 font-semibold">Shop gross profit</dt>
                <dd className="tabular-nums font-bold text-gray-800">
                  {formatCurrency(h.shop_gross_profit || 0)}
                </dd>
              </div>
            )}
            <div className="flex justify-between pt-1">
              <dt className="font-black text-gray-900">Gross profit</dt>
              <dd className="tabular-nums font-black text-green-700">{formatCurrency(h.gross_profit || 0)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="font-black text-gray-900">Net profit</dt>
              <dd className={`tabular-nums font-black ${
                (h.net_profit || 0) >= 0 ? 'text-green-700' : 'text-red-600'}`}>
                {formatCurrency(h.net_profit || 0)}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="font-black text-gray-900">Margin (shop)</dt>
              <dd className="tabular-nums font-black text-gray-900">{h.margin ?? 0}%</dd>
            </div>
            {phone.amount > 0 && (
              <p className="text-[11.5px] font-semibold text-gray-400 pt-1">
                Gross and net profit include the phone business. Sales and
                margin are the till&rsquo;s alone.
              </p>
            )}
          </dl>

          {/* Where to go and do something about it. */}
          <div className="mt-3 pt-3 border-t border-gray-100">
            <p className="text-[11px] font-black text-gray-500 uppercase tracking-wide mb-1.5">Go and look</p>
            <div className="flex flex-col gap-1 text-[13px] font-semibold text-blue-700">
              <Link to="/margins" className="hover:underline">Margin watch</Link>
              <Link to="/debts" className="hover:underline">Money owed to us</Link>
              <Link to="/expenses" className="hover:underline">Expenses</Link>
              <Link to="/refunds" className="hover:underline">Refunds</Link>
            </div>
          </div>
        </Panel>
      </div>

      {/* ── what we meant to spend, against what we did ───────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <BudgetPanel
          budgets={budgets}
          maySet={maySetBudgets}
          onEdit={() => setEditingBudgets(true)}
        />

        <Panel title="Budget against actual, by heading">
          {budgetChart.length === 0 ? (
            <div className="h-[260px] grid place-items-center">
              <p className="text-sm font-semibold text-gray-400">
                Nothing budgeted yet for this period.
              </p>
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={budgetChart} margin={{ top: 5, right: 5, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-18} textAnchor="end" height={54} />
                <YAxis tick={{ fontSize: 10 }} tickFormatter={short} />
                <Tooltip formatter={(v) => formatCurrency(v)} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="Budget" fill="#2563eb" radius={[3, 3, 0, 0]} />
                <Bar dataKey="Spent" fill="#f97316" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </Panel>
      </div>

      <Panel title="Money in against money out">
        <ResponsiveContainer width="100%" height={240}>
          <LineChart data={months} margin={{ top: 5, right: 10, left: -12, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 11 }} />
            <YAxis tick={{ fontSize: 10 }} tickFormatter={short} />
            <Tooltip formatter={(v) => formatCurrency(v)} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Line type="monotone" dataKey="inflow" name="Money in" stroke="#2563eb" strokeWidth={2.5} dot={{ r: 3 }} />
            <Line type="monotone" dataKey="outflow" name="Money out" stroke="#f97316" strokeWidth={2.5} dot={{ r: 3 }} />
          </LineChart>
        </ResponsiveContainer>
      </Panel>

      <BudgetSheet
        open={editingBudgets}
        onClose={() => setEditingBudgets(false)}
        year={budgetYear}
        month={budgetMonth}
      />
    </div>
  )
}
