// The look chosen on the self-care site. Work and Learn have the site's address there, so they
// can read the finished colors the site keeps in this browser (lib/look/look.ts in its repo, which
// names them). In the desktop app nothing is set, and the stylesheets' own colors apply.
import { showFont } from './font.js'

export type SiteArea = 'work' | 'learn'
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

export function applyLook(area: SiteArea) {
  let saved: string | null = null
  try {
    saved = localStorage.getItem(SAVED_VARS)
  } catch {
    // Without storage Vector keeps its own colors.
  }
  const vars = lookVars(saved, area)
  const root = document.documentElement
  showFont(vars['--font'] ?? '')
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value)
  document.body.style.background = vars['--bg'] ?? ''
  let meta = document.querySelector<HTMLMetaElement>('meta[name=theme-color]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.append(meta)
  }
  meta.content = vars['--bg'] ?? '#191919'
}
