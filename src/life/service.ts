// Life mode's half in the main process: the connection to the self-care site,
// the last Today, the changes waiting to be sent and the background jobs. The
// site can't call this PC, so everything here calls out. What must survive a
// restart is written to SQLite before it is acted on; see docs/LIFE.md.
import { createHash, randomBytes } from 'node:crypto'
import os from 'node:os'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { complete } from '../providers.js'
import type { Live, Model } from '../shared.js'
import type { UsageReport } from '../usage.js'
import {
  inputs,
  outputs,
  type Input,
  type Job,
  type Op,
  type Output,
  type PlanItem,
  type Today,
} from './contract.js'
import type { Handler, JobContext } from './jobs.js'
import { describe, notepadAnswer } from './notepad.js'
import type { LifeState } from './types.js'

const minute = 60_000
const pollEvery = minute
// The site leases a job for 20 minutes.
const jobLimit = 18 * minute
const backoff = (failures: number) => Math.min(5 * minute, 15_000 * 2 ** failures)

type Link = { site: string; key: string }
// A request to connect, waiting for the owner's Allow on the site. `ended` says
// why it is over; then the key is worthless.
type Pairing = { site: string; key: string; code: string; expires: number; ended?: string }
const pairAnswer = z.object({ status: z.enum(['waiting', 'allowed', 'refused']) })
const doorAnswer = z.object({
  state: z.enum(['off', 'waiting', 'allowed']),
  key: z.string().min(32).max(200).optional(),
})
type TapOp = 'choose' | 'move' | 'mark' | 'dismiss'
type Tap = { [K in TapOp]: { op: K; input: Input<K> } }[TapOp]
type Outcome = { result?: Record<string, unknown>; error?: string }

// `definite`: the site understood and said no, so asking again is pointless.
class SiteError extends Error {
  constructor(
    message: string,
    readonly definite = false,
  ) {
    super(message)
  }
}

const windowInputs = {
  lifePair: z.object({
    site: z.string().trim().min(1, 'Enter your site’s address first.').max(500, 'That address is too long.'),
  }),
  lifeConnect: z.object({
    site: z.string().trim().min(1, 'Enter your site’s address first.').max(500, 'That address is too long.'),
    key: z
      .string()
      .trim()
      .min(1, 'Paste the key first.')
      .regex(/^[\x21-\x7e]{1,500}$/, 'That doesn’t look like a key. Copy it from your site again.'),
  }),
  lifeRefresh: z.object({ retry: z.boolean().optional() }),
  lifeSeen: z.object({ note: z.number().int() }),
}
function parse<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data ?? {})
  if (result.success) return result.data
  // A ZodError's own message is a JSON dump. The first problem is enough.
  throw Error(result.error.issues[0].message)
}

// The origin to call. The key is only ever sent encrypted, or to this PC.
function address(text: string): string {
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'https://' + text)
  } catch {
    throw Error('That address isn’t valid. Copy it from your browser while the site is open.')
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    throw Error('That address isn’t secure. Use the one that starts with https://.')
  if (url.username || url.password) throw Error('That address contains a password. Use it without one.')
  return url.origin
}

