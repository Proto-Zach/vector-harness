import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Store, read, project } from './store.js'
import { Engine } from './engine.js'
import { Tools } from './tools.js'
import {
  claudeAgent,
  claudeAgentOptions,
  claudeRuntime,
  claudeSessions,
  closeClaudeSessions,
  toolName,
  type AgentRequest,
  type AgentRunner,
  NativeUnsupported,
  codexAgent,
  codexProcess,
  outputText,
} from './providers.js'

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
  return found.run(args).then(outputText)
}
// The full result, image included.
const callRaw = (req: AgentRequest, name: string, args: object) =>
  req.tools.find((x) => x.name === name)!.run(args)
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

test('only the coordinator gets delegate, and local models keep the legacy loop', async (t) => {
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
  assert.deepEqual(offered[0], ['list', 'read', 'search', 'edit', 'write', 'memory', 'command', 'browse', 'board'])
  assert.ok(offered[1].includes('delegate'))
  lead.model = 'codex'
  await app.run(p, lead, 'codex turn')
  assert.equal(offered.length, 3)
  app.models = [
    ...app.models,
    { id: 'ollama:x', provider: 'ollama', label: 'Local', model: 'x', tools: true, vision: false },
  ]
  lead.model = 'ollama:x'
  app.infer = async () => 'legacy'
  assert.equal(await app.run(p, lead, 'local turn'), 'legacy')
  assert.equal(offered.length, 3)
})

test('an older provider that refuses native tools falls back to the JSON loop', async (t) => {
  let attempts = 0
  const { app, p, lead } = fixture(t, async () => {
    attempts++
    throw new NativeUnsupported('old version')
  })
  lead.model = 'codex'
  const prompts: string[] = []
  app.infer = async (_m, system) => {
    prompts.push(system)
    return 'legacy answer'
  }
  assert.equal(await app.run(p, lead, 'one'), 'legacy answer')
  assert.equal(await app.run(p, lead, 'two'), 'legacy answer')
  assert.equal(attempts, 1)
  assert.match(prompts[0], /"vector":1/)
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

test('a thread resumes its session only when nothing changed since the last answer', async (t) => {
  const seen: { resume?: boolean; followUp?: string; thread?: string }[] = []
  let fail = false
  const { app, p, lead } = fixture(t, async (req) => {
    seen.push({ resume: req.resume, followUp: req.followUp, thread: req.thread })
    if (fail) throw Error('provider crashed')
    return 'ok'
  })
  await app.run(p, lead, 'first')
  await app.run(p, lead, 'second')
  fail = true
  await app.run(p, lead, 'third')
  fail = false
  await app.run(p, lead, 'fourth')
  await app.run(p, lead, 'fifth')
  assert.deepEqual(
    seen.map((s) => [s.resume, s.followUp, s.thread === lead.id]),
    [
      [false, 'first', true],
      [true, 'second', true],
      [true, 'third', true],
      // The failed run left a notice in the thread, so the next message starts fresh.
      [false, 'fourth', true],
      [true, 'fifth', true],
    ],
  )
})

// A stand-in for the Claude Code process: it reads user messages from the
// session's input and answers each with a short streamed reply.
function fakeClaude() {
  const log = { started: 0, closed: 0, prompts: [] as string[] }
  claudeRuntime.account = async () => {}
  claudeRuntime.query = ({ prompt }) => {
    log.started++
    let open = true
    const messages = (async function* () {
      yield { type: 'system', subtype: 'init', tools: [toolName('read')], mcp_servers: [{ name: 'vector' }] }
      for await (const m of prompt) {
        if (!open) return
        const text = (m.message.content as any)[0].text
        log.prompts.push(text)
        if (text === 'hang') await new Promise(() => {})
        yield { type: 'stream_event', event: { type: 'message_start' } }
        yield {
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'echo ' + text } },
        }
        yield { type: 'result', subtype: 'success', is_error: false, result: 'echo ' + text, usage: {} }
      }
    })()
    return Object.assign(messages, {
      close() {
        open = false
        log.closed++
      },
    })
  }
  return log
}
const request = (over: Partial<AgentRequest>): AgentRequest => ({
  model: { id: 'claude', provider: 'claude', label: 'Claude', model: '', tools: true, vision: true },
  system: 'system',
  prompt: 'full history',
  tools: [{ name: 'read', run: async () => '' }],
  maxTurns: 16,
  signal: new AbortController().signal,
  delta: () => {},
  thread: 't1',
  ...over,
})

