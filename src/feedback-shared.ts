// Feedback types and limits shared by the desktop process (feedback.ts) and
// the window (src/feedback/). No Node imports here.

export const feedbackKinds = ['bug', 'idea', 'feedback', 'question'] as const
export const feedbackPriorities = ['low', 'normal', 'high', 'urgent'] as const
// new: waiting for the Lab. investigating: a Lab thread is working on it.
// needs_info: the Lab asked a question or is waiting for an approval.
// replied: the Lab finished and reported back. resolved / declined: closed by the person.
export const feedbackStatuses = [
  'new',
  'investigating',
  'needs_info',
  'replied',
  'resolved',
  'declined',
] as const
export type FeedbackKind = (typeof feedbackKinds)[number]
export type FeedbackPriority = (typeof feedbackPriorities)[number]
export type FeedbackStatus = (typeof feedbackStatuses)[number]
// What the Lab said it did, from the "Status:" line it ends its report with.
export type FeedbackOutcome = 'fixed' | 'answered' | 'needs info' | 'declined'

export const feedbackLimits = {
  message: 4000,
  images: 3,
  imageBytes: 4 * 1024 * 1024,
  context: 16 * 1024,
  // Reports per rolling 10 minutes. Protects the Lab (and the plan it uses)
  // from a stuck key or a runaway script on the paired web client.
  rate: 30,
  kept: 200,
}

export type FeedbackContext = {
  version?: string
  tab?: string
  dialog?: string
  panel?: string
  panels?: string[]
  window?: { width: number; height: number }
  web?: boolean
  recent?: string[]
  errors?: string[]
  element?: {
    role?: string
    label?: string
    text?: string
    section?: string
    panel?: string
    selector?: string
  }
}

export type FeedbackItem = {
  id: number
  kind: FeedbackKind
  priority: FeedbackPriority
  blocking: boolean
  message: string
  context: FeedbackContext
  images: number
  status: FeedbackStatus
  outcome?: FeedbackOutcome
  // The Lab project and thread investigating it.
  lab?: string
  thread?: string
  // The card for this report on the Lab project's board (K-<card>).
  card?: number
  created: number
  updated: number
  // False when the status changed in a way the person should hear about.
  seen: boolean
}

// What the window needs on every refresh: counts and unseen updates, not bodies.
export type FeedbackSummary = {
  open: number
  attention: number
  updates: {
    id: number
    kind: FeedbackKind
    status: FeedbackStatus
    outcome?: FeedbackOutcome
    title: string
  }[]
}

export const feedbackTitle = (item: Pick<FeedbackItem, 'message'>) => {
  const line = item.message.split(/\r?\n/).find((l) => l.trim()) || ''
  return line.length > 70 ? line.slice(0, 67).trimEnd() + '…' : line
}
