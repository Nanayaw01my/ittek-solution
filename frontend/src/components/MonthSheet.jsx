import React from 'react'
import { FiAlertCircle, FiArrowUp, FiArrowDown } from 'react-icons/fi'
import { formatCurrency, formatDate } from '../utils/helpers'

/**
 * A sales attendant's own month, on one page they can print.
 *
 * The weekly sheet answers "how did my week go". This is the one handed
 * up at month end, and the one an attendant is actually judged on — so
 * it carries the figures a manager would otherwise have to work out
 * from four weekly sheets, refunds among them.
 *
 * Built to fit a single side of A4. The day-by-day list is the whole
 * month at a glance; the week rows under it are what somebody reads out
 * loud at a meeting.
 */

const METHOD_NAMES = {
  cash: 'Cash',
  mobile_money: 'Mobile Money',
  card: 'Card',
  split: 'Split',
  bank_transfer: 'Bank transfer',
}

export default function MonthSheet({ data, who }) {
  const m = data || {}
  const days = m.days || []
  const weeks = m.weeks || []

  /** The tallest day, so the bars have something to be a fraction of. */
  const peak = Math.max(1, ...days.map((d) => d.takings))

  return (
    <div id="week-sheet" className="bg-white border border-gray-200 rounded-2xl p-6">
      <div className="flex items-start justify-between border-b border-gray-200 pb-3 mb-4">
        <div>
          <h2 className="text-lg font-black text-gray-900">
            Monthly report — {m.who || who}
          </h2>
          <p className="text-sm text-gray-500">{m.month_label}</p>
        </div>
        <p className="text-xs text-gray-400">DAN &amp; DOR SOLAR</p>
      </div>

      {/* ── the headline ───────────────────────────────────────────── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-2">
        {[
          ['Took', formatCurrency(m.takings), 'after refunds'],
          ['Sales', m.sales ?? 0, `${m.pieces ?? 0} pieces`],
          ['Average sale', formatCurrency(m.average_sale), ''],
          ['Average day', formatCurrency(m.average_day), `${m.days_traded ?? 0} days traded`],
        ].map(([k, v, note]) => (
          <div key={k}>
            <p className="text-[10px] font-extrabold tracking-wider uppercase text-gray-400">{k}</p>
            <p className="text-xl font-black text-gray-900">{v}</p>
            {note && <p className="text-[10.5px] text-gray-400 font-semibold">{note}</p>}
          </div>
        ))}
      </div>

      {/*
        Against last month. Growth against nothing is not growth, so a
        first month shows no arrow rather than one pointing at infinity.
      */}
      {m.change !== null && m.change !== undefined && (
        <p className={`text-[12px] font-bold mb-4 flex items-center gap-1 ${
          m.change >= 0 ? 'text-green-600' : 'text-red-600'}`}>
          {m.change >= 0 ? <FiArrowUp size={12} /> : <FiArrowDown size={12} />}
          {Math.abs(m.change)}% against last month ({formatCurrency(m.previous_month?.takings)})
        </p>
      )}

      {/*
        Rung up, handed back, left. Three figures rather than one,
        because which of them is "what I sold" depends on who is asking,
        and a month-end sheet that shows only the last of them invites
        the question it was meant to answer.
      */}
      <div className="grid grid-cols-3 gap-3 mb-5 text-sm">
        <div className="border border-gray-200 rounded-xl px-3 py-2">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-gray-400">Rung up</p>
          <p className="font-black text-gray-900">{formatCurrency(m.gross)}</p>
        </div>
        <div className="border border-gray-200 rounded-xl px-3 py-2">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-gray-400">
            Refunded
          </p>
          <p className={`font-black ${m.refunded > 0 ? 'text-red-600' : 'text-gray-900'}`}>
            {formatCurrency(m.refunded)}
          </p>
          <p className="text-[10.5px] text-gray-400 font-semibold">
            {m.refund_count ?? 0} refund{m.refund_count === 1 ? '' : 's'}
          </p>
        </div>
        <div className="border border-gray-200 rounded-xl px-3 py-2 bg-gray-50">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-gray-400">Kept</p>
          <p className="font-black text-gray-900">{formatCurrency(m.takings)}</p>
        </div>
      </div>

      {/* ── week by week ───────────────────────────────────────────── */}
      <div className="mb-5">
        <p className="text-[11px] font-extrabold tracking-wider uppercase text-gray-500 mb-2">
          Week by week
        </p>
        {weeks.map((w) => (
          <div key={w.key} className="flex items-center gap-3 py-1 text-sm">
            <span className="w-40 text-gray-600 whitespace-nowrap">
              {formatDate(w.start)}
              {/* A short week that looks like a bad week is how somebody
                  gets asked the wrong question at a month-end meeting. */}
              {w.part_week && (
                <span className="text-[10.5px] text-gray-400 font-semibold">
                  {' '}· {w.days_in_month} day{w.days_in_month === 1 ? '' : 's'}
                </span>
              )}
            </span>
            <span className="w-10 text-right text-gray-400 text-xs">{w.sales}</span>
            <span className="w-28 text-right font-bold whitespace-nowrap">
              {formatCurrency(w.takings)}
            </span>
          </div>
        ))}
      </div>

      {/* ── day by day ─────────────────────────────────────────────── */}
      <div className="mb-5">
        <p className="text-[11px] font-extrabold tracking-wider uppercase text-gray-500 mb-2">
          Day by day
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5">
          {days.map((d) => (
            <div key={d.date} className="flex items-center gap-2 py-[1px] text-[11.5px]">
              <span className="w-[46px] shrink-0 text-gray-500 whitespace-nowrap tabular-nums">
                {d.weekday} {d.day}
              </span>
              <span className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden print-track">
                <span
                  className="block h-full rounded-full print-bar bg-orange-500"
                  style={{ width: `${Math.max(0, (d.takings / peak) * 100)}%` }}
                />
              </span>
              <span className="w-5 shrink-0 text-right text-gray-400 text-[11px]">{d.sales || ''}</span>
              <span className="w-[86px] shrink-0 text-right font-semibold whitespace-nowrap tabular-nums">
                {d.takings > 0 ? formatCurrency(d.takings) : <span className="text-gray-300">—</span>}
              </span>
            </div>
          ))}
        </div>
        {m.best_day && (
          <p className="text-xs text-gray-500 mt-2">
            Best day: <b>{m.best_day.weekday} {m.best_day.day}</b> — {formatCurrency(m.best_day.takings)}
          </p>
        )}
      </div>

      <div className="grid sm:grid-cols-3 gap-5 mb-5">
        <div>
          <p className="text-[11px] font-extrabold tracking-wider uppercase text-gray-500 mb-2">
            What you sold most of
          </p>
          {(m.top_products || []).length === 0 ? (
            <p className="text-sm text-gray-400">Nothing sold this month.</p>
          ) : (m.top_products || []).map((p) => (
            <div key={p.name} className="flex justify-between text-sm py-0.5">
              <span className="truncate pr-2 text-gray-700">{p.name}</span>
              <span className="font-semibold whitespace-nowrap">{p.pieces}</span>
            </div>
          ))}
        </div>

        <div>
          <p className="text-[11px] font-extrabold tracking-wider uppercase text-gray-500 mb-2">
            How they paid
          </p>
          {(m.payment_methods || []).length === 0 ? (
            <p className="text-sm text-gray-400">Nothing taken this month.</p>
          ) : (m.payment_methods || []).map((p) => (
            <div key={p.method} className="flex justify-between text-sm py-0.5">
              <span className="text-gray-700">{METHOD_NAMES[p.method] || p.method}</span>
              <span className="font-semibold whitespace-nowrap">{formatCurrency(p.total)}</span>
            </div>
          ))}
        </div>

        <div>
          <p className="text-[11px] font-extrabold tracking-wider uppercase text-gray-500 mb-2">
            Also this month
          </p>
          <div className="flex justify-between text-sm py-0.5">
            <span className="text-gray-700">Debt payments collected</span>
            <span className="font-semibold">{formatCurrency(m.collections?.amount)}</span>
          </div>
          <div className="flex justify-between text-sm py-0.5">
            <span className="text-gray-700">Money paid out</span>
            <span className="font-semibold">{formatCurrency(m.expenses?.amount)}</span>
          </div>
          <div className="flex justify-between text-sm py-0.5">
            <span className="text-gray-700">Discounts given</span>
            <span className="font-semibold">{formatCurrency(m.discounts)}</span>
          </div>
        </div>
      </div>

      <div>
        <p className="text-[11px] font-extrabold tracking-wider uppercase text-gray-500 mb-2">
          Complaints you wrote down
        </p>
        {(m.complaints || []).length === 0 ? (
          <p className="text-sm text-gray-400">None this month.</p>
        ) : (
          <div className="space-y-1">
            {(m.complaints || []).map((cp) => (
              <div key={cp._id} className="flex items-center gap-2 text-sm">
                <FiAlertCircle
                  size={13}
                  className={cp.severity === 'high' ? 'text-red-500' : 'text-amber-500'}
                />
                <span className="flex-1 text-gray-700">{cp.subject}</span>
                <span className={`text-[11px] font-bold ${
                  cp.status === 'resolved' ? 'text-green-700' : 'text-amber-700'}`}>
                  {cp.status === 'resolved' ? 'Settled' : 'Open'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Signed off by hand. A month-end sheet gets handed to somebody,
          and the shop already works this way with its paper. */}
      <div className="sign-off mt-5 pt-3 border-t border-gray-200 grid grid-cols-2 gap-8">
        <div>
          <div className="h-7" />
          <div className="border-t border-gray-400" />
          <p className="text-[10.5px] text-gray-500 font-semibold mt-1">
            {m.who || who} — attendant
          </p>
        </div>
        <div>
          <div className="h-7" />
          <div className="border-t border-gray-400" />
          <p className="text-[10.5px] text-gray-500 font-semibold mt-1">
            Checked by — manager
          </p>
        </div>

        {/* Inside the sign-off block, so it cannot orphan onto a second
            sheet on its own — which is what it did first. */}
        <p className="col-span-2 mt-2 text-[11px] text-gray-400">
          Printed {formatDate(new Date())} · ITTEK Solution
        </p>
      </div>
    </div>
  )
}