test('one Claude process serves a thread across messages and restarts when it must', async (t) => {
  const real = { ...claudeRuntime }
  t.after(() => {
    Object.assign(claudeRuntime, real)
    closeClaudeSessions()
  })
  const log = fakeClaude()
  assert.equal(await claudeAgent(request({})), 'echo full history')
  assert.equal(await claudeAgent(request({ resume: true, followUp: 'next' })), 'echo next')
  assert.equal(log.started, 1)
  assert.deepEqual(log.prompts, ['full history', 'next'])
  // New project instructions change the system prompt: a fresh session.
  await claudeAgent(request({ resume: true, followUp: 'x', system: 'changed' }))
  assert.equal(log.started, 2)
  assert.equal(log.closed, 1)
  assert.equal(log.prompts.at(-1), 'full history')
  // Without resume the engine saw other changes: a fresh session too.
  await claudeAgent(request({ system: 'changed' }))
  assert.equal(log.started, 3)
  // Stop ends the process, and the next message starts over.
  const controller = new AbortController()
  const hung = claudeAgent(
    request({ system: 'changed', resume: true, followUp: 'hang', signal: controller.signal }),
  )
  await delay(20)
  controller.abort()
  await assert.rejects(hung)
  assert.equal(claudeSessions.has('t1'), false)
  await claudeAgent(request({ system: 'changed', resume: true, followUp: 'after stop' }))
  assert.equal(log.started, 4)
  assert.equal(log.prompts.at(-1), 'full history')
  // Idle sessions close by themselves.
  claudeRuntime.idleMs = 10
  await claudeAgent(request({ system: 'changed', resume: true, followUp: 'last' }))
  await delay(50)
  assert.equal(claudeSessions.has('t1'), false)
})

test('a memory or mode change reaches a live Claude session as a message', async (t) => {
  const real = { ...claudeRuntime }
  t.after(() => {
    Object.assign(claudeRuntime, real)
    closeClaudeSessions()
  })
  const log = fakeClaude()
  let options: any
  const query = claudeRuntime.query
  claudeRuntime.query = (params) => {
    options = params.options
    return query(params)
  }
  await claudeAgent(request({ context: 'Shared memory: a' }))
  assert.match(options.systemPrompt, /^system\nShared memory: a$/)
  await claudeAgent(request({ context: 'Shared memory: a', resume: true, followUp: 'same' }))
  await claudeAgent(request({ context: 'Shared memory: a\nb', resume: true, followUp: 'changed' }))
  assert.equal(log.started, 1)
  assert.equal(log.prompts[1], 'same')
  assert.equal(
    log.prompts[2],
    'Vector settings changed. These replace the earlier ones:\nShared memory: a\nb\n\nchanged',
  )
  await claudeAgent(request({ context: 'Shared memory: a\nb', resume: true, followUp: 'again' }))
  assert.equal(log.prompts[3], 'again')
})

test('idle Claude sessions past the cap close, least recently used first', async (t) => {
  const real = { ...claudeRuntime }
  t.after(() => {
    Object.assign(claudeRuntime, real)
    closeClaudeSessions()
  })
  fakeClaude()
  claudeRuntime.maxSessions = 2
  await claudeAgent(request({ thread: 'a' }))
  await delay(2)
  await claudeAgent(request({ thread: 'b' }))
  await delay(2)
  await claudeAgent(request({ thread: 'a', resume: true, followUp: 'touch' }))
  await claudeAgent(request({ thread: 'c' }))
  assert.deepEqual([...claudeSessions.keys()].sort(), ['a', 'c'])
})

