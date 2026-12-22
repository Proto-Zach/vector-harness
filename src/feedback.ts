// In-app feedback. A person reports a bug, an idea, general feedback or a
// question from anywhere in Vector. Each open report becomes a card on the
// Vector Lab board (lab-board.ts). When a board worker starts on that card the
// report is linked to its chat, and the report's status follows that chat, so
// the person can see what became of it. See docs/DESIGN-STANDARD.md section 6.

import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { redact } from './tools.js'
import type { Thread } from './shared.js'
import {
  feedbackKinds,
  feedbackLimits,
  feedbackPriorities,
  feedbackTitle,
  type FeedbackContext,
  type FeedbackItem,
  type FeedbackKind,
  type FeedbackOutcome,
  type FeedbackPriority,
  type FeedbackStatus,
  type FeedbackSummary,
} from './feedback-shared.js'
export * from './feedback-shared.js'

const short = (n: number) => z.string().trim().max(n)
// Only these fields are kept. Unknown fields are dropped, strings are capped
// and secrets are redacted before anything is stored.
const contextSchema = z
  .object({
    version: short(40).optional(),
    tab: short(40).optional(),
    dialog: short(40).optional(),
    panel: short(40).optional(),
    panels: z.array(short(40)).max(20).optional(),
    window: z
      .object({ width: z.number().int().min(0).max(20000), height: z.number().int().min(0).max(20000) })
      .optional(),
    web: z.boolean().optional(),
    recent: z.array(short(80)).max(10).optional(),
    errors: z.array(short(300)).max(10).optional(),
    element: z
      .object({
        role: short(40).optional(),
        label: short(120).optional(),
        text: short(200).optional(),
        section: short(120).optional(),
        panel: short(40).optional(),
        selector: short(300).optional(),
      })
      .optional(),
  })
  .strip()

export const submissionSchema = z.object({
  kind: z.enum(feedbackKinds),
  priority: z.enum(feedbackPriorities).default('normal'),
  blocking: z.boolean().default(false),
  message: z.string().trim().min(1, 'Describe what happened.').max(feedbackLimits.message),
  context: contextSchema.default({}),
  images: z.array(z.string()).max(feedbackLimits.images, 'Attach up to 3 images.').default([]),
})
export type FeedbackSubmission = z.input<typeof submissionSchema>

// Accepts JPEG, PNG and WebP data URLs and checks the bytes, not the label.
export function checkImage(url: string): { mime: string; data: Buffer } {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(url)
  if (!match) throw Error('Attach PNG, JPEG or WebP images.')
  const data = Buffer.from(match[2], 'base64')
  if (data.length > feedbackLimits.imageBytes) throw Error('Each image must be 4 MB or smaller.')
  const jpeg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
  const png = data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const webp =
    data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP'
  const mime = jpeg ? 'image/jpeg' : png ? 'image/png' : webp ? 'image/webp' : ''
  if (!mime) throw Error('That file is not a PNG, JPEG or WebP image.')
  return { mime, data }
}

function clean(context: FeedbackContext): FeedbackContext {
  const scrub = (v: unknown): unknown =>
    typeof v === 'string'
      ? redact(v)
      : Array.isArray(v)
        ? v.map(scrub)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]))
          : v
  const out = scrub(context) as FeedbackContext
  if (JSON.stringify(out).length > feedbackLimits.context) {
    delete out.errors
    delete out.recent
  }
  return out
}

type Row = {
  id: number
  kind: string
  priority: string
  blocking: number
  message: string
  context: string
  images: number
  status: string
  outcome: string | null
  lab: string | null
  thread: string | null
  card_project: string | null
  card: number | null
  created: number
  updated: number
  seen: number
}
const toItem = (r: Row): FeedbackItem => ({
  id: r.id,
  kind: r.kind as FeedbackKind,
  priority: r.priority as FeedbackPriority,
  blocking: !!r.blocking,
  message: r.message,
  context: JSON.parse(r.context),
  images: r.images,
  status: r.status as FeedbackStatus,
  ...(r.outcome ? { outcome: r.outcome as FeedbackOutcome } : {}),
  ...(r.lab ? { lab: r.lab } : {}),
  ...(r.thread ? { thread: r.thread } : {}),
  ...(r.card ? { card: r.card } : {}),
  created: r.created,
  updated: r.updated,
  seen: !!r.seen,
})
const open = new Set<FeedbackStatus>(['new', 'investigating', 'needs_info', 'replied'])
const rank: Record<FeedbackPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 }