// Today as it will be once the site has the change.
function apply(today: Today, tap: Tap): Today {
  const now = Date.now()
  const undone = (i: PlanItem) => (Date.parse(i.endsAt) < now ? 'unknown' : 'planned')
  switch (tap.op) {
    case 'choose': {
      const { suggestion, option } = tap.input
      return {
        ...today,
        suggestions: today.suggestions.map((s) =>
          s.id === suggestion && s.status === 'open' ? { ...s, status: 'chosen', chosen: option } : s,
        ),
      }
    }
    case 'move': {
      const { item, startsAt } = tap.input
      const items = today.items.map((i) => {
        if (i.id !== item) return i
        const length = Date.parse(i.endsAt) - Date.parse(i.startsAt)
        return { ...i, startsAt, endsAt: new Date(Date.parse(startsAt) + length).toISOString() }
      })
      return { ...today, items: items.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)) }
    }
    case 'mark': {
      const { item, status } = tap.input
      return {
        ...today,
        items: today.items.map((i) =>
          i.id === item ? { ...i, status: status === 'planned' ? undone(i) : status } : i,
        ),
      }
    }
    case 'dismiss': {
      const { activity } = tap.input
      return {
        ...today,
        activities: today.activities.filter((a) => a.id !== activity),
        // A plan item that was done because of it isn't any more.
        items: today.items.map((i) => {
          if (i.activity !== activity) return i
          const { activity: _gone, ...rest } = i
          return { ...rest, status: undone(i) }
        }),
      }
    }
  }
}
function subject(today: Today | undefined, tap: Tap): string {
  const title =
    tap.op === 'choose'
      ? today?.suggestions.find((s) => s.id === tap.input.suggestion)?.title
      : tap.op === 'dismiss'
        ? today?.activities.find((a) => a.id === tap.input.activity)?.title
        : today?.items.find((i) => i.id === tap.input.item)?.title
  return title ? `“${title}”` : 'Something no longer listed'
}
const refusals = {
  choose: 'wasn’t answered',
  move: 'wasn’t moved',
  mark: 'wasn’t changed',
  dismiss: 'wasn’t removed',
}

export class Life {
  private link?: Link
  // Why the site or this PC can't use the key. Nothing is sent while it is set.
  private refused = ''
  private error = ''
  private closed = false
  private quit = new AbortController()
  // Changes when the data is thrown away. Work begun before that must not write.
  private epoch = 0
  // Counts taps the site has answered, to notice a Today that is older.
  private answered = 0
  private refreshing?: Promise<void>
  private sending?: Promise<void>
  private sendFailures = 0
  private sendAt = 0
  private working?: Promise<void>
  private workFailures = 0
  private workAt = 0
  private job?: { abort: AbortController; deadline: number }
  // This process holds no job, so the site may hand out one an earlier run left.
  private fresh = true
  private pairAt = 0
  private knocking?: Promise<void>
  private clock: () => number

  constructor(
    private db: DatabaseSync,
    private opts: {
      fetch: typeof fetch
      // Encrypts the key for this PC and back. Throws if it can't.
      seal: (text: string) => string
      open: (sealed: string) => string
      infer: typeof complete
      models: () => Model[]
      notify: (e: Live) => void
      usage: (m: Model, r: UsageReport) => void
      failed?: (error: unknown) => void
      handlers: Record<string, Handler>
      clock?: () => number
    },
  ) {
    this.clock = opts.clock ?? Date.now
    // life_jobs.lease is set only while the outcome waits to be sent.
    db.exec(`CREATE TABLE IF NOT EXISTS life_state(name TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS life_outbox(id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS life_notes(id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS life_jobs(id TEXT PRIMARY KEY, expires INTEGER NOT NULL, lease TEXT, outcome TEXT);
      CREATE TABLE IF NOT EXISTS life_steps(job TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(job,name))`)
    const site = this.read('site')
    if (!site) return
    this.refused = this.read('refused') ?? ''
    try {
      this.link = { site, key: opts.open(this.read('key')!) }
    } catch {
      // The key was sealed by another Windows account or PC.
      this.refused = 'This PC can’t read the saved key. Make a new one on your site and paste it here.'
    }
  }

  // Quitting needs no confirmation: a job that is cut off starts again from its
  // last finished step.
  dispose() {
    this.closed = true
    this.quit.abort()
    this.job?.abort.abort()
  }
  // Main calls this every few seconds.
  async tick(): Promise<void> {
    if (this.job && this.clock() >= this.job.deadline)
      this.job.abort.abort(Error('The job took longer than 18 minutes.'))
    if (this.clock() >= this.pairAt) void this.knock()
    if (!this.online()) return
    await Promise.all([
      this.clock() >= this.sendAt ? this.send() : undefined,
      this.clock() >= this.workAt ? this.work() : undefined,
    ])
  }
  // At launch and after sleep: don't wait out a delay from before.
  wake() {
    this.sendAt = this.workAt = 0
    return this.tick()
  }

