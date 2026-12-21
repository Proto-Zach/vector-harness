// What a feedback report carries besides the person's words, collected in the
// window. Nothing here reads chat text, file contents or form values: only
// where the person was, the last few views and the last few window errors.

import type { FeedbackContext, FeedbackKind } from '../feedback-shared.js'

type Element = NonNullable<FeedbackContext['element']>

const recent: string[] = []
const errors: string[] = []
let installed = false
let focusedPanel: string | undefined
let current: { tab?: string; dialog?: string } = {}

const push = (list: string[], value: string, max = 10) => {
  if (list.at(-1) === value) return
  list.push(value)
  if (list.length > max) list.shift()
}

// Strips the user's home folder from messages so paths don't name them.
const tidy = (s: string) =>
  s
    .replace(/[A-Z]:\\Users\\[^\\\s]+/gi, '%USERPROFILE%')
    .replace(/\/(?:home|Users)\/[^/\s]+/g, '~')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)

export function installFeedbackCapture() {
  if (installed) return
  installed = true
  window.addEventListener('error', (e) => push(errors, tidy(e.message || 'Script error')))
  window.addEventListener('unhandledrejection', (e) =>
    push(errors, tidy('Unhandled: ' + String((e.reason as Error)?.message ?? e.reason))),
  )
  // The panel the person last clicked in is the one they most likely mean.
  window.addEventListener(
    'pointerdown',
    (e) => {
      const kind = (e.target as HTMLElement | null)
        ?.closest?.('[data-panel-kind]')
        ?.getAttribute('data-panel-kind')
      if (kind) {
        focusedPanel = kind
        push(recent, 'panel ' + kind)
      }
    },
    true,
  )
}
export function recordError(message: string) {
  push(errors, tidy(message))
}
export const recentErrorCount = () => errors.length

// Called by the shell when the tab or dialog changes.
export function recordView(next: { tab?: string; dialog?: string }) {
  current = next
  push(recent, next.dialog ? 'dialog ' + next.dialog : 'tab ' + (next.tab || 'Threads'))
}

export function openPanelKinds(): string[] {
  return [
    ...new Set(
      [...document.querySelectorAll('[data-panel-kind]')].map((el) => el.getAttribute('data-panel-kind')!),
    ),
  ]
}

export function buildContext(element?: Element): FeedbackContext {
  return {
    tab: current.tab,
    dialog: current.dialog || undefined,
    panel: focusedPanel,
    panels: openPanelKinds(),
    window: { width: window.innerWidth, height: window.innerHeight },
    recent: [...recent],
    errors: [...errors],
    ...(element ? { element } : {}),
  }
}

