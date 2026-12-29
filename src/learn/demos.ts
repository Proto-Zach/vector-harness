// Demos: a sketch, a graph or both, with sliders the learner moves. The tutor
// writes formulas, never code. For each position of the sliders the formulas
// give plain numbers, and the result goes through the same readers as any other
// drawing (drawing.ts).
import {
  checkLabels,
  formula,
  isTaken,
  maxDrawing,
  readGraph,
  readSketch,
  type Graph,
  type Shape,
  type Sketch,
  type Values,
} from './drawing.js'

export type Slider = { name: string; label: string; from: number; to: number; start: number; step: number }
export type Demo = {
  title: string
  sliders: Slider[]
  // Runs by itself while the demo plays, at so many units a second.
  play?: Slider & { speed: number }
  start: Values
  // Throws where a formula has no value. The window then keeps what it showed.
  at: (moved: Values) => { shown: { label: string; value: number }[]; sketch?: Sketch; graph?: Graph }
}

const maxSliders = 3
const maxShown = 4

const constant = (s: string) => {
  const n = formula(s)(NaN)
  if (!Number.isFinite(n)) throw Error(`"${s.trim().slice(0, 40)}" is not a number.`)
  return n
}

function readSlider(label: string, name: string, rest: string, playing: boolean): Slider {
  const m = /^(\S+)\s+to\s+([^\s,;]+)(.*)$/i.exec(rest)
  if (!m) throw Error(`The line for "${name}" needs a range, such as "1 to 10, start 2".`)
  const [from, to] = [constant(m[1]), constant(m[2])]
  if (from >= to) throw Error(`The range of "${name}" must go up.`)
  const option = (word: string) => {
    const found = new RegExp(`\\b${word}\\s*[:=]?\\s*([^\\s,;]+)`, 'i').exec(m[3])
    return found ? constant(found[1]) : undefined
  }
  const step = option('step') ?? 10 ** Math.floor(Math.log10((to - from) / 50))
  if (!(step > 0) || step > to - from) throw Error(`The step of "${name}" doesn't fit its range.`)
  const start = option('start') ?? (playing ? from : from + Math.round((to - from) / 2 / step) * step)
  if (start < from || start > to) throw Error(`The start of "${name}" is outside its range.`)
  return { name, label: label || name, from, to, start, step }
}

const short = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3, useGrouping: false })

// {formula} in markup, read once and filled in for each position.
function readTemplate(markup: string, names: string[]) {
  const parts: (string | { at: (x: number, v?: Values) => number; text: boolean; source: string })[] = []
  let from = 0
  for (const m of markup.matchAll(/\{([^{}]*)\}/g)) {
    parts.push(markup.slice(from, m.index))
    const before = markup.slice(0, m.index)
    parts.push({
      at: formula(m[1], names),
      text: before.lastIndexOf('>') > before.lastIndexOf('<'),
      source: m[1].trim(),
    })
    from = m.index + m[0].length
  }
  parts.push(markup.slice(from))
  if (parts.length === 1)
    throw Error('Nothing in the sketch changes. Put formulas in braces, such as cx="{40+20*m}".')
  return (values: Values) =>
    readSketch(
      parts
        .map((p) => {
          if (typeof p === 'string') return p
          const n = p.at(NaN, values)
          if (!Number.isFinite(n)) throw Error(`{${p.source.slice(0, 60)}} has no value${where(values)}.`)
          return p.text ? short.format(n) : String(Math.round(n * 100) / 100)
        })
        .join(''),
    )
}
const where = (values: Values) =>
  ' when ' +
  Object.entries(values)
    .map(([name, n]) => `${name} is ${short.format(n)}`)
    .join(', ')

export function readDemo(source: string): Demo {
  if (source.length > maxDrawing) throw Error(`It is too long. Keep it under ${maxDrawing} characters.`)
  const markup = /<svg[\s>][\s\S]*<\/svg>/i.exec(source)?.[0]
  let title = ''
  const sliders: Slider[] = []
  let play: Demo['play']
  const lets: { name: string; at: ReturnType<typeof formula> }[] = []
  const shows: { label: string; at: ReturnType<typeof formula> }[] = []
  const graph: string[] = []
  const names: string[] = []
  const name = (n: string) => {
    if (!/^[a-z]+\d*$/i.test(n))
      throw Error(`"${n.slice(0, 40)}" can't be a name. Use letters, such as m or v0.`)
    if (isTaken(n)) throw Error(`"${n}" already means something in formulas. Choose another name.`)
    if (names.includes(n)) throw Error(`"${n}" is given twice.`)
    names.push(n)
    return n
  }
  for (const line of (markup ? source.replace(markup, '') : source).split('\n')) {
    if (!line.trim()) continue
    const m = /^\s*(title|slider|play|let|show|x|y|curve|points|mark)\b[ \t]*([^:]*):(.*)$/i.exec(line)
    if (!m)
      throw Error(
        `The line "${line.trim().slice(0, 60)}" must start with title:, slider, play, let, show, x:, y:, curve, points or mark.`,
      )
    const kind = m[1].toLowerCase()
    const about = m[2].trim().slice(0, 80)
    const rest = m[3].trim()
    if (kind === 'title') title = rest.slice(0, 300)
    else if (kind === 'slider' || kind === 'play') {
      // The last word is the name: "slider Mass (kg) m: 1 to 10".
      const [, label, last] = /^(.*?)\s*(\S*)$/.exec(about)!
      const slider = readSlider(label, name(last), rest, kind === 'play')
      if (kind === 'slider') sliders.push(slider)
      else if (play) throw Error('It has two play lines. Use one.')
      else {
        const span = slider.to - slider.from
        // One unit a second, unless that would be a blink or a long wait.
        play = { ...slider, speed: span >= 2 && span <= 30 ? 1 : span / 8 }
      }
    } else if (kind === 'let') {
      const at = formula(rest, names)
      lets.push({ name: name(about), at })
    } else if (kind === 'show') shows.push({ label: about, at: formula(rest, names) })
    else graph.push(line)
  }
  if (!sliders.length && !play) throw Error('It has no slider. Without one, use a graph or an svg block.')
  if (sliders.length > maxSliders) throw Error(`It has ${sliders.length} sliders. Use at most ${maxSliders}.`)
  if (shows.length > maxShown) throw Error(`It has ${shows.length} show lines. Use at most ${maxShown}.`)
  if (!markup && !graph.length) throw Error('It needs an <svg> or the lines of a graph.')
  const fill = markup && readTemplate(markup, names)
  const text = graph.join('\n')
  return {
    title,
    sliders,
    play,
    start: Object.fromEntries([...sliders, ...(play ? [play] : [])].map((s) => [s.name, s.start])),
    at(moved) {
      const values = { ...moved }
      for (const l of lets) values[l.name] = l.at(NaN, values)
      return {
        shown: shows.map((s) => ({ label: s.label, value: s.at(NaN, values) })),
        ...(fill && { sketch: fill(values) }),
        ...(text && { graph: readGraph(text, values) }),
      }
    },
  }
}

