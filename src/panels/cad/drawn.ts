// Pure helpers for the sketch editor: turning simple profiles into drawn
// geometry, choosing constraints and dimensions for a selection, and where a
// dimension's label goes.

import type { Expr, Profile, Sketch, SketchConstraint, SketchEntity } from '../../cad/doc.js'
import { axes, curveOf, middle, trace, type P2, type Solution } from '../../cad/sketch.js'

export type Drawn = Sketch & {
  points: Record<string, P2>
  entities: SketchEntity[]
  constraints: SketchConstraint[]
}
export function newId(s: Drawn, prefix: string) {
  const used = new Set([
    ...Object.keys(s.points),
    ...s.entities.map((e) => e.id),
    ...s.constraints.map((c) => c.id),
  ])
  for (let n = 1; ; n++) if (!used.has(prefix + n)) return prefix + n
}
export const pointsOf = (e: SketchEntity) =>
  e.type === 'line' ? [e.a, e.b] : e.type === 'circle' ? [e.c] : [e.c, e.a, e.b]

// ---- From profiles --------------------------------------------------------

// Makes a sketch editable by hand: rectangles, circles and polygons become
// lines and arcs with the same dimensions. Slots and regular polygons stay as
// they are, next to what is drawn.
export function toDrawn(sketch: Sketch, value: (x: Expr) => number): Drawn {
  const s: Drawn = {
    ...sketch,
    points: { ...sketch.points } as Record<string, P2>,
    entities: [...(sketch.entities ?? [])],
    constraints: [...(sketch.constraints ?? [])],
    profiles: [],
  }
  const point = (x: number, y: number) => {
    const id = newId(s, 'p')
    s.points[id] = [x, y]
    return id
  }
  const entity = (e: Omit<SketchEntity, 'id'> & Record<string, unknown>) => {
    const id = newId(s, 'e')
    s.entities.push({ id, ...e } as SketchEntity)
    return id
  }
  const rule = (type: SketchConstraint['type'], a: string, b?: string, v?: Expr) =>
    void s.constraints.push({
      id: newId(s, v === undefined ? 'c' : 'd'),
      type,
      a,
      ...(b && { b }),
      ...(v !== undefined && { value: v }),
    })
  // Dimensions are sizes, so a place left of or below the origin is negated.
  const away = (v: Expr) => (value(v) >= 0 ? v : typeof v === 'number' ? -v : `-(${v})`)
  const placed = (center: [Expr, Expr] | undefined) => {
    if (!center) return 'origin'
    const c = point(value(center[0]), value(center[1]))
    rule('distance_x', c, undefined, away(center[0]))
    rule('distance_y', c, undefined, away(center[1]))
    return c
  }
  const convert = (p: Profile) => {
    const c = 'center' in p && p.center ? ([value(p.center[0]), value(p.center[1])] as P2) : ([0, 0] as P2)
    if (p.type === 'circle') {
      const e = entity({ type: 'circle', c: placed(p.center), r: value(p.diameter) / 2 })
      rule('diameter', e, undefined, p.diameter)
    } else if (p.type === 'polygon') {
      const ids = p.points.map((q) => {
        const id = point(value(q[0]), value(q[1]))
        if (typeof q[0] === 'string') rule('distance_x', id, undefined, away(q[0]))
        if (typeof q[1] === 'string') rule('distance_y', id, undefined, away(q[1]))
        return id
      })
      ids.forEach((id, k) => entity({ type: 'line', a: id, b: ids[(k + 1) % ids.length] }))
    } else if (p.type === 'rect') {
      const [w, h] = [value(p.width) / 2, value(p.height) / 2]
      const r = p.radius === undefined ? 0 : value(p.radius)
      const [x, y] = c
      if (!r) {
        const q = [point(x - w, y - h), point(x + w, y - h), point(x + w, y + h), point(x - w, y + h)]
        const l = q.map((id, k) => entity({ type: 'line', a: id, b: q[(k + 1) % 4] }))
        l.forEach((id, k) => rule(k % 2 ? 'vertical' : 'horizontal', id))
        rule('distance', l[0], undefined, p.width)
        rule('distance', l[1], undefined, p.height)
        const diagonal = entity({ type: 'line', a: q[0], b: q[2], aux: true })
        rule('midpoint', placed(p.center), diagonal)
        return
      }
      const corner = (cx: number, cy: number, from: P2, to: P2) => ({
        c: point(cx, cy),
        a: point(cx + from[0] * r, cy + from[1] * r),
        b: point(cx + to[0] * r, cy + to[1] * r),
      })
      const k = [
        corner(x - w + r, y - h + r, [-1, 0], [0, -1]),
        corner(x + w - r, y - h + r, [0, -1], [1, 0]),
        corner(x + w - r, y + h - r, [1, 0], [0, 1]),
        corner(x - w + r, y + h - r, [0, 1], [-1, 0]),
      ]
      const l = k.map((q, i) => entity({ type: 'line', a: q.b, b: k[(i + 1) % 4].a }))
      const arcs = k.map((q) => entity({ type: 'arc', ...q }))
      l.forEach((id, i) => rule(i % 2 ? 'vertical' : 'horizontal', id))
      arcs.forEach((id, i) => {
        rule('tangent', l[(i + 3) % 4], id)
        rule('tangent', l[i], id)
        if (i) rule('equal', arcs[0], id)
      })
      rule('radius', arcs[0], undefined, p.radius)
      rule('distance', l[0], l[2], p.height)
      rule('distance', l[3], l[1], p.width)
      const diagonal = entity({ type: 'line', a: k[0].c, b: k[2].c, aux: true })
      rule('midpoint', placed(p.center), diagonal)
    } else s.profiles.push(p)
  }
  sketch.profiles.forEach(convert)
  return s
}

