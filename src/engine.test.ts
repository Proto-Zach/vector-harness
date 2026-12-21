import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Store, read, project, thread } from './store.js'
import { Engine, canRemember } from './engine.js'
import { Tools } from './tools.js'
import { parseAction } from './actions.js'

function fixture(t: import('node:test').TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'vector-engine-'))
  const root = join(folder, 'project')
  mkdirSync(root)
  const store = new Store(join(folder, 'workspace.sqlite'))
  const p = project(root, 'Example')
  const lead = p.threads[0]
  store.save(p)
  const tools = new Tools(join(folder, 'profiles'))
  const outputs: string[] = []
  const app = new Engine(
    store,
    tools,
    () => {},
    async () => outputs.shift() || 'finished',
    // These tests script raw model replies, so they use the legacy JSON loop.
    null,
  )
  t.after(async () => {
    await tools.cleanup()
    store.db.close()
    rmSync(folder, { recursive: true, force: true })
  })
  return { p, root, lead, app, tools, store, outputs }
}
async function pending(app: Engine) {
  for (let i = 0; i < 100; i++) {
    const item = app.view().approvals[0]
    if (item) return item
    await delay(10)
  }
  throw Error('Expected an approval')
}
const action = (tool: string, args: object) => JSON.stringify({ vector: 1, tool, args })

