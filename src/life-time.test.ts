import { strict as assert } from 'node:assert'
import test from 'node:test'
import { addDays, ago, clockOf, dayOf, instant } from './life/time.js'

test('a day and time become the right moment in the site’s time zone', () => {
  assert.equal(instant('2026-01-15', '07:30', 'Europe/London'), '2026-01-15T07:30:00.000Z')
  assert.equal(instant('2026-07-15', '07:30', 'Europe/London'), '2026-07-15T06:30:00.000Z')
  assert.equal(instant('2026-07-15', '20:00', 'America/Los_Angeles'), '2026-07-16T03:00:00.000Z')
  assert.equal(instant('2026-07-15', '00:15', 'Asia/Kolkata'), '2026-07-14T18:45:00.000Z')
  assert.equal(dayOf('2026-07-15T23:30:00Z', 'Europe/London'), '2026-07-16')
  assert.equal(clockOf('2026-07-15T23:00:00Z', 'Europe/London'), '00:00')
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
})

test('times around a clock change survive the trip, and a skipped one moves on an hour', () => {
  const days = {
    'Europe/London': ['2026-03-29', '2026-10-25'],
    'America/New_York': ['2026-03-08', '2026-11-01'],
  }
  const skipped = { 'Europe/London': '01', 'America/New_York': '02' }
  for (const [zone, [spring, autumn]] of Object.entries(days))
    for (const day of [spring, autumn])
      for (let h = 0; h < 24; h++) {
        const hour = String(h).padStart(2, '0')
        const gap = day === spring && skipped[zone as keyof typeof skipped] === hour
        const at = instant(day, hour + ':30', zone)
        assert.equal(dayOf(at, zone), day)
        assert.equal(clockOf(at, zone), gap ? `0${h + 1}:30` : hour + ':30', `${zone} ${day} ${hour}`)
      }
})

test('ages read as words', () => {
  const now = Date.now()
  const texts = [0, 5, 61, 180, 1500, 4400].map((m) => ago(now - m * 60_000, now))
  assert.deepEqual(texts, ['just now', '5 min ago', 'an hour ago', '3 hours ago', 'yesterday', '3 days ago'])
})
