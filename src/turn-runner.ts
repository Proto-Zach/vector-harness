// One model turn: the tools a model may call (`perform`), and the two loops
// that drive them. The native loop hands the provider real tools; the JSON
// loop parses a Vector action out of each reply. Both share `perform`, so
// approvals, path checks, modes and loop detection are identical.
import { z } from 'zod'
import { msg, listFiles, read, projectPath, searchFiles } from './store.js'
import { streamProse } from './conversation.js'
import type { Model, Project, Thread } from './shared.js'
import { connectTools, offered, parseAction, subject, type Action } from './actions.js'
import {
  nativeProviders,
  NativeUnsupported,
  StepLimit,
  outputText,
  type AgentTool,
  type ToolOutput,
} from './providers.js'
import { redact } from './tools.js'
import { capability, effectiveMode, policy } from './permissions.js'
import { historyFor, Pause, Progress, turnSteps, workerSteps } from './turn.js'
import { systemPrompt } from './prompt.js'
import type { Engine } from './engine.js'
import { describeCommands, type CommandCheck } from './panels/contract.js'
import { agentCommands, agentKinds } from './services.js'

const cap = (s: string, n = 16000) => (s.length > n ? s.slice(0, n) + '\n[truncated]' : s)

// About three characters per token, leaving room for the system prompt and
// the reply. Models without a known window keep the full budget.
export function historyBudget(m: Model) {
  return m.context ? Math.max(8000, Math.min(82000, (m.context - 4096) * 3)) : 82000
}

// Tool output keeps its start and its end. Build and test logs put the error
// last, so cutting only the end loses the part that matters.
export function clip(s: string, n: number) {
  if (s.length <= n) return s
  const marker = '\n[… ' + (s.length - n) + ' characters omitted …]\n'
  const head = Math.floor((n - marker.length) * 0.4)
  return s.slice(0, head) + marker + s.slice(s.length - (n - marker.length - head))
}

// A read returns at most this much at once. Longer files come in pages, so a
// large file no longer fails and a small change doesn't cost the whole file.
const pageChars = 32000
const pageLines = 2000
export function page(text: string, offset?: number, limit?: number) {
  if (!offset && !limit && text.length <= pageChars) return text
  const lines = text.split('\n')
  const first = Math.min(Math.max(1, offset ?? 1), lines.length)
  const out: string[] = []
  let size = 0
  for (let i = first - 1; i < lines.length && out.length < (limit ?? pageLines); i++) {
    const line = lines[i].length > pageChars ? lines[i].slice(0, pageChars) + ' [line cut]' : lines[i]
    if (out.length && size + line.length + 1 > pageChars) break
    out.push(line)
    size += line.length + 1
  }
  const last = first + out.length - 1
  const header =
    '[Lines ' +
    first +
    '-' +
    last +
    ' of ' +
    lines.length +
    '.' +
    (last < lines.length ? ' Read on with offset ' + (last + 1) + '.' : '') +
    ']'
  return header + '\n' + out.join('\n')
}

// Replace old with new in a file's text. Files saved on Windows often use CRLF
// while models write LF, so a miss is retried with CRLF line endings.
export function applyEdit(text: string, old: string, next: string, all: boolean) {
  const crlf = !text.includes(old) && text.includes('\r\n') && old.includes('\n')
  if (crlf) {
    old = old.replace(/\r?\n/g, '\r\n')
    next = next.replace(/\r?\n/g, '\r\n')
  }
  const replaced = text.split(old).length - 1
  if (!replaced)
    throw Error(
      'old was not found. Read the file again and copy the exact text, including whitespace and indentation.',
    )
  if (replaced > 1 && !all)
    throw Error(
      'old matches ' +
        replaced +
        ' places. Include more surrounding lines so it matches once, or set all to true.',
    )
  return { text: all ? text.split(old).join(next) : text.replace(old, () => next), replaced }
}

