import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { Store, project } from './store.js'
import { Tools } from './tools.js'
import { Engine } from './engine.js'
import { Incidents } from './incidents.js'
import { Feedback } from './feedback.js'
import { Board } from './board.js'

function engineFor(db: Store) {
  return new Engine(db, new Tools(tmpdir()), () => {}, async () => 'ok', null)
}
function setup(withLab = true) {
  const db = new Store(':memory:')
  const work = project(tmpdir(), 'Work')
  db.save(work)
  const lab = project(process.cwd(), 'Vector Lab')
  lab.lab = true
  if (withLab) db.save(lab)
  return { db, work, lab }
}
const report = { kind: 'bug', message: 'Export button does nothing\nIt worked yesterday.' }

test('a captured error becomes one Backlog card on the Lab board and repeats update it', (t) => {
  const { db, lab, work } = setup()
  t.after(() => db.db.close())
  const engine = engineFor(db)
  engine.incidents.record('agent', 'read', 'Restricted path private-folder')
  let cards = engine.kanban.list(lab.id)
  assert.equal(cards.length, 1)
  assert.equal(cards[0].column, 'backlog')
  assert.equal(cards[0].title, 'Error: Project path rejected in agent · read')
  assert.match(cards[0].description, /error capture/)
  assert.match(cards[0].description, /Occurrences: 1\b/)
  assert.doesNotMatch(cards[0].description, /private-folder/)
  assert.equal(engine.kanban.list(work.id).length, 0)

  engine.incidents.record('agent', 'read', 'Restricted path')
  cards = engine.kanban.list(lab.id)
  assert.equal(cards.length, 1, 'a repeat updates the existing card')
  assert.match(cards[0].description, /Occurrences: 2\b/)

  // A card the user finished or deleted stays closed until the error recurs.
  engine.kanban.pr(lab.id, cards[0].id, 'https://github.com/o/r/pull/1', 'user')
  engine.kanban.move(lab.id, cards[0].id, 'merged')
  engine.fileLab()
  assert.equal(engine.kanban.list(lab.id).length, 1)
  engine.incidents.record('agent', 'read', 'Restricted path')
  cards = engine.kanban.list(lab.id)
  assert.equal(cards.length, 2)
  assert.equal(cards[1].column, 'backlog')
  engine.kanban.remove(lab.id, cards[1].id)
  engine.fileLab()
  assert.equal(engine.kanban.list(lab.id).length, 1)
  engine.incidents.record('agent', 'read', 'Restricted path')
  assert.equal(engine.kanban.list(lab.id).length, 2)
})

