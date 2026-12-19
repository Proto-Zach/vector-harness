import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Store, read, project } from './store.js'
import { Engine } from './engine.js'
import { Tools } from './tools.js'
import { claudeAgentOptions, toolName, type AgentRequest, type AgentRunner } from './providers.js'

// The native loop hands the provider a list of tools and lets it call them.
// These tests replace the provider with a scripted runner that calls the
// tools the way Claude would, so the whole Vector side runs for real.
function fixture(t: import('node:test').TestContext, agent: AgentRunner) {
  const folder = mkdtempSync(join(tmpdir(), 'vector-agent-'))
  const root = join(folder, 'project')
  mkdirSync(root)
  const store = new Store(join(folder, 'workspace.sqlite'))
  const p = project(root, 'Example', 'claude')
  store.save(p)
  const tools = new Tools(join(folder, 'profiles'))
  const live: { text: string; replace?: boolean }[] = []
  const app = new Engine(
    store,
    tools,
    (e) => e && live.push(e),
    async () => {
      throw Error('The legacy loop must not run for Claude tool models.')
    },
    agent,
  )
  t.after(async () => {
    await tools.cleanup()
    store.db.close()
    rmSync(folder, { recursive: true, force: true })
  })
  return { p, root, lead: p.threads[0], app, live }
}
const call = (req: AgentRequest, name: string, args: object) => {
  const found = req.tools.find((x) => x.name === name)
  if (!found) throw Error('Tool not offered: ' + name)
  return found.run(args)
}
async function pending(app: Engine) {
  for (let i = 0; i < 100; i++) {
    const item = app.view().approvals[0]
    if (item) return item
    await delay(10)
  }
  throw Error('Expected an approval')
}

test('one provider session reads, writes and streams the answer', async (t) => {
  let sessions = 0
  const { app, p, lead, root, live } = fixture(t, async (req) => {
    sessions++
    const text = await call(req, 'read', { file: 'note.md' })
    req.turn?.()
    await call(req, 'write', { file: 'note.md', text: text + ' and more' })
    req.delta('Updated ')
    req.delta('`note.md`.')
    return 'Updated `note.md`.'
  })
  p.trusted = true
  writeFileSync(join(root, 'note.md'), 'original')
  assert.equal(await app.run(p, lead, 'extend the note'), 'Updated `note.md`.')
  assert.equal(sessions, 1)
  assert.equal(read(p, 'note.md').text, 'original and more')
  // Tool traffic stays private inference context for this model.
  const tools = lead.messages.filter((m) => m.role === 'tool')
  assert.equal(tools.length, 4)
  assert.ok(tools.every((m) => m.privateTo === 'claude'))
  // Streaming no longer stops at a backtick.
  assert.ok(live.some((e) => e.text.includes('`note.md`')))
  assert.equal(lead.state, 'Idle')
})

test('a denied action is reported to the model and the run continues', async (t) => {
  let reply = ''
  const { app, p, lead } = fixture(t, async (req) => {
    reply = await call(req, 'write', { file: 'note.md', text: 'new' })
    return 'I could not save the note.'
  })
  const run = app.run(p, lead, 'save a note')
  app.approve((await pending(app)).id, 'deny')
  assert.equal(await run, 'I could not save the note.')
  assert.match(reply, /denied this action/)
  assert.equal(read(p, 'note.md').hash, 'new')
})

test('Stop during an approval ends the provider session', async (t) => {
  let seen: AbortSignal | undefined
  const { app, p, lead } = fixture(t, async (req) => {
    seen = req.signal
    await call(req, 'list', {})
    return 'unreachable'
  })
  const run = app.run(p, lead, 'look around')
  await pending(app)
  app.stop(lead.id)
  assert.match(await run, /Stopped by you/)
  assert.equal(seen?.aborted, true)
  assert.equal(app.pending.size, 0)
})

test('only the coordinator gets delegate, and other providers keep the legacy loop', async (t) => {
  const offered: string[][] = []
  const { app, p, lead } = fixture(t, async (req) => {
    offered.push(req.tools.map((x) => x.name))
    assert.match(req.system, /Use the Vector tools/)
    assert.doesNotMatch(req.system, /"vector":1/)
    return 'ok'
  })
  await app.run(p, lead, 'solo')
  p.auto = true
  p.team = ['claude']
  await app.run(p, lead, 'with a team')
  assert.deepEqual(offered[0], ['list', 'read', 'write', 'memory', 'command', 'browse'])
  assert.ok(offered[1].includes('delegate'))
  lead.model = 'codex'
  app.infer = async () => 'legacy'
  assert.equal(await app.run(p, lead, 'codex turn'), 'legacy')
  assert.equal(offered.length, 2)
})

test('Claude runs with no built-in tools, settings or other MCP servers', async () => {
  const req: AgentRequest = {
    model: {
      id: 'claude:opus',
      provider: 'claude',
      label: 'Claude · Opus',
      model: 'opus',
      tools: true,
      vision: true,
    },
    system: 'system',
    prompt: 'prompt',
    tools: [{ name: 'read', run: async () => '' }],
    maxTurns: 16,
    signal: new AbortController().signal,
    delta: () => {},
  }
  const options = claudeAgentOptions(tmpdir(), req, new AbortController())
  assert.deepEqual(options.tools, [])
  assert.deepEqual(options.settingSources, [])
  assert.deepEqual(Object.keys(options.mcpServers!), ['vector'])
  assert.equal(options.strictMcpConfig, true)
  assert.equal(options.persistSession, false)
  assert.equal(options.permissionMode, 'dontAsk')
  assert.deepEqual(options.allowedTools, [toolName('read')])
  assert.equal(options.maxTurns, 16)
  assert.ok('restricted' in options.extraArgs! && 'safe-mode' in options.extraArgs!)
  // No API keys or provider overrides reach the CLI.
  assert.ok(!Object.keys(options.env!).some((k) => /ANTHROPIC|OPENAI|API_KEY/i.test(k)))
  assert.equal(options.canUseTool, undefined)
})
