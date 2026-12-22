import { setTimeout as delay } from 'node:timers/promises'
import { Store, id, msg, thread } from './store.js'
import { needsReply, visibleProject } from './conversation.js'
import { Meter } from './meter.js'
import { Incidents } from './incidents.js'
import { Feedback } from './feedback.js'
import {
  defaults,
  isMode,
  maxActiveChats,
  type Approval,
  type Live,
  type Model,
  type Project,
  type Thread,
  type View,
} from './shared.js'
import { complete, discover, nativeAgent, type AgentRunner } from './providers.js'
import { Tools, redact } from './tools.js'
import { Desktop } from './desktop.js'
import { canRemember } from './commands.js'
import { runTurn } from './turn-runner.js'

import { effectiveMode, permitted, policy } from './permissions.js'
import { Pause } from './turn.js'
import { smallest } from './team-models.js'
import { tidyShellOutput } from './shell-output.js'
import type { PanelBridge } from './panels/contract.js'
import { Board, cardLabel, parseCardId } from './board.js'

type Decision = 'deny' | 'allow' | 'save'
// Files a worker saved, so the coordinator can have them reviewed.
function changedFiles(w: Thread) {
  const files = [...new Set(w.messages.filter((m) => m.role === 'notice' && m.file).map((m) => m.file!))]
  return files.length ? '\nFiles changed: ' + files.join(', ') : ''
}
type Crew = {
  running: Set<Promise<void>>
  results: { text: string; sensitive: boolean }[]
  questions: Map<string, { text: string; resolve: (answer: string) => void }>
  wake?: () => void
  closing?: boolean
}
type Run = {
  controller: AbortController
  project: string
  parent?: string
  operation?: string
  // Messages the person sent while this run was working (steer).
  steer?: string[]
  // True when nothing was added to the thread since the last answer, so a
  // live provider session can continue with only the new message.
  resume?: boolean
  // Bumped when permissions change, so pending steps reassess.
  revision?: number
}
const cap = (s: string, n = 16000) => (s.length > n ? s.slice(0, n) + '\n[truncated]' : s)
export { canRemember }
export class Engine {
  incidents: Incidents
  feedback: Feedback
  meter: Meter
  desktop = new Desktop()
  models: Model[] = defaults
  status: Record<string, string> = {}
  active = new Map<string, Run>()
  pending = new Map<string, { data: Approval; resolve: (answer: Decision) => void }>()
  chosen = ''
  busyBrowser = new Set<string>()
  // Thread length right after each thread's last completed answer.
  private settled = new Map<string, number>()
  // Providers whose installed version refused native tools this run of Vector.
  legacy = new Set<string>()
  // Reaches the workspace panels in the desktop window. main.ts sets it while
  // the window is open; null means no panels (tests, web-only).
  panels: PanelBridge | null = null
  constructor(
    public store: Store,
    public tools: Tools,
    public notify: (e: Live | null) => void,
    public infer = complete,
    // Native agent loop for providers that support it. null keeps every
    // model on the legacy JSON loop (tests that script raw replies do this).
    public agent: AgentRunner | null = nativeAgent,
  ) {
    this.meter = new Meter(store.db)
    this.incidents = new Incidents(store.db)
    this.feedback = new Feedback(store.db)
    this.kanban = new Board(store.db)
    this.kanban.attach(this)
    this.chosen = this.all()[0]?.id || ''
  }
  // The per-project kanban board (board.ts).
  kanban: Board
  // Called after any thread finishes a run; the board updates linked cards.
  private settledHooks: ((p: Project, t: Thread) => void)[] = []
  onSettled(hook: (p: Project, t: Thread) => void) {
    this.settledHooks.push(hook)
  }
  all() {
    return [...this.store.projects.values()].sort((a, b) => b.updated - a.updated)
  }
  private refreshing?: Promise<void>
  refresh() {
    return (this.refreshing ??= this.discoverProviders().finally(() => {
      this.refreshing = undefined
    }))
  }
  private async discoverProviders() {
    const since = Date.now()
    const { models, status, usage } = await discover()
    this.meter.refresh(usage, status, since)
    this.models = models
    this.status = status
    this.notify(null)
  }
  model(key: string) {
    const m = this.models.find((m) => m.id === key)
    if (!m) throw Error('Model is unavailable. Refresh connections or choose another model.')
    return m
  }
  get(key: string) {
    const p = this.store.projects.get(key)
    if (!p) throw Error('Project not found')
    return p
  }
  find(p: Project, key: string) {
    const t = p.threads.find((t) => t.id === key)
    if (!t) throw Error('Thread not found')
    return t
  }
  changed(p: Project) {
    this.store.save(p)
    this.notify(null)
  }
  view(): View {
    const selected = this.store.projects.get(this.chosen)
    return {
      defaultMode: this.store.defaultMode,
      incidents: selected?.lab ? this.incidents.list() : undefined,
      feedback: {
        ...this.feedback.summary(),
        lab: this.all().some((p) => p.lab),
        queued: this.feedback.queue().length,
      },
      usage: this.meter.usage,
      projects: this.all().map(({ id, name, pinned, root, updated, threads }) => ({
        id,
        name,
        pinned,
        root,
        updated,
        waiting: threads.filter(
          (t) => t.state === 'Waiting on you' || t.state === 'Needs reply' || t.state === 'Paused',
        ).length,
      })),
      project: selected ? visibleProject(selected) : undefined,
      models: this.models,
      status: this.status,
      hosts: this.tools.hosts(),
      approvals: [...this.pending.values()].map((x) => x.data),
      active: [...this.active.keys()],
    }
  }
  stop(key: string) {
    this.active.get(key)?.controller.abort()
    for (const [child, r] of this.active) if (r.parent === key) this.stop(child)
  }
  setMode(p: Project, t: Thread, mode: unknown, confirmed = false) {
    if (!isMode(mode) || !permitted(p, t, mode)) throw Error('Mode exceeds the coordinator’s permissions.')
    if (mode === 'full' && confirmed !== true) throw Error('Confirm Full Access for this chat.')
    if (mode === t.mode) return
    t.mode = mode
    delete t.folderAccess
    this.invalidate(p, t)
  }
  invalidate(p: Project, changed?: Thread) {
    for (const t of p.threads) {
      if (changed && t !== changed && t.parentId !== changed.id) continue
      const run = this.active.get(t.id)
      if (run) run.revision = (run.revision ?? 0) + 1
      for (const x of this.pending.values()) if (x.data.thread === t.id) x.resolve('deny')
    }
    this.changed(p)
  }
  approve(key: string, decision: Decision) {
    const x = this.pending.get(key)
    if (!x || !['deny', 'allow', 'save'].includes(decision) || (decision === 'save' && !x.data.save))
      throw Error('Approval expired or invalid.')
    x.resolve(decision)
  }
  ask(p: Project, t: Thread, title: string, detail: string, save?: string): Promise<Decision> {
    const run = this.active.get(t.id)!
    const revision = run.revision
    const signal = run.controller.signal
    signal.throwIfAborted()
    // Full Access is confirmed by the user per chat and approves every request.
    // Hard blocks (Plan, restricted paths, disabled servers) are enforced elsewhere.
    if (effectiveMode(p, t) === 'full') {
      t.messages.push(msg('notice', title + ' · Allowed by Full Access'))
      this.changed(p)
      return Promise.resolve('allow')
    }
    const data = { id: id(), project: p.id, thread: t.id, title, detail, save }
    t.state = 'Waiting on you'
    return new Promise<Decision>((resolve, reject) => {
      const abort = () => finish('deny')
      const finish = (answer: Decision) => {
        this.pending.delete(data.id)
        signal.removeEventListener('abort', abort)
        t.state = 'Working'
        if (run.revision !== revision) {
          reject(new Pause('Permissions changed. The pending request expired. Continue to reassess it.'))
          return
        }
        t.messages.push(
          msg(
            'notice',
            title + ' · ' + { deny: 'Denied', allow: 'Allowed once', save: 'Remembered' }[answer],
          ),
        )
        this.changed(p)
        if (signal.aborted || answer === 'deny') reject(Error('Permission denied.'))
        else resolve(answer)
      }
      this.pending.set(data.id, { data, resolve: finish })
      signal.addEventListener('abort', abort, { once: true })
      this.changed(p)
    }).then((answer) => {
      signal.throwIfAborted()
      if (run.revision !== revision) throw new Pause('Permissions changed. The approval expired.')
      return answer
    })
  }
  async command(p: Project, t: Thread, m: Model, host: string, cmd: string, signal: AbortSignal) {
    const target = host || 'Local PowerShell'
    if (host && !p.hosts.includes(host)) throw Error('Server is not enabled for this project.')
    let grant = p.grants.find((g) => g.host === host && g.cmd === cmd && canRemember(cmd))
    const access = policy(p, t, 'command', !!grant)
    if (access === 'deny') throw Error('Plan mode blocks commands.')
    const mode = effectiveMode(p, t)
    const manual = mode === 'manual'
    if (access !== 'allow') grant = undefined
    const full = access === 'allow' && mode === 'full'
    if (!grant && !full) {
      const answer = await this.ask(
        p,
        t,
        'Run command on ' + target + '?',
        cmd +
          '\n\nRuns as your account, with access beyond the project folder. Only save commands whose code and inputs you trust.',
        !manual && canRemember(cmd) ? 'Save this exact command for the project on ' + target : undefined,
      )
      if (answer === 'save') {
        grant = { host, cmd, providers: [] }
        p.grants.push(grant)
        this.changed(p)
      }
    }
    const stream = (text: string) => this.notify({ thread: t.id, text, output: true })
    let body: string
    try {
      body = tidyShellOutput(redact(await this.tools.run(p, host, cmd, signal, stream)))
    } finally {
      this.notify({ thread: t.id, text: '', replace: true, output: true })
    }
    signal.throwIfAborted()
    if (host && !p.hosts.includes(host)) throw Error('Host access was revoked.')
    if (grant && !p.grants.includes(grant)) grant = undefined
    // Full Access shares command output without asking, like panel 'share' commands.
    if (!full && m.provider !== 'ollama' && !grant?.providers.includes(m.provider)) {
      const answer = await this.ask(
        p,
        t,
        'Share filtered output with ' + m.provider + '?',
        target + ' • ' + cmd + '\n\n' + body,
        grant ? 'Share future results from this saved command with ' + m.provider : undefined,
      )
      if (answer === 'save' && grant) {
        grant.providers.push(m.provider)
        this.changed(p)
      }
    }
    t.sensitive = true
    return body
  }
  async delegate(
    p: Project,
    t: Thread,
    asked: { title: string; model?: string; task: string; review?: boolean; card?: number | string }[],
    signal: AbortSignal,
    demo = false,
  ) {
    if (p.threads[0] !== t || !p.auto) throw Error('Only the coordinator may delegate in team mode.')
    // A job without a model goes to the team's smallest one.
    const fallback = demo ? 'demo' : smallest(p.team)
    const jobs = asked.map((j) => ({ ...j, model: j.model || fallback || '' }))
    if (jobs.some((j) => (demo ? j.model !== 'demo' : !p.team.includes(j.model))))
      throw Error('Choose a teammate from the project team.')
    // Every running chat in the project counts, the coordinator included.
    const capacity = () => {
      if ([...this.active.values()].filter((r) => r.project === p.id).length + jobs.length > maxActiveChats)
        throw Error('Too many active chats in this project.')
    }
    // Check linked cards before anything starts: each card once, none already running.
    const claim = () => {
      for (const j of jobs) if (j.card !== undefined) this.kanban.claimable(p.id, j.card, (id) => this.active.has(id))
    }
    capacity()
    for (const j of jobs) this.model(j.model)
    const cards = jobs.flatMap((j) => (j.card === undefined ? [] : [parseCardId(j.card)]))
    const twice = cards.find((id, i) => cards.indexOf(id) !== i)
    if (twice !== undefined) throw Error(cardLabel(twice) + ' appears in more than one job.')
    claim()
    if (t.sensitive && !demo)
      await this.ask(
        p,
        t,
        'Share these instructions with the team?',
        jobs.map((j) => j.model + '\n' + j.task).join('\n\n'),
      )
    signal.throwIfAborted()
    // Other chats may have started while the approval was open.
    capacity()
    claim()
    const workers = jobs.map((j) => {
      const child = thread(j.title.slice(0, 100), j.model)
      child.parentId = t.id
      // A scrum run under auto scrum uses its recorded mode, never above the coordinator's.
      child.mode = j.review ? 'plan' : (this.kanban.workerMode(p, t) ?? effectiveMode(p, t))
      child.tasks = [j.title.slice(0, 120)]
      p.threads.push(child)
      if (j.card !== undefined) this.kanban.link(p, child, j.card, t.id)
      t.messages.push(msg('handoff', child.title, { thread: child.id, model: j.model }))
      return child
    })
    this.changed(p)
    const c = this.crew(t.id)
    for (const [i, w] of workers.entries()) {
      const job: Promise<void> = this.run(p, w, jobs[i].task, undefined, t.id)
        .catch((e) => 'Worker failed: ' + e.message)
        .then((result) => {
          c.running.delete(job)
          this.report(c, w, result)
        })
      c.running.add(job)
    }
    return this.teamWait(p, t, signal)
  }
  private workerResult(w: Thread, result: string) {
    return (
      w.title +
      ' [' +
      w.id +
      ']' +
      (w.state === 'Needs reply' ? ' (needs a user reply in its thread)' : '') +
      ': ' +
      cap(result, 5000) +
      changedFiles(w)
    )
  }
  private report(c: Crew, w: Thread, result: string) {
    c.results.push({ text: this.workerResult(w, result), sensitive: !!w.sensitive })
    c.wake?.()
  }
  // The coordinator's crew while it is running and still taking results.
  private liveCrew(w: Thread) {
    const c = w.parentId ? this.crews.get(w.parentId) : undefined
    return c && !c.closing && this.active.has(w.parentId!) ? c : undefined
  }
  // A worker the user continued in its own thread (after a pause, a question
  // or a stop) runs outside delegate. While its coordinator runs, the run
  // joins the crew so team wait waits for it and returns its result.
  private joinCrew(w: Thread) {
    const crew = this.liveCrew(w)
    if (!crew) return
    let done!: () => void
    const job = new Promise<void>((resolve) => (done = resolve))
    crew.running.add(job)
    return { crew, job, done }
  }
  // Otherwise the result goes to the coordinator's live crew if it has one
  // now, or into the coordinator thread for its next turn. Sensitive results
  // are only shared through team wait, which asks first.
  private reportContinued(p: Project, w: Thread, result: string, joined?: ReturnType<Engine['joinCrew']>) {
    if (joined) {
      joined.crew.running.delete(joined.job)
      this.report(joined.crew, w, result)
      joined.done()
      return
    }
    const live = this.liveCrew(w)
    if (live) return this.report(live, w, result)
    const lead = p.threads.find((x) => x.id === w.parentId)
    if (!lead) return
    lead.messages.push(
      msg(
        'notice',
        w.sensitive
          ? w.title +
              ' [' +
              w.id +
              '] finished after being continued in its own thread. Its result includes private data, so it was not copied here. Open that thread to read it.'
          : 'A worker continued in its own thread has finished:\n\n' + this.workerResult(w, result),
      ),
    )
  }
  // Team coordination. Each coordinator thread has a crew: its running
  // workers, their finished results not yet reported, and open questions.
  crews = new Map<string, Crew>()
  private crew(lead: string) {
    let c = this.crews.get(lead)
    if (!c) this.crews.set(lead, (c = { running: new Set(), results: [], questions: new Map() }))
    return c
  }
  // Returns when a worker asks a question or every worker has finished.
  async teamWait(p: Project, t: Thread, signal: AbortSignal) {
    const c = this.crew(t.id)
    // Steering from the person also ends the wait, so the coordinator can act on it.
    while (!c.questions.size && c.running.size && !this.active.get(t.id)?.steer?.length) {
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal.reason)
        c.wake = () => {
          signal.removeEventListener('abort', abort)
          c.wake = undefined
          resolve()
        }
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort()
      })
    }
    const finished = c.results.splice(0)
    const asked = [...c.questions.entries()].map(([worker, q]) => {
      const w = p.threads.find((x) => x.id === worker)
      return { worker: w, text: q.text }
    })
    if (finished.some((r) => r.sensitive) || asked.some((q) => q.worker?.sensitive)) {
      await this.ask(
        p,
        t,
        'Share worker results with ' + this.model(t.model).provider + '?',
        [...finished.map((r) => r.text), ...asked.map((q) => q.text)].join('\n\n'),
      )
      t.sensitive = true
    }
    const parts = finished.map((r) => r.text)
    for (const q of asked)
      parts.push(
        'Question from ' +
          (q.worker?.title ?? 'a worker') +
          ' [' +
          q.worker?.id +
          ']: ' +
          q.text +
          '\nAnswer with team reply, giving this worker id.',
      )
    const still = this.workers(p, t).filter((w) => c.running.size && w.state === 'Working')
    if (still.length) parts.push('Still working: ' + still.map((w) => w.title + ' [' + w.id + ']').join(', '))
    return parts.join('\n\n') || 'No workers are running.'
  }
  replyToWorker(p: Project, t: Thread, worker: string, text: string) {
    const q = this.crew(t.id).questions.get(worker)
    if (!q) throw Error('That worker has no open question. Use team status to see the board.')
    if (!text.trim()) throw Error('Give the answer in text.')
    this.crews.get(t.id)!.questions.delete(worker)
    q.resolve(text)
    return 'Answer sent. Use team wait to continue.'
  }
  private workers(p: Project, t: Thread) {
    return p.threads.filter((w) => w.parentId === t.id)
  }
  board(p: Project, t: Thread) {
    const rows = this.workers(p, t).map(
      (w) =>
        '- ' +
        w.title +
        ' [' +
        w.id +
        '] · ' +
        (w.question ? 'asking you' : w.state) +
        (w.note ? ' · ' + w.note : '') +
        (w.question ? '\n  Question: ' + w.question : ''),
    )
    return rows.length ? 'Task board:\n' + rows.join('\n') : 'No workers yet.'
  }
  // A worker's blocking question. It waits for the coordinator's reply, or
  // gets told to continue if the coordinator is not taking questions.
  async askLead(p: Project, t: Thread, question: string, signal: AbortSignal) {
    const c = t.parentId ? this.crews.get(t.parentId) : undefined
    if (!c || c.closing || !this.active.has(t.parentId!))
      return 'The coordinator is not available. Continue with your best judgment, or if you need the user, finish with a line starting "Question for you:".'
    t.question = question
    this.changed(p)
    try {
      const answer = await new Promise<string>((resolve, reject) => {
        const abort = () => {
          c.questions.delete(t.id)
          reject(signal.reason)
        }
        signal.addEventListener('abort', abort, { once: true })
        c.questions.set(t.id, {
          text: question,
          resolve: (text) => {
            signal.removeEventListener('abort', abort)
            resolve(text)
          },
        })
        c.wake?.()
      })
      return 'Coordinator: ' + answer
    } finally {
      t.question = undefined
      this.changed(p)
    }
  }
  // Called when a coordinator's turn ends. Open questions get a fallback
  // answer and workers still running are awaited, so none is orphaned.
  private async settleCrew(p: Project, t: Thread) {
    const c = this.crews.get(t.id)
    if (!c) return
    c.closing = true
    const fallback = 'The coordinator has finished its turn. Continue with your best judgment.'
    const flush = () => {
      for (const q of c.questions.values()) q.resolve(fallback)
      c.questions.clear()
    }
    flush()
    const state = t.state
    if (c.running.size) {
      t.state = 'Working'
      this.changed(p)
    }
    while (c.running.size) {
      c.wake = flush
      await Promise.race(c.running)
    }
    c.wake = undefined
    t.state = state
    if (c.results.length)
      t.messages.push(
        msg(
          'notice',
          'Workers finished after the coordinator replied:\n\n' + c.results.map((r) => r.text).join('\n\n'),
        ),
      )
    this.crews.delete(t.id)
  }
  async simulate(p: Project, t: Thread, signal: AbortSignal) {
    const parent = t === p.threads[0]
    if (parent && p.auto) {
      await this.delegate(
        p,
        t,
        [
          { title: 'Design the new feature', model: 'demo', task: 'Sketch a project search feature.' },
          { title: 'Review the test plan', model: 'demo', task: 'Check search behavior and privacy.' },
        ],
        signal,
        true,
      )
    }
    const text = parent
      ? p.auto
        ? '**Two demo threads finished.**\n\nThe designer proposed searching messages and files. The reviewer added a test for private projects. Open either thread to see its work.\n\nThis was an offline example. No files changed.'
        : '**Offline demo**\n\nTurn on team mode and send another message to watch two example threads work together. Choose a live model for your own task.'
      : t.title.startsWith('Design')
        ? '**Proposal**\n\nAdd a search box with results grouped by thread and file. Each match opens the original item.'
        : '**Review**\n\nTest empty searches, keyboard navigation, and matches in private projects. Only show results from permitted folders.'
    for (const part of text.match(/[\s\S]{1,8}/g) ?? []) {
      await delay(48, undefined, { signal })
      this.notify({ thread: t.id, text: part })
    }
    return text
  }
  work(p: Project, t: Thread, m: Model, image: string | undefined, signal: AbortSignal) {
    if (m.provider === 'demo') return this.simulate(p, t, signal)
    return runTurn(this, p, t, m, image, signal)
  }
  async run(p: Project, t: Thread, text: string, image?: string, parent?: string) {
    if (this.active.has(t.id)) throw Error('Thread is already working.')
    const m = this.model(t.model)
    if (text.length > 32000)
      throw Error('Use a shorter message or a project file for more than 32,000 characters.')
    if (image && !m.vision) throw Error('Choose a vision model for images.')
    if (!text.trim() && !image) throw Error('Enter a message.')
    const controller = new AbortController()
    const resume = this.settled.get(t.id) === t.messages.length
    this.settled.delete(t.id)
    this.active.set(t.id, { controller, project: p.id, parent, resume })
    if (t.imported) t.imported.continued = true
    t.state = 'Working'
    t.messages.push(msg(parent ? 'handoff' : 'user', text, { image, thread: parent }))
    this.changed(p)
    // Delegated runs report through delegate; any other worker run reports here.
    const continued = !parent && !!t.parentId
    const joined = continued ? this.joinCrew(t) : undefined
    let result = ''
    try {
      const answer = await this.work(p, t, m, image, controller.signal)
      controller.signal.throwIfAborted()
      t.messages.push(msg('agent', answer, { model: m.id }))
      this.settled.set(t.id, t.messages.length)
      t.state = t !== p.threads[0] && needsReply(answer) ? 'Needs reply' : 'Idle'
      return (result = answer)
    } catch (e: any) {
      if (e instanceof Pause && !controller.signal.aborted) {
        t.messages.push(msg('notice', e.message, { checkpoint: true }))
        t.state = 'Paused'
        return (result = 'Paused: ' + e.message + ' Do not retry this job automatically.')
      }
      const error = controller.signal.aborted ? 'Stopped by you.' : cap(redact(String(e.message)), 1800)
      if (!p.lab && !controller.signal.aborted && this.all().some((x) => x.lab)) {
        this.incidents.record('agent', this.active.get(t.id)?.operation || 'run', e)
      }
      t.messages.push(msg('notice', error))
      t.state = 'Interrupted'
      return (result = 'Interrupted: ' + error)
    } finally {
      await this.settleCrew(p, t)
      if (continued) this.reportContinued(p, t, result, joined)
      // Steering that arrived after the agent's last step starts the next turn,
      // unless the person stopped the run.
      const left = this.active.get(t.id)?.steer?.splice(0) ?? []
      delete t.steering
      this.active.delete(t.id)
      for (const hook of this.settledHooks)
        try {
          hook(p, t)
        } catch {
          // A board update must not break the run that finished.
        }
      this.notify({ thread: t.id, text: '', replace: true })
      this.changed(p)
      if (left.length && !controller.signal.aborted)
        setTimeout(() => void this.run(p, t, left.join('\n\n')).catch(() => {}), 0)
      else if (left.length) {
        for (const text of left) t.messages.push(msg('user', text, { steered: true }))
        this.changed(p)
      }
    }
  }
  // A message for a thread that is working. The agent reads it after its
  // current step (a tool call finishing, or a team wait), without restarting.
  steer(p: Project, t: Thread, text: string) {
    const run = this.active.get(t.id)
    if (!run) throw Error('This thread is not working any more. Send your message normally.')
    const clean = text.trim()
    if (!clean) throw Error('Enter a message.')
    if (clean.length > 8000) throw Error('Keep steering messages under 8,000 characters.')
    const queue = (run.steer ??= [])
    if (queue.length >= 5) throw Error('Five messages are already waiting. Wait for the agent to read them.')
    queue.push(clean)
    t.steering = [...queue]
    // A coordinator waiting on its team hears it now.
    this.crews.get(t.id)?.wake?.()
    this.changed(p)
  }
  // Hands waiting steering to the agent: shows it in the thread and returns
  // the note to append to the tool result the agent reads next.
  takeSteer(p: Project, t: Thread): string | undefined {
    const items = this.active.get(t.id)?.steer?.splice(0)
    if (!items?.length) return
    delete t.steering
    for (const text of items) t.messages.push(msg('user', text, { steered: true }))
    this.changed(p)
    return (
      'The user sent a message while you were working. Read it and adjust before your next step:\n' +
      items.map((text) => '"""\n' + text + '\n"""').join('\n')
    )
  }
}
