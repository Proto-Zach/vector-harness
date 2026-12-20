// The window's copy of the module state (see src/modules.ts). Components read
// it with useModules(); changes go through changeModules(), which also updates
// which panel kinds the workspace offers.

import { useEffect, useState } from 'react'
import { allPanelKinds, setDisabledKinds } from '../panels/registry.js'
import { MODULES, type ModulesView } from './catalog.js'

let current: ModulesView | undefined
const listeners = new Set<(v: ModulesView) => void>()

function apply(next: ModulesView) {
  current = next
  const on = new Set(next.modules.filter((m) => m.enabled).map((m) => m.id))
  setDisabledKinds(MODULES.filter((m) => !on.has(m.id)).flatMap((m) => m.panels))
  listeners.forEach((l) => l(next))
  return next
}

export async function loadModules(): Promise<ModulesView> {
  return apply(await window.room.call('modules', { op: 'state' }))
}
export async function changeModules(op: string, data: Record<string, unknown> = {}): Promise<ModulesView> {
  return apply(await window.room.call('modules', { op, ...data }))
}
export function modulesNow() {
  return current
}

// Modules whose panels this version of Vector has (a module added by a newer
// version, or not merged yet, stays hidden).
export function availableModules() {
  const built = new Set(allPanelKinds().map((k) => k.kind))
  return MODULES.filter((m) => m.panels.some((k) => built.has(k)))
}

// The module state, kept fresh. While an engine is downloading (or while
// `poll` is set, e.g. the module list is open) it is refreshed every second.
export function useModules(poll = false): ModulesView | undefined {
  const [view, setView] = useState(current)
  useEffect(() => {
    listeners.add(setView)
    if (!current) void loadModules().catch(() => {})
    return () => void listeners.delete(setView)
  }, [])
  const busy = view?.modules.some((m) => m.engine?.busy)
  useEffect(() => {
    if (!poll && !busy) return
    const timer = setInterval(() => void loadModules().catch(() => {}), 1000)
    return () => clearInterval(timer)
  }, [poll, busy])
  return view
}

// Asks the main window to show Settings > Modules (from a panel, say).
export function showModules() {
  window.dispatchEvent(new Event('vector:modules'))
}

export function megabytes(n: number) {
  return n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + ' GB' : n + ' MB'
}
