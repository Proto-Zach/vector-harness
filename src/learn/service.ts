import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { complete } from '../providers.js'
import type { Live, Model } from '../shared.js'
import { historyBudget } from '../turn-runner.js'
import type { UsageReport } from '../usage.js'
import { demoTutor } from './demo.js'
import {
  answered,
  buildPrompt,
  currentIdea,
  landed,
  makeQuestion,
  maxMeasure,
  nextIdea,
  pending,
  proseStream,
  questions,
  readReply,
  repairPrompt,
  system,
  unjudged,
  type Reply,
  type Step,
  type Stored,
} from './tutor.js'
import {
  confidences,
  type Entry,
  type LearnList,
  type Lesson,
  type LessonSummary,
  type Subject,
} from './types.js'

const id = z.string().min(1).max(128)
const text = (what: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, `${what} is too long. Keep it under ${max.toLocaleString('en-US')} characters.`)
const some = (what: string, max: number, empty: string) => text(what, max).min(1, empty)
const inputs = {
  learnList: z.object({}),
  learnGet: z.object({ lesson: id }),
  learnCreate: z.object({
    goal: some('Your goal', 4000, 'Write what you want to understand first.'),
    background: text('Your background', 4000).optional(),
    subject: id.optional(),
    subjectName: text('The subject name', 100).optional(),
    model: z.string().min(1).max(512),
  }),
  learnAnswer: z.object({
    lesson: id,
    question: id,
    answer: z.object({
      choice: z.string().max(8).optional(),
      text: text('Your answer', 8000).optional(),
      dontKnow: z.boolean().optional(),
      confidence: z.enum(confidences).optional(),
      thinking: text('Your reasoning', 8000).optional(),
    }),
  }),
  learnAsk: z.object({ lesson: id, text: some('Your message', 8000, 'Write a message first.') }),
  learnBegin: z.object({ lesson: id }),
  learnSkip: z.object({ lesson: id }),
  learnStop: z.object({ lesson: id }),
  learnRetry: z.object({ lesson: id }),
  learnModel: z.object({ lesson: id, model: z.string().min(1).max(512) }),
  learnRename: z.object({ lesson: id, title: some('The title', 100, 'Write a title first.') }),
  learnDelete: z.object({ lesson: id }),
}
function parse<K extends keyof typeof inputs>(op: K, data: unknown): z.output<(typeof inputs)[K]> {
  const result = inputs[op].safeParse(data ?? {})
  if (result.success) return result.data as z.output<(typeof inputs)[K]>
  // A ZodError's own message is a JSON dump. The first problem is enough.
  throw Error(result.error.issues[0].message)
}

const stopped = 'Stopped. Pick up here whenever you’re ready.'
const interrupted = 'Vector closed while the tutor was working. Try again to pick up here.'

function summary(l: Stored): LessonSummary {
  return {
    id: l.id,
    subject: l.subject,
    title: l.title,
    phase: l.phase,
    working: l.working,
    done: l.ideas.filter((i) => i.state === 'landed' || i.state === 'skipped').length,
    total: l.ideas.length,
    updated: l.updated,
  }
}
// The only way a lesson reaches a window. An unanswered question goes without
// its key.
function publicLesson(l: Stored): Lesson {
  return {
    ...summary(l),
    goal: l.goal,
    background: l.background,
    model: l.model,
    known: l.known,
    ideas: l.ideas,
    entries: l.entries.map((e): Entry => {
      if (e.type !== 'question' || e.answer) return e
      const { correct: _correct, why: _why, verdict: _verdict, ...open } = e
      return open
    }),
    error: l.error,
    created: l.created,
  }
}

const say = (l: Stored, kind: 'teach' | 'repair' | 'reply' | 'summary', words: string, idea?: string) =>
  void l.entries.push({
    type: 'tutor',
    id: randomUUID(),
    at: Date.now(),
    kind,
    text: words,
    ...(idea ? { idea } : {}),
  })

