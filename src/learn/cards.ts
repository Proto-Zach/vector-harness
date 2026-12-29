import type { Card, Grade } from './types.js'

// When a flashcard comes back. Pure and shared: the service stores the result,
// and the window shows it on the buttons before one is pressed.

const minute = 60 * 1000
const day = 24 * 60 * minute
const maxInterval = 365
const minEase = 1.3

export const newEase = 2.5
export const againAfter = 10 * minute

// interval is in days, and 0 until the card is first remembered. ease is what a
// remembered card's interval grows by.
export function graded(c: Card, grade: Grade, now: number): Card {
  const base = { ...c, reviewed: now }
  if (grade === 'again')
    return { ...base, interval: 0, ease: Math.max(minEase, c.ease - 0.2), due: now + againAfter }
  const ease = Math.max(minEase, c.ease + (grade === 'hard' ? -0.15 : grade === 'easy' ? 0.15 : 0))
  const next = !c.interval
    ? { hard: 1, good: 2, easy: 5 }[grade]
    : c.interval * (grade === 'hard' ? 1.2 : grade === 'easy' ? ease * 1.3 : ease)
  // Always at least a day longer, so a short interval can't get stuck.
  const interval = Math.min(maxInterval, Math.max(c.interval ? c.interval + 1 : 1, Math.round(next)))
  return { ...base, interval, ease, due: now + interval * day }
}

export function pause(c: Card, grade: Grade): string {
  if (grade === 'again') return '10 min'
  const days = graded(c, grade, 0).interval
  if (days < 30) return days === 1 ? '1 day' : `${days} days`
  if (days >= maxInterval) return '1 year'
  const months = Math.round(days / 30.4)
  return months === 1 ? '1 month' : `${months} months`
}