  private read(name: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM life_state WHERE name=?').get(name)
    return row && String(row.value)
  }
  private write(name: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO life_state VALUES(?,?)').run(name, value)
  }
  private today(): { today: Today; at: number } | undefined {
    const saved = this.read('today')
    return saved ? JSON.parse(saved) : undefined
  }
  private taps(): { id: number; tap: Tap }[] {
    return this.db
      .prepare('SELECT id,body FROM life_outbox ORDER BY id')
      .all()
      .map((r) => ({ id: Number(r.id), tap: JSON.parse(String(r.body)) }))
  }
  private note(text: string) {
    this.db.prepare('INSERT INTO life_notes(text) VALUES(?)').run(text.slice(0, 600))
    this.db.exec(
      'DELETE FROM life_notes WHERE id NOT IN (SELECT id FROM life_notes ORDER BY id DESC LIMIT 20)',
    )
  }
  // Reports a defect. Being offline isn't one.
  private fault(error: unknown) {
    if (!(error instanceof SiteError) || error.definite) this.opts.failed?.(error)
  }
  private changed() {
    if (!this.closed) this.opts.notify({ thread: 'life', text: '', replace: true })
  }
  private online() {
    return !!this.link && !this.refused && !this.closed
  }
  private state(): LifeState {
    const site = this.read('site') ?? ''
    const saved = this.today()
    const taps = this.taps()
    const pairing = this.pairing()
    return {
      link: !site ? 'none' : this.refused ? 'refused' : 'ok',
      site,
      ...(saved && { today: taps.reduce((t, { tap }) => apply(t, tap), saved.today), synced: saved.at }),
      ...((this.refused || this.error) && { error: this.refused || this.error }),
      waiting: taps.length,
      ...(pairing && {
        pairing: {
          site: pairing.site,
          ...(pairing.ended ? { ended: pairing.ended } : { code: pairing.code }),
        },
      }),
      notes: this.db
        .prepare('SELECT id,text FROM life_notes ORDER BY id')
        .all()
        .map((r) => ({ id: Number(r.id), text: String(r.text) })),
    }
  }
  private wipe() {
    this.epoch++
    this.job?.abort.abort()
    this.link = undefined
    this.refused = this.error = ''
    this.sendAt = this.workAt = 0
    this.db.exec(
      'DELETE FROM life_state; DELETE FROM life_outbox; DELETE FROM life_notes; DELETE FROM life_jobs; DELETE FROM life_steps',
    )
  }

