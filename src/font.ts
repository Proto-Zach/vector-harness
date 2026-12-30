// The font of everything but code. In the app and on the PC's own address it is picked under Font in
// the sidebar and kept in that browser. On the self-care site it comes with the site's look (look.ts).
import { onSite } from './site.js'

/** The same names and fonts as `fonts` in lib/look/look.ts of the site. */
export const fonts: Record<string, [name: string, stack: string]> = {
  system: ['Standard', ''],
  dyslexic: ['Dyslexia-friendly', "OpenDyslexic, 'Comic Sans MS', Verdana, sans-serif"],
  rounded: [
    'Rounded',
    "ui-rounded, 'SF Pro Rounded', Nunito, 'Arial Rounded MT Bold', system-ui, sans-serif",
  ],
  serif: ['Serif', "ui-serif, 'New York', Georgia, Cambria, serif"],
  mono: ['Mono', "ui-monospace, Menlo, 'Cascadia Mono', Consolas, monospace"],
  condensed: ['Condensed', "'Avenir Next Condensed', Bahnschrift, 'Arial Narrow', system-ui, sans-serif"],
  handwritten: ['Handwritten', "Noteworthy, 'Bradley Hand', 'Segoe Print', 'Ink Free', cursive"],
}
const KEY = 'vector.font'

export function savedFont() {
  try {
    const id = localStorage.getItem(KEY) ?? ''
    return Object.hasOwn(fonts, id) ? id : 'system'
  } catch {
    return 'system'
  }
}

/** Draws the page in these fonts. A style element, because workspace windows copy those from here. */
export function showFont(stack: string) {
  let style = document.getElementById('vector-font')
  if (!style) {
    style = document.createElement('style')
    style.id = 'vector-font'
    document.head.append(style)
  }
  // OpenDyslexic's wide letters need their own spacing, and leave no room for icons in the space switch.
  const spacing = /^OpenDyslexic/.test(stack)
    ? '* { letter-spacing: normal !important } .space-switch svg { display: none }'
    : ''
  style.textContent = stack ? `:root { --font: ${stack} }\n${spacing}` : ''
}

export function chooseFont(id: string) {
  try {
    localStorage.setItem(KEY, id)
  } catch {
    // Without storage the choice lasts until the window closes.
  }
  showFont(fonts[id][1])
}

export const startFont = () => {
  if (!onSite) showFont(fonts[savedFont()][1])
}