test('file tools reject out-of-root paths, junctions, aliases, credentials and stale writes', (t) => {
  const { root, p, store } = fixture(t)
  for (const f of [
    '../secret',
    'C:/Windows/example',
    '.env',
    '.ssh/a',
    '../a',
    'bad:stream',
    'CON',
    'abc./x',
    'abc\\..\\x',
  ])
    assert.throws(() => read(p, f))
  symlinkSync(tmpdir(), join(root, 'link'), 'junction')
  assert.throws(() => read(p, 'link/other'))
  const hash = store.write(p, 'drafts/report.md', 'old', 'new')
  store.write(p, 'drafts/report.md', 'new', hash)
  assert.throws(() => store.write(p, 'drafts/report.md', 'overwrite', hash), /changed/)
  const [version] = store.history(p, 'drafts/report.md')
  assert.equal(store.version(p, 'drafts/report.md', String(version.id)), 'old')
  assert.equal(read(p, 'drafts/report.md').text, 'new')
})
test('MCP only handles explicitly structured calls and checks read-before-replace', async (t) => {
  const { app, root, p, lead, outputs } = fixture(t)
  assert.equal(parseAction('look: ' + action('write', {})), undefined)
  p.trusted = true
  writeFileSync(join(root, 'note.md'), 'original')
  outputs.push(action('write', { file: 'note.md', text: 'oops' }))
  assert.match(await app.run(p, lead, 'test'), /changed/)
  outputs.push(action('read', { file: 'note.md' }), action('write', { file: 'note.md', text: 'success' }))
  assert.equal(await app.run(p, lead, 'test'), 'finished')
  assert.equal(read(p, 'note.md').text, 'success')
})
test('untrusted writes require consent, memory updates are explicit and Stop revokes pending requests', async (t) => {
  const { app, p, lead, outputs } = fixture(t)
  outputs.push(action('write', { file: 'note.md', text: 'new' }))
  const first = app.run(p, lead, 'test')
  app.approve((await pending(app)).id, 'deny')
  assert.match(await first, /denied/)
  assert.equal(read(p, 'note.md').hash, 'new')
  outputs.push(action('memory', { note: 'An approved note' }))
  const second = app.run(p, lead, 'test')
  app.approve((await pending(app)).id, 'allow')
  await second
  assert.equal(p.memory, 'An approved note')
  outputs.push(action('read', { file: 'note.md' }))
  const third = app.run(p, lead, 'test')
  await pending(app)
  app.stop(lead.id)
  await third
  assert.equal(app.pending.size, 0)
  assert.equal(lead.state, 'Interrupted')
})
test('remote command grant and provider output grant are independent, exact, filtered and revocable', async (t) => {
  const { app, p, lead, tools, outputs } = fixture(t)
  p.hosts = ['lab']
  let runs = 0
  tools.run = async () => {
    runs++
    return 'password=secret123\nSample'
  }
  const cmd = action('command', { host: 'lab', cmd: 'uptime' })
  outputs.push(cmd)
  const first = app.run(p, lead, 'test')
  app.approve((await pending(app)).id, 'save')
  const share = await pending(app)
  assert.doesNotMatch(share.detail, /secret123/)
  app.approve(share.id, 'deny')
  await first
  assert.doesNotMatch(JSON.stringify(lead.messages), /Sample/)
  assert.deepEqual(p.grants[0].providers, [])
  outputs.push(cmd)
  const second = app.run(p, lead, 'test')
  app.approve((await pending(app)).id, 'save')
  await second
  outputs.push(cmd)
  await app.run(p, lead, 'test')
  assert.equal(runs, 3)
  assert.deepEqual(p.grants[0].providers, ['codex'])
  p.grants = []
  outputs.push(cmd)
  const last = app.run(p, lead, 'test')
  app.approve((await pending(app)).id, 'deny')
  await last
  assert.equal(runs, 3)
  for (const cmd of ['sudo reboot', 'rm -rf .', 'cat a; id', 'git push', 'systemctl restart app'])
    assert.equal(canRemember(cmd), false)
  // PowerShell aliases that change things are never remembered.
  for (const cmd of [
    'ri -Recurse docs',
    'ni file.txt',
    'sc a.txt x',
    'ac log.txt x',
    'mv a b',
    'cp a b',
    'git checkout .',
    'npm ci',
    'node script.js',
    'docker run x',
  ])
    assert.equal(canRemember(cmd), false, cmd)
  for (const cmd of [
    'uptime',
    'df -h',
    'Get-ChildItem docs',
    'git status',
    'git log --oneline',
    'systemctl status nginx',
    'docker ps',
  ])
    assert.equal(canRemember(cmd), true, cmd)
})
test('coordinator runs two selected workers concurrently, synthesizes results and forbids cascading delegation', async (t) => {
  const { app, p, lead } = fixture(t)
  p.team = ['claude']
  p.auto = true
  const jobs = [1, 2].map((i) => ({ model: 'claude', title: 'Task ' + i, task: 'job ' + i }))
  let active = 0,
    max = 0
  app.infer = async (m, _, prompt) => {
    if (m.id === 'codex') return prompt.includes('worker result') ? 'combined' : action('delegate', { jobs })
    max = Math.max(max, ++active)
    await delay(40)
    active--
    return 'worker result'
  }
  assert.equal(await app.run(p, lead, 'test'), 'combined')
  assert.equal(max, 2)
  assert.equal(p.threads.length, 3)
  app.infer = async () => action('delegate', { jobs })
  assert.match(await app.run(p, p.threads[1], 'test'), /limit/)
  assert.equal(p.threads.length, 3)
})
test('disallowed workers, extra handoffs and malformed arguments are blocked', async (t) => {
  const { app, p, lead, outputs } = fixture(t)
  const jobs = [{ model: 'claude', title: 'A', task: 'job' }]
  p.auto = true
  outputs.push(action('delegate', { jobs }))
  assert.match(await app.run(p, lead, 'test'), /teammate/)
  p.team = ['claude']
  // Vary the assignments so duplicate-call protection does not fire first.
  let job = 0
  app.infer = async (m) =>
    m.id === 'codex' ? action('delegate', { jobs: [{ ...jobs[0], task: 'job ' + ++job }] }) : 'ok'
  assert.match(await app.run(p, lead, 'test'), /limit/)
  assert.equal(p.threads.length, 11)
  app.infer = async () => action('write', { file: 'test.md', text: 123 })
  assert.match(await app.run(p, lead, 'test'), /Invalid/i)
  assert.equal(read(p, 'test.md').hash, 'new')
})
test('interrupted work reopens without automatically rerunning', (t) => {
  const { store, p, root } = fixture(t)
  const w = thread('Worker', 'demo')
  w.state = 'Working'
  p.threads.push(w)
  store.save(p)
  const second = new Store(join(root, '..', 'workspace.sqlite'))
  assert.equal(second.projects.get(p.id)?.threads[1].state, 'Interrupted')
  second.db.close()
})

