// Drawings in tutor text: a fenced block marked "svg" holds a sketch, one
// marked "graph" holds curves over an axis, and one marked "demo" holds either
// or both with sliders that change them (demos.ts reads those). A model's markup is never put on the
// page. This file reads it into plain data that keeps only known shapes, plain
// numbers and Vector's own colors; LearnDrawing.tsx draws that data. It touches no DOM, so the
// service can check a drawing before the learner sees it.

import { checkDemo, describeDemo } from './demos.js'

export const colors = ['ink', 'soft', 'faint', 'paper', 'blue', 'orange', 'green', 'yellow'] as const
export type Color = (typeof colors)[number]
export type Shape = { tag: string; attrs: Record<string, string>; children: (Shape | string)[] }
export type Sketch = { title: string; box: [number, number, number, number]; shapes: Shape[] }
export type Curve = { name: string; at: (x: number) => number }
export type Graph = {
  title: string
  x: { label: string; from: number; to: number }
  y: { label: string; from: number; to: number }
  curves: Curve[]
  points: { name: string; at: [number, number][] }[]
  marks: { name: string; x: number }[]
}

export const maxDrawing = 8000
export const maxDrawings = 2
const maxShapes = 400
const maxSeries = 4

// ---------------------------------------------------------------------------
// Finding drawings in text
// ---------------------------------------------------------------------------

const block = /^([ \t]*)(```+|~~~+)[ \t]*(svg|graph|demo)[ \t]*\n([\s\S]*?)\n?^[ \t]*\2[ \t]*$/gim
const code = /^[ \t]*(```+|~~~+)[\s\S]*?(?:^[ \t]*\1[ \t]*$|$(?![\s\S]))/gm

export type Block = { kind: 'svg' | 'graph' | 'demo'; source: string }
export function drawingsIn(text: string): Block[] {
  return [...text.matchAll(block)].map((m) => ({
    kind: m[3].toLowerCase() as Block['kind'],
    source: m[4],
  }))
}
export const replaceDrawings = (text: string, change: (b: Block) => string) =>
  text.replace(block, (_, _indent, _fence, kind: string, source: string) =>
    change({ kind: kind.toLowerCase() as Block['kind'], source }),
  )