// A short, stable description of an element. Form fields are described by
// their label only; what was typed in them is never read.
export function describeElement(el: HTMLElement): Element {
  const field = el.closest('input, textarea, select, [contenteditable="true"]')
  const label =
    el.getAttribute('aria-label') ||
    el.getAttribute('title') ||
    (field ? (field as HTMLInputElement).placeholder || field.getAttribute('name') || '' : '') ||
    ''
  const text = field ? '' : (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()
  const role = el.getAttribute('role') || (field ? field.tagName.toLowerCase() : el.tagName.toLowerCase())
  const panel = el.closest('[data-panel-kind]')?.getAttribute('data-panel-kind') || undefined
  const box = el.closest('[role="dialog"], section, .pane, [data-panel-kind]')
  const heading = box?.querySelector('h1, h2, h3, [aria-label]')
  const section = (heading?.getAttribute('aria-label') || heading?.textContent || '')
    .replace(/\s+/g, ' ')
    .trim()
  return {
    role,
    label: label.slice(0, 120) || undefined,
    text: text.slice(0, 200) || undefined,
    section: section.slice(0, 120) || undefined,
    panel,
    selector: selectorOf(el),
  }
}

function selectorOf(el: HTMLElement): string {
  const parts: string[] = []
  let node: HTMLElement | null = el
  while (node && node !== document.body && parts.length < 5) {
    let part = node.tagName.toLowerCase()
    if (node.id && /^[\w-]+$/.test(node.id)) {
      parts.unshift(part + '#' + node.id)
      break
    }
    const cls = [...node.classList].filter((c) => /^[a-z][\w-]*$/i.test(c)).slice(0, 2)
    if (cls.length) part += '.' + cls.join('.')
    const kind = node.getAttribute('data-panel-kind')
    if (kind) part += `[data-panel-kind="${kind}"]`
    parts.unshift(part)
    node = node.parentElement
  }
  return parts.join(' > ').slice(0, 300)
}

// Lets the person click the part of Vector they mean. Resolves with the
// element, or undefined when they press Escape.
const meaningful =
  'button, a, input, textarea, select, label, summary, [role], [data-panel-kind], li, h1, h2, h3, p, pre, canvas, img'
export function pickElement(): Promise<HTMLElement | undefined> {
  return new Promise((resolve) => {
    const box = document.createElement('div')
    box.className = 'fb-pick-box'
    const banner = document.createElement('div')
    banner.className = 'fb-pick-banner'
    banner.setAttribute('role', 'status')
    banner.textContent = 'Click the part of Vector you mean. Press Esc to cancel.'
    document.body.append(box, banner)
    document.body.classList.add('fb-picking')
    let target: HTMLElement | undefined
    const ours = (el: EventTarget | null) => el === box || el === banner
    const move = (e: PointerEvent) => {
      const hit = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null
      if (!hit || ours(hit)) return
      // An icon or a word inside a control means the control.
      const el = (hit.closest(meaningful) as HTMLElement | null) ?? hit
      target = el
      const r = el.getBoundingClientRect()
      Object.assign(box.style, {
        display: 'block',
        left: r.left + 'px',
        top: r.top + 'px',
        width: r.width + 'px',
        height: r.height + 'px',
      })
    }
    const stop = (e: Event) => {
      e.preventDefault()
      e.stopPropagation()
    }
    const click = (e: MouseEvent) => {
      stop(e)
      done(target)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      stop(e)
      done(undefined)
    }
    const done = (el: HTMLElement | undefined) => {
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerdown', stop, true)
      window.removeEventListener('mousedown', stop, true)
      window.removeEventListener('click', click, true)
      window.removeEventListener('keydown', key, true)
      box.remove()
      banner.remove()
      document.body.classList.remove('fb-picking')
      resolve(el)
    }
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerdown', stop, true)
    window.addEventListener('mousedown', stop, true)
    window.addEventListener('click', click, true)
    window.addEventListener('keydown', key, true)
  })
}

// Re-encodes an image as JPEG, longest edge at most 1920 px, at most 4 MB.
export async function prepareImage(source: Blob | string): Promise<string> {
  const url = typeof source === 'string' ? source : URL.createObjectURL(source)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const scale = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight, 1))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const g = canvas.getContext('2d')!
    g.fillStyle = '#fff'
    g.fillRect(0, 0, canvas.width, canvas.height)
    g.drawImage(img, 0, 0, canvas.width, canvas.height)
    const out = canvas.toDataURL('image/jpeg', 0.85)
    if (out.length * 0.75 > 4 * 1024 * 1024)
      throw Error('That image is larger than 4 MB, even after shrinking it.')
    return out
  } catch (err) {
    throw err instanceof Error && err.message.includes('4 MB')
      ? err
      : Error('That image could not be attached.')
  } finally {
    if (typeof source !== 'string') URL.revokeObjectURL(url)
  }
}

// Opens the feedback panel from anywhere (a crashed panel's Report button, a
// menu). The preset fills the form.
export type FeedbackPreset = { kind?: FeedbackKind; message?: string; element?: Element }
const OPEN = 'vector:feedback'
export function openFeedback(preset: FeedbackPreset = {}) {
  window.dispatchEvent(new CustomEvent(OPEN, { detail: preset }))
}
export function onOpenFeedback(handler: (preset: FeedbackPreset) => void) {
  const listener = (e: Event) => handler((e as CustomEvent<FeedbackPreset>).detail || {})
  window.addEventListener(OPEN, listener)
  return () => window.removeEventListener(OPEN, listener)
}
