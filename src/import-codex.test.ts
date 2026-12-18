import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { codexProjects } from './import-codex.js'

// Every fixture lives inside a fresh synthetic profile, never the user's Codex store.
function fixture(t: TestContext) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vector-import-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 2 }))
  const dir = path.join(home, '.codex')
  const file = path.join(dir, 'state_5.sqlite')
  const global = path.join(dir, '.codex-global-state.json')
  const one = path.join(home, 'one'),
    two = path.join(home, 'two')
  for (const f of [path.join(dir, 'sessions'), one, two]) mkdirSync(f, { recursive: true })
  return { home, dir, file, global, one, two }
}

test('Codex maps aliases and multiple roots, excluding ephemeral or unrelated rows', async (t) => {
  const { home, dir, file, global, one, two } = fixture(t)
  writeFileSync(
    global,
    JSON.stringify({
      'local-projects': { legacy: { name: 'Older name', rootPaths: [one, two] } },
      'app-server-project-id-by-legacy-project-id-by-host': { local: { legacy: 'project' } },
      'thread-project-assignments': { assigned: { projectKind: 'local', projectId: 'legacy' } },
      'projectless-thread-ids': ['loose'],
    }),
  )
  const db = new DatabaseSync(file)
  db.exec(
    "CREATE TABLE projects(id,name,position);INSERT INTO projects VALUES('project','Design',0);CREATE TABLE project_roots(project_id,path,position);CREATE TABLE threads(id,project_id,cwd,updated_at,archived,source,ephemeral);CREATE TABLE thread_spawn_edges(child_thread_id);INSERT INTO thread_spawn_edges VALUES('child')",
  )
  const root = db.prepare("INSERT INTO project_roots VALUES('project',?,?)")
  root.run(one, 0)
  root.run(two, 1)
  const row = db.prepare('INSERT INTO threads VALUES(?,?,?,1700000000,?,?,?)')
  row.run('assigned', null, home, 0, 'vscode', 0)
  row.run('subfolder', 'project', path.join(two, 'docs'), 0, 'cli', 0)
  row.run('loose', null, one, 0, 'vscode', 0)
  row.run('old', 'project', one, 1, 'cli', 0)
  row.run('temp', 'project', one, 0, 'cli', 1)
  row.run('auto', null, one, 0, 'exec', 0)
  row.run('delegated', 'project', one, 0, '{"subagent":{}}', 0)
  row.run('child', 'project', one, 0, 'cli', 0)
  row.run('scratch', null, dir, 0, 'cli', 0)
  db.close()
  const before = readFileSync(file)
  const result = await codexProjects(home)
  assert.equal(result.length, 2)
  assert.equal(result[0].name, 'Design')
  assert.deepEqual(
    result.map((p) => p.root),
    [one, two],
  )
  assert.deepEqual(
    result.map((p) => p.chats.map((c) => c.key)),
    [['codex:assigned'], ['codex:subfolder']],
  )
  assert.deepEqual(readFileSync(file), before)
  const history = new DatabaseSync(path.join(dir, 'thread_history_1.sqlite'))
  history.exec('CREATE TABLE thread_items (thread_id,item_json,item_type,created_at_ms,rollout_ordinal)')
  let n = 0
  const add = (item: Record<string, string | object>) =>
    history
      .prepare("INSERT INTO thread_items VALUES ('assigned',?,?,1700000000000,?)")
      .run(JSON.stringify(item), String(item.type), ++n)
  add({
    type: 'userMessage',
    content: [
      { type: 'text', text: 'question' },
      { type: 'image', url: 'hidden' },
    ],
  })
  add({ type: 'reasoning', text: 'hidden' })
  add({ type: 'agentMessage', text: 'hidden', phase: 'commentary' })
  add({ type: 'agentMessage', text: 'answer', phase: 'final_answer' })
  history.close()
  assert.deepEqual(await result[0].chats[0].read(), [
    { role: 'user', text: 'question', at: 1700000000000 },
    { role: 'agent', text: 'answer', at: 1700000000000 },
  ])
})

test('Codex CLI fallback is limited to matched session files and plain text events', async (t) => {
  const { home, dir, file, global, one } = fixture(t)
  writeFileSync(
    global,
    JSON.stringify({
      'local-projects': { missing: { name: 'No folder', rootPaths: [path.join(home, 'missing')] } },
    }),
  )
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE threads(id,source,cwd,rollout_path)')
  const row = db.prepare("INSERT INTO threads VALUES(?,'cli',?,?)")
  const log = path.join(dir, 'sessions', 'rollout-123.jsonl')
  const outside = path.join(home, 'rollout-456.jsonl')
  row.run('123', one, log)
  row.run('456', one, outside)
  row.run('789', one, log)
  db.close()
  const events =
    [
      { type: 'event_msg', payload: { type: 'user_message', message: 'ask' } },
      { type: 'event_msg', payload: { type: 'agent_message', message: 'skip', phase: 'commentary' } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', text: 'skip' } },
      { type: 'event_msg', payload: { type: 'agent_message', message: 'reply' } },
    ]
      .map((e) => JSON.stringify(e))
      .join('\n') + '\n'
  writeFileSync(log, events)
  writeFileSync(outside, events)
  const projects = await codexProjects(home)
  assert.equal(projects.length, 2)
  assert.equal(projects.find((p) => p.name === 'No folder')?.root, undefined)
  const chats = projects.find((p) => p.root === one)!.chats
  const lines = (id: string) => chats.find((c) => c.key === 'codex:' + id)!.read()
  assert.deepEqual(
    (await lines('123')).map((m) => m.text),
    ['ask', 'reply'],
  )
  assert.deepEqual(await lines('456'), [])
  assert.deepEqual(await lines('789'), [])
})
