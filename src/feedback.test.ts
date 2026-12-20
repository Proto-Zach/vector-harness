import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { Store, project, msg } from './store.js'
import { Tools } from './tools.js'
import { Engine } from './engine.js'
import { Feedback, checkImage, outcomeOf, feedbackTitle } from './feedback.js'
import { investigateReport, nextIncident, nextReport, reportPrompt } from './maintenance.js'

// Smallest valid headers for each accepted format.
const jpeg = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64')
const png =
  'data:image/png;base64,' +
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]).toString('base64')
const report = (extra: Record<string, unknown> = {}) => ({
  kind: 'bug',
  message: 'Export button does nothing',
  ...extra,
})

test('a report keeps only known context, redacts secrets and checks image bytes', () => {
  const fb = new Feedback(new DatabaseSync(':memory:'))
  const item = fb.submit(
    report({
      priority: 'high',
      blocking: true,
      images: [jpeg, png],
      context: {
        tab: 'Threads',
        panel: 'cad',
        errors: ['request failed token=abc123secret'],
        chat: 'private conversation',
        element: { label: 'Export', value: 'typed text' },
      },
    }),
  )
  assert.equal(item.status, 'new')
  assert.equal(item.images, 2)
  assert.equal(item.blocking, true)
  assert.equal(item.context.panel, 'cad')
  assert.equal((item.context as any).chat, undefined)
  assert.equal((item.context.element as any).value, undefined)
  assert.doesNotMatch(item.context.errors![0], /abc123secret/)
  assert.match(fb.image(item.id, 1), /^data:image\/png;base64,/)
  // The label says JPEG but the bytes decide.
  assert.equal(checkImage(png.replace('image/png', 'image/jpeg')).mime, 'image/png')
  assert.throws(
    () => checkImage('data:image/png;base64,' + Buffer.from('not an image').toString('base64')),
    /not a PNG/,
  )
  assert.throws(() => fb.submit(report({ message: '   ' })), /Describe/)
  assert.throws(() => fb.submit(report({ kind: 'complaint' })))
  assert.throws(() => fb.submit(report({ images: [jpeg, jpeg, jpeg, jpeg] })), /up to 3/)
  assert.equal(feedbackTitle({ message: '\nFirst line\nsecond' }), 'First line')
})

test('reports are rate limited and queued blocking first, then by priority', () => {
  let now = 1_000_000
  const fb = new Feedback(new DatabaseSync(':memory:'), () => now)
  const low = fb.submit(report({ priority: 'low' }))
  const urgent = fb.submit(report({ priority: 'urgent' }))
  const blocking = fb.submit(report({ priority: 'normal', blocking: true }))
  assert.deepEqual(
    fb.queue().map((i) => i.id),
    [blocking.id, urgent.id, low.id],
  )
  for (let i = 3; i < 30; i++) fb.submit(report())
  assert.throws(() => fb.submit(report()), /ten minutes/)
  now += 10 * 60 * 1000 + 1
  assert.ok(fb.submit(report()))
})

test('a report follows its Lab thread and tells the person about answers and questions', () => {
  const fb = new Feedback(new DatabaseSync(':memory:'))
  const lab = project(process.cwd(), 'Vector Lab')
  lab.lab = lab.watch = true
  const item = fb.submit(report())
  let thread!: (typeof lab.threads)[number]
  investigateReport(
    lab,
    item,
    (t) => {
      t.state = 'Working'
      thread = t
    },
    reportPrompt(item, false),
  )
  fb.link(item.id, lab.id, thread.id)
  const find = (id: string) => lab.threads.find((t) => t.id === id)
  assert.equal(thread.feedback, item.id)
  assert.equal(fb.sync(find), false)
  assert.equal(fb.get(item.id)!.status, 'investigating')
  assert.equal(fb.summary().updates.length, 0)

  thread.state = 'Needs reply'
  assert.equal(fb.sync(find), true)
  assert.equal(fb.get(item.id)!.status, 'needs_info')
  assert.equal(fb.summary().attention, 1)

  thread.state = 'Idle'
  thread.messages.push(
    msg('agent', 'Added a regression test and fixed the handler.\n\n**Status: fixed** - tests pass.'),
  )
  fb.sync(find)
  const done = fb.get(item.id)!
  assert.equal(done.status, 'replied')
  assert.equal(done.outcome, 'fixed')
  assert.equal(fb.summary().updates[0].id, item.id)
  fb.seen([item.id])
  assert.equal(fb.summary().updates.length, 0)

  fb.setStatus(item.id, 'resolved')
  thread.state = 'Working'
  fb.sync(find)
  assert.equal(fb.get(item.id)!.status, 'resolved', 'a closed report is left alone')
  fb.setStatus(item.id, 'new')
  assert.equal(fb.get(item.id)!.status, 'replied', 'reopening keeps the thread')
  assert.throws(() => fb.setStatus(item.id, 'investigating'), /Choose/)
  assert.equal(outcomeOf('Status: needs info. Which panel?'), 'needs info')
  assert.equal(outcomeOf('No status line'), undefined)
})

test('the Lab takes reports before captured errors and keeps one investigation at a time', () => {
  const fb = new Feedback(new DatabaseSync(':memory:'))
  const lab = project(process.cwd(), 'Vector Lab')
  lab.lab = lab.watch = true
  const incident = {
    id: 1,
    area: 'agent',
    kind: 'Unclassified error',
    source: 'run',
    count: 3,
    last: Date.now(),
  }
  const item = fb.submit(
    report({ images: [jpeg], context: { panel: 'slicer', element: { label: 'Slice', panel: 'slicer' } } }),
  )
  assert.equal(nextReport(lab, fb.queue(), [incident])?.id, item.id)
  const prompt = reportPrompt(item, true, [incident])
  assert.match(prompt, /Export button does nothing/)
  assert.match(prompt, /focused panel slicer/)
  assert.match(prompt, /"Slice"/)
  assert.match(prompt, /#1 run · Unclassified error/)
  assert.match(prompt, /screenshot is attached/)
  assert.match(prompt, /Status: fixed/)
  // A failed launch leaves no thread behind.
  assert.throws(() =>
    investigateReport(
      lab,
      item,
      () => {
        throw Error('no model')
      },
      prompt,
    ),
  )
  assert.equal(lab.threads.length, 1)
  investigateReport(lab, item, (t) => (t.state = 'Working'), prompt)
  assert.equal(nextReport(lab, fb.queue(), [incident]), undefined)
  assert.equal(nextIncident(lab, [incident]), undefined)
  assert.throws(() => investigateReport(lab, fb.submit(report()), () => {}, prompt), /Finish/)
  lab.watch = false
  lab.threads[1].state = 'Idle'
  assert.equal(nextReport(lab, fb.queue(), [incident], Date.now() + 600000), undefined)
})

test('the engine view carries the feedback summary for the launcher', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.db.close())
  const p = project(tmpdir(), 'Work')
  db.save(p)
  const engine = new Engine(
    db,
    new Tools(tmpdir()),
    () => {},
    async () => 'ok',
    null,
  )
  engine.chosen = p.id
  engine.feedback.submit(report())
  const view = engine.view()
  assert.equal(view.feedback?.open, 1)
  assert.equal(view.feedback?.queued, 1)
  assert.equal(view.feedback?.lab, false)
})
