import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { defaults, type Model } from './shared.js'
import { APP_NAME } from './brand.js'
import { claudeWindows, codexWindows, responseTokens, type ProviderUsage, type UsageReport } from './usage.js'

type Request = {
  model: Model
  system: string
  prompt: string
  image?: string
  delta: (s: string) => void
  onUsage?: (report: UsageReport) => void
}
const run = promisify(execFile)
const claude = fileURLToPath(
  new URL('../node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe', import.meta.url),
)
const claudeIsolation = [
  '--restricted',
  '--safe-mode',
  '--strict-mcp-config',
  '--tools',
  '',
  '--permission-mode',
  'dontAsk',
]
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
  const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity })
  let failure: Error | undefined
  proc.on('error', (err) => {
    failure = err
    lines.close()
  })
  proc.stdin.on('error', (err) => {
    failure = err
    lines.close()
  })
  proc.stderr.resume() // Avoid logging CLI diagnostics containing session data.
  const closed = new Promise<void>((resolve) => proc.once('close', () => resolve()))
  const send = (data: unknown) => proc.stdin.write(JSON.stringify(data) + '\n')
  try {
    init(send)
    if (end) proc.stdin.end()
    for await (const line of lines) {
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
    lines.close()
    if (proc.exitCode === null && !proc.killed) proc.kill()
    await closed
  }
}

// Sequential JSON-RPC. Do not create a thread until sign-in and effective
// configuration are verified. Discovery sends account and catalog reads only.
async function codex(
  cwd: string,
  signal: AbortSignal,
  req?: Request,
  discovery?: { models?: Model[]; usage: ProviderUsage },
): Promise<string> {
  const exe = await codexPath(signal)
  const config = [
    'notify=[]',
    'model_provider="openai"',
    'web_search="disabled"',
    'sandbox_mode="read-only"',
    'approval_policy="never"',
    'project_doc_max_bytes=0',
    ...codexOff.map((k) => 'features.' + k + '=false'),
  ]
  const packets = stream(
    exe,
    ['app-server', '--stdio', ...config.flatMap((c) => ['-c', c])],
    cwd,
    signal,
    (send) => {
      send({
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: { name: 'vector_desktop', title: APP_NAME, version: '0.1.0' },
          capabilities: { experimentalApi: true },
        },
      })
    },
  )
  let threadId = '',
    text = '',
    final = ''
  let tokens: UsageReport | undefined
  for await (const { data, send } of packets) {
    const { id, method, result, params, error } = data
    if (method && id !== undefined) {
      send({ id, error: { code: -32601, message: 'Native actions are disabled' } })
      throw Error('Blocked a native Codex request. Use the project tools instead.')
    }
    if (id === 8 && discovery) {
      const windows = codexWindows(result)
      if (windows.length) discovery.usage.codex = windows
      return ''
    }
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
        c.web_search !== 'disabled' ||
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
      threadId = result.thread.id
      send({ id: 6, method: 'mcpServerStatus/list', params: { threadId } })
    } else if (req && id === 6) {
      if (
        result.nextCursor ||
        result.data.some((s: any) => s.runtimeStatus !== 'disabled' || Object.keys(s.tools).length)
      )
        throw Error('Codex has external tools enabled. Work stopped before sending the prompt.')
      const input: unknown[] = [{ type: 'text', text: req.prompt, text_elements: [] }]
      if (req.image) input.push({ type: 'image', url: req.image })
      send({ id: 7, method: 'turn/start', params: { threadId, input, environments: [] } })
    } else if (req && threadId && params?.threadId === threadId) {
      if (method === 'thread/tokenUsage/updated') {
        // Each completion has a fresh ephemeral thread. Updates are cumulative.
        tokens = responseTokens('codex', params.tokenUsage?.total) ?? tokens
      } else if (method === 'item/agentMessage/delta') {
        text += params.delta
        req.delta(params.delta)
      } else if (method === 'item/completed' && params.item?.type === 'agentMessage') {
        final = params.item.text
      } else if (method === 'turn/completed') {
        if (tokens) req.onUsage?.(tokens)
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
    ...claudeIsolation,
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
    true,
  )
  for await (const { data } of messages) {
    if (data.type === 'system' && data.subtype === 'init' && (data.tools?.length || data.mcp_servers?.length))
      throw Error('Claude has native tools enabled. Task stopped.')
    if (data.type === 'stream_event' && data.event?.delta?.type === 'text_delta') {
      text += data.event.delta.text
      req.delta(data.event.delta.text)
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
async function capabilities(name: string, signal: AbortSignal): Promise<string[]> {
  const info = await (await local('show', signal, { model: name })).json()
  if (!info.details?.family || info.remote_host || info.remote_model || /(:|-)cloud($|:)/i.test(name))
    throw Error('Choose a locally installed Ollama model.')
  return info.capabilities || []
}
async function localModels(signal: AbortSignal): Promise<Model[]> {
  const tags = await (await local('tags', signal)).json()
  const models: Model[] = []
  await Promise.all(
    tags.models.map(async ({ name }: { name: string }) => {
      const caps: string[] = await capabilities(name, signal).catch(() => [])
      if (caps.includes('completion'))
        models.push({
          provider: 'ollama',
          id: 'ollama:' + name,
          model: name,
          label: 'Local · ' + name,
          vision: caps.includes('vision'),
          tools: caps.includes('tools'),
        })
    }),
  )
  return models.sort((a, b) => a.id.localeCompare(b.id))
}
async function localTurn(req: Request, signal: AbortSignal) {
  const caps = await capabilities(req.model.model, signal)
  if (!caps.includes('completion') || (req.image && !caps.includes('vision')))
    throw Error('Local model capabilities changed. Refresh models.')
  const response = await local('chat', signal, {
    model: req.model.model,
    stream: true,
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
): Promise<string> {
  signal.throwIfAborted()
  if (image && (!model.vision || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(image)))
    throw Error('Choose a vision model and a JPEG or PNG image.')
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)])
  const req = { model, system, prompt, image, delta, onUsage }
  let result: string
  switch (model.provider) {
    case 'codex':
      result = await isolated((cwd) => codex(cwd, deadline, req))
      break
    case 'claude':
      result = await isolated((cwd) => claudeTurn(cwd, deadline, req))
      break
    case 'ollama':
      result = await localTurn(req, deadline)
      break
    default:
      throw Error('Demo mode is handled by the coordinator.')
  }
  deadline.throwIfAborted()
  if (!result.trim()) throw Error('The model returned an empty response.')
  return result
}
