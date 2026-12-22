// Solves drawn sketches and finds the closed shapes in them. The solver is
// planegcs, FreeCAD's constraint solver compiled to WebAssembly; the caller
// loads it (node-worker.ts) so this file also gives the panel its types.

import type { GcsWrapper, SketchPrimitive } from '@salusoft89/planegcs'
import type { Expr, Sketch, SketchConstraint, SketchEntity } from './doc.js'

export type P2 = [number, number]
export type Solution = {
  points: Record<string, P2>
  // Circle radii by entity id.
  radii: Record<string, number>
  // How many ways the sketch can still move; 0 is fully defined.
  dof: number
  // Constraints that contradict others, or say the same thing twice.
  conflicts: string[]
  redundant: string[]
  problem?: string
}
let make: (() => GcsWrapper) | undefined
export function setSketchSolver(factory: () => GcsWrapper) {
  make = factory
}

const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1])
const angle = (c: P2, p: P2) => Math.atan2(p[1] - c[1], p[0] - c[0])
const deg = Math.PI / 180
export const fixedPoints: Record<string, P2> = { origin: [0, 0] }
export const axes = ['x_axis', 'y_axis']

export function isDrawn(s: Sketch) {
  return !!s.entities?.length
}

// drag holds a point near a place while the rest follows the constraints.
export function solveSketch(
  s: Sketch,
  num: (x: Expr, what: string) => number,
  drag?: { point: string; to: P2 },
): Solution {
  if (!make) throw Error('The sketch solver is not loaded.')
  const start: Record<string, P2> = { ...s.points, ...fixedPoints }
  const entities = new Map((s.entities ?? []).map((e) => [e.id, e]))
  const at = (id: string, what: string): P2 => {
    if (!start[id]) throw Error(`${what} uses the point ${id}, which is not in the sketch.`)
    return start[id]
  }
  const g = make()
  const items: SketchPrimitive[] = []
  const names = new Set<string>()
  const add = (o: Record<string, unknown>) => void items.push(o as unknown as SketchPrimitive)
  const unique = (id: string) => {
    if (names.has(id) || axes.includes(id)) throw Error(`Two things in the sketch share the id ${id}.`)
    names.add(id)
  }
  try {
    for (const [id, [x, y]] of Object.entries(start)) {
      unique(id)
      add({ id, type: 'point', x, y, fixed: id in fixedPoints })
    }
    add({ id: '_x', type: 'point', x: 100, y: 0, fixed: true })
    add({ id: '_y', type: 'point', x: 0, y: 100, fixed: true })
    add({ id: 'x_axis', type: 'line', p1_id: 'origin', p2_id: '_x' })
    add({ id: 'y_axis', type: 'line', p1_id: 'origin', p2_id: '_y' })
    for (const e of entities.values()) {
      unique(e.id)
      if (e.type === 'line') {
        if (dist(at(e.a, e.id), at(e.b, e.id)) < 1e-9) throw Error(`The line ${e.id} has no length.`)
        add({ id: e.id, type: 'line', p1_id: e.a, p2_id: e.b })
      } else if (e.type === 'circle') {
        at(e.c, e.id)
        add({ id: e.id, type: 'circle', c_id: e.c, radius: e.r })
      } else {
        const c = at(e.c, e.id)
        const from = angle(c, at(e.a, e.id))
        let to = angle(c, at(e.b, e.id))
        if (to <= from) to += 2 * Math.PI
        add({
          id: e.id,
          type: 'arc',
          c_id: e.c,
          start_id: e.a,
          end_id: e.b,
          start_angle: from,
          end_angle: to,
          radius: dist(c, start[e.a]),
        })
        add({ id: '_r_' + e.id, type: 'arc_rules', a_id: e.id })
      }
    }
    for (const c of s.constraints ?? []) {
      unique(c.id)
      for (const o of translate(c, entities, start, num)) add({ id: c.id, ...o })
    }
    if (drag && start[drag.point] && !(drag.point in fixedPoints)) {
      add({ id: '_dx', type: 'coordinate_x', p_id: drag.point, x: drag.to[0], temporary: true })
      add({ id: '_dy', type: 'coordinate_y', p_id: drag.point, y: drag.to[1], temporary: true })
    }
    g.push_primitives_and_params(items)
    const status = g.solve() as number
    const conflicts = [...new Set(g.get_gcs_conflicting_constraints())].filter((id) => !id.startsWith('_'))
    const redundant = [...new Set(g.get_gcs_redundant_constraints())].filter((id) => !id.startsWith('_'))
    const out: Solution = {
      points: { ...s.points },
      radii: Object.fromEntries(
        (s.entities ?? []).flatMap((e) => (e.type === 'circle' ? [[e.id, e.r]] : [])),
      ),
      dof: Math.max(0, g.gcs.dof()),
      conflicts,
      redundant,
    }
    if (conflicts.length) out.problem = `These constraints contradict each other: ${conflicts.join(', ')}.`
    else if (status > 1) out.problem = 'The sketch has no solution with these dimensions.'
    else {
      g.apply_solution()
      for (const o of g.sketch_index.get_primitives()) {
        if (o.type === 'point' && s.points && o.id in s.points) out.points[o.id] = [clean(o.x), clean(o.y)]
        if (o.type === 'circle') out.radii[o.id] = clean(o.radius)
      }
    }
    return out
  } finally {
    g.destroy_gcs_module()
  }
}
const clean = (x: number) => Math.round(x * 1e7) / 1e7 || 0

