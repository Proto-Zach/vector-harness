import test from 'node:test'
import assert from 'node:assert/strict'
import { Store, project } from './store.js'
import { Tools } from './tools.js'
import { tmpdir } from 'node:os'
import { Engine } from './engine.js'

test('a real failed agent operation files one sanitized card on the Lab board', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.db.close())
  const p = project(tmpdir(), 'Other')
  const lab = project(process.cwd(), 'Vector Lab')
  lab.lab = true
  db.save(p)
  db.save(lab)
  const engine = new Engine(
    db,
    new Tools(tmpdir()),
    () => {},
    async () => {
      throw Error('Restricted path private-folder')
    },
    // Scripted replies use the legacy loop, never a real provider.
    null,
  )
  engine.chosen = p.id
  await engine.run(p, p.threads[0], 'private message')
  await engine.run(p, p.threads[0], 'retry')
  assert.equal(engine.incidents.list()[0].count, 2)
  assert.equal(engine.kanban.list(p.id).length, 0)
  const cards = engine.kanban.list(lab.id)
  assert.equal(cards.length, 1)
  assert.match(cards[0].title, /Project path rejected/)
  assert.match(cards[0].description, /Occurrences: 2\b/)
  assert.doesNotMatch(cards[0].title + cards[0].description, /private-folder|private message/)
  // Failures inside the Lab itself are not captured, so it can't file about itself.
  engine.chosen = lab.id
  await engine.run(lab, lab.threads[0], 'lab work')
  assert.equal(engine.incidents.list()[0].count, 2)
  assert.equal(engine.kanban.list(lab.id).length, 1)
})
