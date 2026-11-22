import React, { useMemo } from 'react'
import { FiMinus, FiPlus, FiRotateCcw } from 'react-icons/fi'
import { formatCurrency } from '../utils/helpers'

/**
 * Counting the drawer, note by note.
 *
 * Somebody closing the shop stands there with a bundle of cash in one
 * hand and a phone in the other, and the old screen asked them for a
 * single total. That means doing the arithmetic in your head while
 * holding the money — which is where a cash-up actually goes wrong, and
 * the error it produces is indistinguishable from money being missing.
 *
 * So: how many 200s, how many 100s. The adding up is the one part of
 * this a computer is certain to get right.
 *
 * It also makes a miscount cheap to find. A total that is out by 50
 * means recounting the whole drawer; a breakdown that is out by 50
 * means recounting the fifties.
 */

/**
 * What the shop actually handles, largest first.
 *
 * GH₵2 and GH₵1 exist as both a note and a coin and are counted
 * together: nobody sorting a drawer at six in the evening wants to keep
 * two piles of one-cedi money, and the total is the same either way.
 */
export const DENOMINATIONS = [
  { value: 200, label: 'GH₵200', kind: 'note' },
  { value: 100, label: 'GH₵100', kind: 'note' },
  { value: 50, label: 'GH₵50', kind: 'note' },
  { value: 20, label: 'GH₵20', kind: 'note' },
  { value: 10, label: 'GH₵10', kind: 'note' },
  { value: 5, label: 'GH₵5', kind: 'note' },
  { value: 2, label: 'GH₵2', kind: 'note' },
  { value: 1, label: 'GH₵1', kind: 'coin' },
  { value: 0.5, label: '50p', kind: 'coin' },
  { value: 0.2, label: '20p', kind: 'coin' },
  { value: 0.1, label: '10p', kind: 'coin' },
]

/** What the counts come to, in cedis. */
export const drawerTotal = (counts) => DENOMINATIONS.reduce(
  (sum, d) => sum + (Number(counts?.[d.value]) || 0) * d.value,
  0
)

function Line({ d, count, onChange }) {
  const n = Number(count) || 0
  const line = n * d.value

  return (
    <div className="flex items-center gap-2 py-1.5">
      <div className="w-[72px] shrink-0">
        <p className="font-black text-[15px] leading-none">{d.label}</p>
      </div>

      {/*
        Buttons as well as a box. Counting twelve 200s is twelve taps on
        a target the size of a thumb, and typing "12" is four taps on a
        keyboard that covers half the screen — both are wanted, by
        different people and at different points in the pile.
      */}
      <button type="button" onClick={() => onChange(Math.max(0, n - 1))}
              disabled={n === 0}
              aria-label={`One fewer ${d.label}`}
              className="w-10 h-10 rounded-xl border-2 border-gray-300 grid place-items-center
                         text-gray-700 disabled:opacity-30 shrink-0">
        <FiMinus size={16} />
      </button>

      <input
        type="number" min="0" inputMode="numeric"
        value={count === 0 || count === undefined ? '' : count}
        onChange={(e) => {
          const v = e.target.value
          onChange(v === '' ? 0 : Math.max(0, Math.floor(Number(v) || 0)))
        }}
        placeholder="0"
        aria-label={`How many ${d.label}`}
        className="w-14 h-10 text-center border-2 border-gray-300 rounded-xl font-black
                   text-[15px] focus:border-orange-500 outline-none shrink-0"
      />

      <button type="button" onClick={() => onChange(n + 1)}
              aria-label={`One more ${d.label}`}
              className="w-10 h-10 rounded-xl border-2 border-gray-300 grid place-items-center
                         text-gray-700 shrink-0">
        <FiPlus size={16} />
      </button>

      {/* What this row comes to, so a slip shows up on the row it was made. */}
      <p className={`ml-auto font-bold text-[13px] tabular-nums text-right ${
        line > 0 ? 'text-gray-700' : 'text-gray-300'}`}>
        {line > 0 ? formatCurrency(line) : '—'}
      </p>
    </div>
  )
}

export default function DrawerCount({ counts, onChange, expected }) {
  const total = useMemo(() => drawerTotal(counts), [counts])
  const anything = total > 0

  /**
   * Against what the till says should be there.
   *
   * Shown as you count rather than withheld to the end: somebody who is
   * forty cedis out wants to know before they put the money away, while
   * the drawer is still open and the recount costs a minute.
   */
  const diff = expected === null || expected === undefined
    ? null
    : Number((total - expected).toFixed(2))
  const exact = diff !== null && Math.abs(diff) < 0.005

  const set = (value, n) => onChange({ ...(counts || {}), [value]: n })

  const notes = DENOMINATIONS.filter((d) => d.kind === 'note')
  const coins = DENOMINATIONS.filter((d) => d.kind === 'coin')

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-1">
        <h3 className="text-xs font-black text-gray-500 uppercase tracking-wide">
          Count the drawer
        </h3>
        {anything && (
          <button type="button" onClick={() => onChange({})}
                  className="text-[11px] font-bold text-gray-500 flex items-center gap-1">
            <FiRotateCcw size={11} /> Start again
          </button>
        )}
      </div>
      <p className="text-[12px] font-semibold text-gray-500 mb-3">
        How many of each. The adding up is done for you.
      </p>

      <div className="border-2 border-gray-200 rounded-2xl p-3">
        {notes.map((d) => (
          <Line key={d.value} d={d} count={counts?.[d.value]} onChange={(n) => set(d.value, n)} />
        ))}

        <div className="flex items-center gap-2 my-2">
          <div className="h-px bg-gray-200 flex-1" />
          <span className="text-[10.5px] font-black uppercase tracking-wide text-gray-400">Coins</span>
          <div className="h-px bg-gray-200 flex-1" />
        </div>

        {coins.map((d) => (
          <Line key={d.value} d={d} count={counts?.[d.value]} onChange={(n) => set(d.value, n)} />
        ))}
      </div>

      {/* The running total, which is the whole point of the exercise. */}
      <div className={`mt-3 rounded-2xl p-4 ${
        !anything ? 'bg-gray-900' : exact ? 'bg-green-700' : 'bg-gray-900'}`}>
        <p className="text-[11px] font-black uppercase tracking-wide text-white/60">
          Cash counted
        </p>
        <p className="text-[28px] font-black text-white leading-none mt-1 tabular-nums">
          {formatCurrency(total)}
        </p>

        {diff !== null && anything && (
          <p className={`text-[12.5px] font-bold mt-2 ${
            exact ? 'text-green-100' : 'text-amber-200'}`}>
            {exact
              ? 'Matches the till exactly'
              : diff > 0
                ? `${formatCurrency(diff)} more than the till expected`
                : `${formatCurrency(Math.abs(diff))} less than the till expected`}
          </p>
        )}
      </div>
    </div>
  )
}
