// The 2D sketch editor: draw on a plane or face, tie the geometry down with
// constraints and dimensions, drag what is still free. It works on a copy;
// Finish hands the sketch back to the feature form. Solving runs in the CAD
// worker, the same code that builds the part.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Circle, Minus, MousePointer2, Redo2, Spline, Square, Trash2, Undo2, X } from 'lucide-react'
import { evaluate, type Expr, type Sketch, type SketchConstraint, type SketchEntity } from '../../cad/doc.js'
import { axes, type P2, type Solution } from '../../cad/sketch.js'
import { IconBtn } from '../../ui-base.js'
import { ErrorNote } from '../../ui-kit.js'
import {
  constraintLabels,
  dimensional,
  heart,
  layout,
  measured,
  newId,
  offers,
  outline,
  toDrawn,
  without,
  type Drawn,
  type Offer,
} from './drawn.js'

export type Solved = Solution & { open?: string; shapes: number }
export type SketchSolve = (s: Drawn, drag?: { point: string; to: P2 }) => Promise<Solved>
// An edge of the part seen from the sketch plane; near ones lie in the plane.
export type Backdrop = { path: P2[]; near: boolean }
type Tool = 'select' | 'line' | 'rect' | 'circle' | 'arc'
type Spot = { at: P2; id?: string; on?: string; level?: 'horizontal' | 'vertical' }

const toolList: [Tool, string, typeof Minus, string][] = [
  ['select', 'Select and drag', MousePointer2, 's'],
  ['line', 'Line', Minus, 'l'],
  ['rect', 'Rectangle', Square, 'r'],
  ['circle', 'Circle', Circle, 'c'],
  ['arc', 'Arc: start, end, bulge', Spline, 'a'],
]
const marks: Partial<Record<SketchConstraint['type'], string>> = {
  horizontal: 'H',
  vertical: 'V',
  parallel: '∥',
  perpendicular: '⟂',
  tangent: 'T',
  equal: '=',
  coincident: '•',
  on: '⊙',
  midpoint: 'M',
  concentric: '◎',
  symmetric: '⋈',
  fix: '⚓',
}
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1])
function nearest(p: P2, path: P2[]) {
  let best = { at: path[0], d: Infinity }
  for (let k = 1; k < path.length; k++) {
    const [a, b] = [path[k - 1], path[k]]
    const l = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1e-12
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / l))
    const at: P2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    const d = dist(p, at)
    if (d < best.d) best = { at, d }
  }
  return best
}
// The centre of the circle through three points.
function around(a: P2, b: P2, c: P2): P2 | undefined {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
  if (Math.abs(d) < 1e-9) return
  const [x, y, z] = [a, b, c].map((p) => p[0] ** 2 + p[1] ** 2)
  return [
    (x * (b[1] - c[1]) + y * (c[1] - a[1]) + z * (a[1] - b[1])) / d,
    (x * (c[0] - b[0]) + y * (a[0] - c[0]) + z * (b[0] - a[0])) / d,
  ]
}
const settle = (s: Drawn, r: Solution): Drawn => ({
  ...s,
  points: r.points,
  entities: s.entities.map((e) => (e.type === 'circle' && r.radii[e.id] ? { ...e, r: r.radii[e.id] } : e)),
})