// A stand-in for the Codex App Server: answers the JSON-RPC handshake, then
// runs one turn that calls a Vector tool and finishes with the tool's output.
function fakeCodex(options: { rejectTools?: boolean } = {}) {
  const log = {
    thread: undefined as any,
    responses: [] as any[],
    started: 0,
    threads: 0,
    inputs: [] as string[],
  }
  let total = 0
  codexProcess.path = async () => 'codex'
  codexProcess.stream = async function* (_exe, _args, _cwd, signal, init) {
    log.started++
    const queue: any[] = []
    let wake: (() => void) | undefined
    const push = (data: any) => {
      queue.push(data)
      wake?.()
    }
    const send = (msg: any): boolean => {
      reply(msg)
      return true
    }
    const reply = (msg: any) => {
      if (msg.id === 100) {
        log.responses.push(msg)
        push({ method: 'item/started', params: { threadId: 'th', item: { type: 'agentMessage' } } })
        push({ method: 'item/agentMessage/delta', params: { threadId: 'th', delta: 'Done' } })
        const text = 'Done: ' + msg.result.contentItems[0].text
        push({ method: 'item/completed', params: { threadId: 'th', item: { type: 'agentMessage', text } } })
        // Usage is cumulative for the thread: 100 input (60 cached) per turn.
        total++
        push({
          method: 'thread/tokenUsage/updated',
          params: {
            threadId: 'th',
            tokenUsage: {
              total: { inputTokens: 100 * total, cachedInputTokens: 60 * total, outputTokens: 10 * total },
            },
          },
        })
        push({ method: 'turn/completed', params: { threadId: 'th', turn: { status: 'completed' } } })
        return
      }
      const results: Record<string, any> = {
        initialize: {},
        'account/read': { account: { type: 'chatgpt' } },
        'config/read': {
          config: {
            features: Object.fromEntries(
              [
                'apps',
                'browser_use',
                'computer_use',
                'shell_tool',
                'unified_exec',
                'hooks',
                'plugins',
                'view_image',
                'image_generation',
                'code_mode',
                'multi_agent',
                'multi_agent_v2',
                'skill_search',
                'tool_search',
                'memories',
                'remote_plugin',
                'tool_suggest',
              ].map((k) => [k, false]),
            ),
            web_search: 'disabled',
          },
        },
        'thread/start': {
          modelProvider: 'openai',
          approvalPolicy: 'never',
          sandbox: { type: 'readOnly', networkAccess: false },
          thread: { id: 'th' },
        },
        'mcpServerStatus/list': { data: [] },
        'turn/start': {},
      }
      if (msg.id === undefined) return
      if (msg.method === 'turn/start') log.inputs.push(msg.params.input[0].text)
      if (msg.method === 'thread/start') {
        log.threads++
        log.thread = msg.params
        if (options.rejectTools) return push({ id: msg.id, error: { message: 'unknown field dynamicTools' } })
      }
      push({ id: msg.id, result: results[msg.method] })
      if (msg.method === 'turn/start') {
        push({ method: 'item/started', params: { threadId: 'th', item: { type: 'agentMessage' } } })
        push({ method: 'item/agentMessage/delta', params: { threadId: 'th', delta: 'Let me look. ' } })
        push({
          id: 100,
          method: 'item/tool/call',
          params: { threadId: 'th', namespace: null, tool: 'read', arguments: { file: 'note.md' } },
        })
      }
    }
    init(send)
    while (true) {
      signal.throwIfAborted()
      const data = queue.shift()
      if (data) yield { data, send }
      else await new Promise<void>((resolve) => (wake = resolve))
    }
  }
  return log
}

test('Codex calls Vector tools natively inside one App Server turn', async (t) => {
  const real = { ...codexProcess }
  t.after(() => Object.assign(codexProcess, real))
  const log = fakeCodex()
  const reads: unknown[] = []
  const turns: string[] = []
  let streamed = ''
  const answer = await codexAgent({
    ...request({ thread: undefined }),
    model: { id: 'codex', provider: 'codex', label: 'Codex', model: '', tools: true, vision: true },
    tools: [{ name: 'read', run: async (args) => (reads.push(args), 'file text') }],
    delta: (s) => (streamed += s),
    turn: () => turns.push(streamed),
  })
  assert.equal(answer, 'Done: file text')
  assert.deepEqual(reads, [{ file: 'note.md' }])
  assert.equal(log.thread.isolatedDynamicTools, true)
  assert.equal(log.thread.developerInstructions, '')
  assert.deepEqual(log.thread.environments, [])
  assert.deepEqual(
    log.thread.dynamicTools.map((d: any) => [d.type, d.name, d.inputSchema.type]),
    [['function', 'read', 'object']],
  )
  assert.equal(log.responses[0].result.success, true)
  assert.equal(turns.length, 2)
})

test('a Codex thread lives across messages and receives only the new one', async (t) => {
  const real = { ...codexProcess }
  t.after(() => {
    Object.assign(codexProcess, real)
    closeClaudeSessions()
  })
  const log = fakeCodex()
  const usage: any[] = []
  const codexRequest = (over: Partial<AgentRequest>) =>
    request({
      model: { id: 'codex', provider: 'codex', label: 'Codex', model: '', tools: true, vision: true },
      onUsage: (u) => usage.push(u),
      context: 'Shared memory: a',
      ...over,
    })
  assert.equal(await codexAgent(codexRequest({})), 'Done: ')
  assert.equal(await codexAgent(codexRequest({ resume: true, followUp: 'next' })), 'Done: ')
  assert.equal(log.started, 1)
  assert.equal(log.threads, 1)
  assert.deepEqual(log.inputs, ['full history', 'next'])
  assert.match(log.thread.baseInstructions, /^system\nShared memory: a$/)
  // Each turn reports its own share of the thread's cumulative usage.
  assert.deepEqual(usage, [
    { inputTokens: 100, outputTokens: 10, cacheReadTokens: 60 },
    { inputTokens: 100, outputTokens: 10, cacheReadTokens: 60 },
  ])
  await codexAgent(codexRequest({ resume: true, followUp: 'memo', context: 'Shared memory: b' }))
  assert.match(
    log.inputs.at(-1)!,
    /^Vector settings changed\. These replace the earlier ones:\nShared memory: b\n\nmemo$/,
  )
  // Without resume the engine saw other changes: a fresh thread.
  await codexAgent(codexRequest({}))
  assert.equal(log.started, 2)
  assert.equal(log.threads, 2)
})