// How far shapes reach. Turned and scaled ones and paths are left out.
function reaches(sketch: Sketch) {
  const xs: number[] = [],
    ys: number[] = []
  const walk = (s: Shape, dx: number, dy: number) => {
    const move = s.attrs.transform
    if (move) {
      const m = /^translate\(\s*([-\d.]+)(?:[\s,]+([-\d.]+))?\s*\)$/.exec(move.trim())
      if (!m) return
      dx += Number(m[1])
      dy += Number(m[2] ?? 0)
    }
    const n = (key: string) => parseFloat(s.attrs[key] ?? '0')
    const add = (x: number, y: number) => void (xs.push(x + dx), ys.push(y + dy))
    if (s.tag === 'line') (add(n('x1'), n('y1')), add(n('x2'), n('y2')))
    if (s.tag === 'rect') (add(n('x'), n('y')), add(n('x') + n('width'), n('y') + n('height')))
    if (s.tag === 'circle') (add(n('cx') - n('r'), n('cy') - n('r')), add(n('cx') + n('r'), n('cy') + n('r')))
    if (s.tag === 'polyline' || s.tag === 'polygon') {
      const all = (s.attrs.points ?? '').match(/-?[\d.]+/g)?.map(Number) ?? []
      for (let i = 0; i + 1 < all.length; i += 2) add(all[i], all[i + 1])
    }
    for (const c of s.children) if (typeof c !== 'string') walk(c, dx, dy)
  }
  for (const s of sketch.shapes) walk(s, 0, 0)
  return { xs, ys }
}

// Tries the start and the ends of every slider.
export function checkDemo(source: string): string[] {
  const demo = readDemo(source)
  const found = demo.title ? [] : ['The demo has no title: line.']
  const moving = [...demo.sliders, ...(demo.play ? [demo.play] : [])]
  let tries: Values[] = [{}]
  for (const s of moving)
    tries = tries.flatMap((v) => [...new Set([s.start, s.from, s.to])].map((n) => ({ ...v, [s.name]: n })))
  const pictures = new Set<string>()
  let drawn = false
  for (const values of tries) {
    const { shown, sketch, graph } = demo.at(values)
    const lost = shown.find((s) => !Number.isFinite(s.value))
    if (lost) throw Error(`"${lost.label}" has no value${where(values)}.`)
    const lines = (graph?.curves ?? []).map((c) =>
      Array.from({ length: 41 }, (_, i) => c.at(graph!.x.from + ((graph!.x.to - graph!.x.from) * i) / 40)),
    )
    pictures.add(JSON.stringify([sketch, lines, graph?.marks, graph?.points, shown]))
    if (values === tries[0] && graph)
      for (const [i, line] of lines.entries())
        if (!line.some((n) => n >= graph.y.from && n <= graph.y.to))
          throw Error(`At the start the curve "${graph.curves[i].name}" lies outside the y range.`)
    if (!sketch || drawn) continue
    if (!sketch.title && !demo.title) found.push('The sketch has no title.')
    const [x, y, w, h] = sketch.box
    const { xs, ys } = reaches(sketch)
    const off = (all: number[], from: number, size: number) =>
      all.some((n) => n < from - size * 0.06 || n > from + size * 1.06)
    const wrong = checkLabels(sketch)
    if (off(xs, x, w) || off(ys, y, h)) wrong.push('Part of the sketch leaves the picture.')
    // One bad position is enough to correct.
    if (wrong.length) drawn = true
    found.push(...wrong.map((p) => p.replace(/\.$/, `${where(values)}.`)))
  }
  if (pictures.size < 2) found.push('Moving the sliders changes nothing in the demo.')
  return found
}

export function describeDemo(source: string): string {
  const demo = readDemo(source)
  const moving = [...demo.sliders, ...(demo.play ? [demo.play] : [])]
  const controls = moving.map((s) => `${s.label} from ${short.format(s.from)} to ${short.format(s.to)}`)
  const shown = demo.at(demo.start).shown.map((s) => s.label)
  return `[Interactive demo: ${demo.title} The learner can change ${controls.join('; ')}.${shown.length ? ' It shows ' + shown.join(', ') + '.' : ''}]`
}