// Applies a finished step. The reply has passed readReply, so everything the
// step needs is there.
function advance(l: Stored, step: Step, reply: Reply) {
  if (reply.title && !l.titled) {
    l.title = reply.title.slice(0, 80)
    l.titled = true
  }
  const judged = step === 'reply' ? undefined : unjudged(l)
  if (judged) judged.verdict = reply.verdict
  const ask = (purpose: 'measure' | 'predict' | 'check', idea?: string) =>
    l.entries.push(makeQuestion(reply.question!, purpose, idea))
  const plan = () => {
    l.phase = 'plan'
    l.known = reply.known ?? l.known
    l.ideas = reply.ideas
  }
  const idea = currentIdea(l)
  switch (step) {
    case 'measure':
      if (reply.ideas.length) plan()
      else ask('measure')
      break
    case 'plan':
      plan()
      break
    case 'revise':
      if (reply.say) say(l, 'reply', reply.say)
      plan()
      break
    case 'predict':
      ask('predict', idea!.id)
      break
    case 'teach':
      say(l, 'teach', reply.say, idea!.id)
      ask('check', idea!.id)
      break
    case 'check': {
      if (!landed(answered(l)!, reply)) {
        l.misses[idea!.id] = (l.misses[idea!.id] ?? 0) + 1
        say(l, 'repair', reply.say, idea!.id)
        ask('check', idea!.id)
        break
      }
      idea!.state = 'landed'
      const next = nextIdea(l)
      if (next) {
        if (reply.say) say(l, 'teach', reply.say, idea!.id)
        next.state = 'current'
        ask('predict', next.id)
      } else {
        say(l, 'summary', reply.say)
        l.phase = 'done'
      }
      break
    }
    case 'summary':
      say(l, 'summary', reply.say)
      l.phase = 'done'
      break
    case 'reply':
      say(l, 'reply', reply.say, l.phase === 'teach' ? idea?.id : undefined)
  }
}

