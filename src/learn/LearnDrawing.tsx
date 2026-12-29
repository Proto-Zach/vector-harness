// Draws the sketches and graphs that drawing.ts has read from tutor text.
import { createElement, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { readDemo } from './demos.js'
import { DemoView } from './LearnDemo.js'
import {
  colors,
  readGraph,
  readSketch,
  sample,
  ticks,
  type Block,
  type Graph,
  type Shape,
  type Sketch,
} from './drawing.js'

const ink = (name: string) => (name === 'none' ? 'none' : `var(--draw-${name})`)
const series = ['blue', 'orange', 'green', 'yellow']
const camel = (name: string) => name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())

export function Drawing({ kind, source }: Block) {
  const read = useMemo(() => {
    try {
      if (kind === 'demo') return { demo: readDemo(source) }
      return kind === 'graph' ? { graph: readGraph(source) } : { sketch: readSketch(source) }
    } catch {
      return {}
    }
  }, [kind, source])
  const title = (read.graph ?? read.sketch ?? read.demo)?.title
  return (
    <figure className="learn-drawing">
      {read.graph ? (
        <GraphView graph={read.graph} />
      ) : read.sketch ? (
        <SketchView sketch={read.sketch} />
      ) : read.demo ? (
        <DemoView demo={read.demo} />
      ) : (
        <small>There was a drawing here, but it couldn’t be shown.</small>
      )}
      {title && <figcaption>{title}</figcaption>}
    </figure>
  )
}

function shape(s: Shape | string, key: number, arrow: string): any {
  if (typeof s === 'string') return s
  const props: Record<string, unknown> = { key }
  for (const [name, value] of Object.entries(s.attrs)) {
    if (name === 'fill' || name === 'stroke') props[name] = ink(value)
    else if (name.startsWith('marker-')) {
      if (s.attrs.stroke && s.attrs.stroke !== 'none') props[camel(name)] = `url(#${arrow}${s.attrs.stroke})`
    } else props[camel(name)] = value
  }
  return createElement(s.tag, props, ...s.children.map((c, i) => shape(c, i, arrow)))
}

// still: the frame stays as it is, because the shapes in it move.
export function SketchView({ sketch, still }: { sketch: Sketch; still?: boolean }) {
  const arrow = 'draw' + useId().replace(/\W/g, '') + '-'
  const content = useRef<SVGGElement>(null)
  const [box, setBox] = useState(sketch.box)
  // Models misjudge how wide a label gets, so nothing may be cut off.
  useLayoutEffect(() => {
    if (still) return
    const b = content.current!.getBBox()
    const [x, y, w, h] = sketch.box
    const left = Math.max(x - w / 2, Math.min(x, b.x - 4)),
      top = Math.max(y - h / 2, Math.min(y, b.y - 4))
    const right = Math.min(x + w * 1.5, Math.max(x + w, b.x + b.width + 4)),
      bottom = Math.min(y + h * 1.5, Math.max(y + h, b.y + b.height + 4))
    setBox([left, top, right - left, bottom - top])
  }, [sketch, still])
  return (
    <svg
      role="img"
      aria-label={sketch.title || 'Drawing'}
      viewBox={(still ? sketch.box : box).join(' ')}
      // About 480 wide is asked for; other sizes still fill the column.
      style={{ maxWidth: 560, maxHeight: 460 }}
      fontSize={16}
    >
      <defs>
        {colors.map((name) => (
          <marker
            key={name}
            id={arrow + name}
            viewBox="0 0 10 10"
            refX={8}
            refY={5}
            markerWidth={11}
            markerHeight={11}
            markerUnits="userSpaceOnUse"
            orient="auto-start-reverse"
          >
            <path d="M0 0 10 5 0 10z" fill={ink(name)} />
          </marker>
        ))}
      </defs>
      <g ref={content} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        {sketch.shapes.map((s, i) => shape(s, i, arrow))}
      </g>
    </svg>
  )
}

const plain = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4 })
const small = new Intl.NumberFormat('en-US', { notation: 'scientific', maximumSignificantDigits: 3 })
export const say = (n: number) => (n && (Math.abs(n) >= 1e6 || Math.abs(n) < 1e-3) ? small : plain).format(n)