export function Sketcher({
  sketch,
  params,
  backdrop,
  solve,
  onDone,
  onCancel,
}: {
  sketch: Sketch
  params: Record<string, number>
  backdrop: Backdrop[]
  solve: SketchSolve
  onDone: (s: Drawn) => void
  onCancel: () => void
}) {
  const [s, setS] = useState<Drawn>(() => toDrawn(sketch, (x) => evaluate(x, params)))
  const live = useRef(s)
  const [past, setPast] = useState<Drawn[]>([])
  const [future, setFuture] = useState<Drawn[]>([])
  const [info, setInfo] = useState<Solved>()
  const [error, setError] = useState('')
  const [tool, setTool] = useState<Tool>('select')
  const [picked, setPicked] = useState<string[]>([])
  const [hover, setHover] = useState<string>()
  const [spots, setSpots] = useState<Spot[]>([])
  const [cursor, setCursor] = useState<Spot>()
  const [asking, setAsking] = useState<{ offer?: Offer; id?: string; text: string; at: P2 }>()
  const [size, setSize] = useState<P2>([600, 400])
  const [view, setView] = useState({ x: 300, y: 200, k: 6 })
  const root = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const press = useRef<{
    at: P2
    id?: string
    pan?: { x: number; y: number }
    moved?: boolean
    before?: Drawn
  }>(undefined)

  // ---- Changing the sketch
  const show = (next: Drawn) => {
    live.current = next
    setS(next)
  }
  // Shows an edit at once, then lets the solver settle or refuse it.
  const change = (next: Drawn, added?: string) => {
    const before = live.current
    show(next)
    setError('')
    setPast((p) => [...p.slice(-99), before])
    setFuture([])
    solve(next).then(
      (r) => {
        if (live.current !== next) return
        const idle = added && r.redundant.includes(added)
        if (r.problem || idle) {
          setError(
            idle
              ? 'The sketch already follows from its other constraints, so this one was left out.'
              : r.problem!,
          )
          setPast((p) => p.slice(0, -1))
          return show(before)
        }
        setInfo(r)
        show(settle(next, r))
      },
      (e) => {
        setError((e as Error).message)
        if (live.current === next) (setPast((p) => p.slice(0, -1)), show(before))
      },
    )
  }
  const step = (from: Drawn[], setFrom: typeof setPast, setTo: typeof setPast) => {
    const last = from.at(-1)
    if (!last) return
    setFrom(from.slice(0, -1))
    setTo((t) => [...t, live.current])
    show(last)
    setPicked([])
    setSpots([])
    solve(last).then(setInfo, () => {})
  }
  const undo = () => step(past, setPast, setFuture)
  const redo = () => step(future, setFuture, setPast)
  // Parameters may have changed since the sketch was last solved.
  useEffect(() => {
    const first = live.current
    solve(first).then(
      (r) => {
        setInfo(r)
        if (r.problem) setError(r.problem)
        else if (live.current === first) show(settle(first, r))
      },
      (e) => setError((e as Error).message),
    )
    root.current?.focus()
  }, [])

  // ---- View
  useEffect(() => {
    const el = root.current!
    const fit = () => {
      const [w, h] = [el.clientWidth, el.clientHeight]
      setSize([w, h])
      const all = [...backdrop.flatMap((b) => b.path), ...Object.values(live.current.points), [0, 0] as P2]
      const lo = [0, 1].map((k) => Math.min(...all.map((p) => p[k])))
      const hi = [0, 1].map((k) => Math.max(...all.map((p) => p[k])))
      const k = Math.min(
        60,
        (w * 0.62) / Math.max(hi[0] - lo[0], 20),
        (h * 0.62) / Math.max(hi[1] - lo[1], 20),
      )
      setView({ k, x: w / 2 - ((lo[0] + hi[0]) / 2) * k, y: h / 2 + ((lo[1] + hi[1]) / 2) * k })
    }
    fit()
    const watch = new ResizeObserver(() => setSize([el.clientWidth, el.clientHeight]))
    watch.observe(el)
    // React's wheel listener is passive and could not stop the page scrolling.
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const b = svg.current!.getBoundingClientRect()
      const [x, y] = [e.clientX - b.left, e.clientY - b.top]
      const by = Math.exp(-e.deltaY / 500)
      setView((v) => {
        const k = Math.max(0.2, Math.min(400, v.k * by))
        return { k, x: x - ((x - v.x) * k) / v.k, y: y - ((y - v.y) * k) / v.k }
      })
    }
    svg.current!.addEventListener('wheel', wheel, { passive: false })
    const held = svg.current!
    return () => {
      watch.disconnect()
      held.removeEventListener('wheel', wheel)
    }
  }, [])
  const px = (p: P2): P2 => [view.x + p[0] * view.k, view.y - p[1] * view.k]
  const line = (path: P2[]) =>
    path
      .map((p) =>
        px(p)
          .map((x) => x.toFixed(1))
          .join(','),
      )
      .join(' ')
  const where = (e: React.PointerEvent): P2 => {
    const b = svg.current!.getBoundingClientRect()
    return [(e.clientX - b.left - view.x) / view.k, (view.y - (e.clientY - b.top)) / view.k]
  }
  const grid = useMemo(() => {
    const raw = 12 / view.k
    const base = 10 ** Math.floor(Math.log10(raw))
    return base * [1, 2, 5, 10].find((m) => base * m >= raw)!
  }, [view.k])

  // ---- Finding what is under the pointer
  const hit = (p: P2): string | undefined => {
    const near = (px: number) => px / view.k
    let best: string | undefined
    let d = near(9)
    for (const [id, at] of [...Object.entries(s.points), ['origin', [0, 0]] as [string, P2]])
      if (dist(p, at) < d) ((d = dist(p, at)), (best = id))
    if (best) return best
    d = near(7)
    for (const e of s.entities) {
      const n = nearest(p, outline(s, e))
      if (n.d < d) ((d = n.d), (best = e.id))
    }
    if (best) return best
    if (Math.abs(p[1]) < near(4)) return 'x_axis'
    if (Math.abs(p[0]) < near(4)) return 'y_axis'
  }
  const snap = (p: P2, from?: Spot): Spot => {
    const id = hit(p)
    if (id === 'origin') return { at: [0, 0], id }
    if (id && s.points[id]) return { at: s.points[id], id }
    // Corners of the part itself, by position only.
    for (const b of backdrop)
      if (b.near) for (const q of [b.path[0], b.path.at(-1)!]) if (dist(p, q) * view.k < 8) return { at: q }
    if (id === 'x_axis') return { at: [Math.round(p[0] / grid) * grid, 0], on: id }
    if (id === 'y_axis') return { at: [0, Math.round(p[1] / grid) * grid], on: id }
    if (id)
      return {
        at: nearest(
          p,
          outline(
            s,
            s.entities.find((e) => e.id === id)!,
          ),
        ).at,
        on: id,
      }
    const at: P2 = [Math.round(p[0] / grid) * grid, Math.round(p[1] / grid) * grid]
    if (from && tool === 'line') {
      if (Math.abs(p[1] - from.at[1]) * view.k < 7) return { at: [at[0], from.at[1]], level: 'horizontal' }
      if (Math.abs(p[0] - from.at[0]) * view.k < 7) return { at: [from.at[0], at[1]], level: 'vertical' }
    }
    return { at }
  }

  // ---- Drawing
  // Adds to a copy of the sketch, reusing points that are there.
  const drafting = () => {
    const base = live.current
    const n: Drawn = {
      ...base,
      points: { ...base.points },
      entities: [...base.entities],
      constraints: [...base.constraints],
    }
    const rule = (c: Omit<SketchConstraint, 'id'>) => void n.constraints.push({ id: newId(n, 'c'), ...c })
    return {
      n,
      rule,
      point(q: Spot) {
        if (q.id) return q.id
        const id = newId(n, 'p')
        n.points[id] = q.at
        if (q.on) rule({ type: 'on', a: id, b: q.on })
        return id
      },
      entity(e: Record<string, unknown>) {
        const id = newId(n, 'e')
        n.entities.push({ id, ...e } as SketchEntity)
        return id
      },
    }
  }
  const draw = (q: Spot) => {
    const list = [...spots, q]
    const [a, b] = list
    if (tool === 'line') {
      if (!b) return setSpots(list)
      if (dist(a.at, b.at) * view.k < 2) return setSpots([])
      const d = drafting()
      const [i, j] = [d.point(a), d.point(b)]
      const id = d.entity({ type: 'line', a: i, b: j })
      if (b.level) d.rule({ type: b.level, a: id })
      change(d.n)
      // Reaching a point that was there ends the chain.
      return setSpots(b.id ? [] : [{ at: b.at, id: j }])
    }
    if (tool === 'rect') {
      if (!b) return setSpots(list)
      if (Math.min(Math.abs(a.at[0] - b.at[0]), Math.abs(a.at[1] - b.at[1])) * view.k < 3) return
      const d = drafting()
      const q4 = [
        d.point(a),
        d.point({ at: [b.at[0], a.at[1]] }),
        d.point(b),
        d.point({ at: [a.at[0], b.at[1]] }),
      ]
      q4.forEach((id, k) =>
        d.rule({
          type: k % 2 ? 'vertical' : 'horizontal',
          a: d.entity({ type: 'line', a: id, b: q4[(k + 1) % 4] }),
        }),
      )
      change(d.n)
    } else if (tool === 'circle') {
      if (!b) return setSpots(list)
      const r = dist(a.at, b.at)
      if (r * view.k < 3) return
      const d = drafting()
      d.entity({ type: 'circle', c: d.point(a), r })
      change(d.n)
    } else if (tool === 'arc') {
      if (list.length < 3) return setSpots(list)
      const c = around(a.at, list[2].at, b.at)
      if (!c) return setError('The three points of the arc are in a line.')
      const d = drafting()
      const [i, j] = [d.point(a), d.point(b)]
      const m = list[2].at
      const left = (b.at[0] - a.at[0]) * (m[1] - a.at[1]) - (b.at[1] - a.at[1]) * (m[0] - a.at[0]) < 0
      const center = d.point({ at: c })
      d.entity({ type: 'arc', c: center, a: left ? i : j, b: left ? j : i })
      change(d.n)
    }
    setSpots([])
  }

  // ---- Pointer
  const dragging = useRef<{ point: string; to: P2 }>(undefined)
  const pulling = useRef(false)
  const pull = async () => {
    if (pulling.current) return
    pulling.current = true
    let last: unknown
    while (dragging.current && dragging.current !== last) {
      const d = (last = dragging.current)
      // Solved from where the drag started, so nothing drifts.
      const from = press.current?.before ?? live.current
      const r = await solve(from, d).catch(() => undefined)
      if (r && !r.problem && press.current) show(settle(from, r))
    }
    pulling.current = false
  }
  const down = (e: React.PointerEvent) => {
    root.current?.focus()
    setAsking(undefined)
    if (e.button === 1 || e.button === 2) {
      press.current = { at: [e.clientX, e.clientY], pan: { x: view.x, y: view.y } }
      svg.current!.setPointerCapture(e.pointerId)
      return
    }
    if (e.button) return
    const p = where(e)
    if (tool !== 'select') return draw(snap(p, spots.at(-1)))
    press.current = { at: [e.clientX, e.clientY], id: hit(p), before: live.current }
    svg.current!.setPointerCapture(e.pointerId)
  }
  const move = (e: React.PointerEvent) => {
    const p = where(e)
    const h = press.current
    if (h) {
      const by: P2 = [e.clientX - h.at[0], e.clientY - h.at[1]]
      if (!h.moved && Math.hypot(...by) < 4) return
      h.moved = true
      if (h.pan) return setView((v) => ({ ...v, x: h.pan!.x + by[0], y: h.pan!.y + by[1] }))
      if (h.id && s.points[h.id]) {
        dragging.current = { point: h.id, to: p }
        void pull()
      } else if (!h.id) {
        // Dragging empty space moves the view.
        h.pan = { x: view.x, y: view.y }
      } else {
        const c = h.before!.entities.find((x) => x.id === h.id)
        if (c?.type === 'circle') {
          const center = c.c === 'origin' ? ([0, 0] as P2) : h.before!.points[c.c]
          const r = Math.max(0.01, dist(center, p))
          const next = { ...h.before!, entities: h.before!.entities.map((x) => (x === c ? { ...c, r } : x)) }
          show(next)
        }
      }
      return
    }
    if (tool === 'select') setHover(hit(p))
    else setCursor(snap(p, spots.at(-1)))
  }
  const up = () => {
    const h = press.current
    if (!h) return
    dragging.current = undefined
    if (h.moved && !h.pan && h.before) {
      const now = live.current
      live.current = h.before
      if (now !== h.before) change(now)
    } else if (!h.moved && !h.pan)
      setPicked((l) => (!h.id ? [] : l.includes(h.id) ? l.filter((x) => x !== h.id) : [...l, h.id]))
    press.current = undefined
  }

  // ---- Constraints and dimensions
  const fits = offers(s, picked)
  const add = (o: Offer, value?: Expr) => {
    const n = live.current
    const id = newId(n, value === undefined ? 'c' : 'd')
    change({ ...n, constraints: [...n.constraints, { id, ...o, ...(value !== undefined && { value }) }] }, id)
    setPicked([])
  }
  const ask = (o: Offer) => {
    const at = layout(s, { id: 'new', ...o }, 24 / view.k)?.at ?? [0, 0]
    setAsking({ offer: o, text: String(measured(s, o)), at })
  }
  const answer = () => {
    if (!asking) return
    const t = asking.text.trim()
    const value: Expr = t !== '' && Number.isFinite(Number(t)) ? Number(t) : t
    try {
      evaluate(value, params)
    } catch (e) {
      return setError((e as Error).message)
    }
    setAsking(undefined)
    if (asking.offer) return add(asking.offer, value)
    const n = live.current
    change({ ...n, constraints: n.constraints.map((c) => (c.id === asking.id ? { ...c, value } : c)) })
  }
  const remove = () => {
    if (!picked.length) return
    change(without(live.current, picked))
    setPicked([])
  }
  const aux = () => {
    const n = live.current
    const on = n.entities.some((e) => picked.includes(e.id) && !e.aux)
    change({
      ...n,
      entities: n.entities.map((e) => {
        if (!picked.includes(e.id)) return e
        const { aux: _, ...rest } = e
        return on ? { ...rest, aux: true } : rest
      }),
    })
    setPicked([])
  }
  const choose = (t: Tool) => {
    setTool(t)
    setSpots([])
    setCursor(undefined)
    setPicked([])
  }

  // ---- What the next click would draw
  const ghost = useMemo<P2[] | undefined>(() => {
    const [a, b] = spots
    if (!a || !cursor) return
    const c = cursor.at
    if (tool === 'line') return [a.at, c]
    if (tool === 'rect') return [a.at, [c[0], a.at[1]], c, [a.at[0], c[1]], a.at]
    const ring = (center: P2, r: number, from = 0, to = 2 * Math.PI) =>
      Array.from({ length: 49 }, (_, k): P2 => {
        const t = from + ((to - from) * k) / 48
        return [center[0] + r * Math.cos(t), center[1] + r * Math.sin(t)]
      })
    if (tool === 'circle') return ring(a.at, dist(a.at, c))
    if (!b) return [a.at, c]
    const m = around(a.at, c, b.at)
    if (!m) return [a.at, c, b.at]
    const turn = (p: P2) => Math.atan2(p[1] - m[1], p[0] - m[0])
    const left = (b.at[0] - a.at[0]) * (c[1] - a.at[1]) - (b.at[1] - a.at[1]) * (c[0] - a.at[0]) < 0
    const from = turn(left ? a.at : b.at)
    let to = turn(left ? b.at : a.at)
    if (to <= from) to += 2 * Math.PI
    return ring(m, dist(m, a.at), from, to)
  }, [spots, cursor, tool])

  const state = info?.problem
    ? info.problem
    : (info?.open ??
      (s.entities.length
        ? `${info?.shapes ?? 0} closed ${info?.shapes === 1 ? 'shape' : 'shapes'}`
        : 'Pick a tool and draw.'))
  const free = info && s.entities.length > 0 ? info.dof : undefined
  // Marks sit in a row next to what they are about.
  const rows = new Map<string, number>()
  const bad = new Set(info?.conflicts)
  const lines: [string, P2, P2][] = []
  const span = Math.max(...size) / view.k
  const [cx, cy] = [(size[0] / 2 - view.x) / view.k, (view.y - size[1] / 2) / view.k]
  if (view.k * grid > 5)
    for (let k = -80; k <= 80; k++) {
      const [x, y] = [(Math.round(cx / grid / 5) * 5 + k) * grid, (Math.round(cy / grid / 5) * 5 + k) * grid]
      const strong = (v: number) => (Math.round(v / grid) % 5 ? 'grid' : 'grid strong')
      lines.push([strong(x), [x, cy - span], [x, cy + span]], [strong(y), [cx - span, y], [cx + span, y]])
    }

  return (
    <div
      className="cad-sketcher"
      ref={root}
      tabIndex={-1}
      onKeyDown={(e) => {
        // Keys here are about the sketch, not the part behind it.
        e.stopPropagation()
        if ((e.target as HTMLElement).tagName === 'INPUT') {
          if (e.key === 'Escape') setAsking(undefined)
          return
        }
        const key = e.key.toLowerCase()
        if (e.ctrlKey || e.metaKey) {
          if (key === 'z') (e.preventDefault(), e.shiftKey ? redo() : undo())
          if (key === 'y') (e.preventDefault(), redo())
          return
        }
        if (key === 'escape')
          spots.length ? setSpots([]) : tool !== 'select' ? choose('select') : setPicked([])
        else if (key === 'delete' || key === 'backspace') remove()
        else if (key === 'x' && picked.length) aux()
        else {
          const t = toolList.find((x) => x[3] === key)
          if (t) choose(t[0])
        }
      }}
    >
      <svg
        ref={svg}
        width={size[0]}
        height={size[1]}
        className={tool === 'select' ? '' : 'drawing'}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onContextMenu={(e) => e.preventDefault()}
        onDoubleClick={() => setSpots([])}
        role="img"
        aria-label="Sketch"
      >
        {lines.map(([c, a, b], k) => (
          <polyline key={k} className={c} points={line([a, b])} />
        ))}
        {backdrop.map((b, k) => (
          <polyline key={k} className={'part' + (b.near ? ' near' : '')} points={line(b.path)} />
        ))}
        {(['x_axis', 'y_axis'] as const).map((id) => {
          const far = 2 * span + Math.hypot(cx, cy)
          return (
            <polyline
              key={id}
              className={`axis ${id}${picked.includes(id) ? ' picked' : ''}${hover === id ? ' hover' : ''}`}
              points={line(
                id === 'x_axis'
                  ? [
                      [-far, 0],
                      [far, 0],
                    ]
                  : [
                      [0, -far],
                      [0, far],
                    ],
              )}
            />
          )
        })}
        {s.entities.map((e) => (
          <polyline
            key={e.id}
            data-id={e.id}
            className={[
              'curve',
              e.aux && 'aux',
              free === 0 && 'held',
              picked.includes(e.id) && 'picked',
              hover === e.id && 'hover',
            ]
              .filter(Boolean)
              .join(' ')}
            points={line(outline(s, e))}
          />
        ))}
        {ghost && <polyline className="ghost" points={line(ghost)} />}
        {[...Object.entries(s.points), ['origin', [0, 0]] as [string, P2]].map(([id, p]) => {
          const [x, y] = px(p)
          const cls = `${id === 'origin' ? 'origin' : ''}${picked.includes(id) ? ' picked' : ''}${hover === id ? ' hover' : ''}`
          return <circle key={id} data-id={id} cx={x} cy={y} r={3.5} className={cls} />
        })}
        {cursor && tool !== 'select' && (
          <circle
            cx={px(cursor.at)[0]}
            cy={px(cursor.at)[1]}
            r={cursor.id || cursor.on ? 7 : 3}
            className="cursor"
          />
        )}
        {s.constraints.map((c) => {
          const click = {
            onPointerDown: (e: React.PointerEvent) => {
              if (tool !== 'select' || e.button) return
              e.stopPropagation()
              root.current?.focus()
              setPicked((l) => (l.includes(c.id) ? l.filter((x) => x !== c.id) : [...l, c.id]))
            },
          }
          const cls = `${picked.includes(c.id) ? ' picked' : ''}${bad.has(c.id) ? ' bad' : ''}`
          if (dimensional.has(c.type)) {
            const at = layout(s, c, 24 / view.k)
            if (!at) return null
            const [x, y] = px(at.at)
            let text = String(c.value)
            if (typeof c.value === 'string')
              try {
                text += ' = ' + Math.round(evaluate(c.value, params) * 100) / 100
              } catch {
                // An unknown name is reported by the solver.
              }
            const pre = c.type === 'radius' ? 'R' : c.type === 'diameter' ? 'Ø' : ''
            return (
              <g
                key={c.id}
                className={'dimension' + cls}
                {...click}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  setPicked([])
                  setAsking({ id: c.id, text: String(c.value), at: at.at })
                }}
              >
                <polyline points={line([at.from, at.to])} />
                <text x={x} y={y}>
                  <title>Double-click to change</title>
                  {pre + text + (c.type === 'angle' ? '°' : '')}
                </text>
              </g>
            )
          }
          const e = s.entities.find((x) => x.id === c.a)
          const at = e ? heart(s, e) : c.a === 'origin' ? ([0, 0] as P2) : s.points[c.a]
          if (!at) return null
          const n = rows.get(c.a) ?? 0
          rows.set(c.a, n + 1)
          const [x, y] = px(at)
          return (
            <text key={c.id} className={'mark' + cls} x={x + 9 + n * 13} y={y - 8} {...click}>
              <title>{constraintLabels[c.type]}</title>
              {marks[c.type]}
            </text>
          )
        })}
      </svg>
      <div className="cad-sketch-bar" role="toolbar" aria-label="Sketch">
        {toolList.map(([t, label, Icon, key]) => (
          <IconBtn
            key={t}
            title={`${label} (${key.toUpperCase()})`}
            selected={tool === t}
            onClick={() => choose(t)}
          >
            <Icon size={15} />
          </IconBtn>
        ))}
        <span className="cad-sep" />
        <IconBtn title="Undo" disabled={!past.length} onClick={undo}>
          <Undo2 size={15} />
        </IconBtn>
        <IconBtn title="Redo" disabled={!future.length} onClick={redo}>
          <Redo2 size={15} />
        </IconBtn>
        <span className="grow" />
        <button className="secondary" onClick={onCancel}>
          <X size={14} /> Cancel
        </button>
        <button className="primary" disabled={!!info?.problem} onClick={() => onDone(live.current)}>
          <Check size={14} /> Finish sketch
        </button>
      </div>
      {asking && (
        <form
          className="cad-ask-size"
          style={{ left: px(asking.at)[0], top: px(asking.at)[1] }}
          onSubmit={(e) => {
            e.preventDefault()
            answer()
          }}
        >
          <input
            autoFocus
            aria-label="Dimension"
            title="A number, or an expression over parameters such as width/2"
            value={asking.text}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setAsking({ ...asking, text: e.target.value })}
          />
        </form>
      )}
      <div className="cad-sketch-foot">
        {picked.length > 0 && (
          <div className="cad-pick-actions">
            {fits.map((o) => (
              <button key={o.type} onClick={() => (dimensional.has(o.type) ? ask(o) : add(o))}>
                {constraintLabels[o.type]}
                {dimensional.has(o.type) ? '…' : ''}
              </button>
            ))}
            {s.entities.some((e) => picked.includes(e.id)) && (
              <button
                onClick={aux}
                title="Construction lines guide the sketch but are not part of the shape (X)"
              >
                Construction
              </button>
            )}
            {picked.some((id) => id !== 'origin' && !axes.includes(id)) && (
              <button onClick={remove}>
                <Trash2 size={13} /> Delete
              </button>
            )}
          </div>
        )}
        {error ? (
          <ErrorNote>{error}</ErrorNote>
        ) : (
          <span>
            {free !== undefined && (
              <b className={free ? 'cad-warn' : 'cad-ok'}>
                {free ? `${free} ${free === 1 ? 'way' : 'ways'} still free to move` : 'Fully defined'}
              </b>
            )}{' '}
            {state}
            {s.profiles.length > 0 &&
              ` Also keeps ${s.profiles.map((p) => p.type).join(', ')}, set in the form.`}
          </span>
        )}
      </div>
    </div>
  )
}
