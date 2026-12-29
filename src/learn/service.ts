import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { complete } from '../providers.js'
import type { Live, Model } from '../shared.js'
import { historyBudget } from '../turn-runner.js'
import type { UsageReport } from '../usage.js'
import {
  conceptId,
  mostDue,
  newConcept,
  practiced,
  publicConcept,
  reconnect,
  relevant,
  type Outcome,
  type StoredConcept,
} from './concepts.js'
import { graded, newEase } from './cards.js'
import { demoTutor } from './demo.js'
import { defaultProblems, moreProblems, outcomes, problems } from './practice.js'
import { canResearch, cite, readResearch, researchPrompt, researchSystem } from './research.js'
import {
  answered,
  buildPrompt,
  currentIdea,
  isAside,
  landed,
  makeQuestion,
  maxMeasure,
  nextIdea,
  pending,
  proseStream,
  questions,
  readReply,
  repairPrompt,
  shownConcepts,
  system,
  unjudged,
  type Reply,
  type Step,
  type Stored,
} from './tutor.js'
import {
  confidences,
  grades,
  maxBack,
  maxFront,
  maxHints,
  maxProblems,
  maxTargets,
  maxMaterial,
  maxPages,
  maxPdfText,
  type Card,
  type Entry,
  type Idea,
  type KnowledgeMap,
  type LearnList,
  type Lesson,
  type LessonSummary,
  type Page,
  type Research,
  type Subject,
} from './types.js'

