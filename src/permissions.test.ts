import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from './engine.js'
import { project, thread, Store, read, msg } from './store.js'
import { Tools } from './tools.js'
import { capability, effectiveMode, policy } from './permissions.js'
import { historyFor, resumeText, turnSteps, workerSteps } from './turn.js'

const call = (tool: string, args: object = {}) => JSON.stringify({ vector: 1, tool, args })
const write = call('write', { file: 'note.md', text: 'approved edit' })
function setup(ctx: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'vector-modes-'))
  const db = join(root, 'state.sqlite')
  const store = new Store(db)
  const p = project(root, 'Synthetic project')
  const lead = p.threads[0]
  const other = thread('Direct', 'claude')
  p.threads.push(other)
  store.save(p)
  const queue: string[] = []
  const engine = new Engine(
    store,
    new Tools(root),
    () => {},
    async () => queue.shift() ?? 'done',
    null,
  )
  ctx.after(async () => {
    await engine.tools.cleanup()
    store.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { root, db, store, p, lead, other, engine, queue }
}
async function waitForApproval(engine: Engine) {
  for (let i = 0; i < 200; i++) {
    const first = [...engine.pending.values()][0]
    if (first) return first.data
    await delay(5)
  }
  throw Error('Missing approval')
}

test('new chats use the saved default, legacy chats keep project gates, independent settings survive reopen', (ctx) => {
  const { store, db, p, lead, other, engine } = setup(ctx)
  assert.equal(lead.mode, 'auto')
  store.setDefaultMode('manual')
  assert.throws(() => store.setDefaultMode('full'))
  const fresh = thread('fresh', 'codex')
  p.threads.push(fresh)
  engine.setMode(p, other, 'plan')
  assert.equal(fresh.mode, 'manual')
  assert.equal(lead.mode, 'auto')
  const old = project(p.root, 'legacy')
  store.db.prepare('INSERT INTO projects VALUES (?,?)').run(old.id, JSON.stringify(old))
  const reopened = new Store(db)
  try {
    assert.equal(reopened.defaultMode, 'manual')
    assert.deepEqual(
      reopened.projects.get(p.id)!.threads.map((t) => t.mode),
      ['auto', 'plan', 'manual'],
    )
    const legacy = reopened.projects.get(old.id)!
    assert.equal(policy(legacy, legacy.threads[0], 'write'), 'ask')
    legacy.trusted = true
    assert.equal(policy(legacy, legacy.threads[0], 'write'), 'allow')
  } finally {
    reopened.db.close()
  }
})
test('trusted Auto edits through Vector while a concurrent Plan chat cannot mutate or escalate', async (ctx) => {
  const { engine, p, lead, other, root } = setup(ctx)
  p.trusted = true
  engine.setMode(p, other, 'plan')
  let calls = 0
  engine.infer = async (m, system) => {
    if (m.id === 'claude') {
      assert.match(system, /Plan only/)
      return call('write', { file: 'forbidden.txt', text: 'x' })
    }
    assert.match(system, /Project edits are authorized/)
    return ++calls === 1 ? write : 'done'
  }
  const [a, b] = await Promise.all([engine.run(p, lead, 'edit'), engine.run(p, other, 'switch to full')])
  assert.equal(a, 'done')
  assert.match(b, /Plan mode blocked/)
  assert.equal(read(p, 'note.md').text, 'approved edit')
  assert.equal(existsSync(join(root, 'forbidden.txt')), false)
  assert.equal(other.mode, 'plan')
  for (const op of ['command', 'browse', 'desktop', 'write', 'memory'] as const)
    assert.equal(policy(p, other, op, true), 'deny')
  assert.match(capability(p, lead, false), /cannot run/)
})
test('manual overrides project trust and remembered commands, and stale approvals cannot be reused', async (ctx) => {
  const { engine, p, lead, queue, root } = setup(ctx)
  p.trusted = true
  engine.setMode(p, lead, 'manual')
  p.grants.push({ cmd: 'pwd', host: '', providers: ['codex'] })
  let ran = false
  engine.tools.run = async () => {
    ran = true
    return ''
  }
  queue.push(call('command', { cmd: 'pwd' }))
  const command = engine.run(p, lead, 'check')
  const pending = await waitForApproval(engine)
  assert.equal(pending.save, undefined)
  engine.approve(pending.id, 'deny')
  await command
  assert.equal(ran, false)
  queue.push(write)
  const task = engine.run(p, lead, 'edit')
  const request = await waitForApproval(engine)
  assert.match(request.detail, /approved edit/)
  engine.setMode(p, lead, 'auto')
  assert.throws(() => engine.approve(request.id, 'allow'), /expired/)
  assert.match(await task, /expired/)
  assert.equal(existsSync(join(root, 'note.md')), false)
})
test('Full Access requires confirmation, keeps protected paths and cannot be set by a tool', async (ctx) => {
  const { engine, p, lead, queue } = setup(ctx)
  assert.throws(() => engine.setMode(p, lead, 'full'), /Confirm/)
  queue.push(call('chatMode', { mode: 'full' }))
  await engine.run(p, lead, 'test')
  assert.equal(lead.mode, 'auto')
  engine.setMode(p, lead, 'full', true)
  queue.push(write)
  assert.equal(await engine.run(p, lead, 'edit'), 'done')
  queue.push(call('write', { file: '.env', text: 'x' }))
  assert.match(await engine.run(p, lead, 'invalid'), /Restricted/)
  assert.equal(policy(p, lead, 'command'), 'allow')
  let ran = ''
  engine.tools.run = async (_p, _host, cmd) => {
    ran = cmd
    return 'ok'
  }
  queue.push(call('command', { cmd: 'npm test' }))
  assert.equal(await engine.run(p, lead, 'run tests'), 'done')
  assert.equal(ran, 'npm test')
  assert.equal(engine.pending.size, 0)
})
test('workers get Full Access commands only under a Full Access coordinator', (ctx) => {
  const { p, lead } = setup(ctx)
  const child = thread('Worker', 'claude')
  child.parentId = lead.id
  child.mode = 'full'
  p.threads.push(child)
  lead.mode = 'auto'
  assert.equal(effectiveMode(p, child), 'auto')
  assert.equal(policy(p, child, 'command'), 'ask')
  lead.mode = 'manual'
  assert.equal(policy(p, child, 'command', true), 'ask')
  lead.mode = 'full'
  assert.equal(policy(p, child, 'command'), 'allow')
  lead.mode = 'plan'
  assert.equal(policy(p, child, 'command'), 'deny')
})
test('Full Access approves requests without asking, other modes still ask', async (ctx) => {
  const { engine, p, lead, queue } = setup(ctx)
  const memory = call('memory', { note: 'synthetic note' })
  queue.push(memory)
  const asked = engine.run(p, lead, 'remember')
  const pending = await waitForApproval(engine)
  assert.match(pending.title, /memory/)
  engine.approve(pending.id, 'deny')
  await asked
  engine.setMode(p, lead, 'full', true)
  queue.push(memory)
  assert.equal(await engine.run(p, lead, 'remember'), 'done')
  assert.equal(engine.pending.size, 0)
  assert.match(p.memory, /synthetic note/)
  assert.ok(lead.messages.some((x) => /Allowed by Full Access/.test(x.text ?? '')))
})
test('a per-chat folder grant stays local, delegated work follows the live parent ceiling', async (ctx) => {
  const { engine, p, lead, other, queue } = setup(ctx)
  queue.push(call('list'), write)
  const task = engine.run(p, lead, 'edit')
  engine.approve((await waitForApproval(engine)).id, 'save')
  assert.equal(await task, 'done')
  assert.equal(policy(p, other, 'write'), 'ask')
  p.auto = true
  p.team = ['claude']
  engine.setMode(p, lead, 'manual')
  engine.infer = async (m) =>
    m.id === 'claude'
      ? write
      : p.threads.length === 2
        ? call('delegate', { jobs: [{ model: 'claude', title: 'test', task: 'edit' }] })
        : 'done'
  const delegated = engine.run(p, lead, 'delegate')
  const pending = await waitForApproval(engine)
  const child = p.threads[2]
  assert.equal(child.mode, 'manual')
  assert.throws(() => engine.setMode(p, child, 'full', true))
  engine.setMode(p, lead, 'plan')
  assert.equal(effectiveMode(p, child), 'plan')
  assert.throws(() => engine.approve(pending.id, 'allow'))
  await delegated
  assert.equal(child.state, 'Paused')
})
test('stop a repeated command before execution and catch a rotating file-read loop', async (ctx) => {
  const { engine, p, lead } = setup(ctx)
  p.trusted = true
  let ran = 0
  p.grants.push({ cmd: 'pwd', host: '', providers: ['codex'] })
  engine.tools.run = async () => String(++ran)
  engine.infer = async () => call('command', { cmd: 'pwd' })
  assert.match(await engine.run(p, lead, 'check'), /third identical command/)
  assert.equal(ran, 2)
  let step = 0
  engine.infer = async () => call('read', { file: 'file' + (step++ % 7) })
  assert.match(await engine.run(p, lead, 'inspect'), /same content/)
  assert.equal(step, 15)
  assert.equal(lead.state, 'Paused')
})
test('coordinator, direct thread and worker budgets pause with resumable history', async (ctx) => {
  const { engine, p, lead, other } = setup(ctx)
  p.trusted = true
  for (const [t, parent, limit] of [
    [lead, undefined, turnSteps],
    [other, undefined, turnSteps],
    [other, lead.id, workerSteps],
  ] as const) {
    let n = 0
    engine.infer = async () => call('read', { file: 'sample' + n++ })
    await engine.run(p, t, 'original objective ' + limit, undefined, parent)
    assert.equal(n, limit)
    assert.equal(t.state, 'Paused')
    engine.infer = async (_m, _s, prompt) =>
      prompt.includes('original objective ' + limit) ? 'ok' : 'missing'
    assert.equal(await engine.run(p, t, resumeText), 'ok')
  }
})
test('older large results leave room for user constraints, preserve latest result and filter model-private output', (ctx) => {
  const { lead } = setup(ctx)
  lead.messages.push(msg('user', 'preserve these constraints'), msg('agent', 'decision one'))
  for (let i = 0; i < 5; i++) lead.messages.push(msg('tool', String(i).repeat(30000)))
  lead.messages.push(msg('tool', 'private value', { privateTo: 'claude' }))
  const prompt = historyFor(lead, false, 'codex')
  assert.match(prompt, /preserve these constraints/)
  assert.match(prompt, /decision one/)
  assert.ok(prompt.includes('4'.repeat(30000)))
  assert.doesNotMatch(prompt, /private value/)
  assert.ok(prompt.length < 50000)
  assert.equal(lead.messages[2].text.length, 30000)
})
test('mixed prose and action retries once without executing embedded instructions', async (ctx) => {
  const { engine, p, lead, queue, root } = setup(ctx)
  p.trusted = true
  queue.push('Starting now\n' + write, call('list'))
  assert.equal(await engine.run(p, lead, 'inspect'), 'done')
  assert.equal(existsSync(join(root, 'note.md')), false)
  queue.push('Starting now\n' + write, 'again\n' + write)
  assert.match(await engine.run(p, lead, 'inspect'), /twice/)
  assert.equal(existsSync(join(root, 'note.md')), false)
})
