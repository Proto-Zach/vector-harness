// What needs the owner, for small screens such as an iPhone widget. Only ids,
// titles and short extracts: the whole view can be megabytes.
import type { Approval, Project } from './shared.js'

const short = (text: string, max: number) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? line.slice(0, max - 1) + '…' : line
}
export type InboxThread = { project: string; projectName: string; thread: string; title: string }
export type Inbox = {
  approvals: (InboxThread & { id: string; action: string; detail: string })[]
  waiting: (InboxThread & { text: string })[]
  working: InboxThread[]
}
export function inbox(projects: Project[], approvals: Approval[], active: Iterable<string>): Inbox {
  const running = new Set(active)
  const all = projects.flatMap((p) =>
    p.threads.map((t) => ({
      t,
      about: { project: p.id, projectName: short(p.name, 80), thread: t.id, title: short(t.title, 120) },
    })),
  )
  const asked = new Set(approvals.map((a) => a.thread))
  return {
    approvals: approvals.flatMap((a) => {
      const about = all.find(({ t }) => t.id === a.thread)?.about
      return about ? [{ ...about, id: a.id, action: short(a.title, 160), detail: short(a.detail, 600) }] : []
    }),
    waiting: all
      .filter(({ t }) => !asked.has(t.id) && ['Waiting on you', 'Needs reply'].includes(t.state))
      .slice(0, 20)
      .map(({ t, about }) => ({
        ...about,
        text: short(t.question || t.messages.findLast((m) => m.role === 'agent')?.text || '', 300),
      })),
    working: all
      .filter(({ t }) => running.has(t.id) && !asked.has(t.id))
      .slice(0, 20)
      .map(({ about }) => about),
  }
}
