import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, project, thread, msg } from './store.js'
import { Engine } from './engine.js'
import { Tools } from './tools.js'

// Regression: large tool results must not push a worker's original
// assignment out of the prompt once the user has replied in the thread.
test('worker prompt keeps the originating handoff after large tool results and a later reply', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'vector-context-'))
  const root = join(folder, 'project')
  mkdirSync(root)
  const store = new Store(join(folder, 'workspace.sqlite'))
  const tools = new Tools(join(folder, 'profiles'))
  t.after(async () => {
    await tools.cleanup()
    store.db.close()
    rmSync(folder, { recursive: true, force: true })
  })
  const p = project(root, 'Synthetic')
  const w = thread('Investigate synthetic report', 'codex')
  p.threads.push(w)
  const assignment = 'SYNTHETIC ORIGINAL ASSIGNMENT'
  w.messages.push(msg('handoff', assignment, { thread: p.threads[0].id }))
  for (let i = 0; i < 3; i++) w.messages.push(msg('tool', String(i).repeat(30000)))
  w.messages.push(msg('agent', 'Question for you: which one?'))
  store.save(p)
  let seen = ''
  const app = new Engine(
    store,
    tools,
    () => {},
    async (_m, _s, prompt) => {
      seen = prompt
      return 'checked'
    },
    null,
  )
  assert.equal(await app.run(p, w, 'short reply'), 'checked')
  const items = JSON.parse(seen.substring(seen.indexOf('\n') + 1))
  assert.equal(items.at(-1).content, 'short reply')
  assert.ok(seen.includes(assignment), 'original handoff was dropped from the prompt')
  assert.ok(seen.length < 83000)
})
