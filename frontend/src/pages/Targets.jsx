import React, { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import {
  FiTarget, FiChevronLeft, FiChevronRight, FiEdit3, FiCheck, FiX,
  FiRefreshCw, FiAlertTriangle, FiTrash2,
} from 'react-icons/fi'
import { getTargets, setTarget, syncTargets } from '../api/targets'
import PageHeader from '../components/PageHeader'

/**
 * What each side of the business is aiming for this month, and how far
 * along it is.
 *
 * Counted in jobs rather than cedis — installations, sites, call-outs.
 * Money per department is already on the owners' dashboard, worked out
 * from the till; this is the work itself, which the till cannot see.
 *
 * Two hands write it. An owner types a target here; the IT
 * department's own system pushes its figures over the API. Each row
 * says which, because a number nobody can account for is worse than no
 * number at all.
 */

const shift = (year, month, by) => {
  const d = new Date(year, month - 1 + by, 1)
  return { year: d.getFullYear(), month: d.getMonth() + 1 }
}

/** Behind, on track, or done — decided once so the colours agree. */
const standing = (row) => {
  const pct = row.percent ?? row.progress
  if (pct === null || pct === undefined) return 'unreported'
  if (pct >= 100) return 'met'
  if (pct >= 60) return 'close'
  return 'behind'
}

const cash = (n) => `GH₵ ${Number(n || 0).toLocaleString('en-GB', { maximumFractionDigits: 0 })}`

const BAR = {
  met: 'bg-green-600',
  close: 'bg-orange-500',
  behind: 'bg-red-500',
  unreported: 'bg-gray-300',
}

function Row({ row, onSave, saving, maySet }) {
  const [editing, setEditing] = useState(false)
  const [amount, setAmount] = useState(row.target_amount ?? '')

  const state = standing(row)
  const pct = Math.min(100, Math.max(0, row.progress ?? 0))

  const save = () => {
    if (String(amount).trim() === '') {
      return toast.error('Enter the target in cedis, or use Remove to take it off.')
    }
    onSave({
      department: row.department,
      year: row.year,
      month: row.month,
      target_amount: Number(amount),
    }, () => setEditing(false))
  }

  /**
   * Taking the target off, as opposed to setting it to nothing.
   *
   * An empty string, which the server reads as a deliberate removal —
   * null and undefined already mean "saying nothing about the target",
   * because the nightly sync sends progress on its own and must not
   * wipe a goal somebody typed.
   *
   * A target of zero would read as 100% of nothing and sit on the
   * screen looking like success, so the two are kept apart.
   */
  const remove = () => {
    if (!window.confirm(
      `Take the target off ${row.department_label} for ${row.month_label}?\n\n`
      + 'What they have sold stays; they simply are not being measured this month.'
    )) return
    onSave({
      department: row.department,
      year: row.year,
      month: row.month,
      target_amount: '',
    }, () => { setEditing(false); setAmount('') })
  }

  return (
    <div className="rounded-2xl border-2 border-gray-900 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-black text-base">{row.department_label}</h3>

          {row.target_amount ? (
            <>
              {/* The percentage first and biggest, because that is the
                  question the shop asks: how far along are they. */}
              <p className={`text-[30px] font-black leading-none mt-1 tabular-nums ${
                state === 'met' ? 'text-green-700'
                  : state === 'close' ? 'text-orange-600' : 'text-red-600'}`}>
                {row.percent}%
              </p>
              <p className="text-sm font-bold text-gray-700 mt-1">
                {cash(row.earned)} of {cash(row.target_amount)}
              </p>
              {/*
                Where it came from, when it came from two places. One
                total would hide which of them moved — and for IT the
                two mean quite different things: goods sold on the road,
                and instalments collected on handsets.
              */}
              {row.earned_outside > 0 && (
                <p className="text-[12px] font-bold text-gray-500">
                  {cash(row.earned_field)} on the road
                  {' · '}{cash(row.earned_outside)} collected
                  {row.outside_by ? ` (${row.outside_by})` : ''}
                </p>
              )}
              {row.short_by > 0 && (
                <p className="text-[12px] font-bold text-gray-500">
                  {cash(row.short_by)} to go
                </p>
              )}
              {row.refunded > 0 && (
                <p className="text-[12px] font-bold text-gray-500">
                  after {cash(row.refunded)} refunded
                </p>
              )}
            </>
          ) : (
            <p className="text-sm font-semibold text-gray-500 mt-0.5">
              No target set · {cash(row.earned)} so far
            </p>
          )}
        </div>
        {!editing && maySet && (
          <button onClick={() => setEditing(true)}
                  className="px-3 py-2 rounded-xl font-bold border-2 border-gray-300 text-sm
                             flex items-center gap-1.5 shrink-0">
            <FiEdit3 size={14} /> Set
          </button>
        )}
      </div>

      {row.target_amount ? (
        <div className="mt-3">
          <div className="h-3 rounded-full bg-gray-100 overflow-hidden">
            <div className={`h-full rounded-full ${BAR[state]}`}
                 style={{ width: `${Math.min(100, Math.max(0, row.percent || 0))}%` }} />
          </div>
        </div>
      ) : null}

      {/*
        Goods out on a sheet with no money in yet. Beside the figure and
        never inside it: a department two thousand short with eight
        thousand in a rep's boot is in a different position from one two
        thousand short with nothing out — but it is not money the shop
        has, and the target is about money the shop has.
      */}
      {row.still_out > 0 && (
        <p className="text-[12px] font-bold text-gray-500 mt-2">
          {cash(row.still_out)} still out on field sheets, not yet paid for
        </p>
      )}

      {row.achieved_source === 'api' && (
        <p className="text-[11px] font-bold text-gray-400 mt-2">
          Progress reported by {row.achieved_set_by || 'their system'}
        </p>
      )}

      {editing && (
        <div className="mt-4 pt-4 border-t-2 border-gray-200 space-y-3">
          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-3">
              <label className="block text-xs font-bold text-gray-600 mb-1">
                Target for the month (GH₵)
              </label>
              <input type="number" min="0" step="100" value={amount}
                     onChange={(e) => setAmount(e.target.value)}
                     placeholder="70000"
                     className="w-full px-3 py-2.5 border-2 border-gray-300 rounded-xl font-black
                                text-lg focus:border-orange-500 outline-none" />
              <p className="text-[12px] font-semibold text-gray-500 mt-1">
                Progress is worked out from this department's own sales — nothing to update by hand.
                Type a smaller figure to lower it.
              </p>
            </div>

          </div>
          <div className="flex gap-2">
            <button onClick={() => setEditing(false)}
                    className="flex-1 py-2.5 rounded-xl font-bold border-2 border-gray-300
                               flex items-center justify-center gap-1.5">
              <FiX size={15} /> Cancel
            </button>
            {/* Only when there is one to take off. */}
            {row.target_amount ? (
              <button onClick={remove} disabled={saving}
                      className="flex-1 py-2.5 rounded-xl font-bold border-2 border-red-300
                                 text-red-700 disabled:opacity-60
                                 flex items-center justify-center gap-1.5">
                <FiTrash2 size={15} /> Remove
              </button>
            ) : null}
            <button onClick={save} disabled={saving}
                    className="flex-1 py-2.5 rounded-xl font-bold bg-orange-500 text-white
                               disabled:opacity-60 flex items-center justify-center gap-1.5">
              <FiCheck size={15} /> Save
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default function Targets() {
  const qc = useQueryClient()
  const now = new Date()
  const [when, setWhen] = useState({ year: now.getFullYear(), month: now.getMonth() + 1 })

  const { data, isLoading } = useQuery({
    queryKey: ['targets', when.year, when.month],
    queryFn: () => getTargets(when).then((r) => r.data),
  })

  const save = useMutation({
    mutationFn: setTarget,
    onSuccess: (res) => {
      toast.success(res?.data?.message || 'Saved.')
      qc.invalidateQueries({ queryKey: ['targets'] })
    },
    onError: (e) => toast.error(e?.response?.data?.message || 'Could not save.'),
  })

  /**
   * The last word from the phone system.
   *
   * Kept on screen rather than flashed as a toast: when a sync cannot
   * read the other system's reply it hands back a sample of it, and
   * that is the one thing worth reading twice.
   */
  const [report, setReport] = useState(null)

  const sync = useMutation({
    mutationFn: syncTargets,
    onSuccess: (res) => {
      const r = res?.data || {}
      setReport(r)
      if (r.ok) {
        toast.success(r.message || 'Brought in.')
        qc.invalidateQueries({ queryKey: ['targets'] })
      } else {
        toast.error(r.message || 'Could not read the phone system.')
      }
    },
    onError: (e) => toast.error(e?.response?.data?.message || 'Could not reach the phone system.'),
  })

  const rows = data?.targets || []

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto">
      <PageHeader title="Targets"
        subtitle={data?.may_set === false
          ? 'What your department is aiming for this month'
          : 'What each side of the business is aiming for'}
        action={data?.may_set !== false && (
          <button onClick={() => sync.mutate()} disabled={sync.isPending}
                  className="px-4 py-2.5 rounded-xl font-black bg-orange-500 text-white
                             flex items-center gap-2 disabled:opacity-60">
            <FiRefreshCw size={16} className={sync.isPending ? 'animate-spin' : ''} />
            {sync.isPending ? 'Asking…' : 'Sync now'}
          </button>
        )} />

      {/*
        What the phone system said, in full. A failed sync hands back a
        sample of the reply it could not read; printing it is what turns
        "it did not work" into something anybody can act on.
      */}
      {report && !report.ok && (
        <div className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 mb-5">
          <p className="font-black text-amber-900 flex items-center gap-2">
            <FiAlertTriangle size={17} /> {report.reason}
          </p>
          {report.hint && <p className="text-sm font-semibold text-amber-800 mt-1">{report.hint}</p>}
          {/*
            Each address and what it answered. A row of 404s means the
            path is simply elsewhere; a row of 401s means the key, and a
            row of 500s means their server. Without this the three look
            identical from here.
          */}
          {/* The field names on their own, because that is the question:
              what does their system call the thing we are looking for. */}
          {Array.isArray(report.fields) && report.fields.length > 0 && (
            <div className="mt-3">
              <p className="text-[11px] font-black uppercase text-amber-700">
                Fields it sent{report.path ? ` from ${report.path}` : ''}
              </p>
              <p className="text-[12px] font-semibold text-amber-900 mt-1 break-words">
                {report.fields.join(', ')}
              </p>
            </div>
          )}

          {Array.isArray(report.tried) && report.tried.length > 0 && (
            <div className="mt-3">
              <p className="text-[11px] font-black uppercase text-amber-700">Addresses tried</p>
              <ul className="mt-1 space-y-0.5">
                {report.tried.map((t) => (
                  <li key={t.path} className="text-[12px] font-semibold text-amber-900 tabular-nums">
                    {t.path} — {t.error || t.note || `answered ${t.status}`}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {report.sample && (
            <>
              <p className="text-[11px] font-black uppercase text-amber-700 mt-3">
                What its front door says
              </p>
              {/* Wrapped, not scrolled: on a phone a scrolling box shows
                  the first forty characters and hides the rest, which is
                  exactly the part worth reading. */}
              <pre className="text-[11px] bg-white border border-amber-200 rounded-lg p-2 mt-1
                              whitespace-pre-wrap break-all text-gray-800">{report.sample}</pre>
              <p className="text-[12px] font-semibold text-amber-800 mt-2">
                Show this to whoever set up the link — it usually names the
                right address, or the field names to match up.
              </p>
            </>
          )}
        </div>
      )}

      {report?.ok && (
        <div className="mb-5">
          <p className="text-[12px] font-bold text-gray-500">
            {report.counted
              ? `Counted ${report.total_records} phone sales from ${report.path}`
              : `Brought in ${report.saved} from ${report.path}`}
          </p>
          {/* A count that is really "the first page" is worse than none. */}
          {report.page_note && (
            <p className="text-[12px] font-bold text-amber-700 mt-1">{report.page_note}</p>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 mb-5">
        <button onClick={() => setWhen((w) => shift(w.year, w.month, -1))}
                aria-label="Previous month"
                className="w-11 h-11 rounded-xl border-2 border-gray-300 grid place-items-center">
          <FiChevronLeft size={18} />
        </button>
        <p className="font-black text-base">{data?.month_label || '…'}</p>
        <button onClick={() => setWhen((w) => shift(w.year, w.month, 1))}
                aria-label="Next month"
                className="w-11 h-11 rounded-xl border-2 border-gray-300 grid place-items-center">
          <FiChevronRight size={18} />
        </button>
      </div>

      {isLoading ? (
        <p className="font-bold text-gray-500">Loading…</p>
      ) : rows.length === 0 ? (
        <div className="text-center py-16">
          <FiTarget size={44} className="mx-auto text-gray-300" />
          {/*
            A head of department with nothing assigned yet. Saying which
            of the two it is turns "no targets" into something somebody
            can act on, and the action is not theirs.
          */}
          <p className="font-black text-gray-700 mt-3">
            {data?.no_departments
              ? 'No department is set on your account yet.'
              : 'No departments to show.'}
          </p>
          {data?.no_departments && (
            <p className="text-sm font-semibold text-gray-500 mt-1">
              Ask the CEO to set which side of the business you run.
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {/*
            Money found on field sheets that belongs to nowhere. Printed
            above the rows rather than tucked under them: a head looking
            at a zero wants to know it was not a quiet month before they
            read anything else on the screen.
          */}
          {data?.unplaced && (
            <div className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 flex gap-3">
              <FiAlertTriangle className="text-amber-600 shrink-0 mt-0.5" size={18} />
              <p className="text-sm font-bold text-amber-900">{data.unplaced.note}</p>
            </div>
          )}

          {/* The editor closes when the save succeeds, not when it is
              attempted: closing on a failed save would hide the figures
              the person still has to correct. */}
          {rows.map((row) => (
            <Row key={row.department} row={row} saving={save.isPending}
                 maySet={data?.may_set !== false}
                 onSave={(payload, done) => save.mutate(payload, { onSuccess: done })} />
          ))}

          {/*
            Said on the screen, because the figure is otherwise puzzling:
            a head of IT who took a sheet out and sold a solar panel sees
            that money under IT, and would reasonably wonder why.
          */}
          <p className="text-[12px] font-semibold text-gray-400 pt-1">
            A target counts what was sold on the road by the head of the
            department and by the sellers registered under them: the dispatch
            sheets they took out, whatever goods were on them. Counter sales
            do not count, and neither does a sheet somebody outside the
            department took out — a solar panel sold by an attendant on their
            own sheet builds nobody's target.
          </p>
        </div>
      )}
    </div>
  )
}