test('approved root list and mixed relative paths work through the agent tools', async (t) => {
  const { app, p, lead, outputs, root } = fixture(t)
  outputs.push(action('list', { folder: '.' }))
  const run = app.run(p, lead, 'inspect')
  const req = await pending(app)
  assert.equal(req.detail, '.')
  app.approve(req.id, 'allow')
  assert.equal(await run, 'finished')
  assert.ok(lead.messages.some((m) => m.text.includes('No visible files')))
  writeFileSync(join(root, 'sample.md'), 'draft')
  p.trusted = true
  outputs.push(
    action('read', { file: './sample.md' }),
    action('write', { file: 'sample.md', text: 'updated' }),
  )
  assert.equal(await app.run(p, lead, 'edit'), 'finished')
  assert.equal(read(p, 'sample.md').text, 'updated')
})

test('coordinator hides raw delegation, tracks thread questions and links completed work', async (t) => {
  const { app, p, lead } = fixture(t)
  p.auto = true
  p.team = ['claude']
  const assignment = 'PRIVATE ASSIGNMENT'
  const jobs = [{ title: 'Review', task: assignment, model: 'claude' }]
  const deltas: string[] = []
  app.notify = (e) => {
    if (e) deltas.push(e.text)
  }
  app.infer = async (m, _s, prompt, _i, _signal, delta) => {
    if (m.id === 'claude') {
      assert.ok(prompt.includes(assignment))
      return prompt.includes('use blue') ? 'Done with blue.' : 'Question for you: Which color?'
    }
    if (prompt.includes('Which color?')) return 'Please check the review.'
    const raw = '  \`\`\`json\n' + action('delegate', { jobs }) + '\n\`\`\`'
    for (const ch of raw) delta(ch)
    return raw
  }
  assert.equal(await app.run(p, lead, 'review it'), 'Please check the review.')
  assert.doesNotMatch(deltas.join(''), /ASSIGNMENT|delegate|jobs|vector/)
  const view = app.view().project!
  assert.doesNotMatch(JSON.stringify(view), /ASSIGNMENT|delegate|jobs/)
  assert.equal(view.threads[1].state, 'Needs reply')
  assert.equal(view.threads[0].messages.filter((m) => m.role === 'handoff').length, 1)
  assert.equal(view.threads[0].messages.find((m) => m.role === 'handoff')!.thread, p.threads[1].id)
  assert.equal(await app.run(p, p.threads[1], 'use blue'), 'Done with blue.')
  const updated = app.view().project!
  assert.equal(updated.threads[1].state, 'Idle')
  assert.equal(updated.threads[0].messages.filter((m) => m.role === 'handoff').length, 1)
  assert.equal(updated.threads[0].messages.at(-1)?.thread, p.threads[1].id)
  assert.ok(p.threads[1].messages[0].text === assignment)
})

test('worker approval, interruption and normal streaming stay distinct', async (t) => {
  const { app, p, outputs } = fixture(t)
  const w = thread('Independent', 'codex')
  p.threads.push(w)
  outputs.push(action('list', { folder: '.' }))
  const run = app.run(p, w, 'inspect')
  const request = await pending(app)
  assert.equal(request.thread, w.id)
  assert.equal(app.view().project!.threads[0].messages[0].thread, w.id)
  assert.equal(w.state, 'Waiting on you')
  app.approve(request.id, 'deny')
  await run
  assert.equal(w.state, 'Interrupted')
  const live: string[] = []
  app.notify = (e) => {
    if (e?.text) live.push(e.text)
  }
  app.infer = async (_m, _s, _p, _i, _sig, delta) => {
    delta('Streaming ')
    delta('answer')
    return 'Streaming answer'
  }
  await app.run(p, w, 'retry')
  assert.equal(live.join(''), 'Streaming answer')
})