// ---- Constraints for a selection ----------------------------------------------

export type Offer = { type: SketchConstraint['type']; a: string; b?: string; c?: string }
export const constraintLabels: Record<SketchConstraint['type'], string> = {
  coincident: 'Join points',
  on: 'Put on',
  midpoint: 'Midpoint',
  horizontal: 'Horizontal',
  vertical: 'Vertical',
  parallel: 'Parallel',
  perpendicular: 'Perpendicular',
  tangent: 'Tangent',
  equal: 'Equal',
  concentric: 'Same center',
  symmetric: 'Symmetric',
  fix: 'Fix in place',
  distance: 'Length',
  distance_x: 'Across',
  distance_y: 'Up',
  radius: 'Radius',
  diameter: 'Diameter',
  angle: 'Angle',
}
export const dimensional = new Set(['distance', 'distance_x', 'distance_y', 'radius', 'diameter', 'angle'])

// The constraints and dimensions that fit what is selected.
export function offers(s: Drawn, picked: string[]): Offer[] {
  const points = picked.filter((id) => id === 'origin' || id in s.points)
  const kind = (id: string) => (axes.includes(id) ? 'line' : s.entities.find((e) => e.id === id)?.type)
  const lines = picked.filter((id) => kind(id) === 'line')
  const round = picked.filter((id) => kind(id) === 'circle' || kind(id) === 'arc')
  const [p, q] = points
  const [l, m] = lines
  const [r, t] = round
  const shape = `${points.length}${lines.length}${round.length}`
  // An axis goes second: it is what the other thing is measured from.
  const [first, second] = axes.includes(l) ? [m, l] : [l, m]
  switch (shape) {
    case '100':
      return p === 'origin'
        ? []
        : [
            { type: 'distance_x', a: p },
            { type: 'distance_y', a: p },
            { type: 'fix', a: p },
          ]
    case '200':
      return [
        { type: 'distance', a: p, b: q },
        { type: 'distance_x', a: q, b: p },
        { type: 'distance_y', a: q, b: p },
        { type: 'coincident', a: p, b: q },
        { type: 'horizontal', a: p, b: q },
        { type: 'vertical', a: p, b: q },
      ]
    case '010':
      return axes.includes(l)
        ? []
        : [
            { type: 'distance', a: l },
            { type: 'distance_x', a: l },
            { type: 'distance_y', a: l },
            { type: 'horizontal', a: l },
            { type: 'vertical', a: l },
          ]
    case '020':
      if (axes.includes(l) && axes.includes(m)) return []
      return [
        { type: 'angle', a: first, b: second },
        { type: 'distance', a: first, b: second },
        { type: 'parallel', a: first, b: second },
        { type: 'perpendicular', a: first, b: second },
        ...(axes.includes(second) ? [] : [{ type: 'equal' as const, a: first, b: second }]),
      ]
    case '110':
      return [
        { type: 'distance', a: p, b: l },
        { type: 'on', a: p, b: l },
        ...(axes.includes(l) ? [] : [{ type: 'midpoint' as const, a: p, b: l }]),
      ]
    case '210':
      return [{ type: 'symmetric', a: p, b: q, c: l }]
    case '001':
      return [
        { type: 'diameter', a: r },
        { type: 'radius', a: r },
      ]
    case '002':
      return [
        { type: 'tangent', a: r, b: t },
        { type: 'equal', a: r, b: t },
        { type: 'concentric', a: r, b: t },
      ]
    case '011':
      return [{ type: 'tangent', a: l, b: r }]
    case '101':
      return [{ type: 'on', a: p, b: r }]
  }
  return []
}

