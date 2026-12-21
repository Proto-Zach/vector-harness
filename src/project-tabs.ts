// Open project tabs shown in the main title bar. Pure helpers so the
// ordering and close behaviour can be tested without a renderer.

export const TABS_KEY = 'projectTabs'

export function parseTabs(raw: string | null): string[] {
  try {
    const list: unknown = JSON.parse(raw || '[]')
    return Array.isArray(list) ? [...new Set(list.filter((x): x is string => typeof x === 'string'))] : []
  } catch {
    return []
  }
}

// Adds a project to the end of the strip if it is not already open.
export function openTab(tabs: string[], id: string): string[] {
  return !id || tabs.includes(id) ? tabs : [...tabs, id]
}

// Drops tabs whose project no longer exists.
export function liveTabs(tabs: string[], projectIds: string[]): string[] {
  const known = new Set(projectIds)
  const next = tabs.filter((id) => known.has(id))
  return next.length === tabs.length ? tabs : next
}

// Closes a tab. When it was the active one, `next` is the neighbour to
// switch to (the tab on the right, otherwise the one on the left).
export function closeTab(tabs: string[], id: string, active?: string): { tabs: string[]; next?: string } {
  const i = tabs.indexOf(id)
  if (i < 0) return { tabs }
  const rest = tabs.filter((x) => x !== id)
  if (id !== active || !rest.length) return { tabs: rest }
  return { tabs: rest, next: rest[Math.min(i, rest.length - 1)] }
}