test('a Codex version without dynamic tools reports NativeUnsupported', async (t) => {
  const real = { ...codexProcess }
  t.after(() => Object.assign(codexProcess, real))
  fakeCodex({ rejectTools: true })
  await assert.rejects(
    codexAgent({
      ...request({ thread: undefined }),
      model: { id: 'codex', provider: 'codex', label: 'Codex', model: '', tools: true, vision: true },
    }),
    NativeUnsupported,
  )
})

// Per-chat permission modes on the native path. A pause must end the
// provider turn, not reach the model as an ordinary tool error.
test('native Plan mode pauses the turn and stops the provider', async (t) => {
  let aborted = false
  let seen: AgentRequest | undefined
  const { app, p, lead, root } = fixture(t, async (req) => {
    seen = req
    req.signal.addEventListener('abort', () => (aborted = true))
    await call(req, 'write', { file: 'note.md', text: 'changed' }).catch(() => {})
    // A real provider would keep going; the aborted signal ends it.
    req.signal.throwIfAborted()
    return 'should not finish'
  })
  writeFileSync(join(root, 'note.md'), 'original')
  lead.mode = 'plan'
  const answer = await app.run(p, lead, 'change the note')
  assert.match(answer, /^Paused: Plan mode blocked write/)
  assert.equal(aborted, true)
  assert.equal(lead.state, 'Paused')
  assert.equal(read(p, 'note.md').text, 'original')
  assert.ok(lead.messages.at(-1)?.checkpoint)
  // The mode and step budget reach the provider.
  assert.match(seen!.context!, /Current Vector mode: Plan/)
  assert.equal(seen!.maxTurns, 40)
})

test('native step limit becomes a resumable pause', async (t) => {
  const { app, p, lead } = fixture(t, async (req) => {
    const { StepLimit } = await import('./providers.js')
    throw new StepLimit(req.maxTurns)
  })
  const answer = await app.run(p, lead, 'long task')
  assert.equal(
    answer,
    'Paused: Paused after 40 steps. Continue for up to 40 more steps. Do not retry this job automatically.',
  )
  assert.equal(lead.state, 'Paused')
})

test('native loop detector pauses a third identical request', async (t) => {
  let runs = 0
  const { app, p, lead, root } = fixture(t, async (req) => {
    for (let i = 0; i < 3; i++) {
      const out = await call(req, 'read', { file: 'note.md' })
      if (out.startsWith('Error')) runs++
      req.signal.throwIfAborted()
    }
    return 'looped'
  })
  p.trusted = true
  writeFileSync(join(root, 'note.md'), 'same')
  const answer = await app.run(p, lead, 'read it')
  assert.match(answer, /^Paused: Loop limit reached/)
  assert.equal(runs, 0)
})

test('a panel command can return an image to a vision model', async (t) => {
  const png = 'data:image/png;base64,iVBORw0KGgo='
  let seen: unknown
  const { app, p, lead } = fixture(t, async (req) => {
    seen = await callRaw(req, 'panel', { action: 'command', panel: 'cad-1', name: 'snapshot' })
    return 'looked'
  })
  app.panels = async (_p, r) =>
    r.op === 'command' && r.check ? { effect: 'view', title: 'CAD' } : { text: 'Front view', image: png }
  assert.equal(await app.run(p, lead, 'look at the part'), 'looked')
  assert.deepEqual(seen, { text: 'Front view', image: png })
  // Anything that is not an image data URL stays out of the model's context.
  app.panels = async (_p, r) =>
    r.op === 'command' && r.check ? { effect: 'view', title: 'CAD' } : { text: 'x', image: 'javascript:1' }
  assert.equal(await app.run(p, lead, 'again'), 'looked')
  assert.match(String(seen), /was not a PNG/)
})