function translate(
  c: SketchConstraint,
  entities: Map<string, SketchEntity>,
  points: Record<string, P2>,
  num: (x: Expr, what: string) => number,
): Record<string, unknown>[] {
  const wrong = (needs: string): never => {
    throw Error(`The constraint ${c.id} (${c.type}) needs ${needs}.`)
  }
  const kind = (id: string | undefined) =>
    id === undefined
      ? undefined
      : id in points
        ? 'point'
        : axes.includes(id)
          ? 'line'
          : entities.get(id)?.type
  const [a, b] = [kind(c.a), kind(c.b)]
  for (const [id, k] of [
    [c.a, a],
    [c.b, b],
    [c.c, kind(c.c)],
  ] as const)
    if (id !== undefined && !k) throw Error(`The constraint ${c.id} uses ${id}, which is not in the sketch.`)
  const value = () => (c.value === undefined ? wrong('a value') : num(c.value, `dimension ${c.id}`))
  const size = () => {
    const v = value()
    return v > 0 ? v : wrong('a value greater than 0')
  }
  const center = (id: string) => {
    const e = entities.get(id)
    return e && e.type !== 'line' ? e.c : wrong('circles or arcs')
  }
  const ends = (id: string): [P2, P2] => {
    if (id === 'x_axis')
      return [
        [0, 0],
        [100, 0],
      ]
    if (id === 'y_axis')
      return [
        [0, 0],
        [0, 100],
      ]
    const e = entities.get(id)
    return e?.type === 'line' ? [points[e.a], points[e.b]] : wrong('lines')
  }
  const round = (k: string | undefined) => k === 'circle' || k === 'arc'
  switch (c.type) {
    case 'coincident':
      if (a !== 'point' || b !== 'point') wrong('two points')
      return [{ type: 'p2p_coincident', p1_id: c.a, p2_id: c.b }]
    case 'on': {
      const [p, e, k] = a === 'point' ? [c.a, c.b, b] : [c.b, c.a, a]
      if (kind(p) !== 'point' || !k || k === 'point') wrong('a point and a line, circle or arc')
      if (k === 'line') return [{ type: 'point_on_line_pl', p_id: p, l_id: e }]
      return [
        k === 'circle'
          ? { type: 'point_on_circle', p_id: p, c_id: e }
          : { type: 'point_on_arc', p_id: p, a_id: e },
      ]
    }
    case 'midpoint': {
      const [p, l] = a === 'point' ? [c.a, c.b] : [c.b, c.a]
      const e = entities.get(l ?? '')
      if (kind(p) !== 'point' || e?.type !== 'line') return wrong('a point and a line')
      return [{ type: 'p2p_symmetric_ppp', p1_id: e.a, p2_id: e.b, p_id: p }]
    }
    case 'horizontal':
    case 'vertical':
      if (a === 'line' && !b) return [{ type: c.type + '_l', l_id: c.a }]
      if (a === 'point' && b === 'point') return [{ type: c.type + '_pp', p1_id: c.a, p2_id: c.b }]
      return wrong('a line or two points')
    case 'parallel':
    case 'perpendicular':
      if (a !== 'line' || b !== 'line') wrong('two lines')
      return [{ type: c.type === 'parallel' ? 'parallel' : 'perpendicular_ll', l1_id: c.a, l2_id: c.b }]
    case 'tangent': {
      const joint = shared(entities.get(c.a), entities.get(c.b ?? ''), points)
      if (joint) return [joint]
      const [p, q, k, m] =
        b === 'line' || (b === 'circle' && a === 'arc') ? [c.b, c.a, b, a] : [c.a, c.b, a, b]
      if (k === 'line' && m === 'circle') return [{ type: 'tangent_lc', l_id: p, c_id: q }]
      if (k === 'line' && m === 'arc') return [{ type: 'tangent_la', l_id: p, a_id: q }]
      if (k === 'circle' && m === 'circle') return [{ type: 'tangent_cc', c1_id: p, c2_id: q }]
      if (k === 'circle' && m === 'arc') return [{ type: 'tangent_ca', c_id: p, a_id: q }]
      if (k === 'arc' && m === 'arc') return [{ type: 'tangent_aa', a1_id: p, a2_id: q }]
      return wrong('a line and a circle or arc, or two of those')
    }
    case 'equal': {
      if (a === 'line' && b === 'line') return [{ type: 'equal_length', l1_id: c.a, l2_id: c.b }]
      if (a === 'circle' && b === 'circle') return [{ type: 'equal_radius_cc', c1_id: c.a, c2_id: c.b }]
      if (a === 'arc' && b === 'arc') return [{ type: 'equal_radius_aa', a1_id: c.a, a2_id: c.b }]
      if (round(a) && round(b))
        return [
          { type: 'equal_radius_ca', c1_id: a === 'circle' ? c.a : c.b, a2_id: a === 'arc' ? c.a : c.b },
        ]
      return wrong('two lines, or two circles or arcs')
    }
    case 'concentric':
      if (!c.b) return wrong('two circles or arcs')
      return [{ type: 'p2p_coincident', p1_id: center(c.a), p2_id: center(c.b) }]
    case 'symmetric':
      if (a !== 'point' || b !== 'point' || kind(c.c) !== 'line') wrong('two points a and b, and a line c')
      return [{ type: 'p2p_symmetric_ppl', p1_id: c.a, p2_id: c.b, l_id: c.c }]
    case 'fix': {
      if (a !== 'point') wrong('a point')
      const [x, y] = points[c.a]
      return [
        { type: 'coordinate_x', p_id: c.a, x },
        { type: 'coordinate_y', p_id: c.a, y },
      ]
    }
    case 'distance': {
      const e = entities.get(c.a)
      if (e?.type === 'line' && !b)
        return [{ type: 'p2p_distance', p1_id: e.a, p2_id: e.b, distance: size() }]
      if (a === 'point' && b === 'point')
        return [{ type: 'p2p_distance', p1_id: c.a, p2_id: c.b, distance: size() }]
      if (a === 'point' && b === 'line')
        return [{ type: 'p2l_distance', p_id: c.a, l_id: c.b, distance: size() }]
      if (a === 'line' && b === 'point')
        return [{ type: 'p2l_distance', p_id: c.b, l_id: c.a, distance: size() }]
      if (e?.type === 'line' && b === 'line')
        return [{ type: 'p2l_distance', p_id: e.a, l_id: c.b, distance: size() }]
      return wrong('a line, two points, a point and a line, or two parallel lines')
    }
    case 'distance_x':
    case 'distance_y': {
      const e = entities.get(c.a)
      const [p, q] = e?.type === 'line' ? [e.a, e.b] : [c.b ?? 'origin', c.a]
      if (kind(p) !== 'point' || kind(q) !== 'point') wrong('a line or points')
      const k = c.type === 'distance_x' ? 0 : 1
      // A dimension is a size; it keeps the side the sketch is on. A negative
      // value turns it around.
      const side = points[q][k] - points[p][k] < 0 ? -1 : 1
      const prop = 'xy'[k]
      return [
        {
          type: 'difference',
          param1: { o_id: p, prop },
          param2: { o_id: q, prop },
          difference: side * value(),
        },
      ]
    }
    case 'radius':
    case 'diameter': {
      if (!round(a)) wrong('a circle or arc')
      const who =
        a === 'circle' ? { type: 'circle_' + c.type, c_id: c.a } : { type: 'arc_' + c.type, a_id: c.a }
      return [{ ...who, [c.type]: size() }]
    }
    case 'angle': {
      if (!c.b) return wrong('two lines')
      const [p, q] = [ends(c.a), ends(c.b)]
      const now = angle(q[0], q[1]) - angle(p[0], p[1])
      const v = value() * deg
      // The angle between two lines has four readings; keep the one drawn.
      const turns = [v, -v, v + Math.PI, Math.PI - v].flatMap((x) => [x, x - 2 * Math.PI, x + 2 * Math.PI])
      turns.sort((x, y) => Math.abs(x - now) - Math.abs(y - now))
      return [{ type: 'l2l_angle_ll', l1_id: c.a, l2_id: c.b, angle: turns[0] }]
    }
  }
}