test('a feedback report becomes a Backlog card with the full report', (t) => {
  const { db, lab } = setup()
  t.after(() => db.db.close())
  const engine = engineFor(db)
  const item = engine.feedback.submit({ ...report, context: { panel: 'slicer' } })
  const cards = engine.kanban.list(lab.id)
  assert.equal(cards.length, 1)
  assert.equal(cards[0].column, 'backlog')
  assert.equal(cards[0].title, 'Feedback #' + item.id + ': Bug')
  assert.match(cards[0].description, new RegExp('Feedback #' + item.id + '\\b'))
  assert.match(cards[0].description, /It worked yesterday\./)
  assert.match(cards[0].description, /focused panel slicer/)
  // Window errors and recent views stay out of the card (privacy).
  const withErrors = engine.feedback.submit({ kind: 'bug', message: 'Hi', context: { errors: ['TypeError at C:/secret'], recent: ['Settings'] } })
  const errCard = engine.kanban.list(lab.id).find((c) => c.title === 'Feedback #' + withErrors.id + ': Bug')!
  assert.doesNotMatch(errCard.description, /TypeError|secret/)
  engine.kanban.remove(lab.id, errCard.id)
  assert.equal(engine.feedback.get(item.id)!.card, cards[0].id)
  // Long reports fit the card limits.
  engine.feedback.submit({ kind: 'idea', message: 'x'.repeat(4000), context: { errors: Array(10).fill('e'.repeat(300)) } })
  const long = engine.kanban.list(lab.id)[1]
  assert.ok(long.title.length <= 200)
  assert.ok(long.description.length <= 8000)
  assert.match(long.description, /Feedback #\d+/)
})

test('opening files existing errors and open reports once, including from an old database', (t) => {
  const { db, lab } = setup(false)
  t.after(() => db.db.close())
  // An old incidents table without the card link keeps its rows.
  db.db.exec(
    'CREATE TABLE incidents (id INTEGER PRIMARY KEY AUTOINCREMENT, area TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, count INTEGER NOT NULL, last INTEGER NOT NULL, sequence INTEGER NOT NULL, UNIQUE(area,kind,source))',
  )
  db.db.prepare("INSERT INTO incidents(area,kind,source,count,last,sequence) VALUES('desktop','Unclassified error','send',4,1,1)").run()
  const fb = new Feedback(db.db)
  const open = fb.submit(report)
  const closed = fb.submit({ kind: 'idea', message: 'Done already' })
  fb.setStatus(closed.id, 'resolved')
  // No Lab yet: errors and reports are kept, nothing is filed.
  const first = engineFor(db)
  first.incidents.record('agent', 'read', 'ENOENT')
  assert.equal(first.incidents.list().length, 2)
  db.save(lab)
  engineFor(db)
  const cards = new Board(db.db).list(lab.id)
  assert.equal(cards.length, 3)
  assert.ok(cards.some((c) => c.title === 'Error: Unclassified error in desktop · send' && /Occurrences: 4\b/.test(c.description)))
  assert.ok(cards.some((c) => c.description.includes('Feedback #' + open.id)))
  assert.ok(!cards.some((c) => c.description.includes('Done already')))
  engineFor(db)
  assert.equal(new Board(db.db).list(lab.id).length, 3, 'running it again adds nothing')
  assert.equal(new Incidents(db.db).list().length, 2)
})

test('refiling keeps user notes and rewrites only the generated section when the count changes', (t) => {
  const { db, lab } = setup()
  t.after(() => db.db.close())
  const engine = engineFor(db)
  engine.incidents.record('agent', 'read', 'Restricted path')
  const card = engine.kanban.list(lab.id)[0]
  engine.kanban.update(lab.id, card.id, { description: 'My note above.\n\n' + card.description + '\n\nMy note below.' })
  engine.fileLab()
  let now = engine.kanban.get(lab.id, card.id)!
  assert.match(now.description, /My note above\.[\s\S]*Occurrences: 1\b[\s\S]*My note below\./)
  engine.kanban.update(lab.id, card.id, { description: 'Only my words.' })
  engine.fileLab()
  assert.equal(engine.kanban.get(lab.id, card.id)!.description, 'Only my words.', 'no rewrite without a new occurrence')
  engine.incidents.record('agent', 'read', 'Restricted path')
  now = engine.kanban.get(lab.id, card.id)!
  assert.match(now.description, /^Only my words\.\n\n[\s\S]*Occurrences: 2\b/)
  engine.kanban.update(lab.id, card.id, { description: 'A ' + now.description + ' Z' })
  engine.incidents.record('agent', 'read', 'Restricted path')
  now = engine.kanban.get(lab.id, card.id)!
  assert.match(now.description, /^A Only my words[\s\S]*Occurrences: 3\b[\s\S]* Z$/)
  assert.doesNotMatch(now.description, /Occurrences: 2\b/)
})

test('a card and its source link are written in one transaction', (t) => {
  const { db, lab } = setup()
  t.after(() => db.db.close())
  const engine = engineFor(db)
  const link = engine.incidents.link.bind(engine.incidents)
  engine.incidents.link = () => {
    throw Error('crash')
  }
  engine.incidents.record('agent', 'read', 'Restricted path')
  assert.equal(engine.kanban.list(lab.id).length, 0, 'no orphan card after a failed link')
  engine.incidents.link = link
  engine.fileLab()
  engine.fileLab()
  assert.equal(engine.kanban.list(lab.id).length, 1)
})

test('a worker on a report card takes over the report, by manual start and by delegation', (t) => {
  const { db, lab } = setup()
  t.after(() => db.db.close())
  const engine = engineFor(db)
  const a = engine.feedback.submit(report)
  const b = engine.feedback.submit({ kind: 'idea', message: 'Second' })
  const p = engine.all().find((x) => x.lab)!
  const [ca, cb] = engine.kanban.list(lab.id)
  const id = engine.kanban.start(engine, p, ca.id, undefined, () => {})
  assert.equal(engine.feedback.get(a.id)!.thread, id)
  assert.equal(engine.feedback.get(a.id)!.status, 'investigating')
  // Delegation links the worker through the same Board.link.
  const child = { ...p.threads[0], id: 'worker-b', title: 'w', messages: [] } as any
  engine.kanban.link(p, child, cb.id, p.threads[0].id)
  assert.equal(engine.feedback.get(b.id)!.thread, 'worker-b')
})

test('closing a report blocks its card, reopening unblocks it, deleting a card stops refiling until reopened', (t) => {
  const { db, lab } = setup()
  t.after(() => db.db.close())
  const engine = engineFor(db)
  const p = engine.all().find((x) => x.lab)!
  const a = engine.feedback.submit(report)
  const card = engine.kanban.list(lab.id)[0]
  engine.feedback.setStatus(a.id, 'resolved')
  assert.match(engine.kanban.get(lab.id, card.id)!.blocked ?? '', /resolved/)
  assert.equal(engine.kanban.eligible(engine, p).length, 0)
  engine.feedback.setStatus(a.id, 'new')
  assert.equal(engine.kanban.get(lab.id, card.id)!.blocked, undefined)
  engine.kanban.remove(lab.id, card.id)
  assert.equal(engine.feedback.get(a.id)!.card, undefined)
  engine.fileLab()
  assert.equal(engine.kanban.list(lab.id).length, 0, 'a deleted card is not filed again')
  engine.feedback.setStatus(a.id, 'declined')
  engine.feedback.setStatus(a.id, 'new')
  assert.equal(engine.kanban.list(lab.id).length, 1, 'reopening files it again')
})

test('incidents linked to cards survive retention, so a recurrence updates the same card', (t) => {
  const { db, lab } = setup()
  t.after(() => db.db.close())
  const engine = engineFor(db)
  engine.incidents.record('agent', 'read', 'Restricted path')
  db.db.exec('UPDATE incidents SET sequence=0')
  for (let n = 0; n < 45; n++) db.db.prepare("INSERT INTO incidents(area,kind,source,count,last,sequence) VALUES('agent','k" + n + "','read',1,1,?)").run(n + 1)
  engine.incidents.record('agent', 'write', 'Restricted path')
  engine.incidents.record('agent', 'read', 'Restricted path')
  assert.equal(engine.kanban.list(lab.id).filter((c) => c.title === 'Error: Project path rejected in agent · read').length, 1)
})

test('legacy reports with a Lab thread keep it on their new card', (t) => {
  const { db, lab } = setup(false)
  t.after(() => db.db.close())
  const fb = new Feedback(db.db)
  const item = fb.submit(report)
  fb.link(item.id, lab.id, lab.threads[0].id)
  db.save(lab)
  const engine = engineFor(db)
  const card = engine.kanban.list(lab.id)[0]
  assert.equal(card.column, 'progress')
  assert.deepEqual(card.threads, [lab.threads[0].id])
  assert.equal(engine.all().find((x) => x.lab)!.threads[0].card, card.id)
})

test('the view no longer carries a bug inbox', (t) => {
  const { db, lab } = setup()
  t.after(() => db.db.close())
  const engine = engineFor(db)
  engine.chosen = lab.id
  engine.incidents.record('agent', 'read', 'Restricted path')
  assert.equal('incidents' in engine.view(), false)
})
