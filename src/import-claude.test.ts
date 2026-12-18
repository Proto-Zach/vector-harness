import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { claudeProjects } from './import-claude.js'

function fixture(t: TestContext) {
  const home = mkdtempSync(path.join(tmpdir(), 'vector-import-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
  const app = path.join(home, 'AppData', 'Local', 'Claude-Data', 'claude_pzs8sxrjxfjjc')
  const legacy = path.join(
    home,
    'AppData',
    'Local',
    'Packages',
    'Claude_pzs8sxrjxfjjc',
    'LocalCache',
    'Roaming',
    'Claude',
  )
  const cwd = path.join(home, 'Documents', 'Example')
  const cli = path.join(home, '.claude', 'projects')
  const cowork = path.join(app, 'local-agent-mode-sessions', 'account', 'org')
  mkdirSync(cwd, { recursive: true })
  function write(file: string, data: unknown) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data))
  }
  return { home, app, legacy, cli, cwd, cowork, write }
}
const user = (content: string) => ({ type: 'user', message: { role: 'user', content } })
const lines = (...rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n'

test('Cowork spaces import only selected plain conversation content with optional instructions', async (t) => {
  const { home, cwd, cowork, write } = fixture(t)
  write(path.join(cowork, 'spaces.json'), {
    spaces: [{ id: 's1', name: 'Lessons', folders: [{ path: cwd }] }],
  })
  write(path.join(cowork, 'spaces', 's1', 'instructions.md'), 'Keep answers brief.')
  write(path.join(cowork, 'local_one.json'), {
    sessionId: 'local_one',
    cliSessionId: 'chat1',
    spaceId: 's1',
    title: 'Lesson one',
    initialMessage: 'Fallback only',
    systemPrompt: 'Do not copy',
    lastActivityAt: 1_700_000_000_000,
  })
  const transcript = path.join(cowork, 'local_one', '.claude', 'projects', 'sandbox', 'chat1.jsonl')
  write(
    transcript,
    lines(
      user('First question'),
      { type: 'system', message: { content: 'private' } },
      { ...user('internal'), isMeta: true },
      { ...user('worker'), isSidechain: true },
      user('<system-reminder>hidden</system-reminder>'),
      { type: 'user', message: { content: [{ type: 'tool_result', content: 'output' }] } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'hidden' },
            { type: 'text', text: 'First answer' },
            { type: 'tool_use', input: 'ignored' },
          ],
        },
      },
    ),
  )
  const projects = await claudeProjects(home)
  assert.equal(projects.length, 1)
  assert.equal(projects[0].name, 'Lessons')
  assert.equal(projects[0].root, cwd)
  assert.equal(await projects[0].instructions?.(), 'Keep answers brief.')
  assert.equal(projects[0].chats[0].title, 'Lesson one')
  assert.ok(!JSON.stringify(projects).includes('First question'))
  assert.deepEqual(await projects[0].chats[0].read(), [
    { role: 'user', text: 'First question', at: 1_700_000_000_000 },
    { role: 'agent', text: 'First answer', at: 1_700_000_000_000 },
  ])
})

test('packaged app metadata supports folderless projects and safe initial-message fallback', async (t) => {
  const { home, legacy, write } = fixture(t)
  const dir = path.join(legacy, 'local-agent-mode-sessions', 'a', 'b')
  write(path.join(dir, '.project-cache', 'cache1', 'metadata.json'), {
    uuid: 'cache1',
    name: 'Cached',
    description: 'Not project instructions',
  })
  write(path.join(dir, 'spaces.json'), {
    spaces: [{ id: 's', name: 'Local', folders: [], instructions: 'Be specific' }],
  })
  write(path.join(dir, 'local_chat.json'), {
    sessionId: 'local_chat',
    spaceId: 's',
    title: 'Idea',
    initialMessage: 'A question',
    systemPrompt: 'Never import',
  })
  write(path.join(dir, 'local_chat', 'audit.jsonl'), lines(user('Do not read audit logs')))
  const projects = await claudeProjects(home)
  assert.equal(projects.length, 2)
  assert.equal(projects.find((p) => p.name === 'Cached')?.instructions, undefined)
  const local = projects.find((p) => p.name === 'Local')!
  assert.equal(local.root, undefined)
  assert.equal(await local.instructions?.(), 'Be specific')
  assert.deepEqual(await local.chats[0].read(), [{ role: 'user', text: 'A question', at: 0 }])
})

test('Code desktop and CLI metadata merge by real folder and CLI session id', async (t) => {
  const { home, app, cli, cwd, write } = fixture(t)
  const dir = path.join(app, 'claude-code-sessions', 'a', 'b')
  const desktop = { sessionId: 'local_1', cliSessionId: 'main', originCwd: cwd, title: 'Session title' }
  write(path.join(dir, 'local_1.json'), desktop)
  write(path.join(cli, 'example', 'main.jsonl'), lines({ ...user('One'), cwd, sessionId: 'main' }))
  write(path.join(cli, 'example', 'extra.jsonl'), lines({ ...user('Two'), cwd, sessionId: 'extra' }))
  write(path.join(cli, 'example', 'sessions-index.json'), {
    entries: [{ sessionId: 'extra', projectPath: cwd, summary: 'Extra', modified: '2026-10-22T00:00:00Z' }],
  })
  write(path.join(cli, 'example', 'unindexed.jsonl'), lines({ ...user('Three'), cwd }))
  write(path.join(cwd, 'CLAUDE.md'), 'Repository instructions')
  const [project, other] = await claudeProjects(home)
  assert.equal(other, undefined)
  assert.equal(project.root, cwd)
  assert.equal(await project.instructions?.(), 'Repository instructions')
  assert.deepEqual(project.chats.map((chat) => chat.title).sort(), [
    'Claude conversation',
    'Extra',
    'Session title',
  ])
  assert.equal((await project.chats[0].read())[0].text, 'Two')
  assert.deepEqual(
    (await claudeProjects(home))[0].chats.map((c) => c.key),
    project.chats.map((c) => c.key),
  )
})

test('skips temporary, nested agent, malformed, linked, and protected sources', async (t) => {
  const { home, cwd, cli, cowork, write } = fixture(t)
  for (const folder of ['temp', 'no-session', 'subagents']) {
    write(path.join(cli, folder, 'ignored.jsonl'), lines({ ...user('test'), cwd }))
  }
  write(path.join(cli, 'example', 'main', 'subagents', 'child.jsonl'), lines({ ...user('test'), cwd }))
  write(path.join(cli, 'example', 'agent-child.jsonl'), lines({ ...user('test'), cwd }))
  write(path.join(cli, 'example', 'private.jsonl'), lines({ ...user('test'), cwd: path.join(home, '.ssh') }))
  write(path.join(cowork, 'local_missing.json'), 'malformed')
  write(path.join(cowork, 'local_child.json'), {
    sessionId: 'local_child',
    parentSessionId: 'x',
    initialMessage: 'skip',
  })
  write(path.join(cowork, 'local_hidden.json'), {
    sessionId: 'local_hidden',
    cwd: path.join(home, 'tmp'),
    initialMessage: 'skip',
  })
  write(path.join(cwd, 'special.jsonl'), lines({ ...user('test'), cwd }))
  symlinkSync(cwd, path.join(cli, 'linked'), 'junction')
  assert.deepEqual(await claudeProjects(home), [])
})
