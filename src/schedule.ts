import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

const input = z.object({
  title: z.string().trim().min(1).max(100),
  prompt: z.string().trim().min(1).max(8000),
  model: z.string().trim().min(1).max(512),
  cadence: z.enum(['daily', 'weekly', 'interval']),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('09:00'),
  weekday: z.number().int().min(0).max(6).default(1),
  minutes: z.number().int().min(5).max(10080).default(60),
})
export type ScheduleInput = z.infer<typeof input>
export type Schedule = ScheduleInput & {
  id: string
  project: string
  paused: boolean
  next: number
  last: number
  error: string
}

// Compute wall-clock occurrences via local dates so an overnight DST change
// doesn't move "9 AM every day" by an hour.
export function nextOccurrence(s: ScheduleInput, now: number) {
  if (s.cadence === 'interval') return now + s.minutes * 60_000
  const date = new Date(now),
    [hour, minute] = s.time.split(':').map(Number)
  const weekly = s.cadence === 'weekly'
  const offset = weekly ? (s.weekday + 7 - date.getDay()) % 7 : 0
  const at = (add: number) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset + add, hour, minute).getTime()
  return at(0) > now ? at(0) : at(weekly ? 7 : 1)
}

export class Scheduler {
  private lastTick: number
  constructor(
    private db: DatabaseSync,
    private dispatch: (projectId: string, modelId: string, prompt: string, title: string) => void,
    private changed: () => void,
    private clock: () => number = Date.now,
  ) {
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY, project TEXT, next INTEGER, body TEXT)',
    )
    this.lastTick = this.clock()
    // Advance dates that elapsed while the app was closed. Never replay missed work.
    for (const job of this.due(this.lastTick)) this.put({ ...job, next: nextOccurrence(job, this.lastTick) })
  }
  private due(now: number): Schedule[] {
    return this.db
      .prepare('SELECT body FROM schedules WHERE next<=?')
      .all(now)
      .map((r) => JSON.parse(String(r.body)))
  }
  private put(job: Schedule) {
    this.db
      .prepare('INSERT OR REPLACE INTO schedules VALUES(?,?,?,?)')
      .run(job.id, job.project, job.paused ? null : job.next, JSON.stringify(job))
  }
  private run(job: Schedule, now: number) {
    job.last = now
    job.error = ''
    this.put(job)
    try {
      this.dispatch(job.project, job.model, job.prompt, job.title)
    } catch (err) {
      job.error = String(err instanceof Error ? err.message : err).slice(0, 500)
      job.paused = true
      this.put(job)
    }
  }
  tick() {
    const now = this.clock()
    const awake = now - this.lastTick <= 45_000
    this.lastTick = now
    const jobs = this.due(now)
    for (const job of jobs) {
      const onTime = awake && now - job.next <= 45_000
      job.next = nextOccurrence(job, now)
      if (onTime) this.run(job, now)
      else this.put(job)
    }
    if (jobs.length) this.changed()
  }
  handle(op: string, data: any): Schedule[] {
    const project = z.string().min(1).max(128).parse(data.project)
    const list = (): Schedule[] =>
      this.db
        .prepare('SELECT body FROM schedules WHERE project=? ORDER BY next IS NULL,next')
        .all(project)
        .map((row) => JSON.parse(String(row.body)))
    if (op === 'scheduleList') return list()
    const now = this.clock()
    if (op === 'scheduleCreate') {
      const item = input.parse(data)
      this.put({
        ...item,
        project,
        id: randomUUID(),
        paused: false,
        next: nextOccurrence(item, now),
        last: 0,
        error: '',
      })
    } else {
      const job = list().find((s) => s.id === data.id)
      if (!job) throw Error('This task is no longer available in this project.')
      switch (op) {
        case 'scheduleToggle':
          job.paused = !job.paused
          job.error = ''
          job.next = nextOccurrence(job, now)
          this.put(job)
          break
        case 'scheduleRun':
          this.run(job, now)
          break
        case 'scheduleDelete':
          this.db.prepare('DELETE FROM schedules WHERE project=? AND id=?').run(project, job.id)
          break
        default:
          throw Error('Unknown schedule action')
      }
    }
    this.changed()
    return list()
  }
}
