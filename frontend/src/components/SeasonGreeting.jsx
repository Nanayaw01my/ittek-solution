import React from 'react'
import useAuthStore from '../store/authStore'

/**
 * The shop's greeting at the top of every staff screen.
 *
 * Two of them, one after the other: Merry Christmas until Boxing Day,
 * then Happy New Year into January. Written as a list rather than as
 * one card somebody edits each year — the handover happens by itself
 * on the 27th, and next December both come back with nothing to
 * change.
 *
 * There is no way to dismiss either. The shop wants the greeting up
 * for the season, on every screen, for everybody. The season is the
 * only thing that takes it down.
 */

/**
 * Both ends inclusive, read in the shop's own local time rather than
 * UTC — a greeting that arrives on Boxing Day because the server is an
 * hour behind Ghana is worse than none.
 *
 * Plain day-and-month numbers, no year, so there is nothing to renew.
 */
export const SEASONS = [
  {
    key: 'christmas',
    from: { month: 12, day: 13 },
    to: { month: 12, day: 26 },
    emoji: '🎄',
    card: 'bg-[#0b3b24]',
    glow: '#fbbf24',
    kicker: 'text-amber-300',
    body: 'text-green-100/80',
    greeting: 'Merry Christmas',
    lines: [
      'Thank you for your trust, loyalty and hard work throughout the year.',
      'May this Christmas bring you and your loved ones joy, peace, good health and countless blessings — from all of us at DAN & DOR SOLAR COMPANY LIMITED.',
    ],
  },
  {
    /**
     * Starts on the 27th rather than the 31st: by then Christmas is
     * behind the shop and the card is already talking about a year
     * that has finished.
     */
    key: 'new-year',
    from: { month: 12, day: 27 },
    to: { month: 1, day: 7 },
    emoji: '✨',
    card: 'bg-[#0d1b3e]',
    glow: '#fcd34d',
    kicker: 'text-amber-300',
    body: 'text-indigo-100/80',
    greeting: 'Happy New Year',
    lines: [
      'Thank you for everything you gave this business this year — your trust, your loyalty and your hard work.',
      'May the new year bring you and your loved ones health, peace and prosperity. From all of us at DAN & DOR SOLAR COMPANY LIMITED.',
    ],
  },
]

/**
 * Whether a date falls inside one season.
 *
 * A window may cross the new year, so "between" is two ranges rather
 * than one: December from the 27th, and January to the 7th. Written
 * out because the obvious single comparison is false for every day in
 * December.
 */
const covers = (season, month, day) => {
  if (season.from.month === season.to.month) {
    return month === season.from.month && day >= season.from.day && day <= season.to.day
  }
  if (month === season.from.month && day >= season.from.day) return true
  if (month === season.to.month && day <= season.to.day) return true
  return false
}

/** The season today falls in, or null for an ordinary day. */
export function seasonOn(now = new Date()) {
  const month = now.getMonth() + 1
  const day = now.getDate()
  return SEASONS.find((s) => covers(s, month, day)) || null
}

export default function SeasonGreeting() {
  const { user } = useAuthStore()
  const season = seasonOn()

  if (!season) return null

  return (
    <div className="px-4 sm:px-6 pt-4 sm:pt-6">
      <div className={`relative overflow-hidden rounded-2xl p-5 sm:p-6 ${season.card}`}>
        {/* A warm light behind the emblem, so the card is not a flat block. */}
        <div
          className="pointer-events-none absolute right-0 top-0 h-full w-56 opacity-20"
          style={{ background: `radial-gradient(circle at 70% 30%, ${season.glow} 0, transparent 60%)` }}
        />
        {/* Hidden from a screen reader: it is decoration, and the name of
            an emoji read aloud before the greeting is noise. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-4 sm:right-6 top-1/2 -translate-y-1/2
                     text-[44px] sm:text-[62px] leading-none select-none"
        >
          {season.emoji}
        </div>

        <p className={`font-black text-[10px] tracking-[0.2em] uppercase ${season.kicker}`}>
          {new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
        </p>
        {/* pr- on every line: the emblem sits on the right, and a long
            name ran under it on a phone — "Merry Christmas, lawrenc🎄". */}
        <p className="text-white font-black text-[22px] sm:text-[26px] leading-tight mt-1 pr-20 sm:pr-24">
          {season.greeting}{user?.username ? `, ${user.username}` : ''}
        </p>
        <div className={`font-semibold text-[12.5px] sm:text-[13px] mt-1.5 max-w-xl pr-20 sm:pr-24
                         space-y-1.5 ${season.body}`}>
          {season.lines.map((line) => <p key={line}>{line}</p>)}
        </div>
      </div>
    </div>
  )
}