// Tangency where a line or arc runs into an arc: the radius there is square to
// the line, or both centres line up. The general form cannot tell which way a
// curve leaves a point it already touches.
function shared(a: SketchEntity | undefined, b: SketchEntity | undefined, points: Record<string, P2>) {
  if (!a || !b || a.type === 'circle' || b.type === 'circle') return
  const joint = [a.a, a.b].find((p) => [b.a, b.b].some((q) => p === q || dist(points[p], points[q]) < 1e-6))
  if (!joint) return
  if (a.type === 'arc' && b.type === 'arc')
    return { type: 'point_on_line_ppp', p_id: joint, lp1_id: a.c, lp2_id: b.c }
  const [line, arc] = a.type === 'line' ? [a, b] : [b, a]
  if (line.type !== 'line' || arc.type !== 'arc') return
  return { type: 'perpendicular_pppp', l1p1_id: arc.c, l1p2_id: joint, l2p1_id: line.a, l2p2_id: line.b }
}

// ---- Closed shapes ------------------------------------------------------------

export type Curve =
  | { id: string; type: 'line'; from: P2; to: P2 }
  | { id: string; type: 'arc'; from: P2; mid: P2; to: P2 }
  | { id: string; type: 'circle'; center: P2; radius: number }
export type Loop = { curves: Curve[]; hole: boolean }

