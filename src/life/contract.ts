// Vector's copy of the self-care site's contract: the parts Vector uses. The
// original lives with the site, in lib/life/contract.ts. Change it there first,
// then here. The site has zod 3 and Vector zod 4, so ids use guid(), which
// accepts what zod 3's uuid() does, and times use z.iso.
//
// Each operation is POST <site>/api/life/<name> with JSON both ways and the
// device key as a bearer token. A refusal is {error} in words fit to show.
import { z } from 'zod'

export const pillars = ['diet', 'exercise', 'social'] as const
export type Pillar = (typeof pillars)[number]

const id = z.guid()
const when = z.iso.datetime({ offset: true })
const line = (max: number) => z.string().trim().min(1).max(max)
const name = z.string().regex(/^[a-z][a-z0-9.-]{1,39}$/)
// Who says so, and their own id for it. Sending the same pair again updates
// instead of adding, so a repeated call is safe.
const origin = { source: name, sourceId: line(200) }
const detail = z
  .record(z.string(), z.unknown())
  .refine((v) => JSON.stringify(v).length <= 20_000, 'detail is over 20,000 characters')
const link = z.url({ protocol: /^https$/, error: 'a link must start with https://' }).max(500)
const ordered = (a: string, b: string) => Date.parse(a) <= Date.parse(b)

export const inputs = {
  today: z.object({}),
  choose: z.object({ suggestion: id, option: z.string().min(1).max(16) }),
  move: z.object({ item: id, startsAt: when }),
  mark: z.object({ item: id, status: z.enum(['done', 'skipped', 'planned']) }),
  dismiss: z.object({ activity: id }),
  record: z.object({
    activities: z
      .array(
        z
          .object({
            ...origin,
            kind: name,
            title: line(200),
            startedAt: when,
            endedAt: when.optional(),
            detail: detail.optional(),
          })
          .refine((v) => !v.endedAt || ordered(v.startedAt, v.endedAt), 'endedAt is before startedAt'),
      )
      .min(1)
      .max(200),
  }),
  plan: z.object({
    items: z
      .array(
        z
          .object({
            ...origin,
            pillar: z.enum(pillars),
            kind: name,
            title: line(200),
            startsAt: when,
            endsAt: when,
            movable: z.boolean().optional(),
            cancelled: z.boolean().optional(),
            link: link.optional(),
            detail: detail.optional(),
          })
          .refine((v) => ordered(v.startsAt, v.endsAt), 'endsAt is before startsAt'),
      )
      .min(1)
      .max(200),
  }),
  goal: z.object({
    key: name,
    pillar: z.enum(pillars),
    title: line(100),
    kind: name,
    weeklyTarget: z.number().int().min(1).max(21),
    startsOn: z.iso.date(),
    paused: z.boolean().optional(),
  }),
  suggest: z.object({
    ...origin,
    pillar: z.enum(pillars),
    title: line(200),
    body: z.string().max(2000).optional(),
    options: z
      .array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,16}$/), label: line(40) }))
      .min(1)
      .max(6)
      .refine((v) => new Set(v.map((o) => o.id)).size === v.length, 'two options share an id'),
    expiresAt: when,
    detail: detail.optional(),
    // Also ask on Telegram.
    message: z.object({ text: line(1000), sendAfter: when }).optional(),
  }),
  // No health details: bot chats are not end-to-end encrypted.
  send: z
    .object({ ...origin, text: line(1000), sendAfter: when, expiresAt: when })
    .refine((v) => Date.parse(v.sendAfter) < Date.parse(v.expiresAt), 'expiresAt must be after sendAfter'),
  claim: z.object({
    kinds: z.array(z.string().min(1).max(60)).min(1).max(50),
    started: z.boolean().optional(),
  }),
  finish: z.object({
    job: id,
    lease: id,
    error: z.string().min(1).max(1000).optional(),
    result: detail.optional(),
  }),
}
export type Op = keyof typeof inputs
export type Input<K extends Op> = z.input<(typeof inputs)[K]>

const activity = z.object({
  id,
  kind: z.string(),
  title: z.string(),
  startedAt: when,
  endedAt: when.optional(),
  source: z.string(),
})
const planItem = z.object({
  id,
  pillar: z.enum([...pillars, 'calendar']),
  kind: z.string(),
  title: z.string(),
  startsAt: when,
  endsAt: when,
  allDay: z.boolean(),
  movable: z.boolean(),
  // 'unknown' means nothing was seen. Never show it as failed.
  status: z.enum(['planned', 'done', 'unknown', 'skipped']),
  link: z.string().optional(),
  detail: z.record(z.string(), z.unknown()),
  activity: z.string().optional(),
})
const goal = z.object({
  key: z.string(),
  pillar: z.enum(pillars),
  title: z.string(),
  kind: z.string(),
  weeklyTarget: z.number(),
  paused: z.boolean(),
  thisWeek: z.number(),
  // Mean of up to four whole weeks before this one, or null in the first week.
  average: z.number().nullable(),
})
const suggestion = z.object({
  id,
  pillar: z.enum(pillars),
  title: z.string(),
  body: z.string(),
  options: z.array(z.object({ id: z.string(), label: z.string() })),
  status: z.enum(['open', 'chosen']),
  chosen: z.string().optional(),
  expiresAt: when,
  detail: z.record(z.string(), z.unknown()),
})
const ok = z.object({ ok: z.literal(true) })
function isTimezone(name: string) {
  try {
    return !!new Intl.DateTimeFormat('en', { timeZone: name })
  } catch {
    return false
  }
}

// What the site answers. The contract gives no shape for the writes that later
// pillars use, so those stay unknown.
export const outputs = {
  today: z.object({
    now: when,
    timezone: z.string().refine(isTimezone),
    day: z.iso.date(),
    // From the start of today to a week ahead, in order.
    items: z.array(planItem),
    // The last seven days, newest first.
    activities: z.array(activity),
    goals: z.array(goal),
    suggestions: z.array(suggestion),
    // Things that need the person or a repair, in words.
    problems: z.array(z.string()),
  }),
  choose: z.object({
    result: z.enum(['chosen', 'already', 'expired', 'missing']),
    chosen: z.string().optional(),
  }),
  move: ok,
  mark: ok,
  dismiss: ok,
  record: z.unknown(),
  plan: z.unknown(),
  goal: z.unknown(),
  suggest: z.unknown(),
  send: z.unknown(),
  claim: z.object({
    job: z
      .object({
        id,
        kind: z.string(),
        payload: z.record(z.string(), z.unknown()),
        lease: id,
        attempts: z.number(),
        dueAt: when,
        expiresAt: when,
      })
      .nullable(),
  }),
  // false: the lease ran out and the job is no longer this device's.
  finish: z.object({ ok: z.boolean() }),
} satisfies Record<Op, z.ZodType>
export type Output<K extends Op> = z.output<(typeof outputs)[K]>

export type Activity = z.output<typeof activity>
export type PlanItem = z.output<typeof planItem>
export type Goal = z.output<typeof goal>
export type Suggestion = z.output<typeof suggestion>
export type Today = Output<'today'>
export type Job = NonNullable<Output<'claim'>['job']>
