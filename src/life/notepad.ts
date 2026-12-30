// The owner's notepad on the self-care site, as an agent reads it: to-dos, the
// calendar beside them and notes. Read only; the site refuses changes from here.
import { z } from 'zod'

const entry = z.object({ title: z.string(), day: z.string().optional(), time: z.string().optional() })
export const notepadAnswer = z.object({
  now: z.string(),
  timezone: z.string(),
  day: z.string(),
  todos: z.array(entry.extend({ doneAt: z.string().optional() })),
  events: z.array(
    z.object({ title: z.string(), startsAt: z.string(), endsAt: z.string(), allDay: z.boolean() }),
  ),
  notes: z.array(z.object({ text: z.string(), updatedAt: z.string() })),
})
export type Notepad = z.output<typeof notepadAnswer>

// Tool results are cut at 33,000 characters. This leaves room for the rest.
const room = 24_000
const has = (text: string, find: string) => text.toLowerCase().includes(find)

export function describe(pad: Notepad, search = ''): string {
  const find = search.trim().toLowerCase()
  const date = (at: string, options: Intl.DateTimeFormatOptions) =>
    new Date(at).toLocaleString('en-US', { timeZone: pad.timezone, ...options })
  const when: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }
  const todos = pad.todos.filter((t) => has(t.title, find))
  const events = pad.events.filter((e) => has(e.title, find))
  const notes = pad.notes.filter((n) => has(n.text, find))
  const parts = [`Today is ${pad.day} (${pad.timezone}).`]
  parts.push(
    'To do:\n' +
      (todos
        .map(
          (t) =>
            `- [${t.doneAt ? 'x' : ' '}] ${t.title}` +
            (t.day
              ? ` (${t.day}${t.time ? ' ' + t.time : ''}${!t.doneAt && t.day < pad.day ? ', late' : ''})`
              : ''),
        )
        .join('\n') || 'None.'),
  )
  parts.push(
    'Calendar, today and the next 7 days:\n' +
      (events
        .map((e) =>
          e.allDay
            ? `- ${date(e.startsAt, { weekday: 'short', month: 'short', day: 'numeric' })}, all day: ${e.title}`
            : `- ${date(e.startsAt, when)}: ${e.title}`,
        )
        .join('\n') || 'None.'),
  )
  // Every note is named, so that one too long to show can be asked for.
  const share = Math.max(300, Math.floor(room / Math.max(1, notes.length)))
  let left = room
  let cut = 0
  const shown = notes.map((n) => {
    // Whole while there is room, newest first.
    const most = n.text.length <= left - share ? n.text.length : Math.min(share, Math.max(120, left))
    left -= Math.min(most, n.text.length)
    if (n.text.length > most) cut++
    return (
      `--- Note, changed ${date(n.updatedAt, { month: 'short', day: 'numeric', year: 'numeric' })}\n` +
      (n.text.length > most ? n.text.slice(0, most) + '\n[cut]' : n.text)
    )
  })
  parts.push(`Notes (${notes.length}):\n` + (shown.join('\n') || 'None.'))
  if (cut) parts.push('Notes marked [cut] continue. Use search with words from one to read it alone.')
  return parts.join('\n\n')
}