// What an approval card shows for an edit.
function diffPreview(old: string, next: string) {
  const mark = (s: string, sign: string) =>
    cap(s, 4000)
      .split('\n')
      .map((l) => sign + ' ' + l)
      .join('\n')
  return mark(old, '-') + '\n' + mark(next, '+')
}

export async function runTurn(
  engine: Engine,
  p: Project,
  t: Thread,
  m: Model,
  image: string | undefined,
  signal: AbortSignal,
) {
  const lead = t === p.threads[0] && p.auto
  const versions = new Map<string, string>()
  // Files read only in part, which write may not replace wholesale.
  const partial = new Set<string>()
  const run = engine.active.get(t.id)!
  const limit = run.parent ? workerSteps : turnSteps
  const progress = new Progress()
  let handoffs = 0
  let revision = run.revision
  const check = () => {
    signal.throwIfAborted()
    if (run.revision !== revision) throw new Pause('Permissions changed. Continue to reassess the next step.')
  }
  const perform = async (name: Action, a: any): Promise<ToolOutput> => {
    check()
    const access = policy(p, t, name)
    if (access === 'deny')
      throw new Pause('Plan mode blocked ' + name + '. Continue with a plan or choose an editing mode.')
    progress.before(name, a)
    const file = name === 'read' || name === 'write' || name === 'edit' ? projectPath(a.file) : ''
    switch (name) {
      case 'desktop': {
        const body = await engine.desktop.request(p.id, a, signal, (title, detail) =>
          engine.ask(p, t, title, m.label + '\n\n' + detail),
        )
        t.sensitive = true
        return body
      }
      case 'delegate':
        if (!lead || (handoffs += a.jobs.length) > 10)
          throw Error('Delegation unavailable or handoff limit reached.')
        return engine.delegate(p, t, a.jobs, signal)
      case 'team':
        if (!lead) throw Error('Only the team coordinator can manage workers.')
        if (a.action === 'reply')
          return engine.replyToWorker(p, t, String(a.worker ?? ''), String(a.text ?? ''))
        if (a.action === 'status') return engine.board(p, t)
        return engine.teamWait(p, t, signal)
      case 'ask_lead':
        if (!t.parentId) throw Error('Only workers can ask the coordinator.')
        return engine.askLead(p, t, a.question, signal)
      case 'progress':
        if (!t.parentId) throw Error('Only workers post progress notes.')
        t.note = a.note
        engine.changed(p)
        return 'Noted on the task board.'
      case 'list':
      case 'read':
      case 'search':
      case 'edit':
      case 'write': {
        if (access === 'ask') {
          const what = name === 'list' || name === 'search' ? 'folder' : 'file'
          const detail =
            name === 'write'
              ? file + '\n\n' + a.text
              : name === 'edit'
                ? file + '\n\n' + diffPreview(a.old, a.new) + (a.all ? '\n\n(every match)' : '')
                : name === 'search'
                  ? (a.folder || '.') + '\n\nPattern: ' + a.pattern
                  : file || a.folder || '.'
          const answer = await engine.ask(
            p,
            t,
            name + ' project ' + what + '?',
            detail,
            !t.parentId && effectiveMode(p, t) === 'auto'
              ? 'Allow project reads and edits for this chat and its workers'
              : undefined,
          )
          check()
          if (answer === 'save') t.folderAccess = true
        }
        check()
        if (name === 'list')
          return (
            listFiles(p, a.folder)
              .map((d) => d.path + (d.dir ? '/' : ''))
              .join('\n') || 'No visible files in this folder.'
          )
        if (name === 'search') return searchFiles(p, a.pattern, a.folder)
        if (name === 'read') {
          const r = read(p, file)
          versions.set(file, r.hash)
          if (r.hash === 'new') return 'File does not exist.'
          const shown = page(r.text, a.offset, a.limit)
          if (shown === r.text) partial.delete(file)
          else partial.add(file)
          return shown
        }
        // A file seen only in pages can't be safely replaced from what was seen.
        if (name === 'write' && partial.has(file) && read(p, file).hash !== 'new')
          throw Error('Only part of ' + file + ' was read. Change it with edit instead of replacing it.')
        let text = a.text
        let replaced = 0
        if (name === 'edit') {
          const known = versions.get(file)
          const current = read(p, file)
          if (current.hash === 'new') throw Error('File does not exist. Use write to create it.')
          if (!known) throw Error('Read ' + file + ' before editing it.')
          if (current.hash !== known)
            throw Error('File changed since it was read. Read it again before editing.')
          ;({ text, replaced } = applyEdit(current.text, a.old, a.new, !!a.all))
        }
        const next = engine.store.write(p, file, text, versions.get(file) ?? 'new')
        versions.set(file, next)
        t.messages.push(msg('notice', 'Saved ' + file, { file }))
        engine.changed(p)
        return name === 'edit'
          ? 'Edited ' + file + (replaced > 1 ? ' (' + replaced + ' replacements)' : '')
          : 'Saved ' + file
      }
      case 'memory':
        await engine.ask(p, t, 'Add to shared project memory?', a.note)
        check()
        p.memory = (p.memory + '\n' + a.note).trim()
        engine.changed(p)
        return 'Project memory updated.'
      case 'command':
        return engine.command(p, t, m, a.host || '', a.cmd, signal)
      case 'panel':
        return panelAction(engine, p, t, m, a, check)
      case 'notepad': {
        if (!engine.notepad?.ready())
          throw Error('Vector is not connected to the site that keeps the notepad.')
        const text = await engine.notepad.read(a.search ?? '', signal)
        check()
        // Private, so it is not passed to another provider without asking.
        t.sensitive = true
        return redact(text)
      }
      case 'board': {
        // Plan-mode blocks inside tool() are Pauses, like other Plan blocks.
        const out = engine.kanban.tool(p, t, a)
        engine.notify(null)
        return out
      }
      case 'browse': {
        if (engine.busyBrowser.has(p.id)) throw Error('Project browser is busy.')
        engine.busyBrowser.add(p.id)
        try {
          await engine.ask(
            p,
            t,
            'Browser · ' + a.action + '?',
            engine.tools.preview(p.id, a.action, a.value || '') +
              '\n\nUses the signed-in project profile. Page text will be shared with ' +
              m.provider +
              '.',
          )
          check()
          const result = await engine.tools.browser(p, a.action, a.value || '', signal)
          t.sensitive = true
          return redact(result.text)
        } finally {
          engine.busyBrowser.delete(p.id)
        }
      }
    }
  }
  const prompt = (native: boolean, memory = true) =>
    systemPrompt({
      p,
      t,
      m,
      lead,
      native,
      memory,
      desktop: engine.desktop.owner === p.id,
      panels: !!engine.panels || agentKinds().length > 0,
      notepad: !!engine.notepad?.ready(),
    })
  if (engine.agent && m.tools && nativeProviders.has(m.provider) && !engine.legacy.has(m.provider)) {
    try {
      return await nativeTurn(
        engine,
        p,
        t,
        m,
        // Memory and the permission mode change mid-conversation. They travel
        // apart from the system prompt so a change doesn't restart a session.
        prompt(true, false),
        'Shared memory: ' + p.memory + '\n' + capability(p, t, true),
        image,
        signal,
        perform,
        lead,
        limit,
        progress,
      )
    } catch (e) {
      if (!(e instanceof NativeUnsupported)) throw e
      // Refused before any tool ran: remember it and use the JSON loop.
      engine.legacy.add(m.provider)
    }
  }
  const instructions = prompt(false)
  // MCP serializes errors. Keep the local reason for an intentional pause.
  let pause: Pause | undefined
  const bus = m.tools
    ? await connectTools(async (name, args) => {
        try {
          return await perform(name, args)
        } catch (e) {
          if (e instanceof Pause) pause = e
          throw e
        }
      })
    : undefined
  let repair = false
  try {
    for (let step = 0; step < limit; step++) {
      signal.throwIfAborted()
      revision = run.revision
      const system = [
        instructions,
        capability(p, t, m.tools),
        'Use the completed tool results below. Older outputs may be excerpted. Avoid re-reading the same files. Do not repeat a completed assignment or automatically retry a stopped worker.',
        'Model rounds remaining including this one: ' +
          (limit - step) +
          '. ' +
          (step === limit - 1
            ? 'Finish with your findings, completed work and any remaining steps now.'
            : ''),
        repair
          ? 'Your last response mixed prose with a tool request. Nothing ran. Return just one valid Vector action object if needed, or give the final answer without a tool request.'
          : '',
      ].join('\n')
      const text = await engine.infer(
        m,
        system,
        historyFor(t, t !== p.threads[0], m.id, historyBudget(m)),
        image,
        signal,
        streamProse((s) => engine.notify({ thread: t.id, text: s })),
        (report) => engine.meter.record(m, report),
      )
      signal.throwIfAborted()
      if (!text.trim()) throw Error('No response returned.')
      const request = parseAction(text)
      if (run.revision !== revision) {
        engine.notify({ thread: t.id, text: '', replace: true })
        continue
      }
      if (bus && !request && /\{\s*"vector"\s*:\s*1\s*,\s*"tool"\s*:/i.test(text) && !text.includes('```')) {
        engine.notify({ thread: t.id, text: '', replace: true })
        if (repair)
          throw new Pause(
            'The model mixed an action with its reply twice. No action was run. Try a different model or clarify the task.',
          )
        repair = true
        continue
      }
      repair = false
      if (request && !bus) throw Error('This model cannot run tools. Choose a tool-enabled model.')
      if (!bus || !request) return text
      engine.notify({ thread: t.id, text: '', replace: true })
      const args = request.arguments
      const about = subject(request.name, args)
      const label = request.name + (about ? ' · ' + cap(about, 250) : '')
      t.messages.push(msg('tool', label, { privateTo: m.id }))
      engine.changed(p)
      const active = engine.active.get(t.id)!
      active.operation = request.name
      const result = await bus.call(request, signal).catch((e) => {
        throw pause ?? e
      })
      active.operation = undefined
      signal.throwIfAborted()
      t.messages.push(msg('tool', clip(result, 33000), { privateTo: m.id, toolName: label }))
      progress.observe(request.name, about, result)
      // The JSON loop rebuilds history each round, so the steering message
      // only has to be in the thread.
      engine.takeSteer(p, t)
      engine.changed(p)
    }
    throw limitPause(engine, t, limit)
  } finally {
    await bus?.close()
  }
}

// One provider session runs the whole multi-step loop. Each tool call comes
// back to `perform`, so approvals, path checks and consent are unchanged.
async function nativeTurn(
  engine: Engine,
  p: Project,
  t: Thread,
  m: Model,
  system: string,
  context: string,
  image: string | undefined,
  signal: AbortSignal,
  perform: (name: Action, args: any) => Promise<ToolOutput>,
  lead: boolean,
  limit: number,
  progress: Progress,
) {
  // A pause (step limit, loop, plan mode, changed permissions) ends the
  // provider turn. Tool errors reach the model as text, so stop the
  // provider here and rethrow the pause once it has wound down.
  let pause: Pause | undefined
  const inner = new AbortController()
  const stop = () => inner.abort()
  signal.addEventListener('abort', stop, { once: true })
  const names = offered({
    delegate: lead && p.team.length > 0,
    desktop: engine.desktop.owner === p.id,
    worker: !!t.parentId,
    panels: !!engine.panels || agentKinds().length > 0,
    notepad: !!engine.notepad?.ready(),
  })
  const live = (text: string, replace?: boolean) => engine.notify({ thread: t.id, text, replace })
  const tools: AgentTool[] = names.map((name) => ({
    name,
    run: async (args) => {
      signal.throwIfAborted()
      const about = subject(name, args)
      const label = name + (about ? ' · ' + cap(about, 250) : '')
      t.messages.push(msg('tool', label, { privateTo: m.id }))
      engine.changed(p)
      const active = engine.active.get(t.id)!
      active.operation = name
      try {
        const out = await perform(name, args)
        const result = clip(outputText(out), 33000)
        t.messages.push(msg('tool', result, { privateTo: m.id, toolName: label }))
        progress.observe(name, about, result)
        // Steering rides on the next tool result, so the provider's own loop sees it.
        const steer = engine.takeSteer(p, t)
        const text = steer ? result + '\n\n' + steer : result
        return typeof out === 'string' ? text : { text, image: out.image }
      } catch (e: any) {
        // A refused or failed tool is reported to the model, which can adapt,
        // unless the user stopped the run or Vector paused it.
        signal.throwIfAborted()
        if (e instanceof Pause) {
          pause = e
          inner.abort()
          throw e
        }
        const error =
          e.message === 'Permission denied.'
            ? 'The user denied this action. Do not retry it. Continue without it, or explain what you need.'
            : 'Error: ' + cap(redact(String(e.message)), 1800)
        t.messages.push(msg('tool', error, { privateTo: m.id }))
        const steer = engine.takeSteer(p, t)
        return steer ? error + '\n\n' + steer : error
      } finally {
        active.operation = undefined
        engine.changed(p)
      }
    },
  }))
  try {
    return await engine.agent!({
      model: m,
      system,
      context,
      prompt: historyFor(t, t !== p.threads[0], m.id),
      image,
      tools,
      maxTurns: limit,
      signal: inner.signal,
      delta: (s) => live(s),
      turn: () => live('', true),
      onUsage: (report) => engine.meter.record(m, report),
      thread: t.id,
      resume: engine.active.get(t.id)?.resume,
      followUp: t.messages.at(-1)?.text,
    })
  } catch (e) {
    signal.throwIfAborted()
    if (pause) throw pause
    if (e instanceof StepLimit) throw limitPause(engine, t, limit)
    throw e
  } finally {
    signal.removeEventListener('abort', stop)
  }
}
function limitPause(engine: Engine, t: Thread, limit: number) {
  return new Pause(
    engine.active.get(t.id)?.parent
      ? 'Worker stopped at the ' +
          limit +
          '-step limit. Review its progress before continuing in this thread.'
      : 'Paused after ' + limit + ' steps. Continue for up to ' + limit + ' more steps.',
  )
}

const fail = (message: string): never => {
  throw Error(message)
}
function checkBackground(p: Project, kind: string, name: string, args: unknown): CommandCheck {
  const { agent } = agentCommands(p, kind)
  const command = agent.commands[name]
  if (!command)
    throw Error(`${kind} has no command ${name}. Commands: ${Object.keys(agent.commands).join(', ')}`)
  if (!command.main && name !== 'new')
    throw Error(`${name} changes what the panel shows. Open the ${kind} panel first and use its id.`)
  const parsed = command.args.safeParse(args)
  if (!parsed.success) throw Error('Invalid arguments: ' + z.prettifyError(parsed.error))
  return {
    effect: command.effect,
    title: agent.title,
    main: { kind, args: parsed.data as Record<string, unknown> },
  }
}

// The panel tool. Listing, opening and view commands only change the screen.
// A command that edits files or runs a process follows the write rules.
async function panelAction(
  engine: Engine,
  p: Project,
  t: Thread,
  m: Model,
  a: any,
  check: () => void,
): Promise<ToolOutput> {
  const bridge = engine.panels
  const background = agentKinds()
  if (!bridge && !background.length) throw Error('Panels need the Vector desktop window.')
  const text = (value: unknown) =>
    typeof value === 'string' ? value : (JSON.stringify(value, null, 1) ?? 'Done.')
  const needWindow = () => bridge ?? fail('Opening panels needs the Vector desktop window.')
  if (a.action === 'list') {
    // Commands that need no window are listed even when it is closed or shows
    // another project.
    const shown: any = bridge
      ? await bridge(p.id, { op: 'list' }).catch((e: Error) => ({ panels: [], note: e.message }))
      : { panels: [] }
    if (!background.length) return text(shown)
    if (shown.kinds)
      return text({
        ...shown,
        without_a_panel: background.map((k) => k.kind + ': use it as the panel id and pass file'),
      })
    return text({
      ...shown,
      kinds: background.map(({ kind, agent }) => ({
        kind,
        title: agent.title,
        description: agent.description + ' Use the kind as the panel id and pass file.',
        commands: describeCommands(
          Object.fromEntries(Object.entries(agent.commands).filter(([name, c]) => c.main || name === 'new')),
        ),
      })),
    })
  }
  if (a.action === 'open') {
    if (!a.kind) throw Error('open needs kind. Call panel list for the kinds.')
    return text(await needWindow()(p.id, { op: 'open', kind: a.kind, state: a.state }))
  }
  if (!a.panel || !a.name) throw Error('command needs panel and name. Call panel list first.')
  const request = { op: 'command' as const, panel: a.panel, name: a.name, args: a.args ?? {} }
  const plan = background.some((k) => k.kind === a.panel)
    ? checkBackground(p, a.panel, a.name, request.args)
    : ((await needWindow()(p.id, { ...request, check: true })) as CommandCheck)
  const run = plan.main && agentCommands(p, plan.main.kind)
  const caller = { id: t.id, name: t.title }
  if (plan.effect !== 'view') {
    const mode = effectiveMode(p, t)
    const access =
      plan.effect === 'edit'
        ? policy(p, t, 'write')
        : mode === 'plan'
          ? 'deny'
          : mode === 'full'
            ? 'allow'
            : 'ask'
    if (access === 'deny')
      throw new Pause(
        'Plan mode blocked panel ' + a.name + '. Continue with a plan or choose an editing mode.',
      )
    if (access === 'ask') {
      const decision = engine.ask(
        p,
        t,
        plan.title + ' · ' + a.name + '?',
        JSON.stringify(request.args, null, 1) +
          (plan.effect === 'share'
            ? '\n\nWhat this panel shows will be shared with the model provider.'
            : ''),
      )
      // The panel can show the waiting edit as a preview with its own Accept.
      const waiting = [...engine.pending.values()].find((x) => x.data.thread === t.id)?.data.id
      const shown =
        run && plan.main && waiting && run.agent.waiting
          ? run.agent.waiting(a.name, plan.main.args, run.ctx, caller, waiting).catch(() => undefined)
          : undefined
      try {
        await decision
      } finally {
        void shown?.then((close) => close?.())
      }
      check()
    }
    if (plan.effect === 'share') t.sensitive = true
  }
  const value: any =
    run && plan.main
      ? await run.agent.run(a.name, plan.main.args, run.ctx, caller)
      : await needWindow()(p.id, request)
  // A command may answer {text, image} with a data URL, such as a CAD view.
  if (value && typeof value === 'object' && typeof value.image === 'string') {
    const note = typeof value.text === 'string' ? value.text : 'Image of panel ' + a.panel + '.'
    if (!/^data:image\/(png|jpeg|webp|gif);base64,/.test(value.image) || value.image.length > 6_000_000)
      return note + '\n[The image was not a PNG, JPEG, WebP or GIF under 4 MB.]'
    if (!m.vision) return note + '\n[This model does not accept images.]'
    return { text: note, image: value.image }
  }
  return text(value)
}