export class Learn {
  // Lessons with a tutor call. A stopped call leaves at once, even if its
  // provider takes a while to notice; its late result is then ignored.
  private running = new Map<string, AbortController>()
  private closed = false
  constructor(
    private db: DatabaseSync,
    private opts: {
      infer: typeof complete
      models: () => Model[]
      notify: (e: Live | null) => void
      usage: (m: Model, r: UsageReport) => void
      failed?: (error: unknown) => void
    },
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS learn_subjects(id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS learn_lessons(id TEXT PRIMARY KEY, subject TEXT NOT NULL, updated INTEGER NOT NULL, body TEXT NOT NULL)`)
    for (const l of this.lessons())
      if (l.working) {
        l.working = false
        l.error = interrupted
        this.save(l, l.updated)
      }
  }

  busy() {
    return this.running.size > 0
  }
  // The rows keep their owed step, so the next start offers to try again.
  dispose() {
    this.closed = true
    for (const c of this.running.values()) c.abort()
    this.running.clear()
  }

  private lessons(): Stored[] {
    return this.db
      .prepare('SELECT body FROM learn_lessons ORDER BY updated DESC')
      .all()
      .map((r) => JSON.parse(String(r.body)))
  }
  private find(lesson: string): Stored | undefined {
    const row = this.db.prepare('SELECT body FROM learn_lessons WHERE id=?').get(lesson)
    return row && JSON.parse(String(row.body))
  }
  private get(lesson: string): Stored {
    const l = this.find(lesson)
    if (!l) throw Error('This lesson no longer exists.')
    return l
  }
  private save(l: Stored, updated = Date.now()) {
    l.updated = updated
    this.db
      .prepare('INSERT OR REPLACE INTO learn_lessons VALUES(?,?,?,?)')
      .run(l.id, l.subject, l.updated, JSON.stringify(l))
  }
  private subjects(): Subject[] {
    return this.db
      .prepare('SELECT id,name FROM learn_subjects ORDER BY rowid')
      .all()
      .map((r) => ({ id: String(r.id), name: String(r.name) }))
  }
  private subject(chosen?: string, name?: string): string {
    const all = this.subjects()
    if (chosen) {
      if (all.some((s) => s.id === chosen)) return chosen
      throw Error('This subject no longer exists. Choose another one.')
    }
    const wanted = name || 'General'
    const same = all.find((s) => s.name.toLowerCase() === wanted.toLowerCase())
    if (same) return same.id
    const created = randomUUID()
    this.db.prepare('INSERT INTO learn_subjects VALUES(?,?)').run(created, wanted)
    return created
  }
  private model(wanted: string): Model {
    const m = this.opts.models().find((x) => x.id === wanted)
    if (!m) throw Error('That model is unavailable. Choose another model for this lesson.')
    return m
  }
  private changed(lesson: string) {
    this.opts.notify({ thread: 'learn:' + lesson, text: '', replace: true })
  }

  // Saves the learner's input with the step it leads to, then runs the step.
  private start(l: Stored, step: Step) {
    l.owed = step
    l.working = true
    delete l.error
    this.save(l)
    this.changed(l.id)
    void this.run(l, step)
  }
  private async run(l: Stored, step: Step) {
    const controller = new AbortController()
    this.running.set(l.id, controller)
    const current = () => this.running.get(l.id) === controller
    // Read again: the learner may have renamed the lesson or changed its model.
    const settle = (change: (fresh: Stored) => void) => {
      const fresh = this.get(l.id)
      change(fresh)
      fresh.working = false
      this.save(fresh)
      this.running.delete(l.id)
      this.changed(l.id)
    }
    try {
      const reply = await this.tutor(l, step, controller.signal, current)
      if (!current()) return
      settle((fresh) => {
        advance(fresh, step, reply)
        delete fresh.owed
      })
    } catch (error) {
      if (!current()) return
      const slow = error instanceof Error && error.name === 'TimeoutError'
      const message = slow
        ? 'The tutor timed out. Try again.'
        : error instanceof Error && error.message
          ? error.message
          : 'The tutor stopped unexpectedly. Try again.'
      settle((fresh) => {
        fresh.error = message.slice(0, 500)
      })
      this.opts.failed?.(error)
    }
  }
  private async tutor(l: Stored, step: Step, signal: AbortSignal, current: () => boolean): Promise<Reply> {
    const m = this.model(l.model)
    const usage = (r: UsageReport) => {
      if (!this.closed) this.opts.usage(m, r)
    }
    const base = buildPrompt(l, step, historyBudget(m))
    // Only these steps keep the prose, so only these show it being written.
    const shown = step !== 'measure' && step !== 'plan' && step !== 'predict'
    let prompt = base
    for (let attempt = 0; ; attempt++) {
      const stream = proseStream((piece) => {
        if (current()) this.opts.notify({ thread: 'learn:' + l.id, text: piece })
      })
      const delta = shown ? stream : () => {}
      const raw =
        m.provider === 'demo'
          ? await demoTutor(l, step, signal, delta)
          : await this.opts.infer(m, system, prompt, undefined, signal, delta, usage)
      signal.throwIfAborted()
      const reply = readReply(raw, l, step)
      if (!reply.problems.length) return reply
      if (attempt)
        throw Error(
          'The tutor’s reply could not be read. Try again, or choose another model for this lesson.',
        )
      this.changed(l.id)
      prompt = repairPrompt(base, raw, reply.problems)
    }
  }

  // The lesson, ready for something that starts the tutor.
  private idle(lesson: string): Stored {
    const l = this.get(lesson)
    if (l.working) throw Error('The tutor is still working on this lesson. Wait for it, or stop it first.')
    return l
  }

  async handle(op: string, data: unknown): Promise<unknown> {
    switch (op) {
      case 'learnList':
        return { subjects: this.subjects(), lessons: this.lessons().map(summary) } satisfies LearnList
      case 'learnGet':
        return publicLesson(this.get(parse(op, data).lesson))
      case 'learnCreate': {
        const d = parse(op, data)
        const model = this.model(d.model).id
        const now = Date.now()
        const line = d.goal.split('\n')[0]
        const l: Stored = {
          id: randomUUID(),
          subject: this.subject(d.subject, d.subjectName),
          title: line.length > 60 ? line.slice(0, 59).trimEnd() + '…' : line,
          titled: false,
          phase: 'measure',
          working: false,
          goal: d.goal,
          ...(d.background ? { background: d.background } : {}),
          model,
          ideas: [],
          entries: [],
          misses: {},
          created: now,
          updated: now,
        }
        this.start(l, 'measure')
        return { id: l.id }
      }
      case 'learnAnswer':
        return this.answer(parse(op, data))
      case 'learnAsk': {
        const d = parse(op, data)
        const l = this.idle(d.lesson)
        l.entries.push({ type: 'learner', id: randomUUID(), at: Date.now(), text: d.text })
        // After an interrupted step, the message goes along with that step
        // instead of taking its place.
        this.start(l, l.owed && l.owed !== 'reply' ? l.owed : l.phase === 'plan' ? 'revise' : 'reply')
        return
      }
      case 'learnBegin': {
        const l = this.idle(parse(op, data).lesson)
        const first = nextIdea(l)
        if (l.phase !== 'plan' || !first)
          throw Error(
            l.phase === 'measure' ? 'The plan isn’t ready yet.' : 'This lesson has already started.',
          )
        l.phase = 'teach'
        first.state = 'current'
        this.start(l, 'predict')
        return
      }
      case 'learnSkip':
        return this.skip(parse(op, data).lesson)
      case 'learnStop': {
        const l = this.get(parse(op, data).lesson)
        const call = this.running.get(l.id)
        // It may have finished just before the click.
        if (!call) return
        this.running.delete(l.id)
        call.abort()
        l.working = false
        l.error = stopped
        this.save(l)
        this.changed(l.id)
        return
      }
      case 'learnRetry': {
        const l = this.idle(parse(op, data).lesson)
        if (!l.owed) throw Error('There is nothing to try again.')
        this.start(l, l.owed)
        return
      }
      case 'learnModel': {
        const d = parse(op, data)
        const l = this.get(d.lesson)
        l.model = this.model(d.model).id
        this.save(l)
        this.changed(l.id)
        return
      }
      case 'learnRename': {
        const d = parse(op, data)
        const l = this.get(d.lesson)
        l.title = d.title
        l.titled = true
        this.save(l)
        this.changed(l.id)
        return
      }
      case 'learnDelete': {
        const l = this.get(parse(op, data).lesson)
        const call = this.running.get(l.id)
        this.running.delete(l.id)
        call?.abort()
        this.db.prepare('DELETE FROM learn_lessons WHERE id=?').run(l.id)
        this.db
          .prepare('DELETE FROM learn_subjects WHERE id=? AND id NOT IN (SELECT subject FROM learn_lessons)')
          .run(l.subject)
        this.opts.notify(null)
        return
      }
      default:
        throw Error('Unknown learn operation: ' + op)
    }
  }

  private answer(d: z.output<typeof inputs.learnAnswer>) {
    const l = this.get(d.lesson)
    const asked = questions(l).find((q) => q.id === d.question)
    if (asked?.answer) throw Error('You have already answered this question.')
    this.idle(d.lesson)
    const q = pending(l)
    if (!asked || asked !== q) throw Error('This question is no longer open.')
    const { choice, text: words, dontKnow, confidence, thinking } = d.answer
    const given = dontKnow ? { dontKnow } : q.kind === 'choice' ? { choice } : { text: words }
    if (!dontKnow && q.kind === 'choice' && !q.options?.some((o) => o.id === choice))
      throw Error('Choose one of the options first.')
    if (!dontKnow && q.kind === 'open' && !words) throw Error('Write an answer first.')
    q.answer = {
      ...given,
      ...(confidence ? { confidence } : {}),
      ...(thinking ? { thinking } : {}),
      at: Date.now(),
    }
    if (dontKnow) q.verdict = 'wrong'
    else if (q.kind === 'choice') q.verdict = choice === q.correct ? 'right' : 'wrong'
    this.start(
      l,
      q.purpose === 'measure'
        ? questions(l, 'measure').length >= maxMeasure
          ? 'plan'
          : 'measure'
        : q.purpose === 'predict'
          ? 'teach'
          : 'check',
    )
  }
  private skip(lesson: string) {
    const l = this.idle(lesson)
    const idea = currentIdea(l)
    if (l.phase !== 'measure' && !idea) throw Error('There is nothing to skip here.')
    const open = pending(l)
    if (open) open.skipped = true
    if (l.phase === 'measure') return this.start(l, 'plan')
    idea!.state = 'skipped'
    const next = nextIdea(l)
    if (next) next.state = 'current'
    this.start(l, next ? 'predict' : 'summary')
  }
}
