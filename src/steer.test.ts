import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Store, project } from './store.js'
import { Engine } from './engine.js'
import { Tools } from './tools.js'
import { outputText, type AgentRunner } from './providers.js'

function fixture(t: import('node:test').TestContext, agent: AgentRunner | null, infer?: any) {
  const folder = mkdtempSync(join(tmpdir(), 'vector-steer-'))
  const root = join(folder, 'project')
  mkdirSync(root)
  writeFileSync(join(root, 'a.txt'), 'alpha')
  const store = new Store(join(folder, 'workspace.sqlite'))
  const p = project(root, 'Example', 'claude')
  // Reading needs no folder approval in a trusted project.
  p.trusted = true
  store.save(p)
  const tools = new Tools(join(folder, 'profiles'))
  const app = new Engine(store, tools, () => {}, infer ?? (async () => 'done'), agent)
  t.after(async () => {
    await tools.cleanup()
    store.db.close()
    rmSync(folder, { recursive: true, force: true })
  })
  return { p, lead: p.threads[0], app }
}

test('a steering message reaches the native agent with its next tool result', async (t) => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const seen: string[] = []
  const { p, lead, app } = fixture(t, async (req) => {
    await gate
    seen.push(outputText(await req.tools.find((x) => x.name === 'read')!.run({ file: 'a.txt' })))
    seen.push(outputText(await req.tools.find((x) => x.name === 'read')!.run({ file: 'a.txt' })))
    return 'finished'
  })
  const run = app.run(p, lead, 'Read a.txt twice')
  await delay(10)
  app.steer(p, lead, 'Use British spelling from now on.')
  assert.deepEqual(lead.steering, ['Use British spelling from now on.'])
  release()
  assert.equal(await run, 'finished')
  assert.match(seen[0], /alpha[\s\S]*while you were working[\s\S]*British spelling/)
  assert.doesNotMatch(seen[1], /British/, 'delivered once')
  const steered = lead.messages.filter((m) => m.steered)
  assert.equal(steered.length, 1)
  assert.equal(steered[0].role, 'user')
  assert.equal(lead.steering, undefined)
  assert.throws(() => app.steer(p, lead, 'late'), /not working/)
})

test('steering that arrives after the last step starts the next turn', async (t) => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const prompts: string[] = []
  const { p, lead, app } = fixture(t, async (req) => {
    prompts.push(req.prompt)
    if (prompts.length === 1) await gate
    return 'answer ' + prompts.length
  })
  const first = app.run(p, lead, 'Summarize the project')
  await delay(10)
  app.steer(p, lead, 'Also list open questions.')
  assert.throws(() => app.steer(p, lead, ' '), /Enter a message/)
  release()
  assert.equal(await first, 'answer 1')
  for (let i = 0; i < 50 && prompts.length < 2; i++) await delay(10)
  for (let i = 0; i < 50 && app.active.has(lead.id); i++) await delay(10)
  assert.equal(prompts.length, 2)
  assert.equal(lead.messages.filter((m) => m.role === 'user').at(-1)?.text, 'Also list open questions.')
  assert.equal(lead.messages.at(-1)?.text, 'answer 2')
})

test('the JSON loop sees steering in the rebuilt history', async (t) => {
  const histories: string[] = []
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const { p, lead, app } = fixture(t, null, async (_m: unknown, _s: string, history: string) => {
    histories.push(String(history))
    if (histories.length === 1) {
      await gate
      return '{"vector":1,"tool":"read","args":{"file":"a.txt"}}'
    }
    return 'done'
  })
  const run = app.run(p, lead, 'Read a.txt')
  await delay(10)
  app.steer(p, lead, 'Keep it short.')
  release()
  await run
  assert.ok(histories.length >= 2)
  assert.match(histories.at(-1)!, /Keep it short\./)
})