  // One request to the site. The key goes to the saved origin only: a redirect
  // is an error, never followed.
  private post<K extends Op>(op: K, input: Input<K>, link = this.link, signal?: AbortSignal) {
    return this.request(`life/${op}`, input, outputs[op] as unknown as z.ZodType<Output<K>>, link, signal)
  }
  private async request<T>(
    path: string,
    input: unknown,
    schema: z.ZodType<T>,
    link = this.link,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!link) throw Error('Connect your site first.')
    let res: Response, text: string
    try {
      res = await this.opts.fetch(`${link.site}/api/${path}`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + link.key },
        body: JSON.stringify(input),
        signal: AbortSignal.any([this.quit.signal, AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
      })
      text = await res.text()
    } catch {
      signal?.throwIfAborted()
      throw new SiteError('Your site can’t be reached. Check the internet connection.')
    }
    let body: any
    try {
      body = JSON.parse(text)
    } catch {
      // Not from the site's own code. The checks below say so.
    }
    if (res.ok) {
      const answer = schema.safeParse(body)
      if (answer.success) return answer.data
      throw new SiteError('The site’s answer could not be read. Check the address, or update Vector.')
    }
    const words =
      typeof body?.error === 'string' && body.error.trim()
        ? body.error.slice(0, 500).replaceAll(link.key, '[key]')
        : ''
    if (res.status === 401) {
      if (link === this.link && !this.closed) {
        this.refused = 'Your site no longer accepts this key. It was probably removed there.'
        this.write('refused', this.refused)
        this.changed()
      }
      throw new SiteError(
        'The site didn’t accept the key. Make a new one there under Today > Setup > Add a device.',
      )
    }
    if (res.status >= 300 && res.status < 400)
      throw new SiteError('That address leads to another one. Open it in a browser and use where it ends up.')
    // Without the site's own words it may be a host's error page, which passes.
    throw new SiteError(
      words || `The site has a problem (error ${res.status}). Vector will try again.`,
      !!words && res.status < 500 && ![408, 429].includes(res.status),
    )
  }

  // Tells the site where this PC can be reached (door.ts), or that it can't be.
  door(address: string | null) {
    return this.request('vector/pc', { address }, doorAnswer)
  }
  // The owner's notepad, for the agents' notepad tool.
  ready() {
    return this.online()
  }
  async notepad(search: string, signal?: AbortSignal) {
    return describe(await this.request('notes/view', {}, notepadAnswer, this.link, signal), search)
  }
  get site() {
    return this.link?.site ?? ''
  }
  /** The site's address, also while its key can't be used. */
  get address() {
    return this.read('site') ?? ''
  }

  private refresh(): Promise<void> {
    return (this.refreshing ??= this.load().finally(() => (this.refreshing = undefined)))
  }
  private async load() {
    const link = this.link
    const stale = () => this.closed || link !== this.link
    try {
      for (;;) {
        const answered = this.answered
        const today = await this.post('today', {})
        if (stale()) return
        // A tap went through meanwhile, so this may be from before it.
        if (answered !== this.answered) continue
        this.write('today', JSON.stringify({ today, at: this.clock() }))
        break
      }
      this.error = ''
      this.accepted()
    } catch (error) {
      if (stale()) return
      this.error = (error as Error).message
      this.fault(error)
    }
    this.changed()
  }
  // The site answers and takes the key, so waiting work can go now.
  private accepted() {
    if (this.refused) {
      this.refused = ''
      this.db.exec("DELETE FROM life_state WHERE name='refused'")
      this.workAt = 0
    }
    if (this.taps().length) this.sendAt = 0
    void this.tick()
  }

  private queue(tap: Tap) {
    if (!this.read('site')) throw Error('Connect your site first.')
    this.db.prepare('INSERT INTO life_outbox(body) VALUES(?)').run(JSON.stringify(tap))
    this.changed()
    if (this.online()) void this.send()
  }
  private send(): Promise<void> {
    return (this.sending ??= this.drain()
      .finally(() => (this.sending = undefined))
      .then((any) => (any && this.online() ? this.refresh() : undefined)))
  }
  // Sends the taps in order. Resolves to whether the site answered any.
  private async drain(): Promise<boolean> {
    const epoch = this.epoch
    const gone = () => this.closed || epoch !== this.epoch
    let any = false
    while (this.online()) {
      const next = this.taps()[0]
      if (!next) break
      const { id, tap } = next
      const saved = this.today()
      try {
        const answer = await this.post(tap.op, tap.input)
        if (gone()) return false
        this.settle(tap, answer)
      } catch (error) {
        if (gone()) return false
        if (!(error instanceof SiteError && error.definite)) {
          this.sendAt = this.clock() + backoff(this.sendFailures++)
          this.fault(error)
          break
        }
        this.note(`${subject(saved?.today, tap)} ${refusals[tap.op]}. ${error.message}`)
      }
      this.db.prepare('DELETE FROM life_outbox WHERE id=?').run(id)
      this.sendFailures = 0
      this.answered++
      any = true
      this.changed()
    }
    return any
  }
  // Keeps an accepted tap in the saved Today, so the view doesn't jump back
  // before the next refresh.
  private settle(tap: Tap, answer: Output<TapOp>) {
    const saved = this.today()
    if (!saved) return
    let today = apply(saved.today, tap)
    if (tap.op === 'choose' && 'result' in answer) {
      const { suggestion, option } = tap.input
      const label = (id?: string) =>
        today.suggestions.find((s) => s.id === suggestion)?.options.find((o) => o.id === id)?.label
      const { result, chosen } = answer
      if (result === 'expired' || result === 'missing') {
        this.note(`${subject(today, tap)} ${result === 'expired' ? 'had expired' : 'is no longer offered'}.`)
        today = { ...today, suggestions: today.suggestions.filter((s) => s.id !== suggestion) }
      } else if (chosen && chosen !== option) {
        this.note(`${subject(today, tap)} was already answered: ${label(chosen) ?? chosen}.`)
        today = {
          ...today,
          suggestions: today.suggestions.map((s) => (s.id === suggestion ? { ...s, chosen } : s)),
        }
      }
    }
    this.write('today', JSON.stringify({ ...saved, today }))
  }

  private work(): Promise<void> {
    return (this.working ??= this.jobs().finally(() => (this.working = undefined)))
  }
  private async jobs() {
    const epoch = this.epoch
    const gone = () => this.closed || epoch !== this.epoch
    const kinds = Object.keys(this.opts.handlers)
    this.prune()
    let ran = false
    try {
      let claimed = ''
      for (;;) {
        // Before claiming: with started, the site may give these jobs out again.
        for (const { id, lease, outcome } of this.unsent()) {
          const ok = await this.report(id, lease, outcome, gone)
          if (gone()) return
          // Refused right after claiming it. Asking again now would go in circles.
          if (!ok && id === claimed) return
        }
        if (!kinds.length) return
        const began = this.clock()
        // If the answer gets lost, the site thinks this PC holds a job.
        const started = this.fresh
        this.fresh = true
        const { job } = await this.post('claim', { kinds, ...(started && { started }) })
        if (gone()) return
        this.fresh = false
        if (!job) return
        claimed = job.id
        ran = true
        const outcome = this.finished(job) ?? (await this.run(job, began + jobLimit, gone))
        if (!outcome) return
        this.db
          .prepare('UPDATE life_jobs SET lease=?, outcome=? WHERE id=?')
          .run(job.lease, JSON.stringify(outcome), job.id)
      }
    } catch (error) {
      if (gone()) return
      this.workAt = this.clock() + backoff(this.workFailures++)
      this.fault(error)
    } finally {
      if (!gone()) {
        if (this.workAt <= this.clock()) {
          this.workAt = this.clock() + pollEvery
          this.workFailures = 0
        }
        // A job usually leaves something new to see.
        if (ran && this.online()) await this.refresh()
      }
    }
  }
  private prune() {
    this.db
      .prepare('DELETE FROM life_jobs WHERE lease IS NULL AND expires<?')
      .run(this.clock() - 1440 * minute)
    this.db.exec('DELETE FROM life_steps WHERE job NOT IN (SELECT id FROM life_jobs)')
  }
  private unsent(): { id: string; lease: string; outcome: Outcome }[] {
    return this.db
      .prepare('SELECT id,lease,outcome FROM life_jobs WHERE lease IS NOT NULL')
      .all()
      .map((r) => ({ id: String(r.id), lease: String(r.lease), outcome: JSON.parse(String(r.outcome)) }))
  }
  // The result of an earlier run whose lease was lost before it was delivered.
  private finished(job: Job): Outcome | undefined {
    this.db
      .prepare(
        'INSERT INTO life_jobs(id,expires) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET expires=excluded.expires',
      )
      .run(job.id, Date.parse(job.expiresAt))
    const row = this.db.prepare('SELECT outcome FROM life_jobs WHERE id=?').get(job.id)
    return row?.outcome ? JSON.parse(String(row.outcome)) : undefined
  }
  // Tells the site how a job ended. False if the lease was lost.
  private async report(id: string, lease: string, outcome: Outcome, gone: () => boolean): Promise<boolean> {
    let ok = true
    try {
      ;({ ok } = await this.post('finish', { job: id, lease, ...outcome }))
    } catch (error) {
      if (!(error instanceof SiteError && error.definite)) throw error
      if (gone()) return false
      this.fault(error)
      if (!outcome.error) {
        // The result itself was refused. Say so, or the job would never end.
        const error_ = { error: `The site refused the result. ${error.message}`.slice(0, 1000) }
        this.db.prepare('UPDATE life_jobs SET outcome=? WHERE id=?').run(JSON.stringify(error_), id)
        return this.report(id, lease, error_, gone)
      }
      ok = false
    }
    if (gone()) return ok
    if (ok && !outcome.error) {
      this.db.prepare('DELETE FROM life_jobs WHERE id=?').run(id)
      this.db.prepare('DELETE FROM life_steps WHERE job=?').run(id)
    }
    // Lost lease: a result is kept in case the job comes back. Failed: the next
    // try should run, but keeps its finished steps.
    else
      this.db
        .prepare('UPDATE life_jobs SET lease=NULL, outcome=? WHERE id=?')
        .run(outcome.error ? null : JSON.stringify(outcome), id)
    return ok
  }
  // Runs one handler. Undefined if it was cut off by quitting or disconnecting,
  // which is no outcome: the job is claimed again.
  private async run(job: Job, deadline: number, gone: () => boolean): Promise<Outcome | undefined> {
    const abort = new AbortController()
    this.job = { abort, deadline }
    const { signal } = abort
    try {
      const handler = this.opts.handlers[job.kind]
      if (!handler) throw Error('This version of Vector has no handler for ' + job.kind + '.')
      const cut = new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      )
      const result = await Promise.race([handler.run(job, this.context(job, signal, gone)), cut])
      return result ? { result } : {}
    } catch (error) {
      if (gone()) return
      this.fault(error)
      const message = error instanceof Error ? error.message : ''
      return { error: message.slice(0, 1000) || 'The job stopped unexpectedly.' }
    } finally {
      this.job = undefined
    }
  }
  private context(job: Job, signal: AbortSignal, gone: () => boolean): JobContext {
    return {
      signal,
      infer: async (system, prompt, wanted, image) => {
        signal.throwIfAborted()
        const models = this.opts.models().filter((m) => m.provider !== 'demo' && (!image || m.vision))
        // Without a wish: ChatGPT, and Claude while ChatGPT is at its usage limit.
        const order = wanted
          ? models.filter((m) => m.id === wanted)
          : models.filter((m, n) => !n || (m.id === 'claude' && models[0].provider === 'codex'))
        if (!order.length)
          throw Error(
            `No model ${image ? 'that can see pictures ' : ''}is available for this job. Check Connections.`,
          )
        let limited: unknown
        for (const model of order) {
          try {
            return await this.opts.infer(
              model,
              system,
              prompt,
              image,
              signal,
              () => {},
              (r) => {
                if (!gone()) this.opts.usage(model, r)
              },
            )
          } catch (error) {
            signal.throwIfAborted()
            // The limit is the reason to show, also when the second one can't help.
            if (limited) throw limited
            if (!/usage limit/i.test((error as Error)?.message ?? '')) throw error
            limited = error
          }
        }
        throw limited
      },
      call: async (op, input) => {
        signal.throwIfAborted()
        return this.post(op, input, this.link, signal)
      },
      pillar: async (path, input, schema) => {
        signal.throwIfAborted()
        if (!/^[a-z]+\/[a-zA-Z]+$/.test(path)) throw Error('Not a pillar address: ' + path)
        return this.request(path, input, schema, this.link, signal)
      },
      step: async <T>(name: string, fn: () => T | Promise<T>): Promise<T> => {
        signal.throwIfAborted()
        const row = this.db.prepare('SELECT value FROM life_steps WHERE job=? AND name=?').get(job.id, name)
        if (row) return JSON.parse(String(row.value))
        const value = await fn()
        // Saved even if the job was stopped meanwhile: this part is done.
        if (!gone())
          this.db
            .prepare('INSERT OR IGNORE INTO life_steps VALUES(?,?,?)')
            .run(job.id, name, JSON.stringify(value ?? null))
        return value
      },
    }
  }

  private async connect(data: unknown) {
    const d = parse(windowInputs.lifeConnect, data)
    await this.adopt({ site: address(d.site), key: d.key })
  }
  // Uses the key if the site takes it.
  private async adopt(link: Link, wanted = () => true) {
    const sealed = this.opts.seal(link.key)
    const today = await this.post('today', {}, link)
    if (this.closed || !wanted()) return
    // A new key for the same site keeps what is still waiting to be sent.
    if (this.read('site') !== link.site) this.wipe()
    this.write('key', sealed)
    this.write('site', link.site)
    this.link = link
    this.write('today', JSON.stringify({ today, at: this.clock() }))
    this.db.exec("DELETE FROM life_state WHERE name IN ('refused','pairing')")
    this.refused = this.error = ''
    this.changed()
    void this.wake()
  }

  // Connecting without copying a key: this PC makes one and the site asks its
  // owner. Both show a code made from the key, so the owner knows it is this PC.
  // The key is saved first, so a restart in between goes on with the same request.
  private pairing(): Pairing | undefined {
    const saved = this.read('pairing')
    return saved ? JSON.parse(saved) : undefined
  }
  private async pair(data: unknown) {
    const site = address(parse(windowInputs.lifePair, data).site)
    const key = 'vlv_' + randomBytes(32).toString('base64url')
    const digits = String(
      parseInt(createHash('sha256').update(key).digest('hex').slice(0, 12), 16) % 1_000_000,
    ).padStart(6, '0')
    // Says at once if the address is wrong.
    await this.request('life/pair', { name: os.hostname().slice(0, 80) || 'PC' }, pairAnswer, { site, key })
    if (this.closed) return
    this.write(
      'pairing',
      JSON.stringify({
        site,
        key: this.opts.seal(key),
        code: digits.slice(0, 3) + ' ' + digits.slice(3),
        expires: this.clock() + 10 * minute,
      } satisfies Pairing),
    )
    this.pairAt = this.clock() + 3000
    this.changed()
  }
  private knock(): Promise<void> {
    return (this.knocking ??= this.ask().finally(() => (this.knocking = undefined)))
  }
  private async ask() {
    const pairing = this.pairing()
    if (!pairing || pairing.ended || this.closed) return
    this.pairAt = this.clock() + 3000
    const same = () => !this.closed && this.pairing()?.key === pairing.key
    const end = (ended: string) => {
      this.write('pairing', JSON.stringify({ ...pairing, ended }))
      this.changed()
    }
    if (this.clock() >= pairing.expires) return end('Nobody allowed this PC within ten minutes. Try again.')
    try {
      const link = { site: pairing.site, key: this.opts.open(pairing.key) }
      const name = os.hostname().slice(0, 80) || 'PC'
      const { status } = await this.request('life/pair', { name }, pairAnswer, link)
      if (!same()) return
      if (status === 'refused') return end('This PC wasn’t allowed on your site.')
      if (status === 'allowed') await this.adopt(link, same)
    } catch (error) {
      // Offline or a busy site: ask again until the time is up.
      if (same() && !(error instanceof SiteError)) end('This PC can’t read the saved request. Try again.')
    }
  }

  async handle(op: string, data: unknown, remote = false): Promise<unknown> {
    switch (op) {
      case 'lifeState':
        return this.state()
      case 'lifeRefresh': {
        const { retry } = parse(windowInputs.lifeRefresh, data)
        if (this.link && (retry || !this.refused)) await this.refresh()
        return
      }
      case 'lifeConnect':
        if (remote) throw Error('Connect your site from the Vector desktop app.')
        return this.connect(data)
      case 'lifePair':
        if (remote) throw Error('Connect your site from the Vector desktop app.')
        return this.pair(data)
      case 'lifePairCancel':
        if (remote) throw Error('Connect your site from the Vector desktop app.')
        this.db.exec("DELETE FROM life_state WHERE name='pairing'")
        this.changed()
        return
      case 'lifeDisconnect':
        if (remote) throw Error('Disconnect your site from the Vector desktop app.')
        this.wipe()
        this.changed()
        return
      case 'lifeChoose':
        return this.queue({ op: 'choose', input: parse(inputs.choose, data) })
      case 'lifeMove':
        return this.queue({ op: 'move', input: parse(inputs.move, data) })
      case 'lifeMark':
        return this.queue({ op: 'mark', input: parse(inputs.mark, data) })
      case 'lifeDismiss':
        return this.queue({ op: 'dismiss', input: parse(inputs.dismiss, data) })
      case 'lifeSeen':
        this.db.prepare('DELETE FROM life_notes WHERE id=?').run(parse(windowInputs.lifeSeen, data).note)
        this.changed()
        return
      default:
        throw Error('Unknown life operation: ' + op)
    }
  }
}
