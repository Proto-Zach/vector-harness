import { DatabaseSync } from 'node:sqlite'
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { nextOccurrence, Scheduler } from './schedule.js'

const daily = {
  project: 'one',
  title: 'Notes',
  model: 'demo',
  prompt: 'Write notes.',
  cadence: 'daily' as const,
  time: '09:00',
  weekday: 1,
  minutes: 5,
}
test('next occurrences preserve wall-clock time and always advance', () => {
  const monday = new Date(2026, 0, 5, 9).getTime()
  assert.equal(nextOccurrence(daily, monday - 1), monday)
  assert.equal(nextOccurrence(daily, monday), new Date(2026, 0, 6, 9).getTime())
  assert.equal(nextOccurrence({ ...daily, cadence: 'weekly' }, monday), new Date(2026, 0, 12, 9).getTime())
  assert.equal(nextOccurrence({ ...daily, cadence: 'interval' }, monday), monday + 300000)
})
test('project schedules dispatch once, can pause, run manually or be removed', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let now = new Date(2026, 0, 5, 8, 59, 50).getTime()
  const runs: string[][] = []
  const scheduler = new Scheduler(
    db,
    (...args) => runs.push(args),
    () => {},
    () => now,
  )
  const [job] = scheduler.handle('scheduleCreate', daily)
  assert.deepEqual(scheduler.handle('scheduleList', { project: 'two' }), [])
  assert.throws(() => scheduler.handle('scheduleRun', { ...job, project: 'two' }))
  now += 15000
  scheduler.tick()
  scheduler.tick()
  assert.deepEqual(runs, [['one', 'demo', 'Write notes.', 'Notes']])
  assert.equal(scheduler.handle('scheduleToggle', job)[0].paused, true)
  assert.equal(scheduler.handle('scheduleRun', job)[0].paused, true)
  assert.equal(runs.length, 2)
  assert.equal(scheduler.handle('scheduleToggle', job)[0].paused, false)
  assert.deepEqual(scheduler.handle('scheduleDelete', job), [])
  assert.throws(() => scheduler.handle('scheduleCreate', { ...daily, minutes: 0 }))
})
test('skips missed work after sleep or relaunch and pauses when dispatch fails', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let now = Date.now(),
    runs = 0
  const make = () =>
    new Scheduler(
      db,
      () => {
        runs++
        throw Error('Offline')
      },
      () => {},
      () => now,
    )
  const scheduler = make()
  const [job] = scheduler.handle('scheduleCreate', { ...daily, cadence: 'interval' })
  now += 300000
  scheduler.tick()
  now += 300000
  const reopened = make()
  reopened.tick()
  assert.equal(runs, 0)
  const [failed] = reopened.handle('scheduleRun', job)
  assert.equal(failed.error, 'Offline')
  assert.equal(failed.paused, true)
})
