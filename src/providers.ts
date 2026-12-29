import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { Readable } from 'node:stream'
import { defaults, type Model } from './shared.js'
import { APP_NAME } from './brand.js'
import { unpacked } from './app-paths.js'
import { claudeWindows, codexWindows, responseTokens, type ProviderUsage, type UsageReport } from './usage.js'
import {
  createSdkMcpServer,
  query,
  tool,
  type Options,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { descriptions, specs, type Action } from './actions.js'
import { z } from 'zod'

type Request = {
  model: Model
  system: string
  prompt: string
  image?: string
  delta: (s: string) => void
  onUsage?: (report: UsageReport) => void
  // Native tools (Codex dynamic tools). Without them Codex has no tools.
  tools?: AgentTool[]
  maxTurns?: number
  turn?: () => void
  // Lets the provider search the web and open what it found, and nothing else. Gets the addresses in
  // each batch of results; Codex may not report any.
  web?: (addresses: string[]) => void
}
const run = promisify(execFile)

// The installed provider can't take Vector's tools natively. The engine falls
// back to the legacy JSON loop for that provider.
export class NativeUnsupported extends Error {}
// The model used every step it was given. The engine turns this into a pause
// the user can continue from.
export class StepLimit extends Error {
  constructor(public steps: number) {
    super('Reached the ' + steps + '-step limit. Send another message to continue.')
  }
}
// Unpacked from app.asar in the installed app (package.json build.asarUnpack).
export const claude = unpacked(
  fileURLToPath(new URL('../node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe', import.meta.url)),
)
const claudeFlags = (tools: string, mode: string) => [
  '--restricted',
  '--safe-mode',
  '--strict-mcp-config',
  '--tools',
  tools,
  '--permission-mode',
  mode,
]
const claudeIsolation = claudeFlags('', 'dontAsk')
// Every use of these two tools is first put to Vector (webPermission).
const webTools = ['WebSearch', 'WebFetch']
const claudeSearch = [
  ...claudeFlags(webTools.join(), 'default'),
  '--permission-prompt-tool',
  'stdio',
  '--max-turns',
  '20',
]
const addressesIn = (found: unknown) => [
  ...new Set(JSON.stringify(found ?? '').match(/https?:\/\/[^\s"\\<>]+/g)),
]
// The addresses a WebSearch returned. The text beside them is a model's, and an
// opened page's text is a stranger's, so neither counts.
export const claudeFound = (result: any): string[] =>
  Array.isArray(result?.results)
    ? result.results.flatMap((r: any) =>
        Array.isArray(r?.content) ? r.content.map((p: any) => String(p?.url)) : [],
      )
    : []
// Only pages the search returned may be opened. Otherwise a page could talk the
// model into an address that carries something out or lies on the home network.
export const webPermission = (tool: string, input: any, found: Set<string>) =>
  tool === 'WebSearch' || (tool === 'WebFetch' && found.has(input?.url))
    ? { behavior: 'allow', updatedInput: input }
    : { behavior: 'deny', message: 'Open only pages from your search results, with their exact address.' }
const codexOff = [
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
]

// The CLIs own sign-in. Never transfer API keys, provider URL overrides,
// desktop tool pipes or an enclosing agent session into a worker.
function environment() {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (
      /^(?:PATH|PATHEXT|WINDIR|SYSTEMROOT|SYSTEMDRIVE|COMSPEC|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|USERNAME|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|TEMP|TMP|LANG|TZ|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i.test(
        k,
      )
    )
      env[k] = v
  }
  return env
}
let resolvedCodex: string | undefined
async function codexPath(signal: AbortSignal) {
  if (resolvedCodex && existsSync(resolvedCodex)) return resolvedCodex
  const runtime = process.env.CODEX_APP_RUNTIME_CLI_PATH
  if (runtime && existsSync(runtime)) return (resolvedCodex = runtime)
  const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  const appPath = await run(
    join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', '(Get-AppxPackage -Name OpenAI.Codex).InstallLocation'],
    { signal, windowsHide: true, env: environment(), cwd: tmpdir() },
  ).catch(() => null)
  if (appPath?.stdout.trim()) {
    const bin = join(appPath.stdout.trim(), 'app', 'resources', 'codex.exe')
    if (existsSync(bin)) return (resolvedCodex = bin)
  }
  const cli = await run(join(system, 'where.exe'), ['codex.exe'], {
    signal,
    windowsHide: true,
    cwd: tmpdir(),
  }).catch(() => null)
  if (!cli?.stdout.trim()) throw Error('Install Codex for Windows, then run codex login.')
  return (resolvedCodex = cli.stdout.trim().split(/\r?\n/)[0])
}

// Each session has an empty working directory. Project files are accessed
// through the host's permissions layer, never through the provider's CLI.
async function isolated<T>(fn: (cwd: string) => Promise<T>) {
  const cwd = mkdtempSync(join(tmpdir(), 'agent-run-'))
  try {
    return await fn(cwd)
  } finally {
    try {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 2, retryDelay: 30 })
    } catch {}
  }
}

// One JSON message per line. Node's readline also ends a line at U+2028 and U+2029,
// which JSON leaves as they are, so text copied from Instagram broke a message in two.
async function* jsonLines(input: Readable) {
  input.setEncoding('utf8')
  let rest = ''
  try {
    for await (const chunk of input) {
      const parts = (chunk as string).split('\n')
      parts[0] = rest + parts[0]
      rest = parts.pop()!
      yield* parts
    }
  } catch (error) {
    // Closed from our side. The caller knows why.
    if ((error as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error
    return
  }
  if (rest) yield rest
}

async function* stream(
  exe: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  init: (send: (data: unknown) => void) => void,
  end = false,
) {
  signal.throwIfAborted()
  const proc = spawn(exe, args, { signal, cwd, windowsHide: true, env: environment(), stdio: 'pipe' })
  let failure: Error | undefined
  proc.on('error', (err) => {
    failure = err
    proc.stdout.destroy()
  })
  proc.stdin.on('error', (err) => {
    failure = err
    proc.stdout.destroy()
  })
  proc.stderr.resume() // Avoid logging CLI diagnostics containing session data.
  const closed = new Promise<void>((resolve) => proc.once('close', () => resolve()))
  const send = (data: unknown) => proc.stdin.write(JSON.stringify(data) + '\n')
  try {
    init(send)
    if (end) proc.stdin.end()
    for await (const line of jsonLines(proc.stdout)) {
      signal.throwIfAborted()
      if (!line.trim()) continue
      let data
      try {
        data = JSON.parse(line)
      } catch {
        throw Error('Unexpected response from provider CLI. Check its version.')
      }
      yield { data, send }
    }
    signal.throwIfAborted()
    if (failure) throw failure
    throw Error('Provider exited before finishing. Check sign-in and installed CLI version.')
  } finally {
    proc.stdout.destroy()
    if (proc.exitCode === null && !proc.killed) proc.kill()
    await closed
  }
}

// How Vector starts the Codex App Server. Tests swap in a scripted server.
export const codexProcess = { path: (signal: AbortSignal) => codexPath(signal), stream }

// A live App Server connection with its thread, kept between turns by a
// CodexSession. Ids from 7 up are turns.
type CodexLink = {
  packets: AsyncGenerator<{ data: any; send: (data: unknown) => void }>
  send?: (data: unknown) => void
  threadId: string
  nextId: number
  // The thread's cumulative token usage at the end of the last turn.
  totals?: Record<string, unknown>
}
function codexInit(send: (data: unknown) => void) {
  send({
    id: 1,
    method: 'initialize',
    params: {
      clientInfo: { name: 'vector_desktop', title: APP_NAME, version: '0.1.0' },
      capabilities: { experimentalApi: true },
    },
  })
}
// Codex's own index of the web. It doesn't open pages live.
const codexSearch = (web: unknown) => (web ? 'cached' : 'disabled')
async function codexConnect(cwd: string, signal: AbortSignal, web = false): Promise<CodexLink> {
  const exe = await codexProcess.path(signal)
  const config = [
    'notify=[]',
    'model_provider="openai"',
    `web_search="${codexSearch(web)}"`,
    'sandbox_mode="read-only"',
    'approval_policy="never"',
    'project_doc_max_bytes=0',
    ...codexOff.map((k) => 'features.' + k + '=false'),
  ]
  const packets = codexProcess.stream(
    exe,
    ['app-server', '--stdio', ...config.flatMap((c) => ['-c', c])],
    cwd,
    signal,
    codexInit,
  )
  return { packets, threadId: '', nextId: 7 }
}
function turnStart(link: CodexLink, req: Request) {
  const input: unknown[] = [{ type: 'text', text: req.prompt, text_elements: [] }]
  if (req.image) input.push({ type: 'image', url: req.image })
  return {
    id: link.nextId++,
    method: 'turn/start',
    params: { threadId: link.threadId, input, environments: [] },
  }
}
// Usage for one turn of a thread that reports cumulative totals.
function turnUsage(total: Record<string, unknown>, before?: Record<string, unknown>) {
  if (!before) return total
  const minus = (k: string) =>
    typeof total[k] === 'number' && typeof before[k] === 'number'
      ? (total[k] as number) - (before[k] as number)
      : total[k]
  return {
    inputTokens: minus('inputTokens'),
    cachedInputTokens: minus('cachedInputTokens'),
    outputTokens: minus('outputTokens'),
  }
}

// Sequential JSON-RPC. Do not create a thread until sign-in and effective
// configuration are verified. Discovery sends account and catalog reads only.
// With a link from an earlier turn, the thread exists: send only the turn.
async function codex(
  cwd: string,
  signal: AbortSignal,
  req?: Request,
  discovery?: { models?: Model[]; usage: ProviderUsage },
  kept?: CodexLink,
): Promise<string> {
  const link = kept ?? (await codexConnect(cwd, signal, !!req?.web))
  try {
    return await codexTurn(link, cwd, signal, req, discovery)
  } finally {
    // A one-shot call ends its process. A kept link stays for the next turn.
    if (!kept) await link.packets.return(undefined)
  }
}
async function codexTurn(
  link: CodexLink,
  cwd: string,
  signal: AbortSignal,
  req?: Request,
  discovery?: { models?: Model[]; usage: ProviderUsage },
): Promise<string> {
  let text = '',
    final = '',
    calls = 0,
    turnId = 0
  let tokens: Record<string, unknown> | undefined
  if (link.threadId && req) {
    const start = turnStart(link, req)
    turnId = start.id
    link.send!(start)
  }
  while (true) {
    const next = await link.packets.next()
    if (next.done) break
    const { data, send } = next.value
    link.send = send
    const threadId = link.threadId
    const { id, method, result, params, error } = data
    if (
      method === 'item/tool/call' &&
      id !== undefined &&
      req?.tools &&
      threadId &&
      params?.threadId === threadId
    ) {
      // Codex asks Vector to run one of the tools it was given. Its own
      // shell, file and MCP tools stay disabled and are refused below.
      const found = params.namespace ? undefined : req.tools.find((t) => t.name === params.tool)
      if (!found) {
        send({ id, result: { success: false, contentItems: [{ type: 'inputText', text: 'Unknown tool.' }] } })
        continue
      }
      if (++calls > (req.maxTurns ?? 16)) throw new StepLimit(req.maxTurns ?? 16)
      const output = await found.run(params.arguments ?? {})
      signal.throwIfAborted()
      const picture = typeof output === 'string' ? undefined : imageParts(output.image) && output.image
      send({
        id,
        result: {
          success: true,
          contentItems: [
            { type: 'inputText', text: outputText(output) },
            ...(picture ? [{ type: 'inputImage', imageUrl: picture }] : []),
          ],
        },
      })
      continue
    }
    if (method && id !== undefined) {
      send({ id, error: { code: -32601, message: 'Native actions are disabled' } })
      throw Error('Blocked a native Codex request. Use the project tools instead.')
    }
    if (id === 8 && discovery) {
      const windows = codexWindows(result)
      if (windows.length) discovery.usage.codex = windows
      return ''
    }
    if (error && id === 5 && req?.tools)
      throw new NativeUnsupported('This Codex version does not accept Vector tools natively.')
    if (error) throw Error('Codex · ' + String(error.message).slice(0, 450))
    if (id === 1) {
      send({ method: 'initialized', params: {} })
      send({ id: 2, method: 'account/read', params: { refreshToken: false } })
    } else if (id === 2) {
      if (result.account?.type !== 'chatgpt')
        throw Error('Run codex login and sign in with ChatGPT. API access is disabled.')
      if (!req) send({ id: 3, method: 'model/list', params: { modelProvider: 'openai' } })
      else send({ id: 4, method: 'config/read', params: { cwd } })
    } else if (id === 3 && discovery) {
      discovery.models = result.data
        .filter((m: any) => !m.hidden)
        .map((m: any) => ({
          provider: 'codex',
          id: 'codex:' + m.model,
          model: m.model,
          label: 'Codex · ' + m.displayName,
          vision: m.inputModalities.includes('image'),
          tools: true,
        }))
      send({ id: 8, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } })
    } else if (req && id === 4) {
      const c = result.config
      if (
        codexOff.some((k) => c.features?.[k] !== false) ||
        c.notify?.length ||
        c.web_search !== codexSearch(req.web) ||
        c.openai_base_url ||
        c.model_providers?.openai
      )
        throw Error('Codex configuration prevents isolated subscription use.')
      const mcp_servers = Object.fromEntries(
        Object.keys(c.mcp_servers ?? {}).map((k) => [k, { enabled: false }]),
      )
      send({
        id: 5,
        method: 'thread/start',
        params: {
          modelProvider: 'openai',
          model: req.model.model || undefined,
          allowProviderModelFallback: false,
          cwd,
          ephemeral: true,
          environments: [],
          approvalPolicy: 'never',
          sandbox: 'read-only',
          baseInstructions: req.system,
          config: { mcp_servers },
          ...(req.tools && {
            // A fresh thread without inherited instructions, MCP or built-in
            // tools, holding only Vector's tools.
            // Isolation requires both instruction fields to be explicit.
            developerInstructions: '',
            isolatedDynamicTools: true,
            dynamicTools: req.tools.map((t) => ({
              type: 'function',
              name: t.name,
              description: descriptions[t.name],
              inputSchema: z.toJSONSchema(z.object(specs[t.name]).strict()),
            })),
          }),
        },
      })
    } else if (req && id === 5) {
      if (
        result.modelProvider !== 'openai' ||
        result.approvalPolicy !== 'never' ||
        result.sandbox.type !== 'readOnly' ||
        result.sandbox.networkAccess
      )
        throw Error('Codex did not accept the read-only sandbox.')
      link.threadId = result.thread.id
      send({ id: 6, method: 'mcpServerStatus/list', params: { threadId: link.threadId } })
    } else if (req && id === 6) {
      if (
        result.nextCursor ||
        result.data.some((s: any) => s.runtimeStatus !== 'disabled' || Object.keys(s.tools).length)
      )
        throw Error('Codex has external tools enabled. Work stopped before sending the prompt.')
      const start = turnStart(link, req)
      turnId = start.id
      send(start)
    } else if (req && threadId && params?.threadId === threadId) {
      if (method === 'thread/tokenUsage/updated') {
        // Updates are cumulative for the thread, across its turns.
        if (params.tokenUsage?.total && typeof params.tokenUsage.total === 'object')
          tokens = params.tokenUsage.total
      } else if (method === 'item/started' && params.item?.type === 'agentMessage') {
        // A new message after a tool call: drop prose streamed before it.
        text = ''
        req.turn?.()
      } else if (method === 'item/agentMessage/delta') {
        text += params.delta
        req.delta(params.delta)
      } else if (method === 'item/completed' && params.item?.type === 'agentMessage') {
        final = params.item.text
      } else if (method === 'item/completed' && params.item?.type === 'webSearch') {
        req.web?.(addressesIn(params.item))
      } else if (method === 'turn/completed') {
        if (tokens) {
          const usage = responseTokens('codex', turnUsage(tokens, link.totals))
          link.totals = tokens
          if (usage) req.onUsage?.(usage)
        }
        if (params.turn.status !== 'completed')
          throw Error(params.turn.error?.message || 'Codex ' + params.turn.status)
        return final || text
      }
    }
  }
  throw Error('Codex stopped unexpectedly.')
}

// Agent SDK's experimental get_usage control message. There is no user
// prompt, and skip_behaviors prevents a scan of local Claude transcripts.
async function claudePlan(cwd: string, signal: AbortSignal) {
  const messages = stream(
    claude,
    [
      ...claudeIsolation,
      '-p',
      '--no-session-persistence',
      '--verbose',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--system-prompt-snapshot',
      'off',
    ],
    cwd,
    signal,
    (send) =>
      send({
        type: 'control_request',
        request_id: 'plan',
        request: { subtype: 'get_usage', skip_behaviors: true },
      }),
  )
  for await (const { data } of messages) {
    if (data.type === 'control_response' && data.response?.request_id === 'plan')
      return claudeWindows(data.response.response)
  }
  return []
}

async function claudeAccount(cwd: string, signal: AbortSignal) {
  if (!existsSync(claude)) throw Error('Run npm install to restore the Claude Code CLI.')
  let status
  try {
    const { stdout } = await run(claude, [...claudeIsolation, 'auth', 'status'], {
      cwd,
      signal,
      windowsHide: true,
      env: environment(),
    })
    status = JSON.parse(stdout)
  } catch {
    signal.throwIfAborted()
  }
  if (!status?.loggedIn || status.authMethod !== 'claude.ai')
    throw Error(
      'Run .\\node_modules\\.bin\\claude.cmd auth login with a Claude subscription. API access is disabled.',
    )
}

async function claudeTurn(cwd: string, signal: AbortSignal, req: Request) {
  await claudeAccount(cwd, signal)
  // Keep instructions and user content out of the process command line.
  const systemFile = join(cwd, 'instructions.txt')
  writeFileSync(systemFile, req.system, { mode: 0o600 })
  const args = [
    ...(req.web ? claudeSearch : claudeIsolation),
    '-p',
    '--no-session-persistence',
    '--verbose',
    '--include-partial-messages',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--system-prompt-file',
    systemFile,
    '--system-prompt-snapshot',
    'off',
  ]
  if (req.model.model) args.push('--model', req.model.model)
  const content: unknown[] = [{ type: 'text', text: req.prompt }]
  if (req.image) {
    const [prefix, data] = req.image.split(',')
    content.push({ type: 'image', source: { type: 'base64', media_type: prefix.slice(5, -7), data } })
  }
  let text = ''
  const messages = stream(
    claude,
    args,
    cwd,
    signal,
    (send) => send({ type: 'user', message: { role: 'user', content } }),
    // Permission answers go in the same way.
    !req.web,
  )
  const found = new Set<string>()
  for await (const { data, send } of messages) {
    if (
      data.type === 'system' &&
      data.subtype === 'init' &&
      (data.tools?.some((t: string) => !req.web || !webTools.includes(t)) || data.mcp_servers?.length)
    )
      throw Error('Claude has native tools enabled. Task stopped.')
    if (data.type === 'stream_event' && data.event?.delta?.type === 'text_delta') {
      text += data.event.delta.text
      req.delta(data.event.delta.text)
    }
    if (req.web && data.type === 'user') {
      const pages = claudeFound(data.tool_use_result)
      for (const p of pages) found.add(p)
      if (pages.length) req.web(pages)
    }
    if (req.web && data.type === 'control_request' && data.request?.subtype === 'can_use_tool') {
      const response = webPermission(data.request.tool_name, data.request.input, found)
      send({
        type: 'control_response',
        response: { subtype: 'success', request_id: data.request_id, response },
      })
    }
    if (data.type === 'result') {
      const tokens = responseTokens('claude', data.usage)
      if (tokens) req.onUsage?.(tokens)
      if (data.is_error || data.subtype !== 'success')
        throw Error('Claude · ' + String(data.result || data.errors?.[0] || data.subtype).slice(0, 450))
      return String(data.result || text)
    }
  }
  throw Error('Claude stopped unexpectedly.')
}

const ollama = 'http://127.0.0.1:11434/api/'
async function local(path: string, signal: AbortSignal, body?: object) {
  const response = await fetch(ollama + path, {
    method: body ? 'POST' : 'GET',
    signal,
    redirect: 'error',
    body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
  if (!response.ok)
    throw Error('Ollama · ' + String((await response.json()).error || response.status).slice(0, 450))
  return response
}
async function details(name: string, signal: AbortSignal) {
  const info = await (await local('show', signal, { model: name })).json()
  if (!info.details?.family || info.remote_host || info.remote_model || /(:|-)cloud($|:)/i.test(name))
    throw Error('Choose a locally installed Ollama model.')
  return { caps: (info.capabilities || []) as string[], context: localContext(info.model_info) }
}
const capabilities = async (name: string, signal: AbortSignal) => (await details(name, signal)).caps
// Ollama's default context window is small (4,096 tokens on current builds)
// and it drops anything past it without an error. Vector asks for the model's
// own window, up to this cap: larger windows take more memory on the GPU.
export const ollamaContext = 16384
function localContext(info: unknown) {
  const entries = Object.entries(info && typeof info === 'object' ? info : {})
  const found = entries.find(([k, v]) => k.endsWith('.context_length') && Number.isSafeInteger(v) && v > 0)
  return Math.min(found ? Number(found[1]) : ollamaContext, ollamaContext)
}
async function localModels(signal: AbortSignal): Promise<Model[]> {
  const tags = await (await local('tags', signal)).json()
  const models: Model[] = []
  await Promise.all(
    tags.models.map(async ({ name }: { name: string }) => {
      const { caps, context } = await details(name, signal).catch(() => ({
        caps: [] as string[],
        context: 0,
      }))
      if (caps.includes('completion'))
        models.push({
          provider: 'ollama',
          id: 'ollama:' + name,
          model: name,
          label: 'Local · ' + name,
          vision: caps.includes('vision'),
          tools: caps.includes('tools'),
          context,
        })
    }),
  )
  return models.sort((a, b) => a.id.localeCompare(b.id))
}
async function localTurn(req: Request, signal: AbortSignal) {
  const { caps, context } = await details(req.model.model, signal)
  if (!caps.includes('completion') || (req.image && !caps.includes('vision')))
    throw Error('Local model capabilities changed. Refresh models.')
  const response = await local('chat', signal, {
    model: req.model.model,
    stream: true,
    options: { num_ctx: context },
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: req.prompt, images: req.image ? [req.image.split(',')[1]] : undefined },
    ],
  })
  if (!response.body) throw Error('No response from Ollama.')
  let pending = '',
    text = ''
  const decoder = new TextDecoder()
  const reader = response.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      pending += decoder.decode(value, { stream: !done })
      const lines = pending.split('\n')
      pending = done ? '' : lines.pop()!
      for (const line of lines) {
        if (!line.trim()) continue
        const packet = JSON.parse(line)
        if (packet.error) throw Error(packet.error)
        const part = packet.message?.content
        if (part) {
          text += part
          req.delta(part)
        }
        if (packet.done) return text
      }
      if (done) throw Error('Ollama response was interrupted.')
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function discover(): Promise<{
  models: Model[]
  status: Record<string, string>
  usage: ProviderUsage
}> {
  const signal = AbortSignal.timeout(12_000)
  const discovery: { models?: Model[]; usage: ProviderUsage } = { usage: {} }
  const [openai, anthropic, localResult] = await Promise.allSettled([
    isolated((cwd) => codex(cwd, signal, undefined, discovery)),
    isolated(async (cwd) => {
      await claudeAccount(cwd, signal)
      // Missing or unsupported usage reports must not hide a valid login.
      const windows = await claudePlan(cwd, signal).catch(() => [])
      if (windows.length) discovery.usage.claude = windows
    }),
    localModels(signal),
  ])
  const cloud = discovery.models ?? []
  const installed = localResult.status === 'fulfilled' ? localResult.value : []
  return {
    models: [...defaults, ...cloud, ...installed],
    usage: discovery.usage,
    status: {
      codex: discovery.models || openai.status === 'fulfilled' ? 'ChatGPT signed in' : openai.reason.message,
      claude: anthropic.status === 'fulfilled' ? 'Claude signed in' : anthropic.reason.message,
      ollama:
        localResult.status === 'fulfilled'
          ? installed.length + ' local model' + (installed.length === 1 ? '' : 's')
          : 'Start Ollama on this PC.',
      demo: 'Offline simulation',
    },
  }
}

export async function complete(
  model: Model,
  system: string,
  prompt: string,
  image: string | undefined,
  signal: AbortSignal,
  delta: (s: string) => void,
  onUsage?: (report: UsageReport) => void,
  web?: Request['web'],
): Promise<string> {
  signal.throwIfAborted()
  if (image && (!model.vision || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(image)))
    throw Error('Choose a vision model and a JPEG or PNG image.')
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)])
  const req = { model, system, prompt, image, delta, onUsage, web }
  let result: string
  switch (model.provider) {
    case 'codex':
      result = await isolated((cwd) => codex(cwd, deadline, req))
      break
    case 'claude':
      result = await isolated((cwd) => claudeTurn(cwd, deadline, req))
      break
    case 'ollama':
      if (web) throw Error('Local models can’t search the web.')
      result = await localTurn(req, deadline)
      break
    default:
      throw Error('Demo mode is handled by the coordinator.')
  }
  deadline.throwIfAborted()
  if (!result.trim()) throw Error('The model returned an empty response.')
  return result
}

// ---------------------------------------------------------------------------
// Native agent loop (Claude)
//
// The legacy path above runs one CLI process per model round and asks the
// model to answer with bare JSON when it wants a tool. Here Claude Code runs
// its own multi-step loop and calls Vector's tools through native tool use.
// The tools are served by an in-process MCP server: the CLI sends each call
// back over its stdio control channel, so no socket is opened. Each handler
// is Vector's own `perform`, which still asks the user for approval.
//
// A thread keeps one live Claude Code session between messages, so a
// follow-up sends only the new message instead of replaying the whole
// conversation, and the provider's prompt cache stays warm.
// ---------------------------------------------------------------------------

// A tool result: text, or text with one image (a data URL) for vision models,
// such as a CAD panel's view of the model.
export type ToolOutput = string | { text: string; image?: string }
export const outputText = (o: ToolOutput) => (typeof o === 'string' ? o : o.text)
export type AgentTool = { name: Action; run: (args: any) => Promise<ToolOutput> }
function imageParts(image?: string) {
  const m = image && /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(image)
  return m ? { mimeType: m[1], data: m[2] } : undefined
}
export type AgentRequest = {
  model: Model
  system: string
  // Instructions that change during a conversation (project memory, the
  // permission mode). A live session receives a change as a message, so its
  // prompt cache survives; a new session gets them after the system prompt.
  context?: string
  // The whole conversation, used when a session starts.
  prompt: string
  image?: string
  tools: AgentTool[]
  maxTurns: number
  signal: AbortSignal
  delta: (s: string) => void
  // Called when the model starts a new assistant turn, so the UI can drop
  // prose it streamed before a tool call.
  turn?: () => void
  onUsage?: (report: UsageReport) => void
  // Keep the session alive for this thread. With resume, a live session that
  // matches sends only followUp, the newest message.
  thread?: string
  resume?: boolean
  followUp?: string
}
export type AgentRunner = (req: AgentRequest) => Promise<string>
const withContext = (req: Pick<AgentRequest, 'system' | 'context'>) =>
  req.context ? req.system + '\n' + req.context : req.system

export const SERVER = 'vector'
export const toolName = (name: Action) => 'mcp__' + SERVER + '__' + name

// Every option that keeps the CLI isolated, in one place so a test can check
// it. `run` receives each tool call; a session points it at the current turn.
export function claudeAgentOptions(
  cwd: string,
  req: Pick<AgentRequest, 'model' | 'system' | 'context' | 'tools' | 'maxTurns'>,
  abortController: AbortController,
  run: (name: Action, args: any) => Promise<ToolOutput> = (name, args) =>
    req.tools.find((t) => t.name === name)!.run(args),
): Options {
  const server = createSdkMcpServer({
    name: SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: req.tools.map((t) =>
      tool(t.name, descriptions[t.name], specs[t.name], async (args) => {
        const out = await run(t.name, args)
        const picture = typeof out === 'string' ? undefined : imageParts(out.image)
        return {
          content: [
            { type: 'text' as const, text: outputText(out) },
            ...(picture ? [{ type: 'image' as const, ...picture }] : []),
          ],
        }
      }),
    ),
  })
  const allowed = req.tools.map((t) => toolName(t.name))
  return {
    pathToClaudeCodeExecutable: claude,
    cwd,
    env: environment(),
    abortController,
    systemPrompt: withContext(req),
    model: req.model.model || undefined,
    // No built-in tools (shell, file edit, web). Vector's tools are the only ones.
    tools: [],
    mcpServers: { [SERVER]: server },
    strictMcpConfig: true,
    settingSources: [],
    persistSession: false,
    includePartialMessages: true,
    // dontAsk denies anything not listed here, so a tool the CLI adds later
    // can't run without Vector knowing about it. Vector's own approvals run
    // inside each tool handler, so the CLI needs no permission callback.
    permissionMode: 'dontAsk',
    allowedTools: allowed,
    // A limit per user message: each message in a session starts a new count.
    maxTurns: req.maxTurns,
    extraArgs: { restricted: null, 'safe-mode': null, 'system-prompt-snapshot': 'off' },
  }
}

function userMessage(text: string, image?: string): SDKUserMessage {
  const content: any[] = [{ type: 'text', text }]
  if (image) {
    const [prefix, data] = image.split(',')
    content.push({ type: 'image', source: { type: 'base64', media_type: prefix.slice(5, -7), data } })
  }
  return { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }
}

// A session is reused only for the same model, instructions and tool set.
// Changing project instructions or switching model starts fresh. Memory and
// mode changes (req.context) don't: they reach a live session as a message.
const sessionKey = (req: AgentRequest) =>
  createHash('sha256')
    .update(JSON.stringify([req.model.id, req.system, req.tools.map((t) => t.name), req.maxTurns]))
    .digest('hex')

// Swappable for tests, which feed scripted CLI messages through it.
export const claudeRuntime = {
  query: query as (params: {
    prompt: AsyncIterable<SDKUserMessage>
    options: Options
  }) => AsyncIterable<any> & {
    close(): void
  },
  account: (cwd: string, signal: AbortSignal) => claudeAccount(cwd, signal),
  // A Claude subscription caches the conversation for an hour, so a session
  // kept a little under that resumes with its cache still warm.
  idleMs: 55 * 60_000,
  maxSessions: 8,
}

export class ClaudeSession {
  private cwd = mkdtempSync(join(tmpdir(), 'agent-run-'))
  private controller = new AbortController()
  private inbox: SDKUserMessage[] = []
  private wake?: () => void
  private stream: AsyncIterator<any>
  private handle: { close(): void }
  private current?: AgentRequest
  private idle?: NodeJS.Timeout
  private checked = false
  closed = false
  turns = 0
  // The context the model last saw, and when the session was last used.
  context?: string
  used = Date.now()
  get busy() {
    return !!this.current
  }
  constructor(
    readonly key: string,
    req: AgentRequest,
    private onClose: () => void = () => {},
  ) {
    this.context = req.context
    const self = this
    // The CLI reads user messages from this generator for as long as the
    // session lives. It waits here between messages.
    const input = (async function* () {
      while (!self.closed) {
        const next = self.inbox.shift()
        if (next) yield next
        else await new Promise<void>((resolve) => (self.wake = resolve))
      }
    })()
    const options = claudeAgentOptions(this.cwd, req, this.controller, (name, args) => {
      const found = this.current?.tools.find((t) => t.name === name)
      if (!found) throw Error('No active request for this tool call.')
      return found.run(args)
    })
    const run = claudeRuntime.query({ prompt: input, options })
    this.handle = run
    this.stream = run[Symbol.asyncIterator]()
  }
  // Send one user message and read until its result.
  async send(req: AgentRequest, text: string): Promise<string> {
    if (this.closed) throw Error('Claude session ended.')
    if (this.current) throw Error('Claude session is busy.')
    clearTimeout(this.idle)
    this.current = req
    this.used = Date.now()
    this.turns++
    const deadline = AbortSignal.any([req.signal, AbortSignal.timeout(30 * 60_000)])
    const stop = () => this.close()
    deadline.addEventListener('abort', stop, { once: true })
    try {
      if (!this.checked) await claudeRuntime.account(this.cwd, deadline)
      this.inbox.push(userMessage(text, req.image))
      this.wake?.()
      let streamed = ''
      // Stop must not wait for the CLI to notice: race each read against it.
      const stopped = new Promise<never>((_, reject) => {
        const fail = () => reject(deadline.reason ?? Error('Stopped.'))
        if (deadline.aborted) fail()
        else deadline.addEventListener('abort', fail, { once: true })
      })
      stopped.catch(() => {})
      while (true) {
        const { value: message, done } = await Promise.race([this.stream.next(), stopped])
        deadline.throwIfAborted()
        if (done) throw Error('Claude stopped unexpectedly.')
        if (message.type === 'system' && message.subtype === 'init') {
          const extra = message.tools.filter((t: string) => !t.startsWith('mcp__' + SERVER + '__'))
          const servers = message.mcp_servers.filter((s: any) => s.name !== SERVER)
          if (extra.length || servers.length) throw Error('Claude has native tools enabled. Task stopped.')
          this.checked = true
        } else if (message.type === 'stream_event') {
          const event = message.event
          if (event.type === 'message_start') {
            streamed = ''
            req.turn?.()
          } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
            streamed += event.delta.text
            req.delta(event.delta.text)
          }
        } else if (message.type === 'result') {
          const tokens = responseTokens('claude', message.usage)
          if (tokens) req.onUsage?.(tokens)
          if (message.subtype === 'error_max_turns') throw new StepLimit(req.maxTurns)
          if (message.subtype !== 'success' || message.is_error)
            throw Error('Claude · ' + String(message.result || message.subtype).slice(0, 450))
          const final = String(message.result || streamed)
          if (!final.trim()) throw Error('The model returned an empty response.')
          return final
        }
      }
    } catch (e) {
      // After an error or Stop the session's state is uncertain. Start over.
      this.close()
      throw e
    } finally {
      deadline.removeEventListener('abort', stop)
      this.current = undefined
      if (!this.closed) this.idle = setTimeout(() => this.close(), claudeRuntime.idleMs)
    }
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.idle)
    this.controller.abort()
    this.wake?.()
    try {
      this.handle.close()
    } catch {}
    try {
      rmSync(this.cwd, { recursive: true, force: true, maxRetries: 2, retryDelay: 30 })
    } catch {}
    this.onClose()
  }
}

