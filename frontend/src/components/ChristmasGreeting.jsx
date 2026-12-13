import React, { useState } from 'react'
import { FiX } from 'react-icons/fi'
import useAuthStore from '../store/authStore'

/**
 * The shop's Christmas greeting, at the top of every staff screen.
 *
 * It takes space on a screen somebody is working on, so two things are
 * true of it: it goes away when the season does, and it goes away when
 * the person asks it to.
 */

/**
 * When it shows. Both ends inclusive, read in the shop's own local
 * time rather than UTC — a greeting that arrives on Boxing Day because
 * the server is an hour behind Ghana is worse than none.
 *
 * Kept as plain numbers rather than dates so there is nothing to renew
 * each year: 13 December to 1 January, whatever the year.
 */
export const SEASON = { from: { month: 12, day: 13 }, to: { month: 1, day: 1 } }

/**
 * The window spans the new year, so "between" is two ranges, not one:
 * December from the 13th, and January up to the 1st. Written out
 * because the obvious single comparison is false for all of December.
 */
export function inSeason(now = new Date()) {
  const month = now.getMonth() + 1
  const day = now.getDate()
  if (month === SEASON.from.month && day >= SEASON.from.day) return true
  if (month === SEASON.to.month && day <= SEASON.to.day) return true
  return false
}

/** One key per day, so dismissing it clears today and not the season. */
const dismissKey = (now = new Date()) =>
  `ittek_xmas_${now.getFullYear()}_${now.getMonth() + 1}_${now.getDate()}`

/**
 * Whether this person has already waved it away today.
 *
 * Wrapped, because localStorage throws in a private window and on a
 * device with site data blocked — and a greeting must never be the
 * thing that stops the till loading.
 */
const dismissedToday = () => {
  try {
    return window.localStorage.getItem(dismissKey()) === '1'
  } catch {
    return false
  }
}

export default function ChristmasGreeting() {
  const { user } = useAuthStore()
  const [gone, setGone] = useState(dismissedToday)

  if (gone || !inSeason()) return null

  const dismiss = () => {
    setGone(true)
    try {
      window.localStorage.setItem(dismissKey(), '1')
    } catch {
      // Cleared for this view all the same; it returns tomorrow either way.
    }
  }

  return (
    <div className="px-4 sm:px-6 pt-4 sm:pt-6">
      <div className="relative overflow-hidden rounded-2xl bg-[#0b3b24] p-5 sm:p-6">
        {/* A warm light behind the tree, so the card is not a flat block. */}
        <div
          className="pointer-events-none absolute right-0 top-0 h-full w-56 opacity-20"
          style={{ background: 'radial-gradient(circle at 70% 30%, #fbbf24 0, transparent 60%)' }}
        />
        {/* Hidden from a screen reader: it is decoration, and "Christmas
            tree" read aloud before the greeting is noise. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-4 sm:right-6 top-1/2 -translate-y-1/2
                     text-[44px] sm:text-[62px] leading-none select-none"
        >
          🎄
        </div>

        <button
          type="button"
          onClick={dismiss}
          aria-label="Hide the Christmas greeting for today"
          className="absolute right-2 top-2 w-8 h-8 rounded-full grid place-items-center
                     text-white/60 hover:text-white hover:bg-white/10 transition-colors"
        >
          <FiX size={16} />
        </button>

        <p className="text-amber-300 font-black text-[10px] tracking-[0.2em] uppercase">
          {new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
        </p>
        {/* pr- on both lines: the tree sits on the right, and a long
            name ran under it on a phone — "Merry Christmas, lawrenc🎄". */}
        <p className="text-white font-black text-[22px] sm:text-[26px] leading-tight mt-1 pr-20 sm:pr-24">
          Merry Christmas{user?.username ? `, ${user.username}` : ''}
        </p>
        {/* max-w so the line does not run under the tree on a wide screen. */}
        <p className="text-green-100/80 font-semibold text-[12.5px] sm:text-[13px] mt-1 max-w-md pr-20 sm:pr-24">
          From everyone at DAN &amp; DOR SOLAR COMPANY LIMITED. Thank you for your
          work this year.
        </p>
      </div>
    </div>
  )
}
