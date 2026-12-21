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
  assert.equal(cards[0].title, 'Bug: Export button does nothing')
  assert.match(cards[0].description, new RegExp('Feedback #' + item.id + '\\b'))
  assert.match(cards[0].description, /It worked yesterday\./)
  assert.match(cards[0].description, /focused panel slicer/)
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

test('the view no longer carries a bug inbox', (t) => {
  const { db, lab } = setup()
  t.after(() => db.db.close())
  const engine = engineFor(db)
  engine.chosen = lab.id
  engine.incidents.record('agent', 'read', 'Restricted path')
  assert.equal('incidents' in engine.view(), false)
})
