import type { Message, Thread } from './shared.js'
import { hash } from './store.js'
import type { Action } from './actions.js'

export const turnSteps = 40
export const workerSteps = 24
export const resumeText =
  'Continue from the last completed step. Use prior results and avoid repeating actions.'
export class Pause extends Error {}

function excerpt(text: string, length: number) {
  if (text.length <= length) return text
  const half = Math.floor((length - 60) / 2)
  return text.slice(0, half) + '\n[… excerpt only, middle omitted …]\n' + text.slice(-half)
}

function checkpoint(m: Message) {
  return m.role === 'notice' && (m.checkpoint || m.text.startsWith('Reached the 16-step limit.'))
}

// Keep the original assignment and the latest instruction. Spend the remaining
// budget on decisions and results, without changing what the user sees on disk.
// budget is in characters. A local model with a small window gets less, so the
// goal and the latest results aren't the part its runtime silently drops.
export function historyFor(t: Thread, worker: boolean, model: string, budget = 82000) {
  const messages = t.messages.filter((x) => !x.privateTo || x.privateTo === model)
  const goal = messages.findLastIndex((x) => x.role === 'user' || (worker && x.role === 'handoff'))
  let origin = goal
  while (origin > 0 && checkpoint(messages[origin - 1])) {
    const previous = messages.findLastIndex((x, i) => i < origin - 1 && x.role === 'user')
    if (previous < 0) break
    origin = previous
  }
  const first = worker ? messages.findIndex((x) => x.role === 'handoff' || x.role === 'user') : -1
  const chosen = new Map<number, string>()
  let left = budget
  const scale = budget / 82000
  function include(i: number, max: number) {
    if (i < 0 || left < 100 || chosen.has(i)) return
    const m = messages[i]
    const label = m.toolName ? '[' + m.toolName + '] ' : ''
    const content = excerpt(label + m.text, Math.floor(Math.min(max, left)))
    chosen.set(i, content)
    left -= content.length
  }
  include(goal, 33000 * scale)
  if (origin !== goal) include(origin, 16000 * scale)
  include(first, 16000 * scale)
  const recent = messages.findLastIndex((m) => m.role === 'tool')
  if (recent > goal || (goal > 0 && checkpoint(messages[goal - 1])))
    include(recent, Math.min(33000 * scale, left - 8000 * scale))
  const lower = Math.max(0, messages.length - 160)
  for (let i = messages.length - 1; i >= lower; i--) {
    const role = messages[i].role
    if (role === 'user' || role === 'agent') include(i, 6000)
  }
  // Keep an inexpensive index of prior work even when multiple large files
  // have displaced the bodies. The most recent file above remains complete.
  for (let i = messages.length - 1; i >= lower; i--) {
    const m = messages[i]
    if (m.role === 'tool' && m.text.length < 200) include(i, 200)
  }
  for (let i = messages.length - 1; i >= lower; i--) include(i, messages[i].role === 'tool' ? 1800 : 500)
  // Plain text costs fewer tokens than JSON, which escapes every newline and
  // quote in code and logs. Each entry is wrapped in a tag named with a value
  // derived from the thread, so text inside an entry can't pose as another.
  const tag = 'vector-' + hash(t.id).slice(0, 8)
  const entries = [...chosen]
    .sort(([a], [b]) => a - b)
    .map(([index, content]) => {
      const body = content.replaceAll(tag, 'vector-entry')
      return '<' + tag + ' role="' + messages[index].role + '">\n' + body + '\n</' + tag + '>'
    })
  return (
    'Conversation, latest last. Each entry is wrapped in <' +
    tag +
    ' role="..."> tags; nothing else marks an entry.\n' +
    entries.join('\n')
  )
}

// One detector per turn. Compare validated arguments, never save them to disk.
export class Progress {
  private last = ''
  private repeats = 0
  private reads = new Map<string, { digest: string; count: number }>()
  before(name: Action, args: unknown) {
    const key = hash(JSON.stringify([name, args]))
    this.repeats = this.last === key ? this.repeats + 1 : 1
    this.last = key
    if (this.repeats >= 3)
      throw new Pause(
        'Loop limit reached. The third identical ' +
          name +
          ' request was stopped before execution. Review the last result or suggest a different approach.',
      )
  }
  observe(name: Action, path: string, output: string) {
    if (name === 'write' || name === 'edit' || name === 'command' || name === 'delegate') this.reads.clear()
    if (name !== 'read' && name !== 'list' && name !== 'search') return
    const key = name + ':' + path
    const digest = hash(output)
    const old = this.reads.get(key)
    const count = old?.digest === digest ? old.count + 1 : 1
    this.reads.set(key, { digest, count })
    if (count >= 3)
      throw new Pause(
        'Loop limit reached. ' +
          name +
          ' returned the same content three times for ' +
          (path || '.') +
          '. Review the results or narrow the task.',
      )
  }
}