export function GraphView({ graph }: { graph: Graph }) {
  const { x, y, curves, points, marks } = graph
  const frame = useRef<HTMLDivElement>(null)
  const clip = 'draw' + useId().replace(/\W/g, '')
  const [width, setWidth] = useState(560)
  const [at, setAt] = useState<number>()
  useLayoutEffect(() => {
    const measure = () => setWidth(Math.max(240, Math.min(620, frame.current!.clientWidth)))
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(frame.current!)
    return () => watch.disconnect()
  }, [])
  const height = Math.round(Math.max(200, Math.min(300, width * 0.52)))
  const ys = ticks(y.from, y.to, 5),
    xs = ticks(x.from, x.to, width < 400 ? 4 : 8)
  const left = 14 + Math.max(...ys.map((n) => say(n).length)) * 7,
    right = 14,
    top = marks.length ? 24 : 10,
    bottom = 26
  const px = (v: number) => left + ((v - x.from) / (x.to - x.from)) * (width - left - right)
  const py = (v: number) => top + (1 - (v - y.from) / (y.to - y.from)) * (height - top - bottom)
  const lines = useMemo(() => curves.map((c) => sample(c, x.from, x.to)), [graph])
  const trace = (line: [number, number][]) => {
    let d = '',
      last = NaN
    const side = (v: number) => (v > y.to ? 1 : v < y.from ? -1 : 0)
    for (const [a, b] of line) {
      // Lift the pen at a gap, and where the curve jumps past the whole graph.
      const jump = !Number.isFinite(last) || side(last) * side(b) < 0
      if (Number.isFinite(b)) {
        // Far outside values would overflow the path.
        const near = Math.max(y.from - 9 * (y.to - y.from), Math.min(y.to + 9 * (y.to - y.from), b))
        d += (jump ? 'M' : 'L') + px(a).toFixed(1) + ' ' + py(near).toFixed(1)
      }
      last = b
    }
    return d
  }
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const v =
      x.from +
      ((((e.clientX - box.left) / box.width) * width - left) / (width - left - right)) * (x.to - x.from)
    setAt(v < x.from || v > x.to ? undefined : v)
  }
  const names = [...curves, ...points].map((s) => s.name)
  return (
    <div className="learn-chart" ref={frame}>
      {y.label && <small>{y.label}</small>}
      <svg
        role="img"
        aria-label={[graph.title, names.filter(Boolean).join(', ')].filter(Boolean).join('. ') || 'Graph'}
        viewBox={`0 0 ${width} ${height}`}
        style={{ maxWidth: 620 }}
        onPointerMove={move}
        onPointerDown={move}
        onPointerLeave={() => setAt(undefined)}
      >
        <clipPath id={clip}>
          <rect x={left} y={top - 2} width={width - left - right} height={height - top - bottom + 4} />
        </clipPath>
        {ys.map((v) => (
          <g key={v}>
            <line x1={left} x2={width - right} y1={py(v)} y2={py(v)} stroke={ink('faint')} />
            <text x={left - 8} y={py(v)} textAnchor="end" dominantBaseline="central">
              {say(v)}
            </text>
          </g>
        ))}
        {xs.map((v) => (
          <text key={v} x={px(v)} y={height - 8} textAnchor="middle">
            {say(v)}
          </text>
        ))}
        <line x1={left} x2={width - right} y1={height - bottom} y2={height - bottom} stroke={ink('soft')} />
        {marks
          .filter((m) => m.x >= x.from && m.x <= x.to)
          .map((m, i) => {
            const end = px(m.x) > width * 0.7 ? 'end' : px(m.x) < width * 0.3 ? 'start' : 'middle'
            return (
              <g key={i}>
                <line
                  x1={px(m.x)}
                  x2={px(m.x)}
                  y1={top}
                  y2={height - bottom}
                  stroke={ink('soft')}
                  strokeDasharray="4 4"
                />
                <text x={px(m.x)} y={14} textAnchor={end}>
                  {m.name}
                </text>
              </g>
            )
          })}
        <g clipPath={`url(#${clip})`} fill="none" strokeWidth={2} strokeLinejoin="round">
          {lines.map((line, i) => (
            <path key={i} d={trace(line)} stroke={ink(series[i])} />
          ))}
          {points.map((p, i) =>
            p.at.map(([a, b], n) => (
              <circle
                key={i + ' ' + n}
                cx={px(a)}
                cy={py(b)}
                r={4.5}
                fill={ink(series[curves.length + i])}
                stroke={ink('paper')}
              />
            )),
          )}
        </g>
        {at !== undefined && curves.length > 0 && (
          <g clipPath={`url(#${clip})`}>
            <line x1={px(at)} x2={px(at)} y1={top} y2={height - bottom} stroke={ink('soft')} />
            {curves.map((c, i) => {
              const v = c.at(at)
              return Number.isFinite(v) ? (
                <circle
                  key={i}
                  cx={px(at)}
                  cy={py(v)}
                  r={4}
                  fill={ink(series[i])}
                  stroke={ink('paper')}
                  strokeWidth={2}
                />
              ) : null
            })}
          </g>
        )}
      </svg>
      {x.label && <small className="learn-chart-x">{x.label}</small>}
      {(names.length > 1 || curves.length > 0) && (
        <ul>
          {names.map((name, i) => (
            <li key={i}>
              <i className={i < curves.length ? 'line' : ''} style={{ background: ink(series[i]) }} />
              {name || (i < curves.length ? 'Curve' : 'Points')}
              {/* Keeps its room, so reading the graph doesn't move the page. */}
              {i < curves.length && <b>{at !== undefined && say(curves[i].at(at))}</b>}
            </li>
          ))}
          {curves.length > 0 && <li className="at">{at !== undefined && 'at ' + say(at)}</li>}
        </ul>
      )}
    </div>
  )
}
