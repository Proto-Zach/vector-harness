// What is selected in the CAD panel, for the chat box to show as a chip and
// send along with a message ("make this thicker").

import { useSyncExternalStore } from 'react'
import type { Picked } from '../../cad/session.js'

export type CadSelection = { project: string; file: string; items: Picked[] }
let current: CadSelection | undefined
const listeners = new Set<() => void>()
export function shareSelection(next: CadSelection | undefined) {
  if (JSON.stringify(next) === JSON.stringify(current)) return
  current = next
  for (const l of listeners) l()
}
export function useCadSelection(project: string) {
  const s = useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => current,
  )
  return s?.project === project && s.items.length ? s : undefined
}
const label = (p: Picked) =>
  p.kind === 'body' ? `body ${p.body}` : p.kind === 'vertex' ? 'corner' : `${p.kind} ${p.name}`
export function selectionLabel(s: CadSelection) {
  const names = s.items.slice(0, 2).map(label).join(', ')
  return names + (s.items.length > 2 ? ` and ${s.items.length - 2} more` : '')
}
// The line added to a message, exact enough for an agent to act on.
export function selectionText(s: CadSelection) {
  const items = s.items.slice(0, 40).map((p) => {
    if (p.kind === 'body') return `body ${p.body}`
    const where =
      p.kind === 'vertex' ? `[${p.point?.map((x) => Math.round(x * 1000) / 1000).join(', ')}]` : '@' + p.name
    return `${p.kind} ${where} on body ${p.body}`
  })
  return `[Selected in CAD, ${s.file}: ${items.join('; ')}. Use panel cad with this file.]`
}