export function curveOf(e: SketchEntity, s: Pick<Solution, 'points' | 'radii'>): Curve {
  const at = (id: string): P2 => s.points[id] ?? fixedPoints[id]
  if (e.type === 'line') return { id: e.id, type: 'line', from: at(e.a), to: at(e.b) }
  if (e.type === 'circle') return { id: e.id, type: 'circle', center: at(e.c), radius: s.radii[e.id] ?? e.r }
  const [c, a, b] = [at(e.c), at(e.a), at(e.b)]
  const from = angle(c, a)
  let to = angle(c, b)
  if (to <= from) to += 2 * Math.PI
  const r = dist(c, a)
  const m = (from + to) / 2
  return { id: e.id, type: 'arc', from: a, mid: [c[0] + r * Math.cos(m), c[1] + r * Math.sin(m)], to: b }
}
// Any point in the middle of a curve, to recognise the face it becomes.
export function middle(c: Curve): P2 {
  if (c.type === 'line') return [(c.from[0] + c.to[0]) / 2, (c.from[1] + c.to[1]) / 2]
  return c.type === 'arc' ? c.mid : [c.center[0] - c.radius, c.center[1]]
}
// The centre of the circle through three points.
export function centre(a: P2, b: P2, c: P2): P2 | undefined {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
  if (Math.abs(d) < 1e-9) return
  const [x, y, z] = [a, b, c].map((p) => p[0] ** 2 + p[1] ** 2)
  return [
    (x * (b[1] - c[1]) + y * (c[1] - a[1]) + z * (a[1] - b[1])) / d,
    (x * (c[0] - b[0]) + y * (a[0] - c[0]) + z * (b[0] - a[0])) / d,
  ]
}
export function trace(c: Curve, steps = 24): P2[] {
  if (c.type === 'line') return [c.from, c.to]
  if (c.type === 'circle')
    return Array.from({ length: steps * 2 + 1 }, (_, k): P2 => {
      const t = (k / steps) * Math.PI
      return [c.center[0] + c.radius * Math.cos(t), c.center[1] + c.radius * Math.sin(t)]
    })
  const u = centre(c.from, c.mid, c.to)
  if (!u) return [c.from, c.mid, c.to]
  const left =
    (c.mid[0] - c.from[0]) * (c.to[1] - c.from[1]) - (c.mid[1] - c.from[1]) * (c.to[0] - c.from[0]) > 0
  const r = dist(u, c.from)
  const from = angle(u, c.from)
  let to = angle(u, c.to)
  if (left && to <= from) to += 2 * Math.PI
  if (!left && to >= from) to -= 2 * Math.PI
  return Array.from({ length: steps + 1 }, (_, k): P2 => {
    const t = from + ((to - from) * k) / steps
    return [u[0] + r * Math.cos(t), u[1] + r * Math.sin(t)]
  })
}
const flip = (c: Curve): Curve => (c.type === 'circle' ? c : { ...c, from: c.to, to: c.from })
const inside = ([x, y]: P2, path: P2[]) => {
  let odd = false
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const [a, b] = [path[i], path[j]]
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd
  }
  return odd
}