const place = (s: Drawn, id: string): P2 => (id === 'origin' ? [0, 0] : (s.points[id] ?? [0, 0]))
const segment = (s: Drawn, id: string): [P2, P2] => {
  if (id === 'x_axis')
    return [
      [0, 0],
      [1, 0],
    ]
  if (id === 'y_axis')
    return [
      [0, 0],
      [0, 1],
    ]
  const e = s.entities.find((x) => x.id === id)
  return e?.type === 'line' ? [place(s, e.a), place(s, e.b)] : [place(s, id), place(s, id)]
}
const curve = (s: Drawn, id: string) => {
  const e = s.entities.find((x) => x.id === id)
  return e && curveOf(e, { points: s.points, radii: radii(s) })
}
export const radii = (s: Drawn): Solution['radii'] =>
  Object.fromEntries(s.entities.flatMap((e) => (e.type === 'circle' ? [[e.id, e.r]] : [])))
const isPoint = (s: Drawn, id: string) => id === 'origin' || id in s.points

// What a dimension measures now, as the value to start from.
export function measured(s: Drawn, o: Offer): number {
  const clean = (x: number) => Math.round(Math.abs(x) * 100) / 100
  if (o.type === 'radius' || o.type === 'diameter') {
    const e = s.entities.find((x) => x.id === o.a)
    if (!e || e.type === 'line') return 0
    const r =
      e.type === 'circle'
        ? e.r
        : Math.hypot(place(s, e.a)[0] - place(s, e.c)[0], place(s, e.a)[1] - place(s, e.c)[1])
    return clean(o.type === 'radius' ? r : r * 2)
  }
  const [a1, a2] = segment(s, o.a)
  if (o.type === 'angle') {
    const [b1, b2] = segment(s, o.b!)
    const turn = Math.atan2(b2[1] - b1[1], b2[0] - b1[0]) - Math.atan2(a2[1] - a1[1], a2[0] - a1[0])
    const d = Math.abs((((turn * 180) / Math.PI + 540) % 360) - 180)
    return clean(d > 90 ? 180 - d : d)
  }
  const [p, q] = !o.b ? (isPoint(s, o.a) ? [[0, 0] as P2, a1] : [a1, a2]) : [a1, segment(s, o.b)[0]]
  if (o.type === 'distance_x') return clean(q[0] - p[0])
  if (o.type === 'distance_y') return clean(q[1] - p[1])
  if (o.b && !isPoint(s, o.b)) {
    const [b1, b2] = segment(s, o.b)
    const l = Math.hypot(b2[0] - b1[0], b2[1] - b1[1]) || 1
    return clean(((b2[0] - b1[0]) * (a1[1] - b1[1]) - (b2[1] - b1[1]) * (a1[0] - b1[0])) / l)
  }
  return clean(Math.hypot(q[0] - p[0], q[1] - p[1]))
}