// The Lab's report ends with "Status: fixed" (or answered, needs info, declined).
export function outcomeOf(answer: string): FeedbackOutcome | undefined {
  const m = /status:\s*\**\s*(fixed|answered|needs info|declined)\b/i.exec(answer.slice(-600))
  return m ? (m[1].toLowerCase() as FeedbackOutcome) : undefined
}

export class Feedback {
  private sent: number[] = []
  // Runs after each new report; the engine files it on the Lab board.
  onSubmit?: () => void
  constructor(
    private db: DatabaseSync,
    private now = () => Date.now(),
  ) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, priority TEXT NOT NULL, blocking INTEGER NOT NULL, message TEXT NOT NULL, context TEXT NOT NULL, images INTEGER NOT NULL, status TEXT NOT NULL, outcome TEXT, lab TEXT, thread TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, seen INTEGER NOT NULL)',
    )
    db.exec(
      'CREATE TABLE IF NOT EXISTS feedback_images (feedback INTEGER NOT NULL, n INTEGER NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(feedback, n))',
    )
    // Older databases lack the Lab board card link; add it and keep every row.
    const columns = new Set(
      db
        .prepare('PRAGMA table_info(feedback)')
        .all()
        .map((c) => String(c.name)),
    )
    if (!columns.has('card_project')) db.exec('ALTER TABLE feedback ADD COLUMN card_project TEXT')
    if (!columns.has('card')) db.exec('ALTER TABLE feedback ADD COLUMN card INTEGER')
  }

  // Open reports with no card on the given Lab board yet, oldest first.
  unfiled(project: string): FeedbackItem[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM feedback WHERE status IN ('new','investigating','needs_info','replied') AND (card IS NULL OR card_project IS NOT ?) ORDER BY id",
        )
        .all(project) as Row[]
    ).map(toItem)
  }
  file(id: number, project: string, card: number) {
    this.db.prepare('UPDATE feedback SET card_project=?,card=? WHERE id=?').run(project, card, id)
  }
  cardOf(id: number): { project: string; card: number } | undefined {
    const r = this.db.prepare('SELECT card_project,card FROM feedback WHERE id=?').get(id)
    if (!r || r.card === null || r.card_project === null) return
    return { project: String(r.card_project), card: Number(r.card) }
  }
  // The report a Lab board card was filed for.
  byCard(project: string, card: number): FeedbackItem | undefined {
    const r = this.db.prepare('SELECT * FROM feedback WHERE card_project=? AND card=?').get(project, card)
    return r ? toItem(r as unknown as Row) : undefined
  }
  // The card was deleted. Card 0 marks the report as taken off the board, so
  // it is not filed again until the person reopens it (refile).
  unfile(project: string, card: number) {
    this.db.prepare('UPDATE feedback SET card=0 WHERE card_project=? AND card=?').run(project, card)
  }
  refile(id: number) {
    this.db.prepare('UPDATE feedback SET card_project=NULL,card=NULL WHERE id=? AND card=0').run(id)
  }

  submit(input: unknown): FeedbackItem {
    const parsed = submissionSchema.safeParse(input)
    if (!parsed.success) throw Error(parsed.error.issues[0]?.message || 'That report is incomplete.')
    const s = parsed.data
    const at = this.now()
    this.sent = this.sent.filter((t) => t > at - 10 * 60 * 1000)
    if (this.sent.length >= feedbackLimits.rate)
      throw Error('That is a lot of reports in ten minutes. Wait a few minutes and send it again.')
    const images = s.images.map(checkImage)
    const id = Number(
      this.db
        .prepare(
          'INSERT INTO feedback(kind,priority,blocking,message,context,images,status,created,updated,seen) VALUES(?,?,?,?,?,?,?,?,?,1)',
        )
        .run(
          s.kind,
          s.priority,
          s.blocking ? 1 : 0,
          s.message,
          JSON.stringify(clean(s.context)),
          images.length,
          'new',
          at,
          at,
        ).lastInsertRowid,
    )
    const put = this.db.prepare('INSERT INTO feedback_images(feedback,n,mime,data) VALUES(?,?,?,?)')
    images.forEach((img, n) => put.run(id, n, img.mime, img.data))
    this.sent.push(at)
    this.prune()
    this.onSubmit?.()
    return this.get(id)!
  }

  // Keeps the newest reports; closed ones go first.
  private prune() {
    const extra = this.db
      .prepare(
        "SELECT id FROM feedback ORDER BY (status IN ('resolved','declined')) ASC, id DESC LIMIT -1 OFFSET ?",
      )
      .all(feedbackLimits.kept) as { id: number }[]
    for (const { id } of extra) this.remove(id)
  }
  private remove(id: number) {
    this.db.prepare('DELETE FROM feedback_images WHERE feedback=?').run(id)
    this.db.prepare('DELETE FROM feedback WHERE id=?').run(id)
  }

  get(id: number): FeedbackItem | undefined {
    if (!Number.isSafeInteger(id)) return
    const row = this.db.prepare('SELECT * FROM feedback WHERE id=?').get(id) as Row | undefined
    return row && toItem(row)
  }
  list(): FeedbackItem[] {
    return (
      this.db.prepare('SELECT * FROM feedback ORDER BY id DESC LIMIT ?').all(feedbackLimits.kept) as Row[]
    ).map(toItem)
  }
  image(id: number, n: number): string {
    const row = this.db
      .prepare('SELECT mime,data FROM feedback_images WHERE feedback=? AND n=?')
      .get(id, n) as { mime: string; data: Uint8Array } | undefined
    if (!row) throw Error('That screenshot is no longer available.')
    return 'data:' + row.mime + ';base64,' + Buffer.from(row.data).toString('base64')
  }

  summary(): FeedbackSummary {
    const items = this.list()
    return {
      open: items.filter((i) => open.has(i.status)).length,
      attention: items.filter((i) => i.status === 'needs_info' || (!i.seen && i.status === 'replied')).length,
      updates: items
        .filter((i) => !i.seen)
        .slice(0, 10)
        .map((i) => ({
          id: i.id,
          kind: i.kind,
          status: i.status,
          outcome: i.outcome,
          title: feedbackTitle(i),
        })),
    }
  }

  // The next report for the Lab: blocking first, then by priority, then oldest.
  queue(): FeedbackItem[] {
    return this.list()
      .filter((i) => i.status === 'new' && !i.thread)
      .sort((a, b) => +b.blocking - +a.blocking || rank[a.priority] - rank[b.priority] || a.id - b.id)
  }

  // The person closes, reopens or dismisses a report.
  setStatus(id: number, status: FeedbackStatus) {
    const item = this.get(id)
    if (!item) throw Error('That report is no longer available.')
    if (!['new', 'resolved', 'declined'].includes(status)) throw Error('Choose resolved, declined or new.')
    // Reopening a report that has a thread keeps the thread, so the Lab continues it.
    const next = status === 'new' && item.thread ? 'replied' : status
    this.write(id, { status: next, seen: 1 })
    this.onStatus?.(this.get(id)!)
  }
  // Runs after the person resolves, dismisses or reopens a report.
  onStatus?: (item: FeedbackItem) => void
  link(id: number, lab: string, thread: string) {
    this.write(id, { lab, thread, status: 'investigating', seen: 1 })
  }
  seen(ids?: number[]) {
    if (!ids) this.db.prepare('UPDATE feedback SET seen=1 WHERE seen=0').run()
    else
      for (const id of ids)
        if (Number.isSafeInteger(id)) this.db.prepare('UPDATE feedback SET seen=1 WHERE id=?').run(id)
  }

  // Follows each linked Lab thread. Returns true when anything changed.
  sync(threads: (id: string) => Thread | undefined): boolean {
    let changed = false
    for (const item of this.list()) {
      if (!item.thread || item.status === 'resolved' || item.status === 'declined') continue
      const t = threads(item.thread)
      if (!t) continue
      const last = t.messages.findLast((m) => m.role === 'agent')
      const outcome = t.state === 'Idle' && last ? outcomeOf(last.text) : undefined
      const status: FeedbackStatus =
        t.state === 'Working'
          ? 'investigating'
          : t.state === 'Idle'
            ? outcome === 'needs info'
              ? 'needs_info'
              : 'replied'
            : 'needs_info'
      if (status === item.status && (outcome ?? null) === (item.outcome ?? null)) continue
      // The person hears about questions and answers, not about work starting.
      this.write(item.id, { status, outcome: outcome ?? null, seen: status === 'investigating' ? 1 : 0 })
      changed = true
    }
    return changed
  }

  private write(id: number, patch: Record<string, string | number | null>) {
    const keys = Object.keys(patch)
    this.db
      .prepare('UPDATE feedback SET ' + keys.map((k) => k + '=?').join(',') + ',updated=? WHERE id=?')
      .run(...keys.map((k) => patch[k]), this.now(), id)
  }
}
