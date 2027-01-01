// The look chosen on the self-care site. Work and Learn have the site's address there, so they
// can read the finished colors the site keeps in this browser (lib/look/look.ts in its repo, which
// names them). The desktop app shows the site's pages too (site-view.ts) and keeps a copy of the colors
// chosen there, so its theme is its own and not the phone's. Without a site nothing is set, and the
// stylesheets' own colors apply.
import { showFont } from './font.js'
import { onSite } from './site.js'

export type SiteArea = 'today' | 'workouts' | 'food' | 'social' | 'learn' | 'work'
const SAVED_VARS = 'vector.look.vars'

// Vector's own names for the site's colors.
const names: Record<string, string> = {
  '--fg': 'var(--text)',
  '--blue': 'var(--accent)',
  '--active': 'color-mix(in srgb, var(--accent) 24%, var(--panel))',
  '--surface-2': 'var(--raise)',
  '--danger-bg': 'color-mix(in srgb, var(--danger) 16%, var(--panel))',
  '--warn-bg': 'color-mix(in srgb, var(--warn) 16%, var(--panel))',
  '--ok-bg': 'color-mix(in srgb, var(--ok) 16%, var(--panel))',
  '--t-accent-bg': 'color-mix(in srgb, var(--accent) 16%, var(--panel))',
  '--t-danger-bg': 'var(--danger-bg)',
  '--t-warn-bg': 'var(--warn-bg)',
  '--t-ok-bg': 'var(--ok-bg)',
  '--t-primary': 'var(--accent)',
  '--t-on': 'var(--on-accent)',
  ...Object.fromEntries(
    ['raise', 'field', 'panel', 'line', 'edge', 'muted', 'text', 'accent', 'danger', 'warn', 'ok'].map(
      (n) => ['--t-' + n, `var(--${n})`],
    ),
  ),
}

/** The colors to set for an area, or nothing when the site has saved none. */
export function lookVars(saved: string | null, area: SiteArea): Record<string, string> {
  try {
    const vars: unknown = JSON.parse(saved || 'null')?.areas?.[area]
    if (!vars || typeof vars !== 'object') return {}
    const known = Object.entries(vars).filter(
      ([name, value]) => /^(--[a-z-]+|color-scheme)$/.test(name) && typeof value === 'string',
    )
    if (!known.some(([name]) => name === '--text')) return {}
    return { ...Object.fromEntries(known), ...names }
  } catch {
    return {}
  }
}

/** Keeps what was chosen on the site's Themes page in the desktop window. Says whether it is new. */
export function keepLook(saved: string | null) {
  try {
    if (localStorage.getItem(SAVED_VARS) === saved) return false
    if (saved === null) localStorage.removeItem(SAVED_VARS)
    else localStorage.setItem(SAVED_VARS, saved)
    return true
  } catch {
    return false
  }
}

/** `share` of one color, the rest another. Both are written as #rrggbb. */
export function blend(a: string, b: string, share: number) {
  const part = (color: string, i: number) => parseInt(color.slice(1 + 2 * i, 3 + 2 * i), 16)
  const mixed = [0, 1, 2].map((i) => Math.round(part(a, i) * share + part(b, i) * (1 - share)))
  return '#' + mixed.map((v) => v.toString(16).padStart(2, '0')).join('')
}

let applied: string[] = []
/** Draws the page in the area's colors, and returns them. */
export function applyLook(area: SiteArea) {
  let saved: string | null = null
  try {
    saved = localStorage.getItem(SAVED_VARS)
  } catch {
    // Without storage Vector keeps its own colors.
  }
  const vars = lookVars(saved, area)
  const root = document.documentElement
  // The app's own font setting stands in the desktop window.
  if (onSite) showFont(vars['--font'] ?? '')
  for (const name of applied) if (!(name in vars)) root.style.removeProperty(name)
  for (const [name, value] of Object.entries(vars))
    if (onSite || name !== '--font') root.style.setProperty(name, value)
  applied = Object.keys(vars)
  document.body.style.background = vars['--bg'] ?? ''
  let meta = document.querySelector<HTMLMetaElement>('meta[name=theme-color]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.append(meta)
  }
  meta.content = vars['--bg'] ?? '#191919'
  return vars
}
