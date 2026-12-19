import test from 'node:test'
import assert from 'node:assert/strict'
import { Store, project, msg } from './store.js'
import { Tools } from './tools.js'
import { tmpdir } from 'node:os'
import { Engine } from './engine.js'
import { nextIncident, investigate } from './maintenance.js'

test('a real failed agent operation generates one sanitized, isolated lab investigation', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.db.close())
  const p = project(tmpdir(), 'Other')
  const lab = project(process.cwd(), 'Vector Lab')
  lab.lab = lab.watch = true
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
  assert.equal(engine.view().incidents, undefined)
  engine.chosen = lab.id
  const incidents = engine.view().incidents!
  assert.equal(incidents.length, 1)
  assert.equal(incidents[0].count, 2)
  const item = nextIncident(lab, incidents)!
  assert.equal(item.kind, 'Project path rejected')
  let task: Promise<string> | undefined
  investigate(lab, item, (child, prompt) => {
    assert.doesNotMatch(prompt, /private-folder|private message/)
    task = engine.run(lab, child, prompt)
  })
  await task
  assert.equal(engine.incidents.list()[0].count, 2)
  assert.equal(nextIncident(lab, incidents, Date.now() + 600000), undefined)
  assert.equal(engine.view().project!.threads[0].messages[0].thread, lab.threads[1].id)
  engine.incidents.resolve(item.id)
  engine.incidents.record('agent', 'run', 'Restricted path')
  assert.notEqual(engine.incidents.list()[0].id, item.id)
  assert.equal(nextIncident(lab, engine.incidents.list()), undefined)
  assert.ok(nextIncident(lab, engine.incidents.list(), Date.now() + 600000))
  lab.watch = false
  assert.equal(nextIncident(lab, engine.incidents.list(), Date.now() + 600000), undefined)
})
test('lab does not overwrite active work and a failed launch leaves no stray thread', () => {
  const lab = project(process.cwd(), 'Vector Lab')
  lab.lab = lab.watch = true
  const item = { id: 4, area: 'agent', kind: 'Missing file', source: 'read', count: 1, last: Date.now() }
  assert.throws(() =>
    investigate(lab, item, () => {
      throw Error('missing model')
    }),
  )
  assert.equal(lab.threads.length, 1)
  investigate(lab, item, (child, text) => {
    child.state = 'Waiting on you'
    child.messages.push(msg('user', text))
  })
  assert.throws(() => investigate(lab, item, () => {}), /Finish/)
  assert.equal(nextIncident(lab, [{ ...item, id: 5 }], Date.now() + 600000), undefined)
})
