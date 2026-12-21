// Vector's own errors and the person's feedback reports become cards on the
// Lab project's kanban board, so the board's scrum handles them like any other
// work. Cards hold only the sanitized incident labels and what the person wrote
// in the report; like every card they are task text and never choose a mode,
// an approval or a permission (board.ts).
import type { Project } from './shared.js'
import type { Incident, Incidents } from './incidents.js'
import type { Feedback, FeedbackItem } from './feedback.js'
import { feedbackTitle } from './feedback.js'
import type { Board } from './board.js'
import { kindNames, reportPrompt } from './maintenance.js'

const titleCap = 200
const descriptionCap = 8000
const cap = (s: string, n: number) => (s.length > n ? s.slice(0, n - 12).trimEnd() + '\n[truncated]' : s)

export function incidentTitle(i: Incident) {
  return cap('Error: ' + i.kind + ' in ' + i.area + ' · ' + i.source, titleCap)
}
export function incidentText(i: Incident) {
  return [
    "Filed automatically by Vector's error capture. Only these sanitized labels are recorded; no messages, paths or user data.",
    'Area: ' + i.area,
    'Operation: ' + i.source,
    'Symptom: ' + i.kind,
    'Occurrences: ' + i.count,
    'Last seen: ' + new Date(i.last).toISOString(),
    'Reproduce it with a failing test before changing code. If the labels are not enough to find the cause, say so and stop; never invent one.',
  ].join('\n')
}
export function reportTitle(item: FeedbackItem) {
  return cap(kindNames[item.kind] + ': ' + (feedbackTitle(item) || 'Report #' + item.id), titleCap)
}
// The whole report goes on the card, so the worker needs no other route to it.
// Screenshots stay in feedback storage and are only mentioned.
export function reportText(item: FeedbackItem) {
  const head =
    "Feedback #" + item.id + " from Vector's feedback window." +
    (item.images ? ' Its ' + item.images + ' screenshot(s) stay in feedback storage.' : '')
  return cap(head + '\n\n' + reportPrompt(item, false), descriptionCap)
}

type Parts = { all(): Project[]; incidents: Incidents; feedback: Feedback; kanban: Board }

// Makes sure every recorded incident has one unfinished card and every open
// report has a card on the Lab board. Safe to run any number of times. A
// merged or deleted incident card is replaced only after the error recurs.
export function fileLab(e: Parts) {
  const lab = e.all().find((p) => p.lab)
  if (!lab) return
  for (const i of e.incidents.list()) {
    const link = e.incidents.card(i.id)
    const card = link?.project === lab.id ? e.kanban.get(lab.id, link.card) : undefined
    const text = incidentText(i)
    if (card && card.column !== 'merged') {
      if (card.description !== text) e.kanban.update(lab.id, card.id, { description: text })
      if (link!.filed !== i.count) e.incidents.link(i.id, { ...link!, filed: i.count })
      continue
    }
    if (link?.project === lab.id && link.filed >= i.count) continue
    const added = e.kanban.add(lab.id, { title: incidentTitle(i), description: text }, 'Vector error capture')
    e.incidents.link(i.id, { project: lab.id, card: added.id, filed: i.count })
  }
  for (const item of e.feedback.unfiled(lab.id)) {
    const added = e.kanban.add(lab.id, { title: reportTitle(item), description: reportText(item) }, 'Feedback window')
    e.feedback.file(item.id, lab.id, added.id)
  }
}
