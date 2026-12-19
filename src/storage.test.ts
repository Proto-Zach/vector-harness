import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Store, project, thread, msg } from './store.js'

function folder(t: import('node:test').TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'vector-storage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, file: join(dir, 'workspace.sqlite') }
}
const count = (db: DatabaseSync, sql: string) => Number(Object.values(db.prepare(sql).get()!)[0])

test('a schema 1 database moves its history into message rows on open', (t) => {
  const { dir, file } = folder(t)
  const p = project(dir, 'Old')
  p.threads[0].messages = [msg('user', 'hello'), msg('agent', 'hi there', { model: 'codex' })]
  const worker = thread('Worker', 'claude')
  worker.messages = [msg('handoff', 'task'), msg('user', 'picture', { image: 'data:image/png;base64,AAAA' })]
  worker.state = 'Working'
  p.threads.push(worker)
  // Write the old layout directly: everything inside the project row.
  const raw = new DatabaseSync(file)
  raw.exec('CREATE TABLE projects(id TEXT PRIMARY KEY, data TEXT)')
  raw.prepare('INSERT INTO projects VALUES (?,?)').run(p.id, JSON.stringify(p))
  raw.close()

  const store = new Store(file)
  const loaded = store.projects.get(p.id)!
  assert.deepEqual(
    loaded.threads.map((x) => x.messages.map((m) => m.text)),
    [
      ['hello', 'hi there'],
      ['task', 'picture'],
    ],
  )
  assert.equal(loaded.threads[1].state, 'Interrupted')
  assert.equal(loaded.updated, p.updated, 'migration is not an edit')
  assert.equal(count(store.db, 'SELECT count(*) FROM messages'), 4)
  assert.doesNotMatch(String(store.db.prepare('SELECT data FROM projects').get()!.data), /hello|AAAA/)
  assert.equal(count(store.db, 'PRAGMA user_version'), 2)
  store.db.close()

  const again = new Store(file)
  assert.deepEqual(again.projects.get(p.id)!.threads[1].messages[1].image, 'data:image/png;base64,AAAA')
  assert.equal(count(again.db, 'SELECT count(*) FROM messages'), 4)
  again.db.close()
})

test('saving writes only new messages and keeps the project row small', (t) => {
  const { dir, file } = folder(t)
  const store = new Store(file)
  const p = project(dir, 'New')
  const lead = p.threads[0]
  store.save(p)
  for (let i = 0; i < 200; i++) {
    lead.messages.push(msg('user', 'message ' + i + ' ' + 'x'.repeat(500)))
    store.save(p)
  }
  assert.equal(count(store.db, 'SELECT count(*) FROM messages'), 200)
  const row = String(store.db.prepare('SELECT data FROM projects').get()!.data)
  assert.ok(row.length < 1000, 'project row stays small: ' + row.length)
  store.db.close()
  const reopened = new Store(file)
  const texts = reopened.projects.get(p.id)!.threads[0].messages.map((m) => m.text.split(' ')[1])
  assert.deepEqual(texts, [...Array(200).keys()].map(String))
  reopened.db.close()
})

test('a replaced history is rewritten instead of mixed with old rows', (t) => {
  const { dir, file } = folder(t)
  const store = new Store(file)
  const p = project(dir, 'Replace')
  const lead = p.threads[0]
  lead.messages.push(msg('user', 'a'), msg('agent', 'b'), msg('user', 'c'))
  store.save(p)
  lead.messages = [msg('user', 'fresh')]
  store.save(p)
  lead.messages.push(msg('agent', 'reply'))
  store.save(p)
  store.db.close()
  const reopened = new Store(file)
  assert.deepEqual(
    reopened.projects.get(p.id)!.threads[0].messages.map((m) => m.text),
    ['fresh', 'reply'],
  )
  reopened.db.close()
})
