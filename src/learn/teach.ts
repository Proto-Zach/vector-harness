// Text from elsewhere in Vector that the learner wants a lesson about, held
// until the start view uses it or the person removes it. It is kept here and not
// in the event, so it survives until Learn mode is open.
import { maxMaterial } from './types.js'

export type Material = { text: string; label: string; trimmed: boolean }

export const teachEvent = 'vector:teach'
let pending: Material | undefined
const watchers = new Set<() => void>()

function set(next: Material | undefined) {
  pending = next
  for (const watcher of watchers) watcher()
}

// Starts a lesson about this text: Vector switches to Learn's start view, which
// shows the text beside the goal.
export function teachThis({ text, label }: { text: string; label: string }): void {
  const all = text.trim()
  if (!all) return
  set({
    text: all.slice(0, maxMaterial).trimEnd(),
    label: label.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Your text',
    trimmed: all.length > maxMaterial,
  })
  window.dispatchEvent(new Event(teachEvent))
}

export const pendingMaterial = () => pending
export const dropMaterial = () => set(undefined)
export function watchMaterial(watcher: () => void) {
  watchers.add(watcher)
  return () => void watchers.delete(watcher)
}