// The curves of an open sketch in order from one end to the other, for paths.
export function chain(s: Sketch, solution: Solution): Curve[] {
  const curves = (s.entities ?? []).filter((e) => !e.aux).map((e) => curveOf(e, solution))
  if (curves.length === 1) return curves
  const key = (p: P2) => Math.round(p[0] * 1e4) + ',' + Math.round(p[1] * 1e4)
  const parts = curves.map((c) => {
    if (c.type === 'circle') throw Error('A path is one run of lines and arcs, or a single circle.')
    return c
  })
  const ends = parts.flatMap((c) => [key(c.from), key(c.to)])
  const free = ends.filter((k) => ends.filter((x) => x === k).length === 1)
  const left = new Set(parts)
  let at = free[0] ?? ends[0]
  const out: Curve[] = []
  while (left.size) {
    const next = [...left].find((c) => key(c.from) === at || key(c.to) === at)
    if (!next) throw Error('The path is in pieces. Connect its lines end to end.')
    left.delete(next)
    const turned = key(next.from) === at ? next : (flip(next) as typeof next)
    out.push(turned)
    at = key(turned.to)
  }
  return out
}

// The closed loops of a sketch, outermost first. A loop inside another is a
// hole in it, one inside a hole is solid again.
export function loops(s: Sketch, solution: Solution): Loop[] {
  const curves = (s.entities ?? []).filter((e) => !e.aux).map((e) => curveOf(e, solution))
  const found: Curve[][] = curves.filter((c) => c.type === 'circle').map((c) => [c])
  const open = curves.filter((c) => c.type !== 'circle') as Exclude<Curve, { type: 'circle' }>[]
  const key = (p: P2) => Math.round(p[0] * 1e4) + ',' + Math.round(p[1] * 1e4)
  const meet = new Map<string, typeof open>()
  for (const c of open) for (const p of [c.from, c.to]) meet.set(key(p), [...(meet.get(key(p)) ?? []), c])
  const where = (k: string) =>
    '(' +
    k
      .split(',')
      .map((n) => Number(n) / 1e4)
      .join(', ') +
    ')'
  for (const [k, list] of meet) {
    const ids = list.map((c) => c.id).join(', ')
    if (list.length === 1) throw Error(`The sketch is open at ${where(k)}, the end of ${ids}.`)
    if (list.length > 2)
      throw Error(
        `${ids} all meet at ${where(k)}. Each corner joins two curves; make inner lines construction lines.`,
      )
  }
  const left = new Set(open)
  while (left.size) {
    const first = [...left][0]
    left.delete(first)
    const loop: Curve[] = [first]
    let end = first.to
    while (key(end) !== key(first.from)) {
      const next = meet.get(key(end))!.find((c) => left.has(c))
      if (!next) throw Error(`The sketch does not close at ${where(key(end))}.`)
      left.delete(next)
      const turned = (key(next.from) === key(end) ? next : flip(next)) as typeof next
      loop.push(turned)
      end = turned.to
    }
    found.push(loop)
  }
  const paths = found.map((l) => l.flatMap((c) => trace(c).slice(0, -1)))
  return found
    .map((l, k) => ({ curves: l, depth: paths.filter((p, j) => j !== k && inside(paths[k][0], p)).length }))
    .sort((a, b) => a.depth - b.depth)
    .map((l) => ({ curves: l.curves, hole: l.depth % 2 === 1 }))
}