test('usage totals survive restart without storing prompts or summing plan percentages', async (t) => {
  const { app, p, lead, root } = fixture(t)
  app.infer = async (_m, _s, _p, _i, _sig, _delta, usage) => {
    usage?.({ inputTokens: 17, outputTokens: 6, cacheReadTokens: 10, cacheWriteTokens: 4 })
    return 'OK'
  }
  const snap = { codex: [{ label: '7-day', usedPercent: 20 }] }
  app.meter.refresh(snap, {}, Date.now())
  await app.run(p, lead, 'hello')
  await app.run(p, lead, 'world')
  assert.equal(app.view().usage?.codex?.windows?.[0].usedPercent, 20)
  const reopened = new Store(join(root, '..', 'workspace.sqlite'))
  const restored = new Engine(reopened, app.tools, () => {})
  assert.deepEqual(restored.view().usage?.codex?.models, [
    { label: 'Codex · Default', inputTokens: 34, outputTokens: 12, cacheReadTokens: 20, cacheWriteTokens: 8 },
  ])
  reopened.db.close()
})
test('revoking a command during a run prevents automatic sharing and keeps output private', async (t) => {
  const { app, p, tools, lead } = fixture(t)
  p.hosts = ['private-lab']
  p.grants = [{ host: 'private-lab', cmd: 'uptime', providers: ['codex'] }]
  let input = ''
  app.infer = async (_m, system, prompt) => {
    input = system + prompt
    return action('command', { host: 'private-lab', cmd: 'uptime' })
  }
  tools.run = async () => {
    p.grants = []
    return 'protected output'
  }
  const task = app.run(p, lead, 'check')
  const request = await pending(app)
  assert.match(request.title, /Share/)
  app.approve(request.id, 'deny')
  await task
  assert.doesNotMatch(input, /private-lab|uptime/)
  assert.doesNotMatch(JSON.stringify(lead.messages), /protected output/)
})
// Entries of a rebuilt history, in order.
function entries(prompt: string) {
  return [...prompt.matchAll(/<(vector-\w+) role="(\w+)">\n([\s\S]*?)\n<\/\1>/g)].map((m) => ({
    role: m[2],
    content: m[3],
  }))
}
test('long histories keep the newest user request in well-formed entries', async (t) => {
  const { p, lead, app } = fixture(t)
  for (let i = 0; i < 9; i++)
    lead.messages.push({ role: 'agent', text: 'a'.repeat(32000), id: String(i), at: 1 })
  app.infer = async (_m, _s, prompt) => {
    const items = entries(prompt)
    assert.equal(items.at(-1)!.content, 'latest question')
    assert.ok(prompt.length < 83000)
    return 'history checked'
  }
  assert.equal(await app.run(p, lead, 'latest question'), 'history checked')
})
test('a follow-up after a step-limited run keeps the request it continues', async (t) => {
  const { p, lead, app } = fixture(t)
  lead.messages.push({ role: 'user', text: 'ORIGINAL TASK', id: 'u0', at: 1 })
  for (let i = 0; i < 31; i++)
    lead.messages.push({ role: 'tool', text: 'step ' + i, id: 't' + i, at: 1, privateTo: 'codex' })
  lead.messages.push({
    role: 'notice',
    text: 'Reached the 16-step limit. Send another message to continue.',
    id: 'n0',
    at: 1,
  })
  let prompt = ''
  app.infer = async (_m, _s, text) => {
    prompt = text
    return 'resumed'
  }
  assert.equal(await app.run(p, lead, 'Continue from the last completed step.'), 'resumed')
  const items = entries(prompt)
  assert.equal(items.at(-1)!.content, 'Continue from the last completed step.')
  const original = items.findIndex((x: any) => x.role === 'user' && x.content === 'ORIGINAL TASK')
  assert.ok(original >= 0, 'original request missing from prompt')
  assert.ok(original < items.length - 1)
})

test('command output streams apart from agent text and reaches the approval card tidied', async (t) => {
  const { app, p, lead, tools, outputs } = fixture(t)
  const warning = (f: string) =>
    "warning: in the working copy of '" + f + "', LF will be replaced by CRLF the next time Git touches it\n"
  tools.run = async (_p, _h, _c, _s, stream) => {
    stream?.(warning('a.js'))
    return warning('a.js') + warning('b.js') + warning('c.js') + 'done\n[exit 0]'
  }
  const events: { text: string; output?: boolean; replace?: boolean }[] = []
  app.notify = (e) => {
    if (e) events.push(e)
  }
  outputs.push(action('command', { cmd: 'git stash push -u' }))
  const run = app.run(p, lead, 'stash')
  app.approve((await pending(app)).id, 'allow')
  const share = await pending(app)
  assert.doesNotMatch(share.detail, /working copy of/)
  assert.match(share.detail, /git: 3 files: "LF will be replaced by CRLF"/)
  app.approve(share.id, 'allow')
  await run
  assert.ok(events.some((e) => e.output && e.text.includes('a.js')))
  assert.ok(events.some((e) => e.output && e.replace))
  assert.ok(!events.some((e) => !e.output && e.text.includes('working copy')))
})
