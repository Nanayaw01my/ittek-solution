import React, { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { FiX, FiCheck, FiCornerDownLeft } from 'react-icons/fi'
import { getBudgets, setBudget } from '../api/financial'
import { formatCurrency } from '../utils/helpers'
import Modal from './Modal'
import LoadingSpinner from './LoadingSpinner'

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

/**
 * Setting the month's budgets, one heading at a time.
 *
 * Every expense heading is listed, whether or not anything is set
 * against it, so a heading nobody has got to is visible rather than
 * absent — the one nobody budgeted is usually the one that runs away.
 *
 * Last month's figure is offered beside each row and has to be tapped
 * to be used. A budget that copies itself forward is a budget nobody
 * rereads, and "we have always spent this much on fuel" is the thing
 * budgeting exists to interrupt.
 */
export default function BudgetSheet({ open, onClose, year, month }) {
  const queryClient = useQueryClient()
  const [drafts, setDrafts] = useState({})

  const { data, isLoading } = useQuery({
    queryKey: ['budgets', year, month],
    queryFn: () => getBudgets({ year, month }).then((r) => r.data),
    enabled: open,
  })

  const save = useMutation({
    mutationFn: (body) => setBudget(body).then((r) => r.data),
    onSuccess: (res) => {
      toast.success(res?.message || 'Saved.')
      queryClient.invalidateQueries({ queryKey: ['budgets'] })
      queryClient.invalidateQueries({ queryKey: ['financial-executive'] })
    },
    onError: (err) => toast.error(err.message || 'Could not save that.'),
  })

  const rows = data?.categories || []

  const commit = (category, value) => {
    save.mutate({ category, year, month, amount: value === '' ? null : Number(value) })
    setDrafts((d) => {
      const next = { ...d }
      delete next[category]
      return next
    })
  }

  const totalBudget = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0)
  const totalSpent = rows.reduce((s, r) => s + (Number(r.spent) || 0), 0)

  return (
    <Modal isOpen={open} onClose={onClose} title={`Budgets — ${MONTHS[month - 1]} ${year}`} size="lg">
      {isLoading ? <LoadingSpinner /> : (
        <div className="space-y-3">
          <p className="text-[13px] font-semibold text-gray-500">
            What you mean to spend under each heading this month. Leave one
            empty and it is simply not budgeted — which is not the same as
            budgeting nothing.
          </p>

          <div className="border border-gray-200 rounded-xl overflow-x-auto">
            <table className="w-full text-sm min-w-[520px]">
              <thead>
                <tr className="bg-gray-50 text-left text-[11px] uppercase tracking-wide text-gray-500">
                  <th className="px-3 py-2 font-black">Heading</th>
                  <th className="px-3 py-2 font-black text-right">Budget GH₵</th>
                  <th className="px-3 py-2 font-black text-right">Spent so far</th>
                  <th className="px-3 py-2 font-black text-right">Last month</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const draft = drafts[r.category]
                  const value = draft !== undefined
                    ? draft
                    : (r.amount === null || r.amount === undefined ? '' : String(r.amount))
                  const over = r.amount !== null && r.spent > r.amount

                  return (
                    <tr key={r.category} className="border-t border-gray-100">
                      <td className="px-3 py-2 font-bold text-gray-800 whitespace-nowrap">
                        {r.category}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <input
                          type="number" min="0" step="0.01" inputMode="decimal"
                          value={value}
                          placeholder="not budgeted"
                          aria-label={`Budget for ${r.category}`}
                          onChange={(e) => setDrafts((d) => ({ ...d, [r.category]: e.target.value }))}
                          onBlur={() => { if (draft !== undefined) commit(r.category, draft) }}
                          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                          className="w-28 h-9 text-right border-2 border-gray-200 rounded-lg px-2
                                     font-bold text-[13px] focus:border-orange-500 outline-none"
                        />
                      </td>
                      <td className={`px-3 py-2 text-right tabular-nums font-semibold whitespace-nowrap ${
                        over ? 'text-red-600' : 'text-gray-600'}`}>
                        {formatCurrency(r.spent)}
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {r.last_month === null || r.last_month === undefined ? (
                          <span className="text-gray-300">—</span>
                        ) : (
                          <button
                            type="button"
                            title="Use last month's figure"
                            onClick={() => {
                              setDrafts((d) => ({ ...d, [r.category]: String(r.last_month) }))
                              commit(r.category, r.last_month)
                            }}
                            className="text-[12.5px] font-bold text-blue-700 hover:underline
                                       flex items-center gap-1 ml-auto"
                          >
                            <FiCornerDownLeft size={12} /> {formatCurrency(r.last_month)}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr className="bg-gray-50 border-t-2 border-gray-200">
                  <td className="px-3 py-2 font-black text-gray-900">Total</td>
                  <td className="px-3 py-2 text-right font-black tabular-nums text-gray-900">
                    {formatCurrency(totalBudget)}
                  </td>
                  <td className={`px-3 py-2 text-right font-black tabular-nums ${
                    totalSpent > totalBudget && totalBudget > 0 ? 'text-red-600' : 'text-gray-900'}`}>
                    {formatCurrency(totalSpent)}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="flex items-center justify-between gap-3">
            <p className="text-[12px] font-semibold text-gray-400">
              {save.isPending ? 'Saving…' : 'Each figure saves as you leave the box.'}
            </p>
            <button onClick={onClose}
              className="px-4 py-2 bg-orange-500 hover:bg-orange-600 text-white rounded-xl font-bold text-sm">
              <FiCheck className="inline mr-1" size={14} /> Done
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
