// Vector's own errors and the person's feedback reports become cards on the
// Lab project's kanban board, so the board's scrum handles them like any other
// work. Cards hold only the sanitized incident labels and what the person wrote
// in the report; like every card they are task text and never choose a mode,
// an approval or a permission (board.ts).
import type { Project, Thread } from './shared.js'
import type { Incident, Incidents } from './incidents.js'
import type { Feedback, FeedbackItem } from './feedback.js'
import type { Board, Card } from './board.js'
import { kindNames, reportPrompt } from './maintenance.js'

const titleCap = 200
const descriptionCap = 8000
const cap = (s: string, n: number) => (s.length > n ? s.slice(0, n - 12).trimEnd() + '\n[truncated]' : s)

// Vector rewrites only the text between these lines of an incident card, so
// notes the person adds above or below it stay.
export const generatedStart = '--- Vector error capture (updated automatically) ---'
export const generatedEnd = '--- end of automatic section ---'

export function incidentTitle(i: Incident) {
  return cap('Error: ' + i.kind + ' in ' + i.area + ' · ' + i.source, titleCap)
}
export function incidentText(i: Incident) {
  return [
    generatedStart,
    "Filed automatically by Vector's error capture. Only these sanitized labels are recorded; no messages, paths or user data.",
    'Area: ' + i.area,
    'Operation: ' + i.source,
    'Symptom: ' + i.kind,
    'Occurrences: ' + i.count,
    'Last seen: ' + new Date(i.last).toISOString(),
    'Reproduce it with a failing test before changing code. If the labels are not enough to find the cause, say so and stop; never invent one.',
    generatedEnd,
  ].join('\n')
}
// Replaces the generated section and keeps everything else. A description
// without the section (the person removed it) gets a fresh one appended.
export function refreshIncidentText(description: string, i: Incident) {
  const fresh = incidentText(i)
  const start = description.indexOf(generatedStart)
  const end = start < 0 ? -1 : description.indexOf(generatedEnd, start)
  const next =
    end < 0
      ? (description.trimEnd() ? description.trimEnd() + '\n\n' : '') + fresh
      : description.slice(0, start) + fresh + description.slice(end + generatedEnd.length)
  // Never cut the person's text to fit; keep the old description instead.
  return next.length > descriptionCap ? description : next
}
// A generic title: the person's words never appear in board summaries.
export function reportTitle(item: FeedbackItem) {
  return 'Feedback #' + item.id + ': ' + kindNames[item.kind]
}
// The person's message goes on the card so the worker can act on it; window
// errors and recent views stay in feedback storage, like screenshots.
export function reportText(item: FeedbackItem) {
  const head =
    "Feedback #" + item.id + " from Vector's feedback window." +
    (item.images ? ' Its ' + item.images + ' screenshot(s) stay in feedback storage.' : '')
  const context = { ...item.context }
  delete context.errors
  delete context.recent
  return cap(head + '\n\n' + reportPrompt({ ...item, context }, false), descriptionCap)
}
export const reportClosed = (item: FeedbackItem) =>
  'Feedback #' + item.id + ' was ' + (item.status === 'resolved' ? 'resolved' : 'dismissed') + ' in the feedback window.'

type Parts = {
  all(): Project[]
  incidents: Incidents
  feedback: Feedback
  kanban: Board
  changed?(p: Project): void
}

// Legacy reports already under investigation keep their Lab thread: the card
// starts where that thread is instead of in Backlog.
function legacyStart(lab: Project, item: FeedbackItem): { column: Card['column']; thread?: Thread } {
  const thread = item.thread ? lab.threads.find((t) => t.id === item.thread) : undefined
  if (!thread || item.status === 'new') return { column: 'backlog' }
  return { column: item.status === 'investigating' ? 'progress' : 'review', thread }
}

// Makes sure every recorded incident has one unfinished card and every open
// report has a card on the Lab board. Safe to run any number of times. A
// merged or deleted incident card is replaced only after the error recurs.
// Each card is added in the same transaction as its source link, so a crash
// can never leave a card that a later pass files again.
export function fileLab(e: Parts) {
  const lab = e.all().find((p) => p.lab)
  if (!lab) return
  for (const i of e.incidents.list()) {
    const link = e.incidents.card(i.id)
    const card = link?.project === lab.id ? e.kanban.get(lab.id, link.card) : undefined
    if (card && card.column !== 'merged') {
      if (link!.filed !== i.count) {
        const text = refreshIncidentText(card.description, i)
        if (text !== card.description) e.kanban.update(lab.id, card.id, { description: text })
        e.incidents.link(i.id, { ...link!, filed: i.count })
      }
      continue
    }
    if (link?.project === lab.id && link.filed >= i.count) continue
    e.kanban.add(lab.id, { title: incidentTitle(i), description: incidentText(i) }, 'Vector error capture', (c) =>
      e.incidents.link(i.id, { project: lab.id, card: c.id, filed: i.count }),
    )
  }
  for (const item of e.feedback.unfiled(lab.id)) {
    const { column, thread } = legacyStart(lab, item)
    const added = e.kanban.add(
      lab.id,
      { title: reportTitle(item), description: reportText(item), column, threads: thread ? [thread.id] : [] },
      'Feedback window',
      (c) => e.feedback.file(item.id, lab.id, c.id),
    )
    if (thread) {
      thread.card = added.id
      e.changed?.(lab)
    }
  }
}

// The person resolved, dismissed or reopened a report. A closed report's card
// is blocked so scrum leaves it alone; reopening unblocks it and files any
// report that lost its card.
export function settleReport(e: Parts, item: FeedbackItem) {
  const lab = e.all().find((p) => p.lab)
  if (!lab) return
  const link = e.feedback.cardOf(item.id)
  const closed = item.status === 'resolved' || item.status === 'declined'
  if (!closed && link?.card === 0) e.feedback.refile(item.id)
  const card = link && link.card > 0 && link.project === lab.id ? e.kanban.get(lab.id, link.card) : undefined
  if (card && closed) {
    if (card.column !== 'merged') e.kanban.block(lab.id, card.id, reportClosed(item), 'Feedback window')
  } else if (card?.blocked?.startsWith('Feedback #' + item.id + ' was ')) e.kanban.unblock(lab.id, card.id)
  fileLab(e)
}