const id = z.string().min(1).max(128)
const text = (what: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, `${what} is too long. Keep it under ${max.toLocaleString('en-US')} characters.`)
const some = (what: string, max: number, empty: string) => text(what, max).min(1, empty)
const problemCount = `Choose between 1 and ${maxProblems} problems.`
const inputs = {
  learnList: z.object({}),
  learnGet: z.object({ lesson: id }),
  learnCreate: z.object({
    goal: some('Your goal', 4000, 'Write what you want to understand first.'),
    background: text('Your background', 4000).optional(),
    material: text('The material', maxMaterial).optional(),
    pdf: z
      .object({
        name: some('The file name', 300, 'The PDF needs a name.'),
        pages: z
          .array(z.object({ n: z.number().int().min(1), text: z.string() }))
          .min(1, 'Choose at least one page.')
          .max(maxPages, `Choose at most ${maxPages} pages for one lesson.`)
          .refine(
            (pages) => pages.every((p, i) => !i || p.n === pages[i - 1].n + 1),
            'The pages are out of order.',
          )
          .refine(
            (pages) => pages.reduce((sum, p) => sum + p.text.length, 0) <= maxPdfText,
            'There is too much text on these pages for one lesson. Choose fewer pages.',
          )
          .refine((pages) => pages.some((p) => p.text.trim()), 'There is no text on these pages.'),
      })
      .optional(),
    research: z.boolean().optional(),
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
  learnNoResearch: z.object({ lesson: id }),
  learnModel: z.object({ lesson: id, model: z.string().min(1).max(512) }),
  learnRename: z.object({ lesson: id, title: some('The title', 100, 'Write a title first.') }),
  learnDelete: z.object({ lesson: id }),
  learnPractice: z.object({
    concepts: z.array(id).max(1000).optional(),
    subject: id.optional(),
    model: z.string().min(1).max(512),
    total: z
      .number()
      .int(problemCount)
      .min(1, problemCount)
      .max(maxProblems, problemCount)
      .default(defaultProblems),
  }),
  learnHint: z.object({ lesson: id }),
  learnMap: z.object({}),
  learnForget: z.object({ concept: id }),
  learnCards: z.object({}),
  learnMakeCards: z.object({ lesson: id }),
  learnSaveCard: z.object({
    card: id.optional(),
    subject: id.optional(),
    front: some('The question', maxFront, 'Write a question first.'),
    back: some('The answer', maxBack, 'Write an answer first.'),
  }),
  learnGrade: z.object({ card: id, grade: z.enum(grades) }),
  learnDropCard: z.object({ card: id }),
}
function parse<K extends keyof typeof inputs>(op: K, data: unknown): z.output<(typeof inputs)[K]> {
  const result = inputs[op].safeParse(data ?? {})
  if (result.success) return result.data as z.output<(typeof inputs)[K]>
  // A ZodError's own message is a JSON dump. The first problem is enough.
  throw Error(result.error.issues[0].message)
}

const stopped = 'Stopped. Pick up here whenever you’re ready.'
const interrupted = 'Vector closed while the tutor was working. Try again to pick up here.'

const notFound = 'The search found no pages the tutor can use.'
const researchTime = 5 * 60_000

function summary(l: Stored): LessonSummary {
  const { done, total } = l.practice
    ? { done: problems(l).filter((q) => q.answer || q.skipped).length, total: l.practice.total }
    : {
        done: l.ideas.filter((i) => i.state === 'landed' || i.state === 'skipped').length,
        total: l.ideas.length,
      }
  return {
    id: l.id,
    subject: l.subject,
    kind: l.kind,
    title: l.title,
    phase: l.phase,
    working: l.working,
    done,
    total,
    updated: l.updated,
  }
}
// The only way a lesson reaches a window. An unanswered question goes without
// its key, and an open problem without the concepts it needs.
function publicLesson(l: Stored): Lesson {
  return {
    ...summary(l),
    goal: l.goal,
    background: l.background,
    material: l.material,
    pdf: l.pdf,
    research: l.research,
    model: l.model,
    known: l.known,
    ideas: l.ideas,
    entries: l.entries.map((e): Entry => {
      if (e.type !== 'question' || e.answer) return e
      const { correct: _correct, why: _why, verdict: _verdict, concepts, ...open } = e
      return e.skipped && concepts ? { ...open, concepts } : open
    }),
    error: l.error,
    created: l.created,
  }
}

type Said = Extract<Entry, { type: 'tutor' }>['kind']

// What a finished step changes on the knowledge map.
type Learned = {
  cards?: Reply['cards']
  landed?: Idea
  practiced?: { concept: string; outcome: Outcome }[]
}

// Applies a finished step. The reply has passed readReply, so everything the
// step needs is there.
function advance(l: Stored, step: Step, reply: Reply, now: number): Learned {
  const learned: Learned = {}
  const say = (kind: Said, words: string, idea?: string) =>
    void l.entries.push({
      type: 'tutor',
      id: randomUUID(),
      at: now,
      kind,
      text: words,
      ...(idea ? { idea } : {}),
    })
  if (reply.title && !l.titled) {
    l.title = reply.title.slice(0, 80)
    l.titled = true
  }
  const judged = isAside(step) ? undefined : unjudged(l)
  if (judged) judged.verdict = reply.verdict
  const ask = (purpose: 'measure' | 'predict' | 'check', idea?: string) =>
    l.entries.push({ ...makeQuestion(reply.question!, purpose, idea), at: now })
  const pose = () =>
    l.entries.push({ ...makeQuestion(reply.question!, 'problem'), at: now, concepts: reply.uses! })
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
      if (reply.say) say('reply', reply.say)
      plan()
      break
    case 'predict':
      ask('predict', idea!.id)
      break
    case 'teach':
      say('teach', reply.say, idea!.id)
      ask('check', idea!.id)
      break
    case 'check': {
      if (!landed(answered(l)!, reply)) {
        l.misses[idea!.id] = (l.misses[idea!.id] ?? 0) + 1
        say('repair', reply.say, idea!.id)
        ask('check', idea!.id)
        break
      }
      idea!.state = 'landed'
      learned.landed = idea
      const next = nextIdea(l)
      if (next) {
        if (reply.say) say('teach', reply.say, idea!.id)
        next.state = 'current'
        ask('predict', next.id)
      } else {
        say('summary', reply.say)
        l.phase = 'done'
      }
      break
    }
    case 'problem':
      pose()
      break
    case 'hint': {
      const open = pending(l)!
      open.hints = [...(open.hints ?? []), reply.say]
      break
    }
    case 'review':
      learned.practiced = outcomes(answered(l)!, reply)
      say('feedback', reply.say)
      if (moreProblems(l)) pose()
      else {
        say('summary', reply.summary!)
        l.phase = 'done'
      }
      break
    case 'summary':
      say('summary', reply.say)
      l.phase = 'done'
      break
    case 'cards':
      learned.cards = reply.cards
      delete l.cards
      break
    case 'reply':
      say('reply', reply.say, l.phase === 'teach' ? idea?.id : undefined)
  }
  return learned
}

export class Learn {
  // Lessons with a tutor call. A stopped call leaves at once, even if its
  // provider takes a while to notice; its late result is then ignored.
  private running = new Map<string, AbortController>()
  private closed = false
  // Web searches for a lesson's goal. They run beside its tutor calls.
  private looking = new Map<string, { call: AbortController; done: Promise<void> }>()
  constructor(
    private db: DatabaseSync,
    private opts: {
      infer: typeof complete
      models: () => Model[]
      notify: (e: Live | null) => void
      usage: (m: Model, r: UsageReport) => void
      failed?: (error: unknown) => void
      now?: () => number
    },
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS learn_subjects(id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS learn_lessons(id TEXT PRIMARY KEY, subject TEXT NOT NULL, updated INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS learn_pdfs(lesson TEXT PRIMARY KEY, pages TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS learn_cards(id TEXT PRIMARY KEY, subject TEXT NOT NULL, concept TEXT, added INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS learn_concepts(id TEXT PRIMARY KEY, subject TEXT NOT NULL, learned INTEGER NOT NULL, body TEXT NOT NULL)`)
    for (const l of this.lessons()) {
      const old = !l.kind
      const looking = l.research?.state === 'working'
      if (!old && !l.working && !looking) continue
      if (looking) l.research = { state: 'failed', sources: [], error: 'Vector closed before it was done.' }
      if (l.working) {
        l.working = false
        l.error = interrupted
      }
      this.atomic(() => {
        if (old) this.adopt(l)
        this.save(l, l.updated)
      })
    }
  }
  // A lesson from before the knowledge map puts its landed ideas on it. The
  // kind it gets here marks it as done, so a forgotten concept stays forgotten.
  private adopt(l: Stored) {
    l.kind = 'lesson'
    for (const idea of l.ideas) {
      if (idea.state !== 'landed') continue
      const check = questions(l, 'check').findLast((q) => q.idea === idea.id && q.answer)
      this.learn(l, idea, check?.answer?.at ?? l.updated)
    }
  }

  busy() {
    return this.running.size + this.looking.size > 0
  }
  // The rows keep their owed step, so the next start offers to try again.
  dispose() {
    this.closed = true
    for (const c of this.running.values()) c.abort()
    this.running.clear()
    for (const { call } of this.looking.values()) call.abort()
    this.looking.clear()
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
  private save(l: Stored, updated = this.now()) {
    l.updated = updated
    this.db
      .prepare('INSERT OR REPLACE INTO learn_lessons VALUES(?,?,?,?)')
      .run(l.id, l.subject, l.updated, JSON.stringify(l))
  }
  private atomic(change: () => void) {
    this.db.exec('BEGIN')
    try {
      change()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  // Kept apart from the lesson, which is read again for every list.
  private pages(l: Stored): Page[] {
    const row = l.pdf && this.db.prepare('SELECT pages FROM learn_pdfs WHERE lesson=?').get(l.id)
    return row ? JSON.parse(String(row.pages)) : []
  }
  private concepts(): StoredConcept[] {
    return this.db
      .prepare('SELECT body FROM learn_concepts ORDER BY learned, rowid')
      .all()
      .map((r) => JSON.parse(String(r.body)))
  }
  private concept(concept: string): StoredConcept | undefined {
    const row = this.db.prepare('SELECT body FROM learn_concepts WHERE id=?').get(concept)
    return row && JSON.parse(String(row.body))
  }
  private keep(c: StoredConcept) {
    this.db
      .prepare(
        `INSERT INTO learn_concepts VALUES(?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET subject=excluded.subject, learned=excluded.learned, body=excluded.body`,
      )
      .run(c.id, c.subject, c.learned, JSON.stringify(c))
  }
  private learn(l: Stored, idea: Idea, at: number) {
    this.keep(newConcept(l, idea, (c) => !!this.concept(c), at))
  }
  private cards(): Card[] {
    return this.db
      .prepare('SELECT body FROM learn_cards ORDER BY added, rowid')
      .all()
      .map((r) => JSON.parse(String(r.body)))
  }
  private card(card: string): Card {
    const row = this.db.prepare('SELECT body FROM learn_cards WHERE id=?').get(card)
    if (!row) throw Error('This card no longer exists.')
    return JSON.parse(String(row.body))
  }
  private keepCard(c: Card) {
    this.db
      .prepare(
        `INSERT INTO learn_cards VALUES(?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET subject=excluded.subject, body=excluded.body`,
      )
      .run(c.id, c.subject, c.concept ?? null, c.added, JSON.stringify(c))
  }
  // Learned ideas that are still on the map and have no card yet.
  private cardless(l: Stored): string[] {
    const covered = new Set(this.cards().map((c) => c.concept))
    return l.ideas
      .filter((i) => i.state === 'landed')
      .filter((i) => this.concept(conceptId(l.id, i.id)) && !covered.has(conceptId(l.id, i.id)))
      .map((i) => i.id)
  }
  // A subject lasts as long as it has a lesson, a concept or a card.
  private tidy(subject: string) {
    this.db
      .prepare(
        `DELETE FROM learn_subjects WHERE id=? AND id NOT IN (SELECT subject FROM learn_lessons)
         AND id NOT IN (SELECT subject FROM learn_concepts) AND id NOT IN (SELECT subject FROM learn_cards)`,
      )
      .run(subject)
  }
  private now() {
    return this.opts.now?.() ?? Date.now()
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
  // Looks the goal up. However it ends, the lesson goes on.
  private look(l: Stored, m: Model) {
    const call = new AbortController()
    const search = async () => {
      const seen = new Set<string>()
      let searched = false
      const text = await this.opts.infer(
        m,
        researchSystem,
        researchPrompt(l.goal, this.now()),
        undefined,
        AbortSignal.any([call.signal, AbortSignal.timeout(researchTime)]),
        () => {},
        (r) => {
          if (!this.closed) this.opts.usage(m, r)
        },
        (addresses) => {
          searched = true
          for (const a of addresses) seen.add(a)
        },
      )
      // Without a search these are only the model's memories.
      const sources = searched ? readResearch(text, seen) : []
      if (!sources.length) throw Error(notFound)
      return sources
    }
    // Settles at once when stopped, even if the provider takes a while to.
    const halted = new Promise<void>((r) => call.signal.addEventListener('abort', () => r(), { once: true }))
    const finished = search().then(
      (sources) => this.looked(l.id, call, { state: 'done', sources }),
      (error) => {
        if (this.looking.get(l.id)?.call !== call) return
        const slow = error instanceof Error && error.name === 'TimeoutError'
        const message = slow
          ? 'It took too long.'
          : (error instanceof Error && error.message) || 'It stopped.'
        this.looked(l.id, call, { state: 'failed', sources: [], error: message.slice(0, 300) })
        if (message !== notFound) this.opts.failed?.(error)
      },
    )
    this.looking.set(l.id, { call, done: Promise.race([finished, halted]) })
  }
  private looked(lesson: string, call: AbortController, research: Research) {
    if (this.looking.get(lesson)?.call !== call) return
    this.looking.delete(lesson)
    const l = this.get(lesson)
    l.research = research
    this.save(l, l.updated)
    this.changed(lesson)
  }
  // The plan is where the notes matter most, so it waits for them.
  private async awaited(lesson: string): Promise<Stored> {
    const search = this.looking.get(lesson)
    if (search) {
      const l = this.get(lesson)
      l.research!.awaited = true
      this.save(l, l.updated)
      this.changed(lesson)
      await search.done
    }
    return this.get(lesson)
  }
  private async run(l: Stored, step: Step) {
    const controller = new AbortController()
    this.running.set(l.id, controller)
    const current = () => this.running.get(l.id) === controller
    // Read again: the learner may have renamed the lesson or changed its model.
    const settle = (change: (fresh: Stored) => void) => {
      const fresh = this.get(l.id)
      this.atomic(() => {
        change(fresh)
        fresh.working = false
        this.save(fresh)
      })
      this.running.delete(l.id)
      this.changed(l.id)
    }
    try {
      if (step === 'plan' && l.research) {
        l = await this.awaited(l.id)
        if (!current()) return
      }
      let reply = await this.tutor(l, step, controller.signal, current)
      if (!current()) return
      // The tutor asked enough and planned before the notes were in.
      if (step === 'measure' && reply.ideas.length && l.research?.state === 'working') {
        const fresh = await this.awaited(l.id)
        if (!current()) return
        if (fresh.research?.state === 'done') {
          step = 'plan'
          reply = await this.tutor(fresh, step, controller.signal, current)
          if (!current()) return
        }
      }
      settle((fresh) => {
        const now = this.now()
        const learned = advance(fresh, step, reply, now)
        delete fresh.owed
        if (learned.landed) this.learn(fresh, learned.landed, now)
        for (const { idea, ...card } of learned.cards ?? []) {
          const concept = conceptId(fresh.id, idea)
          // As below: it may have been taken off the map.
          if (!this.concept(concept)) continue
          // A card is read without its lesson, so a citation would point nowhere.
          const [front, back] = [card.front, card.back].map((side) => cite(side, () => ''))
          this.keepCard({
            ...{ id: randomUUID(), subject: fresh.subject, lesson: fresh.id, concept, front, back },
            ...{ added: now, due: now, interval: 0, ease: newEase },
          })
        }
        const q = answered(fresh)
        for (const { concept, outcome } of learned.practiced ?? []) {
          const c = this.concept(concept)
          // The learner may have taken it off the map in the meantime.
          if (!c) continue
          const how = {
            outcome,
            hints: q?.hints?.length ?? 0,
            guessed: q?.answer?.confidence === 'guess',
          }
          this.keep(practiced(c, how, now))
        }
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
    const known = l.practice ? [] : relevant(l, this.concepts())
    const base = buildPrompt(l, step, historyBudget(m), known, this.pages(l))
    // What k1, k2 and so on mean in this prompt.
    const names = (l.practice?.targets ?? shownConcepts(l, step, known)).map((c) => c.id)
    // Only these steps keep the prose, so only these show it being written.
    // A hint waits until it has been checked.
    const shown = !['measure', 'plan', 'predict', 'problem', 'hint', 'cards'].includes(step)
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
      const reply = readReply(raw, l, step, names)
      if (!reply.problems.length && (attempt || !reply.drawings.length)) return reply
      if (attempt)
        throw Error(
          'The tutor’s reply could not be read. Try again, or choose another model for this lesson.',
        )
      this.changed(l.id)
      prompt = repairPrompt(base, raw, [...reply.problems, ...reply.drawings])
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
      case 'learnMap':
        return { concepts: this.concepts().map(publicConcept) } satisfies KnowledgeMap
      case 'learnCreate': {
        const d = parse(op, data)
        const chosen = this.model(d.model)
        const model = chosen.id
        const research = !!d.research && canResearch(chosen)
        const now = this.now()
        const line = d.goal.split('\n')[0]
        const l: Stored = {
          id: randomUUID(),
          subject: this.subject(d.subject, d.subjectName),
          kind: 'lesson',
          title: line.length > 60 ? line.slice(0, 59).trimEnd() + '…' : line,
          titled: false,
          phase: 'measure',
          working: false,
          goal: d.goal,
          ...(d.background ? { background: d.background } : {}),
          ...(d.material ? { material: d.material } : {}),
          ...(d.pdf ? { pdf: { name: d.pdf.name, from: d.pdf.pages[0].n, to: d.pdf.pages.at(-1)!.n } } : {}),
          ...(research ? { research: { state: 'working', sources: [] } } : {}),
          model,
          ideas: [],
          entries: [],
          misses: {},
          created: now,
          updated: now,
        }
        if (d.pdf)
          this.db.prepare('INSERT INTO learn_pdfs VALUES(?,?)').run(l.id, JSON.stringify(d.pdf.pages))
        this.start(l, 'measure')
        if (research) this.look(l, chosen)
        return publicLesson(l)
      }
      case 'learnAnswer':
        return this.answer(parse(op, data))
      case 'learnAsk': {
        const d = parse(op, data)
        const l = this.idle(d.lesson)
        const idea = l.phase === 'teach' ? currentIdea(l)?.id : undefined
        l.entries.push({
          type: 'learner',
          id: randomUUID(),
          at: this.now(),
          text: d.text,
          ...(idea ? { idea } : {}),
        })
        // After an interrupted step, the message goes along with that step
        // instead of taking its place.
        this.start(l, l.owed && !isAside(l.owed) ? l.owed : l.phase === 'plan' ? 'revise' : 'reply')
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
      case 'learnPractice':
        return this.practice(parse(op, data))
      case 'learnHint': {
        const l = this.idle(parse(op, data).lesson)
        const open = pending(l)
        if (open?.purpose !== 'problem') throw Error('There is no open problem to give a hint for.')
        if ((open.hints?.length ?? 0) >= maxHints)
          throw Error('There are no more hints for this problem. Answer it, or skip it.')
        this.start(l, 'hint')
        return
      }
      case 'learnForget': {
        const gone = this.concept(parse(op, data).concept)
        if (!gone) throw Error('This idea is no longer on your map.')
        this.atomic(() => {
          for (const c of reconnect(this.concepts(), gone)) this.keep(c)
          this.db.prepare('DELETE FROM learn_concepts WHERE id=?').run(gone.id)
          this.db.prepare('DELETE FROM learn_cards WHERE concept=?').run(gone.id)
          this.tidy(gone.subject)
        })
        this.opts.notify(null)
        return
      }
      case 'learnCards':
        return this.cards()
      case 'learnMakeCards': {
        const l = this.idle(parse(op, data).lesson)
        const wanted = this.cardless(l)
        if (!wanted.length)
          throw Error('There is no learned idea left in this lesson that needs a flashcard.')
        // A lesson that is waiting for its next step would lose it.
        if (l.owed && l.owed !== 'cards') throw Error('Finish the step this lesson stopped at first.')
        l.cards = wanted
        this.start(l, 'cards')
        return
      }
      case 'learnSaveCard': {
        const { card, subject, front, back } = parse(op, data)
        const now = this.now()
        this.keepCard(
          card
            ? { ...this.card(card), front, back }
            : {
                ...{ id: randomUUID(), subject: this.subject(subject), front, back },
                ...{ added: now, due: now, interval: 0, ease: newEase },
              },
        )
        this.opts.notify(null)
        return
      }
      case 'learnGrade': {
        const { card, grade } = parse(op, data)
        this.keepCard(graded(this.card(card), grade, this.now()))
        return
      }
      case 'learnDropCard': {
        const c = this.card(parse(op, data).card)
        this.db.prepare('DELETE FROM learn_cards WHERE id=?').run(c.id)
        this.tidy(c.subject)
        this.opts.notify(null)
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
      case 'learnNoResearch': {
        const { lesson } = parse(op, data)
        const search = this.looking.get(lesson)
        // It may have finished just before the click.
        if (!search) return
        this.looked(lesson, search.call, { state: 'stopped', sources: [] })
        search.call.abort()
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
        const search = this.looking.get(l.id)
        this.looking.delete(l.id)
        search?.call.abort()
        this.db.prepare('DELETE FROM learn_lessons WHERE id=?').run(l.id)
        this.db.prepare('DELETE FROM learn_pdfs WHERE lesson=?').run(l.id)
        this.tidy(l.subject)
        this.opts.notify(null)
        return
      }
      default:
        throw Error('Unknown learn operation: ' + op)
    }
  }

  private practice(d: z.output<typeof inputs.learnPractice>) {
    const model = this.model(d.model).id
    const now = this.now()
    const all = this.concepts()
    let targets: StoredConcept[]
    if (d.concepts?.length) {
      targets = [...new Set(d.concepts)].flatMap((wanted) => all.find((c) => c.id === wanted) ?? [])
      if (!targets.length) throw Error('This idea is no longer on your map.')
      if (targets.length > maxTargets) targets = mostDue(targets, now)
    } else {
      const subject = d.subject && this.subject(d.subject)
      targets = mostDue(
        all.filter((c) => !subject || c.subject === subject),
        now,
      )
      if (!targets.length)
        throw Error(
          `There is nothing to practice ${subject ? 'in this subject ' : ''}yet. Learn an idea in a lesson first.`,
        )
    }
    targets = targets.slice(0, maxTargets)
    const subject = targets[0].subject
    const mixed = targets.some((c) => c.subject !== subject)
    const name = this.subjects().find((s) => s.id === subject)?.name
    const l: Stored = {
      id: randomUUID(),
      subject,
      kind: 'practice',
      // Doesn't name the ideas: which one a problem needs is for the learner to find.
      title: mixed || !name ? 'Mixed practice' : 'Practice: ' + name,
      titled: true,
      phase: 'practice',
      working: false,
      goal: 'Use what you have learned in new situations.',
      model,
      ideas: [],
      entries: [],
      misses: {},
      practice: {
        targets: targets.map(({ id, title, claim, strength }) => ({ id, title, claim, strength })),
        total: d.total,
      },
      created: now,
      updated: now,
    }
    this.start(l, 'problem')
    return publicLesson(l)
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
      at: this.now(),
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
          : q.purpose === 'problem'
            ? 'review'
            : 'check',
    )
  }
  private skip(lesson: string) {
    const l = this.idle(lesson)
    if (l.phase === 'practice') {
      // After a failed review there is no open problem. Skipping then passes
      // over the feedback, and the answer counts for nothing.
      const q = pending(l) ?? (l.owed === 'review' ? answered(l) : undefined)
      if (!q) throw Error('There is nothing to skip here.')
      q.skipped = true
      return this.start(l, moreProblems(l) ? 'problem' : 'summary')
    }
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