// Live sessions by thread id.
export const claudeSessions = new Map<string, ClaudeSession>()
// Closes Codex sessions too: every live provider session for the thread.
export function closeClaudeSessions(thread?: string) {
  for (const [key, session] of claudeSessions) if (!thread || key === thread) session.close()
  for (const [key, session] of codexSessions) if (!thread || key === thread) session.close()
}

export async function claudeAgent(req: AgentRequest): Promise<string> {
  req.signal.throwIfAborted()
  if (req.image && (!req.model.vision || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(req.image)))
    throw Error('Choose a vision model and a JPEG or PNG image.')
  return sessionSend(claudeSessions, req, (key, onClose) => new ClaudeSession(key, req, onClose))
}

// Codex runs its multi-step loop inside one App Server turn and calls
// Vector's tools as dynamic tools. Like Claude, a thread keeps one App Server
// and its Codex thread between messages, so a follow-up sends only the new
// message and Codex builds on its own history (and compacts it) instead of
// receiving a rebuilt transcript every time. The thread stays ephemeral:
// nothing is written to Codex's session history on disk.
export class CodexSession {
  private cwd = mkdtempSync(join(tmpdir(), 'agent-run-'))
  private controller = new AbortController()
  private link?: CodexLink
  private current?: AgentRequest
  private idle?: NodeJS.Timeout
  context?: string
  used = Date.now()
  closed = false
  get busy() {
    return !!this.current
  }
  constructor(
    readonly key: string,
    req: AgentRequest,
    private onClose: () => void = () => {},
  ) {
    this.context = req.context
  }
  async send(req: AgentRequest, text: string): Promise<string> {
    if (this.closed) throw Error('Codex session ended.')
    if (this.current) throw Error('Codex session is busy.')
    clearTimeout(this.idle)
    this.current = req
    this.used = Date.now()
    const deadline = AbortSignal.any([req.signal, AbortSignal.timeout(30 * 60_000)])
    // Ending the App Server is what stops a wait for its next message.
    const stop = () => this.close()
    deadline.addEventListener('abort', stop, { once: true })
    try {
      deadline.throwIfAborted()
      this.link ??= await codexConnect(this.cwd, this.controller.signal)
      const result = await codex(
        this.cwd,
        deadline,
        {
          model: req.model,
          system: withContext(req),
          prompt: text,
          image: req.image,
          delta: req.delta,
          onUsage: req.onUsage,
          tools: req.tools,
          maxTurns: req.maxTurns,
          turn: req.turn,
        },
        undefined,
        this.link,
      )
      deadline.throwIfAborted()
      if (!result.trim()) throw Error('The model returned an empty response.')
      return result
    } catch (e) {
      // After an error or Stop the thread's state is uncertain. Start over.
      this.close()
      deadline.throwIfAborted()
      throw e
    } finally {
      deadline.removeEventListener('abort', stop)
      this.current = undefined
      if (!this.closed) this.idle = setTimeout(() => this.close(), claudeRuntime.idleMs)
    }
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.idle)
    this.controller.abort()
    void this.link?.packets.return(undefined).catch(() => {})
    try {
      rmSync(this.cwd, { recursive: true, force: true, maxRetries: 2, retryDelay: 30 })
    } catch {}
    this.onClose()
  }
}
export const codexSessions = new Map<string, CodexSession>()

