import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from './engine.js'
import { project, thread, Store } from './store.js'
import { Tools } from './tools.js'
import { offered } from './actions.js'
import { policy } from './permissions.js'
import { callService, inside, registerService } from './services.js'
import type { PanelAsk, Effect } from './panels/contract.js'

const call = (args: object) => JSON.stringify({ vector: 1, tool: 'panel', args })

function setup(ctx: TestContext, effect: Effect = 'view') {
  const root = mkdtempSync(join(tmpdir(), 'vector-panels-'))
  const store = new Store(join(root, 'state.sqlite'))
  const p = project(root, 'Panels')
  const t = thread('Direct', 'claude')
  p.threads.push(t)
  store.save(p)
  const queue: string[] = []
  const engine = new Engine(store, new Tools(root), () => {}, async () => queue.shift() ?? 'done', null)
  const sent: PanelAsk[] = []
  engine.panels = async (_project, request) => {
    sent.push(request)
    if (request.op === 'command' && request.check) return { effect, title: 'CAD' }
    if (request.op === 'list') return { panels: [{ id: 'cad-1', kind: 'cad' }] }
    return 'ok'
  }
  ctx.after(async () => {
    await engine.tools.cleanup()
    store.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { p, t, engine, queue, sent, root }
}
async function approval(engine: Engine) {
  for (let i = 0; i < 200; i++) {
    const first = [...engine.pending.values()][0]
    if (first) return first.data
    await delay(5)
  }
  throw Error('Missing approval')
}

test('the panel tool is offered only while the desktop window can answer', () => {
  assert.ok(!offered({ delegate: false, desktop: false }).includes('panel'))
  assert.ok(offered({ delegate: false, desktop: false, panels: true }).includes('panel'))
})

test('listing, opening and view commands run in Plan mode without asking', async (ctx) => {
  const { p, t, engine, queue, sent } = setup(ctx)
  engine.setMode(p, t, 'plan')
  assert.equal(policy(p, t, 'panel'), 'allow')
  queue.push(
    call({ action: 'list' }),
    call({ action: 'open', kind: 'plot', state: { spec: { mark: 'bar' } } }),
    call({ action: 'command', panel: 'cad-1', name: 'rotate', args: { deg: 90 } }),
  )
  assert.equal(await engine.run(p, t, 'show me'), 'done')
  assert.deepEqual(
    sent.map((r) => r.op + (r.op === 'command' && r.check ? ':check' : '')),
    ['list', 'open', 'command:check', 'command'],
  )
  assert.equal(engine.pending.size, 0)
})

test('edit commands are blocked in Plan mode and ask in Manual mode', async (ctx) => {
  const { p, t, engine, queue, sent } = setup(ctx, 'edit')
  engine.setMode(p, t, 'plan')
  queue.push(call({ action: 'command', panel: 'cad-1', name: 'export', args: { file: 'a.step' } }))
  assert.match(await engine.run(p, t, 'export'), /Plan mode blocked panel export/)
  assert.equal(sent.filter((r) => r.op === 'command' && !r.check).length, 0)
  engine.setMode(p, t, 'manual')
  queue.push(call({ action: 'command', panel: 'cad-1', name: 'export', args: { file: 'a.step' } }))
  const run = engine.run(p, t, 'export')
  const ask = await approval(engine)
  assert.match(ask.title, /CAD · export/)
  engine.approve(ask.id, 'allow')
  assert.equal(await run, 'done')
  assert.equal(sent.filter((r) => r.op === 'command' && !r.check).length, 1)
})

test('share commands ask below Full Access and mark the thread sensitive', async (ctx) => {
  const { p, t, engine, queue } = setup(ctx, 'share')
  queue.push(call({ action: 'command', panel: 'browser-1', name: 'read' }))
  const run = engine.run(p, t, 'read it')
  const ask = await approval(engine)
  assert.match(ask.detail, /shared with the model provider/)
  engine.approve(ask.id, 'allow')
  await run
  assert.equal(t.sensitive, true)
})

test('services are confined to the project folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vector-svc-'))
  try {
    assert.throws(() => inside(root, '../outside.txt'), /outside the project/)
    assert.throws(() => inside(root, ''), /outside the project/)
    assert.equal(inside(root, 'models/part.step'), join(root, 'models', 'part.step'))
    registerService('echo-test', { handle: (op, data, ctx) => ({ op, data, file: ctx.resolve('x.txt') }) })
    assert.throws(() => registerService('echo-test', { handle: () => 0 }), /already registered/)
    const p = project(root, 'Svc')
    assert.deepEqual(await callService(p, 'echo-test', 'ping', { a: 1 }), {
      op: 'ping',
      data: { a: 1 },
      file: join(root, 'x.txt'),
    })
    await assert.rejects(callService(p, 'missing', 'ping'), /No service/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