// Where a dimension is drawn: its two ends and its label, in sketch units.
// gap is the distance kept from the geometry.
export function layout(s: Drawn, c: SketchConstraint, gap: number): { from: P2; to: P2; at: P2 } | undefined {
  const mid = (p: P2, q: P2): P2 => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]
  if (c.type === 'radius' || c.type === 'diameter') {
    const v = curve(s, c.a)
    if (!v || v.type === 'line') return
    const e = s.entities.find((x) => x.id === c.a)!
    const center = place(s, (e as { c: string }).c)
    const rim: P2 = v.type === 'arc' ? v.mid : [center[0] + v.radius * 0.8, center[1] + v.radius * 0.6]
    const out = Math.hypot(rim[0] - center[0], rim[1] - center[1]) || 1
    const at: P2 = [rim[0] + ((rim[0] - center[0]) / out) * gap, rim[1] + ((rim[1] - center[1]) / out) * gap]
    return { from: center, to: rim, at }
  }
  const [a1, a2] = segment(s, c.a)
  if (c.type === 'angle') {
    const [b1, b2] = segment(s, c.b!)
    const at = mid(mid(a1, a2), axes.includes(c.b!) ? a1 : mid(b1, b2))
    return { from: at, to: at, at }
  }
  let from = a1
  let to = a2
  if (!c.b) {
    if (isPoint(s, c.a)) from = [0, 0]
  } else if (isPoint(s, c.b)) to = segment(s, c.b)[0]
  else {
    const [b1, b2] = segment(s, c.b)
    from = mid(a1, a2)
    const l = (b2[0] - b1[0]) ** 2 + (b2[1] - b1[1]) ** 2 || 1
    const t = ((from[0] - b1[0]) * (b2[0] - b1[0]) + (from[1] - b1[1]) * (b2[1] - b1[1])) / l
    to = [b1[0] + (b2[0] - b1[0]) * t, b1[1] + (b2[1] - b1[1]) * t]
    return { from, to, at: mid(from, to) }
  }
  // Keep the label outside the drawing, seen from its middle.
  const all = Object.values(s.points)
  const heart: P2 = all.length
    ? [all.reduce((n, p) => n + p[0], 0) / all.length, all.reduce((n, p) => n + p[1], 0) / all.length]
    : [0, 0]
  if (c.type === 'distance_x') {
    const y = mid(from, to)[1] >= heart[1] ? Math.max(from[1], to[1]) + gap : Math.min(from[1], to[1]) - gap
    return { from: [from[0], y], to: [to[0], y], at: [mid(from, to)[0], y] }
  }
  if (c.type === 'distance_y') {
    const x = mid(from, to)[0] >= heart[0] ? Math.max(from[0], to[0]) + gap : Math.min(from[0], to[0]) - gap
    return { from: [x, from[1]], to: [x, to[1]], at: [x, mid(from, to)[1]] }
  }
  const l = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1
  let n: P2 = [-(to[1] - from[1]) / l, (to[0] - from[0]) / l]
  const m = mid(from, to)
  if ((m[0] - heart[0]) * n[0] + (m[1] - heart[1]) * n[1] < 0) n = [-n[0], -n[1]]
  const shift = (p: P2): P2 => [p[0] + n[0] * gap, p[1] + n[1] * gap]
  return { from: shift(from), to: shift(to), at: shift(m) }
}

export const outline = (s: Drawn, e: SketchEntity): P2[] =>
  trace(curveOf(e, { points: s.points, radii: radii(s) }))
export const heart = (s: Drawn, e: SketchEntity) => middle(curveOf(e, { points: s.points, radii: radii(s) }))

// Removes things and whatever cannot exist without them.
export function without(s: Drawn, ids: string[]): Drawn {
  const gone = new Set(ids)
  for (const e of s.entities) if (pointsOf(e).some((p) => gone.has(p))) gone.add(e.id)
  const entities = s.entities.filter((e) => !gone.has(e.id))
  // Points nothing uses any more go too, unless they were drawn by themselves.
  const was = new Set(s.entities.flatMap(pointsOf))
  const used = new Set(entities.flatMap(pointsOf))
  const points = Object.fromEntries(
    Object.entries(s.points).filter(([id]) => !gone.has(id) && (used.has(id) || !was.has(id))),
  )
  const there = (id: string | undefined) =>
    id === undefined ||
    id === 'origin' ||
    axes.includes(id) ||
    id in points ||
    entities.some((e) => e.id === id)
  const constraints = s.constraints.filter((c) => !gone.has(c.id) && there(c.a) && there(c.b) && there(c.c))
  return { ...s, points, entities, constraints }
}