// Reuse a thread's live session when nothing but a new message was added and
// the model, instructions and tools are unchanged. A changed context (memory,
// mode) goes to the live session as a message.
async function sessionSend<S extends ClaudeSession | CodexSession>(
  sessions: Map<string, S>,
  req: AgentRequest,
  create: (key: string, onClose: () => void) => S,
): Promise<string> {
  const key = sessionKey(req)
  if (!req.thread) {
    const session = create(key, () => {})
    try {
      return await session.send(req, req.prompt)
    } finally {
      session.close()
    }
  }
  const thread = req.thread
  const live = sessions.get(thread)
  if (live && req.resume && live.key === key && !live.closed) {
    let text = req.followUp ?? req.prompt
    if ((req.context ?? '') !== (live.context ?? '')) {
      text =
        'Vector settings changed. These replace the earlier ones:\n' + (req.context ?? '') + '\n\n' + text
      live.context = req.context
    }
    return live.send(req, text)
  }
  live?.close()
  // Each idle session holds a CLI process. Past the cap, close the one
  // unused longest.
  const idle = [...sessions.values()].filter((s) => !s.busy).sort((a, b) => a.used - b.used)
  while (sessions.size >= claudeRuntime.maxSessions && idle.length) idle.shift()!.close()
  const session = create(key, () => {
    if (sessions.get(thread) === session) sessions.delete(thread)
  })
  sessions.set(thread, session)
  return session.send(req, req.prompt)
}

export async function codexAgent(req: AgentRequest): Promise<string> {
  req.signal.throwIfAborted()
  if (req.image && (!req.model.vision || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(req.image)))
    throw Error('Choose a vision model and a JPEG or PNG image.')
  return sessionSend(codexSessions, req, (key, onClose) => new CodexSession(key, req, onClose))
}

// The engine's entry point for native tool use, by provider.
export const nativeAgent: AgentRunner = (req) =>
  req.model.provider === 'codex' ? codexAgent(req) : claudeAgent(req)
export const nativeProviders = new Set(['claude', 'codex'])