// Text as it can be shown now. A sketch written without its fence gets one, and
// a drawing that is still being written is held back.
export function settle(text: string): { text: string; drawing: boolean } {
  let out = ''
  let from = 0
  const bare = (part: string) =>
    part.replace(
      /<svg[\s>][\s\S]*?<\/svg>/gi,
      (svg) => `\n\`\`\`svg\n${svg.replace(/\n\s*\n/g, '\n')}\n\`\`\`\n`,
    )
  for (const m of text.matchAll(code)) {
    out += bare(text.slice(from, m.index)) + m[0]
    from = m.index + m[0].length
  }
  out += bare(text.slice(from))
  const open =
    /^[ \t]*(```+|~~~+)[ \t]*(?:svg|graph|demo)[ \t]*(?:\n(?![\s\S]*^[ \t]*\1[ \t]*$)|$(?![\s\S]))/im.exec(
      out,
    )
  const loose = open ? -1 : out.replace(code, (s) => ' '.repeat(s.length)).search(/<svg[\s>]/i)
  const cut = open ? open.index : loose
  return cut < 0 ? { text: out, drawing: false } : { text: out.slice(0, cut), drawing: true }
}

// ---------------------------------------------------------------------------
// Sketches
// ---------------------------------------------------------------------------

const number = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?`
const one = new RegExp(`^${number}(?:px)?$`, 'i')
const list = new RegExp(`^\\s*(?:${number}[\\s,]*)*$`, 'i')
const path = /^[\s,\d.eE+\-MmLlHhVvCcSsQqTtAaZz]*$/
const moves = new RegExp(
  `^\\s*(?:(?:translate|rotate|scale|skewX|skewY|matrix)\\(\\s*(?:${number}[\\s,]*){1,6}\\)[\\s,]*)*$`,
)
const words =
  (...allowed: string[]) =>
  (v: string) =>
    allowed.includes(v)
const rules: Record<string, (v: string) => boolean> = {
  d: (v) => path.test(v),
  points: (v) => list.test(v),
  transform: (v) => moves.test(v),
  'stroke-dasharray': (v) => list.test(v),
  'text-anchor': words('start', 'middle', 'end'),
  'dominant-baseline': words('auto', 'middle', 'central', 'hanging'),
  'font-weight': words('normal', 'bold', '400', '500', '600', '700'),
  'font-style': words('normal', 'italic'),
  'stroke-linecap': words('butt', 'round', 'square'),
  'stroke-linejoin': words('miter', 'round', 'bevel'),
  'fill-rule': words('nonzero', 'evenodd'),
}
for (const name of 'x y x1 y1 x2 y2 cx cy r rx ry width height dx dy font-size stroke-width opacity fill-opacity stroke-opacity'.split(
  ' ',
))
  rules[name] = (v) => one.test(v)

const shapes = new Set(['path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse'])
const known = new Set([...shapes, 'g', 'text', 'tspan'])
// Left out with everything in them, without a complaint: Vector brings its own
// arrowheads and fonts.
const ignored = new Set(['defs', 'marker', 'style', 'desc', 'title', 'metadata'])

const named: Record<string, Color> = {
  black: 'ink',
  currentcolor: 'ink',
  gray: 'soft',
  grey: 'soft',
  darkgray: 'soft',
  darkgrey: 'soft',
  lightgray: 'faint',
  lightgrey: 'faint',
  red: 'orange',
  brown: 'orange',
  purple: 'blue',
  teal: 'green',
  cyan: 'blue',
  gold: 'yellow',
}
export function color(value: string, use: 'fill' | 'stroke' | 'text'): Color | 'none' {
  const v = value.trim().toLowerCase()
  if (v === 'none' || v === 'transparent') return 'none'
  if ((colors as readonly string[]).includes(v)) return v as Color
  if (v === 'white') return use === 'fill' ? 'paper' : 'ink'
  if (named[v]) return named[v]
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v)?.[1]
  if (!hex) return 'ink'
  const [r, g, b] = (hex.length === 3 ? [...hex].map((c) => c + c) : hex.match(/../g)!).map((c) =>
    parseInt(c, 16),
  )
  const high = Math.max(r, g, b),
    low = Math.min(r, g, b),
    range = high - low
  if (range < 40) {
    if (use !== 'fill') return high < 90 || high > 200 ? 'ink' : 'soft'
    return high > 240 ? 'paper' : high > 170 ? 'faint' : high > 90 ? 'soft' : 'ink'
  }
  const hue =
    ((high === r ? (g - b) / range : high === g ? 2 + (b - r) / range : 4 + (r - g) / range) * 60 + 360) % 360
  return hue < 35 || hue >= 320 ? 'orange' : hue < 70 ? 'yellow' : hue < 175 ? 'green' : 'blue'
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (s: string) =>
  s.replace(/&(?:#(\d{1,6})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (all, dec, hex, name) => {
    if (name) return entities[name.toLowerCase()] ?? all
    const point = dec ? Number(dec) : parseInt(hex, 16)
    return point <= 0x10ffff ? String.fromCodePoint(point) : ''
  })

type Raw = { tag: string; attrs: Record<string, string>; children: (Raw | string)[] }
// Enough XML for a drawing. Throws on markup that doesn't nest.
function readMarkup(source: string): Raw {
  const token =
    /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/\s*([\w:-]+)\s*>|<([\w:-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|</g
  const top: Raw = { tag: '', attrs: {}, children: [] }
  const open = [top]
  let count = 0
  for (const m of source.matchAll(token)) {
    const [all, close, tag, attrs, empty, text] = m
    const parent = open.at(-1)!
    if (text !== undefined) parent.children.push(decode(text))
    else if (close) {
      if (open.length < 2 || parent.tag !== close) throw Error(`</${close}> closes nothing that is open.`)
      open.pop()
    } else if (tag) {
      if (++count > maxShapes) throw Error(`It has more than ${maxShapes} shapes. Make it simpler.`)
      const next: Raw = { tag, attrs: {}, children: [] }
      for (const [, name, a, b] of attrs.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
        next.attrs[name] = decode(a ?? b)
      parent.children.push(next)
      if (!empty) open.push(next)
      if (open.length > 30) throw Error('Its groups are nested too deeply.')
    } else if (all === '<') throw Error('It has a "<" that starts no tag. Write &lt; in text.')
  }
  if (open.length > 1) throw Error(`<${open.at(-1)!.tag}> is never closed.`)
  const svg = top.children.find((c): c is Raw => typeof c !== 'string' && c.tag === 'svg')
  if (!svg) throw Error('It must be one <svg> element.')
  return svg
}

type Ink = { fill?: string; stroke?: string }
export function readSketch(source: string): Sketch {
  if (source.length > maxDrawing) throw Error(`It is too long. Keep it under ${maxDrawing} characters.`)
  const svg = readMarkup(source)
  let box = (svg.attrs.viewBox ?? '').split(/[\s,]+/).map(Number)
  if (box.length !== 4 || !box.every(Number.isFinite)) {
    const size = [svg.attrs.width, svg.attrs.height].map((v) => parseFloat(v ?? ''))
    if (!size.every((n) => n > 0)) throw Error('The <svg> needs a viewBox such as "0 0 480 300".')
    box = [0, 0, ...size]
  }
  if (!(box[2] > 0 && box[3] > 0) || box.some((n) => Math.abs(n) > 10000))
    throw Error('Its viewBox has no usable size.')
  let title = ''
  const clean = (raw: Raw, inherited: Ink): Shape | undefined => {
    if (raw.tag === 'title') title ||= flat(raw)
    if (ignored.has(raw.tag)) return
    if (!known.has(raw.tag)) throw Error(`<${raw.tag.slice(0, 30)}> can't be used in a drawing.`)
    const given = { ...raw.attrs }
    for (const part of (given.style ?? '').split(';')) {
      const at = part.indexOf(':')
      if (at > 0) given[part.slice(0, at).trim()] ??= part.slice(at + 1).trim()
    }
    const text = raw.tag === 'text' || raw.tag === 'tspan'
    const attrs: Record<string, string> = {}
    for (const [name, value] of Object.entries(given)) {
      const v = value.trim()
      if (name === 'fill') attrs.fill = color(v, text ? 'text' : 'fill')
      else if (name === 'stroke') attrs.stroke = color(v, 'stroke')
      else if (/^marker-(start|end)$/.test(name)) {
        if (v !== 'none') attrs[name] = 'arrow'
      } else if (Object.hasOwn(rules, name) && rules[name](v)) attrs[name] = v
    }
    if (raw.attrs['dominant-baseline'] === undefined && raw.attrs['alignment-baseline'] === 'middle')
      attrs['dominant-baseline'] = 'middle'
    const ink = { fill: attrs.fill ?? inherited.fill, stroke: attrs.stroke ?? inherited.stroke }
    if (text) {
      // Outlined letters are hard to read, and unset ones would be black.
      delete attrs.stroke
      if (!attrs.fill || attrs.fill === 'none') {
        if (raw.tag === 'text') attrs.fill = 'ink'
        else delete attrs.fill
      }
    } else if (shapes.has(raw.tag)) {
      attrs.fill = raw.tag === 'line' ? 'none' : (ink.fill ?? 'none')
      attrs.stroke = ink.stroke ?? (attrs.fill === 'none' ? 'ink' : 'none')
    }
    const children = raw.children.flatMap((c): (Shape | string)[] => {
      if (typeof c === 'string') return text ? [c.replace(/\s+/g, ' ').replace(/\$([^$]+)\$/g, '$1')] : []
      const child = clean(c, ink)
      return child ? [child] : []
    })
    return { tag: raw.tag, attrs, children }
  }
  const list = svg.children.flatMap((c) => {
    if (typeof c === 'string') return []
    const shape = clean(c, { fill: svg.attrs.fill && color(svg.attrs.fill, 'fill') })
    return shape ? [shape] : []
  })
  if (!list.length) throw Error('It draws nothing.')
  return { title: title.slice(0, 300), box: box as Sketch['box'], shapes: list }
}
const flat = (s: { children: (Raw | Shape | string)[] }): string =>
  s.children
    .map((c) => (typeof c === 'string' ? c : flat(c)))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()

// Labels with where they sit. Those that are turned or scaled are left out.
export function labels(sketch: Sketch) {
  const found: { text: string; x: number; y: number; w: number; h: number }[] = []
  const walk = (s: Shape, dx: number, dy: number, size: number, anchor: string) => {
    const move = s.attrs.transform
    if (move) {
      const m = new RegExp(`^translate\\(\\s*(${number})(?:[\\s,]+(${number}))?\\s*\\)$`).exec(move.trim())
      if (!m) return
      dx += Number(m[1])
      dy += Number(m[2] ?? 0)
    }
    size = parseFloat(s.attrs['font-size'] ?? '') || size
    anchor = s.attrs['text-anchor'] ?? anchor
    if (s.tag !== 'text') {
      for (const c of s.children) if (typeof c !== 'string') walk(c, dx, dy, size, anchor)
      return
    }
    const lines = s.children.filter((c): c is Shape => typeof c !== 'string' && !!(c.attrs.dy || c.attrs.y))
    const text = flat(s)
    // Several lines or shifted letters: too fiddly to measure without a page.
    if (!text || lines.length) return
    const w = text.length * size * 0.52
    const x = parseFloat(s.attrs.x ?? '0') + dx - (anchor === 'middle' ? w / 2 : anchor === 'end' ? w : 0)
    const y = parseFloat(s.attrs.y ?? '0') + dy
    const base = s.attrs['dominant-baseline']
    const up = base === 'middle' || base === 'central' ? 0.5 : base === 'hanging' ? 0.1 : 0.8
    found.push({ text, x, y: y - size * up, w, h: size })
  }
  for (const s of sketch.shapes) walk(s, 0, 0, 16, 'start')
  return found
}

// ---------------------------------------------------------------------------
// Graphs
// ---------------------------------------------------------------------------

const functions: Record<string, [number, (...n: number[]) => number]> = {
  sin: [1, Math.sin],
  cos: [1, Math.cos],
  tan: [1, Math.tan],
  asin: [1, Math.asin],
  acos: [1, Math.acos],
  atan: [1, Math.atan],
  sinh: [1, Math.sinh],
  cosh: [1, Math.cosh],
  tanh: [1, Math.tanh],
  exp: [1, Math.exp],
  ln: [1, Math.log],
  log: [1, Math.log10],
  log2: [1, Math.log2],
  sqrt: [1, Math.sqrt],
  abs: [1, Math.abs],
  sign: [1, Math.sign],
  floor: [1, Math.floor],
  ceil: [1, Math.ceil],
  round: [1, Math.round],
  min: [2, Math.min],
  max: [2, Math.max],
  mod: [2, (a, b) => ((a % b) + b) % b],
  if: [3, (when, yes, no) => (when ? yes : no)],
}
const constants: Record<string, number> = { pi: Math.PI, e: Math.E }

// Values a formula may use besides x, by name.
export type Values = Record<string, number>
export const isTaken = (name: string) =>
  [name, name.toLowerCase()].some(
    (n) => n === 'x' || Object.hasOwn(constants, n) || Object.hasOwn(functions, n),
  )

// Reads a formula in x and the names given. Nothing in it is ever run as code.
export function formula(
  source: string,
  names: readonly string[] = [],
): (x: number, values?: Values) => number {
  let values: Values = {}
  if (source.length > 300) throw Error('A formula is too long.')
  const text = source
    .replace(/\*\*/g, '^')
    .replace(/[×·]/g, '*')
    .replace(/÷/g, '/')
    .replace(/[−–]/g, '-')
    .replace(/π/g, 'pi')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
  const tokens = text.match(/\d+\.?\d*(?:e[-+]?\d+)?|\.\d+(?:e[-+]?\d+)?|[a-z]+\d*|<=|>=|\S/gi) ?? []
  let at = 0
  type Part = (x: number) => number
  const bad = () =>
    Error(`The formula "${source.trim().slice(0, 80)}" can't be read near "${tokens[at] ?? 'its end'}".`)
  const take = (t: string) => tokens[at] === t && !!++at
  const need = (t: string) => {
    if (!take(t)) throw bad()
  }
  const compare = (): Part => {
    const a = sum()
    const sign = tokens[at]
    if (!['<', '>', '<=', '>='].includes(sign)) return a
    at++
    const b = sum()
    return (x) => {
      const [p, q] = [a(x), b(x)]
      return Number(sign === '<' ? p < q : sign === '>' ? p > q : sign === '<=' ? p <= q : p >= q)
    }
  }
  const sum = (): Part => {
    let a = product()
    for (;;) {
      const [left, minus] = [a, tokens[at] === '-']
      if (!take('+') && !take('-')) return a
      const b = product()
      a = minus ? (x) => left(x) - b(x) : (x) => left(x) + b(x)
    }
  }
  const product = (): Part => {
    let a = signed()
    for (;;) {
      const left = a
      if (take('*')) {
        const b = signed()
        a = (x) => left(x) * b(x)
      } else if (take('/')) {
        const b = signed()
        a = (x) => left(x) / b(x)
      } else if (/^[a-z(]/i.test(tokens[at] ?? '')) {
        const b = power()
        a = (x) => left(x) * b(x)
      } else return a
    }
  }
  const signed = (): Part => {
    if (take('-')) {
      const a = signed()
      return (x) => -a(x)
    }
    return take('+') ? signed() : power()
  }
  const power = (): Part => {
    const a = atom()
    if (!take('^')) return a
    const b = signed()
    return (x) => a(x) ** b(x)
  }
  const atom = (): Part => {
    const t = tokens[at]
    if (t === undefined) throw bad()
    if (/^[\d.]/.test(t)) {
      const n = Number(t)
      if (!Number.isFinite(n)) throw bad()
      at++
      return () => n
    }
    if (take('(')) {
      const a = compare()
      need(')')
      return a
    }
    if (names.includes(t)) {
      at++
      return () => values[t]
    }
    const name = t.toLowerCase()
    if (name === 'x') {
      at++
      return (x) => x
    }
    if (Object.hasOwn(constants, name)) {
      at++
      return () => constants[name]
    }
    if (!Object.hasOwn(functions, name)) throw bad()
    at++
    const [count, run] = functions[name]
    need('(')
    const parts = [compare()]
    while (take(',')) parts.push(compare())
    need(')')
    if (count > 1 ? parts.length < count || (count === 3 && parts.length > 3) : parts.length !== 1)
      throw bad()
    return (x) => run(...parts.map((p) => p(x)))
  }
  const all = compare()
  if (at < tokens.length) throw bad()
  return (x, given = {}) => {
    values = given
    return all(x)
  }
}

export const samples = 320
// With values, the graph belongs to a demo. It is drawn again for each change, so
// a curve may leave the picture for a while and the axes may not move.
export function readGraph(source: string, values?: Values): Graph {
  if (source.length > maxDrawing) throw Error('It is too long.')
  const graph: Graph = {
    title: '',
    x: { label: '', from: NaN, to: NaN },
    y: { label: '', from: NaN, to: NaN },
    curves: [],
    points: [],
    marks: [],
  }
  const names = Object.keys(values ?? {})
  const read = (s: string) => {
    const f = formula(s, names)
    return (x: number) => f(x, values)
  }
  const value = (s: string) => {
    const n = read(s)(NaN)
    if (!Number.isFinite(n)) throw Error(`"${s.trim().slice(0, 40)}" is not a number.`)
    return n
  }
  for (const line of source.split('\n')) {
    if (!line.trim()) continue
    const m = /^\s*(title|x|y|curve|points|mark)\b[ \t]*([^:]*):(.*)$/i.exec(line)
    if (!m)
      throw Error(
        `The line "${line.trim().slice(0, 60)}" must start with title:, x:, y:, curve, points or mark.`,
      )
    const kind = m[1].toLowerCase()
    const name = m[2].trim().slice(0, 60)
    const rest = m[3].trim()
    if (kind === 'title') graph.title = rest.slice(0, 300)
    else if (kind === 'x' || kind === 'y') {
      const range = /^(.*?)[,;]?\s*(?:from\s+)?([^\s,;]+)\s+to\s+([^\s,;]+)$/i.exec(rest)
      graph[kind].label = (range ? range[1] : rest).trim().slice(0, 80)
      if (range) {
        graph[kind].from = value(range[2])
        graph[kind].to = value(range[3])
        if (graph[kind].from >= graph[kind].to) throw Error(`The ${kind} range must go up.`)
      }
    } else if (kind === 'curve')
      graph.curves.push({ name, at: read(rest.replace(/^(?:y|f\s*\(\s*x\s*\))\s*=/i, '')) })
    else if (kind === 'points') {
      const at = [...rest.matchAll(/\(\s*([^(),]+),\s*([^(),]+)\)/g)].map(
        (p) => [value(p[1]), value(p[2])] as [number, number],
      )
      if (!at.length || at.length > 100) throw Error('Write points as (1, 2) (3, 4), at most 100.')
      graph.points.push({ name, at })
    } else graph.marks.push({ name, x: value(rest) })
  }
  const series = graph.curves.length + graph.points.length
  if (!series) throw Error('It has no curve or points.')
  if (series > maxSeries) throw Error(`It has ${series} curves and point sets. Use at most ${maxSeries}.`)
  const { x, y } = graph
  if (values) {
    if (![x.from, y.from].every(Number.isFinite))
      throw Error('In a demo both x: and y: need a range, such as "y: Speed (m/s), 0 to 5".')
    return graph
  }
  const dots = graph.points.flatMap((p) => p.at)
  if (!Number.isFinite(x.from)) {
    if (graph.curves.length || dots.length < 2)
      throw Error('The x line needs a range, such as "x: Time (s), 0 to 10".')
    x.from = Math.min(...dots.map((p) => p[0]))
    x.to = Math.max(...dots.map((p) => p[0]))
    if (x.from === x.to) throw Error('All points have the same x.')
  }
  const seen = graph.curves.map((c) => sample(c, x.from, x.to).map((p) => p[1]))
  if (seen.some((values) => !values.some(Number.isFinite)))
    throw Error('A curve has no values in the x range.')
  if (!Number.isFinite(y.from)) {
    const all = [...seen.flat().filter(Number.isFinite), ...dots.map((p) => p[1])]
    const [low, high] = [Math.min(...all), Math.max(...all)]
    const pad = (high - low) * 0.08 || Math.abs(high) * 0.1 || 1
    // Room below zero would suggest values there.
    y.from = low >= 0 && low < pad ? 0 : low - pad
    y.to = high + pad
  } else if (
    !seen.every((values) => values.some((v) => v >= y.from && v <= y.to)) ||
    (dots.length && !dots.some((p) => p[1] >= y.from && p[1] <= y.to))
  )
    throw Error('A curve lies outside the y range.')
  return graph
}
export const sample = (c: Curve, from: number, to: number): [number, number][] =>
  Array.from({ length: samples + 1 }, (_, i) => {
    const x = from + ((to - from) * i) / samples
    return [x, c.at(x)]
  })

export function ticks(from: number, to: number, wanted: number): number[] {
  const rough = (to - from) / wanted
  const size = 10 ** Math.floor(Math.log10(rough))
  const step = size * ([1, 2, 5, 10].find((n) => n * size >= rough) ?? 10)
  const out: number[] = []
  for (let n = Math.ceil(from / step - 1e-9); n * step <= to + step * 1e-9; n++)
    out.push(Number((n * step).toPrecision(12)))
  return out
}

// ---------------------------------------------------------------------------
// For the service
// ---------------------------------------------------------------------------

// What is wrong with the drawings in a text, worded for the model that made them.
export function checkDrawings(text: string): string[] {
  const found: string[] = []
  const all = drawingsIn(text)
  if (all.length > maxDrawings) found.push(`There are ${all.length} drawings together. Use one.`)
  for (const b of all) {
    try {
      if (b.kind === 'demo') found.push(...checkDemo(b.source))
      else if (b.kind === 'graph') {
        if (!readGraph(b.source).title) found.push('The graph has no title: line.')
      } else {
        const sketch = readSketch(b.source)
        if (!sketch.title) found.push('The drawing has no <title> saying what it shows.')
        found.push(...checkLabels(sketch))
      }
    } catch (err) {
      const what = { svg: 'drawing', graph: 'graph', demo: 'demo' }[b.kind]
      found.push(`The ${what} can't be shown. ${(err as Error).message}`)
    }
  }
  return found
}

// Labels that leave the picture or cover each other.
export function checkLabels(sketch: Sketch): string[] {
  const found: string[] = []
  const texts = labels(sketch)
  const [left, top, width, height] = sketch.box
  const out = texts.find(
    (t) =>
      t.x < left - t.h || t.y < top - t.h || t.x + t.w > left + width + t.h || t.y + t.h > top + height + t.h,
  )
  if (out) found.push(`In the drawing, the label "${out.text.slice(0, 40)}" runs off the edge.`)
  for (const [i, a] of texts.entries()) {
    const hit = texts.slice(i + 1).find((c) => {
      const w = Math.min(a.x + a.w, c.x + c.w) - Math.max(a.x, c.x)
      const h = Math.min(a.y + a.h, c.y + c.h) - Math.max(a.y, c.y)
      return w > 0 && h > 0 && w * h > 0.2 * Math.min(a.w * a.h, c.w * c.h)
    })
    if (!hit) continue
    found.push(`In the drawing, the labels "${a.text.slice(0, 40)}" and "${hit.text.slice(0, 40)}" overlap.`)
    break
  }
  return found
}

// A drawing in words, for the record that later prompts carry.
export const describeDrawings = (text: string) =>
  replaceDrawings(text, (b) => {
    if (b.kind === 'graph')
      return `[Graph. ${b.source
        .replace(/\s*\n\s*/g, '; ')
        .trim()
        .slice(0, 700)}]`
    try {
      if (b.kind === 'demo') return describeDemo(b.source)
      const sketch = readSketch(b.source)
      const names = labels(sketch).map((l) => l.text)
      return `[Drawing: ${sketch.title}${names.length ? ' Labels: ' + names.join(', ').slice(0, 300) : ''}]`
    } catch {
      return '[A drawing that could not be shown]'
    }
  })
