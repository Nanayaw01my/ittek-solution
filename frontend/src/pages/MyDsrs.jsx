import React, { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import {
  FiUserPlus, FiKey, FiSlash, FiCheckCircle, FiPackage, FiAlertTriangle,
} from 'react-icons/fi'
import PageHeader from '../components/PageHeader'
import LoadingSpinner from '../components/LoadingSpinner'
import Modal from '../components/Modal'
import RefreshButton from '../components/RefreshButton'
import { getMyDsrs, addMyDsr, updateMyDsr } from '../api/myDsrs'

/**
 * The sellers a head of department has taken on.
 *
 * Until now only the CEO could create an account, so a head who found
 * a good rep on Monday waited for the CEO to be free before that rep
 * could carry a sheet.
 *
 * What a head creates here is one thing and no other: a seller under
 * their own department, registered to them. The role and the
 * department are not on this screen because they are not the head's to
 * choose — the server decides both.
 */

function AddSeller({ departmentLabel, onClose }) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState({ username: '', password: '', email: '' })
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  const add = useMutation({
    mutationFn: addMyDsr,
    onSuccess: (res) => {
      toast.success(res?.data?.message || 'Seller added.')
      queryClient.invalidateQueries({ queryKey: ['my-dsrs'] })
      onClose()
    },
    onError: (err) => toast.error(err.response?.data?.message || 'Could not add them.'),
  })

  return (
    <Modal isOpen onClose={onClose} title={`New seller for ${departmentLabel}`} size="md">
      <div className="p-5 space-y-4">
        <p className="text-[13px] font-semibold text-gray-500">
          They sign in on their own phone and see only the sheets issued to
          them. What they sell counts towards your target.
        </p>

        <div>
          <label className="block text-xs font-bold text-gray-600 mb-1">
            Username they will sign in with
          </label>
          <input
            value={form.username} onChange={set('username')} autoFocus
            aria-label="Username" placeholder="kwesi"
            className="w-full px-3 py-2.5 border-2 border-gray-200 rounded-xl font-semibold
                       focus:border-orange-500 outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-600 mb-1">
            First password
          </label>
          <input
            value={form.password} onChange={set('password')} type="text"
            aria-label="First password" placeholder="at least 6 characters"
            className="w-full px-3 py-2.5 border-2 border-gray-200 rounded-xl font-semibold
                       focus:border-orange-500 outline-none"
          />
          {/* Shown rather than masked: the head reads it out to the person
              standing in front of them, and masking it here only means
              typing it twice. */}
          <p className="text-[12px] font-semibold text-gray-400 mt-1">
            Tell it to them and let them change it. You can reset it here later.
          </p>
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-600 mb-1">
            Email (optional)
          </label>
          <input
            value={form.email} onChange={set('email')} type="email"
            aria-label="Email"
            className="w-full px-3 py-2.5 border-2 border-gray-200 rounded-xl font-semibold
                       focus:border-orange-500 outline-none"
          />
        </div>

        <div className="flex gap-2 pt-1">
          <button onClick={onClose}
                  className="flex-1 py-2.5 rounded-xl font-bold border-2 border-gray-200">
            Cancel
          </button>
          <button onClick={() => add.mutate(form)} disabled={add.isPending}
                  className="flex-1 py-2.5 rounded-xl font-bold bg-orange-500 text-white
                             disabled:opacity-60">
            {add.isPending ? 'Adding…' : 'Add seller'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

export default function MyDsrs() {
  const queryClient = useQueryClient()
  const [adding, setAdding] = useState(false)

  const { data, isLoading } = useQuery({
    queryKey: ['my-dsrs'],
    queryFn: () => getMyDsrs().then((r) => r.data),
  })

  const save = useMutation({
    mutationFn: ({ id, body }) => updateMyDsr(id, body),
    onSuccess: (res) => {
      toast.success(res?.data?.message || 'Saved.')
      queryClient.invalidateQueries({ queryKey: ['my-dsrs'] })
    },
    onError: (err) => toast.error(err.response?.data?.message || 'Could not save that.'),
  })

  const resetPassword = (dsr) => {
    const next = window.prompt(`New password for ${dsr.username}:`)
    if (next === null) return
    if (next.trim().length < 6) return toast.error('At least 6 characters.')
    save.mutate({ id: dsr._id, body: { password: next.trim() } })
  }

  const toggle = (dsr) => {
    if (dsr.is_active && !window.confirm(
      `Stop ${dsr.username} from signing in?\n\nThey keep every sale they have `
      + 'already made; they simply cannot carry a new sheet.'
    )) return
    save.mutate({ id: dsr._id, body: { is_active: !dsr.is_active } })
  }

  if (isLoading) return <LoadingSpinner />

  const d = data || {}
  const dsrs = d.dsrs || []

  return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto">
      <PageHeader
        title="My Sellers"
        subtitle={d.department_label
          ? `People selling for ${d.department_label}`
          : 'People selling for your department'}
        action={
          <div className="flex gap-2">
            <RefreshButton keys={['my-dsrs']} />
            {d.may_add && (
              <button onClick={() => setAdding(true)}
                      className="flex items-center gap-2 px-4 py-2 bg-orange-500 hover:bg-orange-600
                                 text-white rounded-xl font-bold text-sm">
                <FiUserPlus size={15} /> Add seller
              </button>
            )}
          </div>
        }
      />

      {/*
        A head running two departments, or none, has no single
        department to put a seller in — and guessing would file their
        selling under a target it does not belong to.
      */}
      {!d.may_add && (
        <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 mb-4 flex gap-3">
          <FiAlertTriangle className="text-amber-600 shrink-0 mt-0.5" size={18} />
          <p className="text-sm font-semibold text-amber-900">
            Your account runs more than one department, or none at all, so there
            is no single department to register a seller under. Ask the CEO to
            add them.
          </p>
        </div>
      )}

      {dsrs.length === 0 ? (
        <div className="bg-white rounded-2xl border-2 border-gray-200 p-10 text-center">
          <FiPackage className="mx-auto text-gray-300 mb-2" size={30} />
          <p className="font-bold text-gray-600">No sellers yet.</p>
          <p className="text-sm text-gray-500 mt-1">
            Add one and the counter can issue them a sheet. What they sell on it
            counts towards your target.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {dsrs.map((dsr) => (
            <div key={dsr._id}
                 className={`bg-white rounded-2xl border-2 p-4 flex flex-wrap items-center gap-3 ${
                   dsr.is_active ? 'border-gray-200' : 'border-gray-200 opacity-60'}`}>
              <div className="min-w-0 flex-1">
                <p className="font-black text-gray-900 flex items-center gap-2">
                  {dsr.username}
                  {!dsr.is_active && (
                    <span className="text-[11px] font-black uppercase tracking-wide
                                     bg-gray-200 text-gray-600 px-2 py-0.5 rounded-full">
                      Turned off
                    </span>
                  )}
                </p>
                <p className="text-[12.5px] font-semibold text-gray-500">
                  {dsr.open_sheets > 0
                    ? `Carrying ${dsr.open_sheets} open sheet${dsr.open_sheets === 1 ? '' : 's'}`
                    : 'Nothing out at the moment'}
                  {dsr.email ? ` · ${dsr.email}` : ''}
                </p>
              </div>

              <button onClick={() => resetPassword(dsr)} disabled={save.isPending}
                      className="px-3 py-2 rounded-xl font-bold text-sm border-2 border-gray-200
                                 flex items-center gap-1.5 disabled:opacity-60">
                <FiKey size={14} /> Password
              </button>
              <button onClick={() => toggle(dsr)} disabled={save.isPending}
                      className={`px-3 py-2 rounded-xl font-bold text-sm border-2
                                  flex items-center gap-1.5 disabled:opacity-60 ${
                        dsr.is_active
                          ? 'border-red-200 text-red-700'
                          : 'border-green-200 text-green-700'}`}>
                {dsr.is_active ? <><FiSlash size={14} /> Turn off</>
                  : <><FiCheckCircle size={14} /> Turn on</>}
              </button>
            </div>
          ))}
        </div>
      )}

      <p className="text-[12px] font-semibold text-gray-400 mt-4">
        Goods are issued to a seller at the counter — they cannot issue to
        themselves. What they sell goes into the day's takings like any other
        sale, and counts towards your department's target.
      </p>

      {adding && (
        <AddSeller departmentLabel={d.department_label || 'your department'}
                   onClose={() => setAdding(false)} />
      )}
    </div>
  )
}
