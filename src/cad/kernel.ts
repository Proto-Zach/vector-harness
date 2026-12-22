// Builds a Vector part into solids with replicad (OpenCascade compiled to
// WebAssembly). The caller loads OpenCascade and calls replicad's setOC first;
// see node-worker.ts.
//
// Building follows the timeline like Fusion 360: each feature runs in order,
// a failing feature is reported and skipped, and the rest still build, so a
// bad fillet radius shows as one red feature instead of an empty viewport.

import {
  draw,
  drawCircle,
  drawPolysides,
  drawRoundedRectangle,
  cast,
  drawText,
  genericSweep,
  iterTopo,
  makeBox,
  makeCompound,
  makeCylinder,
  makePlane,
  makeSphere,
  makeVertex,
  measureArea,
  Plane,
  measureDistanceBetween,
  measureVolume,
  type AnyShape,
  type Drawing,
  type Sketch as SingleSketch,
  type Shape3D,
} from 'replicad'
import {
  evaluate,
  resolveParams,
  type Expr,
  type Feature,
  type Part,
  type Profile,
  type Sketch,
} from './doc.js'
import { missingNames, select, type Vec } from './selectors.js'
import {
  describeFace,
  edgeEntities,
  faceEntities,
  inherit,
  nameTool,
  unit,
  type EdgeInfo,
  type FaceInfo,
  type NamedFace,
} from './names.js'
import { along, carry, dot, frameAt, scaled, turned, turnedOver, type Frame } from './place.js'
import { holeSizes } from './screws.js'
import {
  centre,
  chain,
  curveOf,
  isDrawn,
  loops,
  middle,
  solveSketch,
  type Curve,
  type Loop,
} from './sketch.js'

export type FeatureStatus = {
  id: string
  type: string
  ok: boolean
  skipped?: boolean
  error?: string
  // Built, but something needs a look: a lost face name, a cut that misses.
  warn?: string
  ms: number
  // Where a sketch feature's plane sits, for drag arrows and the sketch editor.
  frame?: Frame
  // How many ways its sketch can still move; 0 is fully defined.
  dof?: number
}
export type { Frame }
// Bodies are never changed in place: every step makes new ones, so earlier
// steps can be kept and reused. Face names are worked out on first use.
export type Body = { id: string; shape: Shape3D; faces: () => NamedFace[] }
// Files a part refers to, loaded by the caller. hash covers everything the
// file itself refers to.
export type Board = {
  outline: [number, number][]
  thickness: number
  holes: { x: number; y: number; diameter: number }[]
}
export type FileContent = { hash: string } & (
  | { kind: 'step'; shape: AnyShape }
  | { kind: 'board'; board: Board }
  | { kind: 'part'; part: Part }
  | { kind: 'error'; message: string }
)
export type Files = Map<string, FileContent>
export type Built = {
  bodies: Body[]
  status: FeatureStatus[]
  params: Record<string, number>
  error?: string
}

const axisVec: Record<'X' | 'Y' | 'Z', Vec> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] }

// OpenCascade throws WebAssembly exceptions with no message. Name the step
// and the usual cause instead.
const hints: Partial<Record<Feature['type'], string>> = {
  fillet: 'the radius may be too large for the selected edges, or an edge is tangent to its neighbours',
  chamfer: 'the distance may be too large for the selected edges',
  shell: 'the thickness may be too large, or a fillet is smaller than the wall',
  extrude: 'check that the profiles are closed and do not overlap themselves',
  revolve: 'the profile must not cross the axis',
  draft: 'pick side faces, not ones parallel to the plane they are tilted from',
  sweep: 'the path may turn more tightly than the profile is wide',
  loft: 'neighbouring sections may be too different or in the same plane',
}
function explain(f: Feature, e: unknown) {
  if (e instanceof Error && e.message) return e.message
  const hint = hints[f.type]
  return `OpenCascade could not compute this ${f.type}` + (hint ? `: ${hint}.` : '.')
}

// The state after each feature of recent builds. A build starts from the
// longest run of features it shares with one of them, so changing the last
// feature of a long timeline only runs that feature.
type Tool = { shape: Shape3D; faces: () => NamedFace[]; operation: string; body?: string }
// links: which component a joint tied to which.
type Link = { child: string; parent: string }
type Step = { key: string; bodies: Body[]; tools: Map<string, Tool>; links: Link[]; status: FeatureStatus }
export class BuildCache {
  private lines: Step[][] = []
  constructor(private keep = 12) {}
  start(keys: string[]): Step[] {
    let best: Step[] = []
    for (const line of this.lines) {
      let n = 0
      while (n < keys.length && n < line.length && line[n].key === keys[n]) n++
      if (n > best.length) best = line.slice(0, n)
    }
    return best
  }
  save(line: Step[]) {
    // A line that only repeats the start of another adds nothing.
    const covers = (a: Step[], b: Step[]) => a.length >= b.length && b.every((s, k) => s === a[k])
    if (this.lines.some((l) => covers(l, line))) return
    this.lines = [line, ...this.lines.filter((l) => !covers(line, l))].slice(0, this.keep)
  }
}
const once = <T>(make: () => T) => {
  let value: T | undefined
  return () => (value ??= make())
}

export function build(part: Part, upTo?: number, cache?: BuildCache, files: Files = new Map()): Built {
  let params: Record<string, number>
  try {
    params = resolveParams(part.params)
  } catch (e) {
    return { bodies: [], status: [], params: {}, error: (e as Error).message }
  }
  const num = (x: Expr, what: string) => {
    try {
      return evaluate(x, params)
    } catch (e) {
      throw Error(`${what}: ${(e as Error).message}`)
    }
  }
  const pos = (x: Expr, what: string) => {
    const v = num(x, what)
    if (!(v > 0)) throw Error(`${what} must be greater than 0 (got ${v})`)
    return v
  }
  const vec = (v: Expr[] | undefined, what: string): Vec =>
    v ? [num(v[0], what), num(v[1], what), num(v[2], what)] : [0, 0, 0]

  // What a feature is built from: its own fields and the parameters it uses.
  const active = part.features.filter((f, k) => !f.suppressed && (upTo === undefined || k <= upTo))
  const keys = active.map((f) => {
    const { name: _, ...fields } = f
    const text = JSON.stringify(fields)
    const used = [...new Set(text.match(/[A-Za-z_]\w*/g))].filter((w) => w in params)
    const file = f.type === 'component' ? files.get(f.file)?.hash : ''
    return text + file + used.map((w) => `;${w}=${params[w]}`).join('')
  })
  const line = cache?.start(keys) ?? []
  // The state the next feature starts from.
  let bodies: Body[] = [...(line.at(-1)?.bodies ?? [])]
  // Each solid feature's tool shape and operation, for pattern.
  const tools = new Map<string, Tool>(line.at(-1)?.tools)
  let links: Link[] = [...(line.at(-1)?.links ?? [])]
  let warnings: string[] = []
  let frame: Frame | undefined
  let dof: number | undefined

  const targetIndex = (body: string | undefined) => {
    if (!bodies.length) throw Error('There is no body yet; start with an extrude, revolve or primitive.')
    if (!body) return bodies.length - 1
    const k = bodies.findIndex((b) => b.id === body)
    if (k < 0) throw Error(`No body ${body}. Bodies: ${bodies.map((b) => b.id).join(', ')}`)
    return k
  }
  const combine = (
    id: string,
    tool: { shape: Shape3D; faces: () => NamedFace[] },
    operation: string,
    body?: string,
  ) => {
    if (operation === 'new' || (operation === 'join' && !bodies.length && !body)) {
      bodies.push({ id, shape: tool.shape, faces: tool.faces })
      return
    }
    const k = targetIndex(body)
    const before = bodies[k]
    const b = before.shape
    const next = (
      operation === 'join'
        ? b.fuse(tool.shape)
        : operation === 'cut'
          ? b.cut(tool.shape)
          : b.intersect(tool.shape)
    ) as Shape3D
    const count = next.faces.length
    if (!count)
      throw Error(operation === 'cut' ? 'this would remove the whole body' : 'the shapes do not overlap')
    if (operation === 'cut') {
      const had = new Set(b.faces.map((f) => f.hashCode))
      if (count === had.size && next.faces.every((f) => had.has(f.hashCode)))
        warnings.push(`This cut does not touch ${before.id}.`)
    }
    bodies[k] = {
      id: before.id,
      shape: next,
      faces: once(() => inherit(next, [...before.faces(), ...tool.faces()], id)),
    }
  }
  // A modified body: its faces keep their names, new ones are named after id.
  const modify = (k: number, shape: Shape3D, id: string, options?: { shell?: number }) => {
    const before = bodies[k]
    bodies[k] = { id: before.id, shape, faces: once(() => inherit(shape, before.faces(), id, options)) }
  }
  // A moved copy has the same faces in the same order.
  const carried = (shape: Shape3D, from: () => NamedFace[], rename = (n: string) => n) =>
    once(() => {
      const names = from()
      return nameTool(shape, (_, k) => rename(names[k]?.name ?? 'n' + (k + 1)))
    })
  // Entities a selector picks, warning about lasting names that are gone.
  const choose = (what: string, selector: string, items: (FaceInfo | EdgeInfo)[]) => {
    const picked = select(selector, items)
    const missing = missingNames(selector, items)
    if (!picked.length)
      throw Error(
        missing.length
          ? `The ${what} it used are gone: ${missing.join(', ')}. Pick them again.`
          : `${what} "${selector}" selects no ${what}`,
      )
    if (missing.length) warnings.push(`Some of its ${what} are gone: ${missing.join(', ')}. Pick them again.`)
    return picked
  }
  const solid = (
    f: Extract<Feature, { operation: string }>,
    shape: Shape3D,
    role: (info: FaceInfo, k: number) => string,
  ) => {
    const faces = once(() => nameTool(shape, (info, k) => f.id + '.' + role(info, k)))
    tools.set(f.id, { shape, faces, operation: f.operation, body: f.body })
    combine(f.id, { shape, faces }, f.operation, f.body)
  }
  // Roles of a shape swept along dir: its two ends, then its sides in order.
  const swept = (dir: Vec) => {
    let sides = 0
    return (info: FaceInfo) => {
      const along = info.dir ? info.dir[0] * dir[0] + info.dir[1] * dir[1] + info.dir[2] * dir[2] : 0
      return along > 1 - 1e-6 ? 'end' : along < -1 + 1e-6 ? 'start' : 'side' + ++sides
    }
  }

  const profileDrawing = (p: Profile, what: string): Drawing => {
    const c = 'center' in p && p.center ? [num(p.center[0], what), num(p.center[1], what)] : [0, 0]
    let d: Drawing
    switch (p.type) {
      case 'rect': {
        const w = pos(p.width, what + ' width')
        const h = pos(p.height, what + ' height')
        const r = p.radius === undefined ? 0 : num(p.radius, what + ' radius')
        if (r < 0 || r * 2 >= Math.min(w, h))
          throw Error(`${what} radius must be under half the shorter side`)
        d = drawRoundedRectangle(w, h, r || undefined)
        break
      }
      case 'circle':
        d = drawCircle(pos(p.diameter, what + ' diameter') / 2)
        break
      case 'regular': {
        const sides = Math.round(num(p.sides, what + ' sides'))
        if (sides < 3) throw Error(what + ' needs at least 3 sides')
        d = drawPolysides(pos(p.diameter, what + ' diameter') / 2, sides)
        break
      }
      case 'slot': {
        const l = pos(p.length, what + ' length')
        const w = pos(p.width, what + ' width')
        if (l <= w) throw Error(`${what} length must be longer than its width`)
        const half = (l - w) / 2
        d = drawRoundedRectangle(l - w, w)
          .fuse(drawCircle(w / 2).translate(-half, 0))
          .fuse(drawCircle(w / 2).translate(half, 0))
        if (p.angle !== undefined) d = d.rotate(num(p.angle, what + ' angle'))
        break
      }
      case 'polygon': {
        const pts = p.points.map(
          (q, k) => [num(q[0], `${what} point ${k}`), num(q[1], `${what} point ${k}`)] as [number, number],
        )
        let pen = draw(pts[0])
        for (const q of pts.slice(1)) pen = pen.lineTo(q)
        d = pen.close()
        break
      }
    }
    return c[0] || c[1] ? d.translate(c[0], c[1]) : d
  }
  // A sketch as one flat region, with the curves its sides come from.
  const sketchDrawing = (
    s: Sketch,
    wall?: number,
  ): { drawing: Drawing; curves: Curve[]; found: Loop[]; pieces?: Drawing[] } => {
    let d: Drawing | undefined
    const cuts: Drawing[] = []
    let found: Loop[] = []
    s.profiles.forEach((p, k) => {
      const one = profileDrawing(p, `profile ${k + 1} (${p.type})`)
      if (p.cut) cuts.push(one)
      else d = d ? d.fuse(one) : one
    })
    if (isDrawn(s)) {
      const solution = solveSketch(s, num)
      dof = solution.dof
      if (solution.problem) throw Error(solution.problem)
      if (wall) {
        const lines = (s.entities ?? []).filter((e) => !e.aux).map((e) => curveOf(e, solution))
        const pieces = strokes(lines, wall)
        return { drawing: pieces[0], curves: [], found: [], pieces }
      }
      found = loops(s, solution)
      for (const l of found) {
        const one = loopDrawing(l.curves)
        if (l.hole) d = d!.cut(one)
        else d = d ? d.fuse(one) : one
      }
    }
    if (!d) throw Error('The sketch needs at least one closed shape.')
    for (const c of cuts) d = d.cut(c)
    return { drawing: d, curves: found.flatMap((l) => l.curves), found }
  }
  const plane = (s: Sketch, shift = 0) => {
    const { origin, x, z } = planeOf(s.plane, bodies)
    const by = (s.offset === undefined ? 0 : num(s.offset, 'sketch offset')) + shift
    const at: Vec = [origin[0] + z[0] * by, origin[1] + z[1] * by, origin[2] + z[2] * by]
    const pl = new Plane(at, x, z)
    frame = { origin: at, x: toVec(pl.xDir), y: toVec(pl.yDir), z: toVec(pl.zDir) }
    return pl
  }
  // Names the sides of a swept sketch after the curves they come from, so
  // drawing one more line leaves the other names alone.
  const byCurve = (
    shape: Shape3D,
    curves: Curve[],
    f: Frame,
    caps: (info: FaceInfo) => string | undefined,
    rest?: string,
  ) => {
    const points = curves.map((c) => {
      const [u, v] = middle(c)
      return {
        id: c.id,
        vertex: makeVertex([0, 1, 2].map((k) => f.origin[k] + f.x[k] * u + f.y[k] * v) as Vec),
      }
    })
    let sides = 0
    return (info: FaceInfo, k: number) => {
      const cap = caps(info)
      if (cap) return cap
      sides++
      const from = points.find((p) => measureDistanceBetween(p.vertex, shape.faces[k]) < 1e-5)
      return from?.id ?? rest ?? 'side' + sides
    }
  }
  const ending = (dir: Vec) => (info: FaceInfo) => {
    const along = info.dir ? dot(info.dir, dir) : 0
    return along > 1 - 1e-6 ? 'end' : along < -1 + 1e-6 ? 'start' : undefined
  }
  // How far the bodies reach from a plane, along its normal.
  const reach = (f: Frame) => {
    let far = 0
    for (const b of bodies) {
      const [lo, hi] = b.shape.boundingBox.bounds
      for (const x of [lo[0], hi[0]])
        for (const y of [lo[1], hi[1]])
          for (const z of [lo[2], hi[2]])
            far = Math.max(far, Math.abs(dot([x - f.origin[0], y - f.origin[1], z - f.origin[2]], f.z)))
    }
    return far + 1
  }

  const run = (f: Feature) => {
    switch (f.type) {
      case 'extrude': {
        let distance = num(f.distance, 'distance')
        let pl = plane(f.sketch)
        const { drawing, curves, found, pieces } = sketchDrawing(
          f.sketch,
          f.wall === undefined ? undefined : pos(f.wall, 'wall'),
        )
        let limit: { at: Vec; dir: Vec } | undefined
        if (f.until === 'all') distance = reach(frame!) * (distance < 0 ? -1 : 1) * (f.symmetric ? 2 : 1)
        else if (f.until) {
          const face = findFace(f.until, bodies).info
          if (face.geom !== 'PLANE' || !face.dir) throw Error('Extrude up to a flat face.')
          const gap: Vec = [0, 1, 2].map((k) => (face.on ?? face.center)[k] - frame!.origin[k]) as Vec
          const slope = dot(face.dir, frame!.z)
          if (Math.abs(slope) < 1e-6)
            throw Error('That face runs along the extrusion, so it cannot stop there.')
          distance = dot(gap, face.dir) / slope
          if (Math.abs(slope) < 1 - 1e-9) {
            limit = { at: face.on ?? face.center, dir: face.dir }
            distance = (reach(frame!) + Math.abs(distance)) * Math.sign(distance || 1)
          }
        }
        if (Math.abs(distance) < 1e-9) throw Error('distance must not be 0')
        const both = f.symmetric && (!f.until || f.until === 'all')
        if (both) pl = plane(f.sketch, -Math.abs(distance) / 2)
        const taper = f.draft === undefined ? 0 : num(f.draft, 'draft')
        if (Math.abs(taper) >= 80) throw Error('draft must be under 80 degrees')
        const length = both ? Math.abs(distance) : distance
        const n = distance < 0 && !both ? (frame!.z.map((x) => -x) as Vec) : frame!.z
        // Sides lean inward going away from the sketch, and holes open up.
        const lean = (d: Drawing, hole = false) => {
          const straight = d.sketchOnPlane(pl).extrude(length) as Shape3D
          const sides = straight.faces.filter((q) => !ending(n)(describeFace(q)))
          return straight.draft(taper * Math.sign(length) * (hole ? -1 : 1), (q) => q.inList(sides), pl)
        }
        let shape: Shape3D
        if (pieces) {
          if (taper) throw Error('A wall cannot have a draft angle. Add a draft feature after it.')
          shape = pieces
            .map((d) => d.sketchOnPlane(pl).extrude(length) as Shape3D)
            .reduce((all, one) => all.fuse(one) as Shape3D)
            .simplify() as Shape3D
        } else if (!taper) shape = drawing.sketchOnPlane(pl).extrude(length) as Shape3D
        else if (!found.length || f.sketch.profiles.length) shape = lean(drawing)
        else
          // OpenCascade cannot tilt a full cylinder, so circles become cones.
          shape = found
            .map((l) => {
              const c = l.curves[0]
              if (c.type !== 'circle') return { hole: l.hole, shape: lean(loopDrawing(l.curves), l.hole) }
              const far = c.radius - Math.abs(length) * Math.tan((taper * Math.PI) / 180) * (l.hole ? -1 : 1)
              if (far <= 0) throw Error(`With this draft the circle ${c.id} closes before the end.`)
              const ring = (r: number, by: number) =>
                drawCircle(r)
                  .translate(c.center[0], c.center[1])
                  .sketchOnPlane(
                    new Plane(
                      [0, 1, 2].map((k) => frame!.origin[k] + frame!.z[k] * by) as Vec,
                      frame!.x,
                      frame!.z,
                    ),
                  ) as SingleSketch
              return {
                hole: l.hole,
                shape: ring(c.radius, 0).loftWith(ring(far, length), { ruled: true }) as Shape3D,
              }
            })
            .reduce((all, l) => ({
              hole: false,
              shape: (l.hole ? all.shape.cut(l.shape) : all.shape.fuse(l.shape)) as Shape3D,
            })).shape
        // Circles are drawn as two halves; make each one face again.
        if (curves.some((c) => c.type === 'circle')) shape = shape.simplify() as Shape3D
        if (limit) shape = trim(shape, limit, frame!)
        const role = curves.length ? byCurve(shape, curves, frame!, ending(n)) : swept(n)
        return solid(f, shape, (info, k) =>
          limit && info.dir && dot(info.dir, limit.dir) ** 2 > 1 - 1e-9 ? 'end' : role(info, k),
        )
      }
      case 'revolve': {
        const angle = num(f.angle, 'angle')
        const pl = plane(f.sketch)
        const dir = f.axis === 'x' ? pl.xDir : pl.yDir
        const { drawing, curves } = sketchDrawing(f.sketch)
        const shape = drawing
          .sketchOnPlane(pl)
          .revolve([dir.x, dir.y, dir.z], {
            origin: [pl.origin.x, pl.origin.y, pl.origin.z],
            angle,
          })
          .simplify() as Shape3D
        let sides = 0
        const at = frame!
        // The flat ends of a partial turn hold the sketch plane's own normal.
        const start = (info: FaceInfo) =>
          Math.abs(angle) < 360 &&
          info.dir &&
          Math.abs(dot(info.dir, at.z)) > 1 - 1e-6 &&
          Math.abs(dot([0, 1, 2].map((k) => (info.on ?? info.center)[k] - at.origin[k]) as Vec, at.z)) < 1e-6
            ? 'start'
            : undefined
        return solid(
          f,
          shape,
          curves.length ? byCurve(shape, curves, at, start, 'end') : () => 'side' + ++sides,
        )
      }
      case 'box': {
        const [x, y, z] = f.size.map((v, k) => pos(v, 'size ' + 'xyz'[k]))
        const c = f.at ? vec(f.at, 'at') : [0, 0, z / 2]
        const shape = makeBox(
          [c[0] - x / 2, c[1] - y / 2, c[2] - z / 2],
          [c[0] + x / 2, c[1] + y / 2, c[2] + z / 2],
        )
        return solid(f, shape, (info) => {
          const d = info.dir ?? [0, 0, 0]
          const k = d.findIndex((v) => Math.abs(v) > 0.5)
          return (
            [
              ['left', 'right'],
              ['front', 'back'],
              ['bottom', 'top'],
            ][k]?.[d[k] > 0 ? 1 : 0] ?? 'side'
          )
        })
      }
      case 'cylinder': {
        const shape = makeCylinder(
          pos(f.diameter, 'diameter') / 2,
          pos(f.height, 'height'),
          vec(f.at, 'at'),
          axisVec[f.direction],
        )
        const role = swept(axisVec[f.direction])
        return solid(f, shape, (info) => role(info).replace(/\d+$/, ''))
      }
      case 'sphere': {
        return solid(f, makeSphere(pos(f.diameter, 'diameter') / 2).translate(vec(f.at, 'at')), () => 'side')
      }
      case 'fillet':
      case 'chamfer': {
        const k = targetIndex(f.body)
        const shape = bodies[k].shape
        const size = f.type === 'fillet' ? pos(f.radius, 'radius') : pos(f.distance, 'distance')
        const edges = shape.edges
        const picked = choose('edges', f.edges, edgeEntities(shape, bodies[k].faces()))
        const list = picked.map((i) => edges[i])
        const next =
          f.type === 'fillet'
            ? shape.fillet(size, (e) => e.inList(list))
            : shape.chamfer(size, (e) => e.inList(list))
        return modify(k, next, f.id)
      }
      case 'shell': {
        const k = targetIndex(f.body)
        const shape = bodies[k].shape
        const faces = shape.faces
        const picked = choose('faces', f.faces, faceEntities(bodies[k].faces()))
        const list = picked.map((i) => faces[i])
        const wall = pos(f.thickness, 'thickness')
        return modify(
          k,
          shape.shell(wall, (q) => q.inList(list)),
          f.id,
          { shell: wall },
        )
      }
      case 'pattern': {
        const tool = tools.get(f.feature)
        if (!tool) throw Error(`pattern feature ${f.feature} is not an earlier solid feature`)
        const count = Math.round(num(f.count, 'count'))
        if (count < 2 || count > 500) throw Error('count must be between 2 and 500')
        const body = f.body ?? (tool.operation === 'new' ? f.feature : tool.body)
        for (let n = 1; n < count; n++) {
          let copy: Shape3D
          if (f.kind === 'linear') {
            if (f.spacing === undefined) throw Error('a linear pattern needs spacing')
            const step = num(f.spacing, 'spacing') * n
            const a = axisVec[f.direction ?? 'X']
            copy = tool.shape.clone().translate([a[0] * step, a[1] * step, a[2] * step])
          } else {
            const total = f.angle === undefined ? 360 : num(f.angle, 'angle')
            const each = Math.abs(total) >= 360 ? total / count : total / (count - 1)
            copy = tool.shape.clone().rotate(each * n, [0, 0, 0], axisVec[f.axis ?? 'Z'])
          }
          // The nth copy's faces: pins.2-side for the side of the second pin.
          const faces = carried(
            copy,
            tool.faces,
            (name) => `${f.id}.${n + 1}-${name.split('.').slice(1).join('.')}`,
          )
          combine(
            `${f.id}-${n}`,
            { shape: copy, faces },
            tool.operation === 'new' ? 'join' : tool.operation,
            body,
          )
        }
        return
      }
      case 'mirror': {
        const k = targetIndex(f.body)
        const shape = bodies[k].shape
        const image = shape.clone().mirror(f.plane) as Shape3D
        const before = bodies[k]
        if (!f.keep) {
          bodies[k] = { id: before.id, shape: image, faces: carried(image, before.faces) }
          return
        }
        const mirrored = carried(image, before.faces, (name) => `${f.id}.${name.replace('.', '-')}`)
        const next = shape.fuse(image) as Shape3D
        bodies[k] = {
          id: before.id,
          shape: next,
          faces: once(() => inherit(next, [...before.faces(), ...mirrored()], f.id)),
        }
        return
      }
      case 'move': {
        const k = targetIndex(f.body)
        const before = bodies[k]
        // translate and rotate free the shape they are called on.
        let shape = before.shape.clone() as Shape3D
        if (f.rotate) shape = shape.rotate(num(f.rotate.angle, 'angle'), [0, 0, 0], axisVec[f.rotate.axis])
        if (f.translate) shape = shape.translate(vec(f.translate, 'translate'))
        bodies[k] = { id: before.id, shape, faces: carried(shape, before.faces) }
        return
      }
      case 'hole': {
        const k = targetIndex(f.body)
        const at = planeOf({ face: f.face, body: bodies[k].id }, bodies)
        frame = at
        const table = holeSizes(f)
        const d = f.diameter === undefined ? table.diameter : pos(f.diameter, 'diameter')
        if (!d) throw Error('Choose a screw size or set the diameter.')
        const deep = f.depth !== undefined ? pos(f.depth, 'depth') : (table.depth ?? reach(at))
        const head = table.head && {
          across: table.head.across,
          depth: f.headDepth !== undefined ? pos(f.headDepth, 'headDepth') : table.head.depth,
        }
        if (f.head !== 'none' && !head) throw Error('A screw head needs a screw size.')
        if (head && head.across <= d) throw Error('The hole is wider than the screw head.')
        const one = ([u, v]: [number, number]) => {
          const p = along(along(at.origin, at.x, u), at.y, v)
          // Half the hole's section, turned about its axis: x is the radius and
          // y goes into the part.
          const side = new Plane(p, at.x, at.y)
          const r = d / 2
          const points: [number, number][] =
            f.head === 'socket'
              ? [
                  [head!.across / 2, 0],
                  [head!.across / 2, head!.depth],
                  [r, head!.depth],
                  [r, deep],
                ]
              : f.head === 'countersunk'
                ? [
                    [head!.across / 2, 0],
                    [r, head!.across / 2 - r],
                    [r, deep],
                  ]
                : [
                    [r, 0],
                    [r, deep],
                  ]
          if (points.at(-2)![1] >= deep) throw Error('The hole is not deep enough for the screw head.')
          let pen = draw([0, 0])
          for (const q of points) pen = pen.lineTo(q)
          const section = pen.lineTo([0, deep]).close().sketchOnPlane(side)
          let hole = section.revolve(scaled(at.z, -1), { origin: p }) as Shape3D
          if (f.head === 'hex')
            hole = hole.fuse(
              drawPolysides(head!.across / Math.sqrt(3), 6)
                .sketchOnPlane(new Plane(p, at.x, at.z))
                .extrude(-head!.depth) as Shape3D,
            ) as Shape3D
          return hole
        }
        const holes = f.points.map((q, n) => one([num(q[0], `point ${n + 1}`), num(q[1], `point ${n + 1}`)]))
        const named = holes.map((h, n) => {
          let flat = 0
          return nameTool(h, (info) => {
            const what =
              info.geom === 'CONE'
                ? 'sink'
                : info.geom === 'CYLINDRE'
                  ? Math.abs((info.radius ?? 0) - d / 2) < 1e-6
                    ? 'side'
                    : 'head'
                  : 'flat' + ++flat
            return `${f.id}.${n + 1}-${what}`
          })
        })
        const shape = (holes.length === 1 ? holes[0] : makeCompound(holes)) as Shape3D
        const faces = once(() => named.flat())
        tools.set(f.id, { shape, faces, operation: 'cut', body: bodies[k].id })
        return combine(f.id, { shape, faces }, 'cut', bodies[k].id)
      }
      case 'loft': {
        const wires = f.sections.map((s, n) => {
          const pl = plane(s)
          const { found, drawing } = sketchDrawing(s)
          if (found.length > 1)
            throw Error(`Section ${n + 1} has a hole or a second shape. Loft one outline at a time.`)
          return drawing.sketchOnPlane(pl) as SingleSketch
        })
        const first = frame!
        const shape = wires[0].loftWith(wires.slice(1), { ruled: !!f.ruled }) as Shape3D
        let sides = 0
        let ends = 0
        return solid(f, shape, (info) =>
          info.dir && Math.abs(dot(info.dir, first.z)) > 1 - 1e-6
            ? (['start', 'end'][ends++] ?? 'end' + ends)
            : 'side' + ++sides,
        )
      }
      case 'sweep': {
        const profile = sketchDrawing(f.sketch)
        const pl = plane(f.path)
        const solution = isDrawn(f.path) ? solveSketch(f.path, num) : undefined
        if (!solution) throw Error('Draw the path as lines and arcs.')
        if (solution.problem) throw Error('Path: ' + solution.problem)
        const run = chain(f.path, solution)
        const spine = () => {
          if (run[0].type === 'circle') return (loopDrawing(run).sketchOnPlane(pl) as SingleSketch).wire
          let pen = draw(run[0].from)
          for (const c of run)
            if (c.type !== 'circle')
              pen = c.type === 'line' ? pen.lineTo(c.to) : pen.threePointsArcTo(c.to, c.mid)
          return (pen.done().sketchOnPlane(pl) as SingleSketch).wire
        }
        // The profile stands square to the path with its Y along the path
        // plane's normal.
        const one = (d: Drawing) => {
          const path = spine()
          const t = toVec(path.tangentAt(1e-9))
          const y = frame!.z
          const x = [y[1] * t[2] - y[2] * t[1], y[2] * t[0] - y[0] * t[2], y[0] * t[1] - y[1] * t[0]] as Vec
          const start = d.sketchOnPlane(new Plane(toVec(path.startPoint), x, t)) as SingleSketch
          return genericSweep(start.wire, path, {
            transitionMode: 'right',
            forceProfileSpineOthogonality: true,
          }) as Shape3D
        }
        // A tube is its outside less its inside: a sweep takes one outline.
        const shape = profile.found.length
          ? profile.found
              .map((l) => ({ hole: l.hole, shape: one(loopDrawing(l.curves)) }))
              .reduce((all, l) => ({
                hole: false,
                shape: (l.hole ? all.shape.cut(l.shape) : all.shape.fuse(l.shape)) as Shape3D,
              })).shape
          : one(profile.drawing)
        let sides = 0
        return solid(f, shape.simplify() as Shape3D, () => 'side' + ++sides)
      }
      case 'draft': {
        const k = targetIndex(f.body)
        const shape = bodies[k].shape
        const picked = choose('faces', f.faces, faceEntities(bodies[k].faces())).map((i) => shape.faces[i])
        const at = planeOf(f.plane, bodies)
        if (picked.some((q) => (q.geomType as string) !== 'PLANE'))
          throw Error(
            'Only flat faces can be tilted. For a round part, set the draft angle on its extrusion.',
          )
        const next = shape.draft(
          num(f.angle, 'angle'),
          (q) => q.inList(picked),
          new Plane(at.origin, at.x, at.z),
        )
        // Tilting keeps every face in its place, so the names carry over.
        const before = bodies[k]
        if (next.faces.length !== shape.faces.length) return modify(k, next, f.id)
        bodies[k] = { id: before.id, shape: next, faces: carried(next, before.faces) }
        return
      }
      case 'text': {
        const at = planeOf(f.plane, bodies)
        frame = at
        let d = drawText(f.text, { fontSize: pos(f.size, 'size'), fontFamily: f.bold ? 'bold' : 'regular' })
        // Centred on its place, like a stamp.
        const [w, h] = d.boundingBox.center
        d = d.translate(-w, -h)
        if (f.angle !== undefined) d = d.rotate(num(f.angle, 'angle'), [0, 0])
        if (f.at) d = d.translate(num(f.at[0], 'at'), num(f.at[1], 'at'))
        const depth = pos(f.depth, 'depth')
        const shape = d
          .sketchOnPlane(new Plane(at.origin, at.x, at.z))
          .extrude(f.operation === 'cut' ? -depth : depth) as Shape3D
        const role = swept(f.operation === 'cut' ? scaled(at.z, -1) : at.z)
        return solid(f, shape, role)
      }
      case 'combine': {
        const k = targetIndex(f.body)
        const main = bodies[k]
        const others = f.with.map((id) => {
          const b = bodies.find((x) => x.id === id)
          if (!b) throw Error(`No body ${id}. Bodies: ${bodies.map((x) => x.id).join(', ')}`)
          if (b === main) throw Error('A body cannot be combined with itself.')
          return b
        })
        for (const o of others) combine(f.id, o, f.operation, main.id)
        if (!f.keep) bodies = bodies.filter((b) => !others.some((o) => o.id === b.id))
        return
      }
      case 'component': {
        const file = files.get(f.file)
        if (!file) throw Error(`The file ${f.file} is missing.`)
        const parts = load(f.id, file, f.params, num, files)
        if (!parts.length) throw Error(`${f.file} has no bodies.`)
        const [rx, ry, rz] = f.rotate ? vec(f.rotate, 'rotate') : [0, 0, 0]
        const at = vec(f.at, 'at')
        for (const p of parts) {
          let shape = p.shape.clone() as Shape3D
          if (rx) shape = shape.rotate(rx, [0, 0, 0], [1, 0, 0])
          if (ry) shape = shape.rotate(ry, [0, 0, 0], [0, 1, 0])
          if (rz) shape = shape.rotate(rz, [0, 0, 0], [0, 0, 1])
          if (f.at) shape = shape.translate(at)
          bodies.push({ id: p.id, shape, faces: carried(shape, p.faces) })
        }
        frame = { origin: at, x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
        return
      }
      case 'joint': {
        // Everything tied to the moving component goes along.
        const moving = new Set([f.move])
        for (let n = -1; n !== moving.size;) {
          n = moving.size
          for (const l of links) if (moving.has(l.parent)) moving.add(l.child)
        }
        const mine = (b: Body) => moving.has(owner(b.id))
        if (!bodies.some((b) => owner(b.id) === f.move))
          throw Error(
            `No component ${f.move}. Components: ${[...new Set(bodies.map((b) => owner(b.id)))].join(', ')}`,
          )
        const a = connector(
          f.a,
          bodies.filter((b) => owner(b.id) === f.move),
        )
        const still = bodies.filter((b) => !mine(b))
        const b = connector(f.b, still)
        const offset = num(f.offset, 'offset')
        const angle = num(f.angle, 'angle')
        const drive = f.kind === 'revolute' ? angle : offset
        for (const [limit, low] of [
          [f.min, true],
          [f.max, false],
        ] as const) {
          if (limit === undefined || f.kind === 'rigid') continue
          const v = num(limit, low ? 'min' : 'max')
          if (low ? drive < v - 1e-9 : drive > v + 1e-9) warnings.push(`It is past its limit of ${v}.`)
        }
        const goal = { ...turned(b.frame, angle), origin: along(b.frame.origin, b.frame.z, offset) }
        const { axis, angle: turn, shift } = carry(a.frame, f.flip ? goal : turnedOver(goal))
        bodies = bodies.map((q) => {
          if (!mine(q)) return q
          let shape = q.shape.clone() as Shape3D
          if (turn > 1e-9) shape = shape.rotate(turn, [0, 0, 0], axis)
          shape = shape.translate(shift)
          return { id: q.id, shape, faces: carried(shape, q.faces) }
        })
        links = [...links, { child: f.move, parent: owner(b.body.id) }]
        frame = goal
        return
      }
    }
  }

  for (let k = line.length; k < active.length; k++) {
    const f = active[k]
    const t = performance.now()
    const before = [...bodies]
    const tied = links
    warnings = []
    frame = undefined
    dof = undefined
    let status: FeatureStatus
    try {
      run(f)
      status = { id: f.id, type: f.type, ok: true, ms: Math.round(performance.now() - t) }
      if (warnings.length) status.warn = warnings.join(' ')
    } catch (e) {
      // A pattern can fail halfway; leave the bodies as they were.
      bodies = before
      links = tied
      status = {
        id: f.id,
        type: f.type,
        ok: false,
        error: explain(f, e),
        ms: Math.round(performance.now() - t),
      }
    }
    if (frame) status.frame = frame
    if (dof !== undefined) status.dof = dof
    line.push({ key: keys[k], bodies: [...bodies], tools: new Map(tools), links, status })
  }
  cache?.save(line)
  const built = new Map(line.map((s) => [s.status.id, s.status]))
  const status = part.features.map(
    (f): FeatureStatus => built.get(f.id) ?? { id: f.id, type: f.type, ok: true, skipped: true, ms: 0 },
  )
  return { bodies, status, params }
}

// The component a body belongs to; a component of several bodies names them
// component/body.
export const owner = (body: string) => body.split('/')[0]

const imported = new WeakMap<AnyShape, Shape3D[]>()
// The bodies of a file, at the origin, named after the component.
function load(
  id: string,
  file: FileContent,
  own: Record<string, Expr> | undefined,
  num: (x: Expr, what: string) => number,
  files: Files,
): Body[] {
  if (file.kind === 'error') throw Error(file.message)
  if (file.kind === 'step') {
    let solids = imported.get(file.shape)
    if (!solids) {
      solids = [...iterTopo(file.shape.wrapped, 'solid')].map((s) => cast(s as never) as Shape3D)
      imported.set(file.shape, solids)
    }
    if (!solids.length) throw Error('This STEP file holds surfaces but no solid.')
    return solids.map((shape, k) => ({
      id: solids.length > 1 ? `${id}/${k + 1}` : id,
      shape,
      faces: once(() => nameTool(shape, (_, n) => `${id}.${solids.length > 1 ? k + 1 + '-' : ''}f${n + 1}`)),
    }))
  }
  if (file.kind === 'board') {
    const { outline, thickness, holes } = file.board
    let pen = draw(outline[0])
    for (const p of outline.slice(1)) pen = pen.lineTo(p)
    let d: Drawing = pen.close()
    for (const h of holes) d = d.cut(drawCircle(h.diameter / 2).translate(h.x, h.y))
    const shape = (d.sketchOnPlane('XY').extrude(thickness) as Shape3D).simplify() as Shape3D
    let sides = 0
    let bores = 0
    const faces = once(() =>
      nameTool(shape, (info) =>
        info.geom === 'CYLINDRE'
          ? `${id}.hole${++bores}`
          : info.dir && Math.abs(info.dir[2]) > 0.99
            ? `${id}.${info.dir[2] > 0 ? 'top' : 'bottom'}`
            : `${id}.side${++sides}`,
      ),
    )
    return [{ id, shape, faces }]
  }
  const part = structuredClone(file.part)
  for (const [name, value] of Object.entries(own ?? {})) {
    if (!(name in part.params)) throw Error(`The part has no parameter ${name}.`)
    part.params[name] = num(value, name)
  }
  const inner = build(part, undefined, partCache, files)
  const bad = inner.error ?? inner.status.find((s) => !s.ok)?.error
  if (bad) throw Error('The part has a problem: ' + bad)
  return inner.bodies.map((b) => ({
    id: inner.bodies.length > 1 ? `${id}/${b.id.replaceAll('/', '-')}` : id,
    shape: b.shape,
    faces: once(() => b.faces().map((q) => ({ ...q, name: `${id}.${q.name.replaceAll('.', '-')}` }))),
  }))
}
const partCache = new BuildCache(20)

// The place and direction a joint uses on a face or edge.
function connector(name: string, bodies: Body[]): { frame: Frame; body: Body } {
  const wanted = name.replace(/^@/, '')
  if (!wanted.includes('|')) {
    const { info, body } = findFace(wanted, bodies)
    if (info.geom === 'PLANE' && info.dir) return { frame: frameAt(info.center, info.dir), body }
    if (info.axis) {
      const c = info.center
      const by = dot([c[0] - info.axis.at[0], c[1] - info.axis.at[1], c[2] - info.axis.at[2]], info.axis.dir)
      return { frame: frameAt(along(info.axis.at, info.axis.dir, by), info.axis.dir), body }
    }
    throw Error('A joint needs a flat face, a round face or an edge.')
  }
  for (const body of bodies) {
    const faces = body.faces()
    const items = edgeEntities(body.shape, faces)
    const k = select('@' + wanted, items)[0]
    if (k === undefined) continue
    const e = items[k]
    if (e.geom === 'LINE' && e.dir) return { frame: frameAt(e.center, e.dir), body }
    // A round edge faces the way its flat side does.
    const flat = faces.find((f) => e.between?.includes(f.name) && f.info.geom === 'PLANE' && f.info.dir)
    if (e.geom === 'CIRCLE' && flat) return { frame: frameAt(e.center, flat.info.dir!), body }
    throw Error('Pick a straight edge, or a round edge of a flat face.')
  }
  throw Error(`The edge ${wanted} is gone. Pick it again.`)
}

// Lines and arcs as walls of an even width, with round corners where they meet.
function strokes(curves: Curve[], width: number): Drawing[] {
  const half = width / 2
  const key = (p: [number, number]) => Math.round(p[0] * 1e4) + ',' + Math.round(p[1] * 1e4)
  const ends = new Map<string, { at: [number, number]; n: number }>()
  const all: Drawing[] = []
  const add = (d: Drawing) => void all.push(d)
  for (const c of curves) {
    if (c.type === 'circle') {
      const [x, y] = c.center
      const ring = drawCircle(c.radius + half)
      add((c.radius > half ? ring.cut(drawCircle(c.radius - half)) : ring).translate(x, y))
      continue
    }
    for (const at of [c.from, c.to]) ends.set(key(at), { at, n: (ends.get(key(at))?.n ?? 0) + 1 })
    const out = (p: [number, number], n: [number, number], by: number): [number, number] => [
      p[0] + n[0] * by,
      p[1] + n[1] * by,
    ]
    if (c.type === 'line') {
      const l = Math.hypot(c.to[0] - c.from[0], c.to[1] - c.from[1])
      const n: [number, number] = [-(c.to[1] - c.from[1]) / l, (c.to[0] - c.from[0]) / l]
      add(
        draw(out(c.from, n, half))
          .lineTo(out(c.to, n, half))
          .lineTo(out(c.to, n, -half))
          .lineTo(out(c.from, n, -half))
          .close(),
      )
    } else {
      const m = centre(c.from, c.mid, c.to)!
      const r = Math.hypot(c.from[0] - m[0], c.from[1] - m[1])
      if (r <= half) throw Error(`The arc ${c.id} is too tight for this wall.`)
      const at = (p: [number, number], by: number) => out(p, [(p[0] - m[0]) / r, (p[1] - m[1]) / r], by)
      add(
        draw(at(c.from, half))
          .threePointsArcTo(at(c.to, half), at(c.mid, half))
          .lineTo(at(c.to, -half))
          .threePointsArcTo(at(c.from, -half), at(c.mid, -half))
          .close(),
      )
    }
  }
  for (const { at, n } of ends.values()) if (n > 1) add(drawCircle(half).translate(at[0], at[1]))
  if (!all.length) throw Error('Draw at least one line for the wall.')
  return all
}

function loopDrawing(curves: Curve[]): Drawing {
  const [first] = curves
  if (first.type === 'circle') return drawCircle(first.radius).translate(first.center[0], first.center[1])
  if (curves.length < 2) throw Error('A closed shape needs at least two curves.')
  let pen = draw(first.from)
  curves.forEach((c, k) => {
    if (c.type === 'circle') return
    // End exactly where the loop began, whatever the solver's last digits say.
    const to = k === curves.length - 1 ? first.from : c.to
    pen = c.type === 'line' ? pen.lineTo(to) : pen.threePointsArcTo(to, c.mid)
  })
  return pen.close()
}

// A face by its lasting name, on any body.
export function findFace(name: string, bodies: Body[], body?: string) {
  const wanted = name.replace(/^@/, '')
  for (const b of [...bodies].reverse()) {
    if (body && b.id !== body) continue
    const faces = b.faces()
    const items = faceEntities(faces)
    const k = items.findIndex((i) => i.name === wanted || (i.nth && `${i.name}#${i.nth}` === wanted))
    if (k >= 0) return { face: faces[k].face, info: faces[k].info, body: b }
  }
  // Guessing a name is easy to get slightly wrong, so say which ones exist.
  const near = bodies
    .flatMap((b) => faceEntities(b.faces()).map((i) => i.name))
    .filter((n) => n?.split('.')[0] === wanted.split('.')[0])
  const names = [...new Set(near)].slice(0, 8).join(', ')
  throw Error(`There is no face ${wanted}. ${names ? `That feature has ${names}.` : 'Pick it again.'}`)
}
// Where a sketch is drawn. On a face, the sketch's origin is the point nearest
// to the part's origin, so the drawing stays put when the face grows.
export function planeOf(plane: Sketch['plane'], bodies: Body[]): Frame {
  if (typeof plane === 'string') {
    const pl = makePlane(plane)
    return { origin: toVec(pl.origin), x: toVec(pl.xDir), y: toVec(pl.yDir), z: toVec(pl.zDir) }
  }
  const { info } = findFace(plane.face, bodies, plane.body)
  if (info.geom !== 'PLANE' || !info.dir) throw Error('This needs a flat face.')
  const z = info.dir
  const up = dot(info.on ?? info.center, z)
  return frameAt(scaled(z, up), z)
}
// Cuts off what lies beyond a slanted face, seen from the sketch.
function trim(shape: Shape3D, limit: { at: Vec; dir: Vec }, from: Frame): Shape3D {
  const before = dot([0, 1, 2].map((k) => limit.at[k] - from.origin[k]) as Vec, limit.dir) > 0
  const away = before ? limit.dir : (limit.dir.map((x) => -x) as Vec)
  const big = 1e4
  const half = drawRoundedRectangle(big, big)
    .sketchOnPlane(new Plane(limit.at, null, away))
    .extrude(big) as Shape3D
  return shape.cut(half) as Shape3D
}

const toVec = (v: { x: number; y: number; z: number }): Vec => [v.x, v.y, v.z]

// ---- Output ----------------------------------------------------------

export type BodyMesh = {
  id: string
  vertices: Float32Array
  normals: Float32Array
  triangles: Uint32Array
  // Line segments (pairs of points) along the model's edges, for outlines.
  edges: Float32Array
  // Which triangles belong to which face, for picking.
  faces: { start: number; count: number }[]
  faceInfo: FaceInfo[]
  // Which points of edges belong to which edge.
  edgeParts: { start: number; count: number }[]
  edgeInfo: EdgeInfo[]
}
export type Quality = { tolerance: number; angularTolerance: number }
export const viewQuality: Quality = { tolerance: 0.05, angularTolerance: 0.3 }
export const exportQuality: Quality = { tolerance: 0.01, angularTolerance: 0.1 }

// Meshes are kept while their shape is, so bodies an edit leaves alone cost
// nothing to show again.
const meshes = new WeakMap<Shape3D, Map<number, BodyMesh>>()
export function meshBodies(bodies: Body[], quality = viewQuality): BodyMesh[] {
  return bodies.map((b) => {
    const known = meshes.get(b.shape) ?? new Map<number, BodyMesh>()
    meshes.set(b.shape, known)
    let mesh = known.get(quality.tolerance)
    if (!mesh) known.set(quality.tolerance, (mesh = meshBody(b, quality)))
    return mesh
  })
}
function meshBody(b: Body, quality: Quality): BodyMesh {
  const m = b.shape.mesh(quality)
  const e = b.shape.meshEdges(quality)
  return {
    id: b.id,
    vertices: Float32Array.from(m.vertices),
    normals: Float32Array.from(m.normals),
    triangles: Uint32Array.from(m.triangles),
    edges: Float32Array.from(e.lines),
    faces: m.faceGroups.map((g) => ({ start: g.start, count: g.count })),
    faceInfo: faceEntities(b.faces()),
    edgeParts: e.edgeGroups.map((g) => ({ start: g.start, count: g.count })),
    edgeInfo: edgeEntities(b.shape, b.faces()),
  }
}

// ---- Comparing two versions ---------------------------------------------

export type GhostMesh = { vertices: Float32Array; normals: Float32Array; triangles: Uint32Array }
const ghost = (shape: Shape3D): GhostMesh => {
  const m = shape.mesh(viewQuality)
  return {
    vertices: Float32Array.from(m.vertices),
    normals: Float32Array.from(m.normals),
    triangles: Uint32Array.from(m.triangles),
  }
}
// The material a change adds and removes, for a see-through preview.
export function difference(before: Built, after: Built) {
  const added: GhostMesh[] = []
  const removed: GhostMesh[] = []
  const minus = (a: Shape3D, b: Shape3D | undefined, out: GhostMesh[]) => {
    if (!b) return void out.push(ghost(a))
    const left = a.cut(b) as Shape3D
    if (left.faces.length && measureVolume(left) > 1e-6) out.push(ghost(left))
  }
  for (const id of new Set([...before.bodies, ...after.bodies].map((b) => b.id))) {
    const a = before.bodies.find((b) => b.id === id)?.shape
    const b = after.bodies.find((x) => x.id === id)?.shape
    if (a === b) continue
    if (b) minus(b, a, added)
    if (a) minus(a, b, removed)
  }
  return { added, removed }
}
const holes = (b: Built) =>
  b.bodies.reduce(
    (n, x) =>
      n +
      new Set(
        x
          .faces()
          .filter((f) => f.info.hole)
          .map((f) => f.name),
      ).size,
    0,
  )
// What an edit did, in a few lines an agent can check against its intent.
export function compare(before: Built, after: Built): string[] {
  const a = stats(before.bodies)
  const b = stats(after.bodies)
  const out: string[] = []
  const sum = (s: Stats) => s.bodies.reduce((n, x) => n + x.volume, 0)
  const change = sum(b) - sum(a)
  if (Math.abs(change) > 0.001)
    out.push(
      `Volume ${change > 0 ? '+' : ''}${Math.round(change * 10) / 10} mm³ (now ${Math.round(sum(b) * 10) / 10}).`,
    )
  const size = (s: Stats) =>
    s.bounds ? [0, 1, 2].map((k) => round3(s.bounds![1][k] - s.bounds![0][k])).join(' × ') : 'nothing'
  if (size(a) !== size(b)) out.push(`Size ${size(a)} to ${size(b)} mm.`)
  if (a.bodies.length !== b.bodies.length) out.push(`Bodies ${a.bodies.length} to ${b.bodies.length}.`)
  const [h, i] = [holes(before), holes(after)]
  if (h !== i) out.push(`Round holes and inside corners ${h} to ${i}.`)
  const was = new Map(before.status.map((s) => [s.id, s]))
  for (const s of after.status) {
    const old = was.get(s.id)
    if (!s.ok && (old?.ok ?? true)) out.push(`Now failing: ${s.id}: ${s.error}`)
    if (s.warn && s.warn !== old?.warn) out.push(`Check ${s.id}: ${s.warn}`)
  }
  return out.length ? out : ['The shape did not change.']
}

// Overlap between every pair of bodies; parts that should fit together must
// not share volume.
export function interference(b: Built) {
  const clashes: { a: string; b: string; volume: number }[] = []
  for (let i = 0; i < b.bodies.length; i++)
    for (let j = i + 1; j < b.bodies.length; j++) {
      let volume = 0
      try {
        volume = measureVolume(b.bodies[i].shape.intersect(b.bodies[j].shape) as Shape3D)
      } catch {
        // Bodies that do not touch have no common solid to measure.
      }
      if (volume > 1e-6) clashes.push({ a: b.bodies[i].id, b: b.bodies[j].id, volume: round3(volume) })
    }
  return clashes
}

// ---- Measuring ------------------------------------------------------------

export type Target = { body: string; kind: 'face' | 'edge' | 'vertex' | 'body'; name?: string; point?: Vec }
export function resolve(b: Built, t: Target) {
  const body = b.bodies.find((x) => x.id === t.body) ?? (t.body ? undefined : b.bodies.at(-1))
  if (!body) throw Error(`No body ${t.body}. Bodies: ${b.bodies.map((x) => x.id).join(', ') || 'none'}.`)
  if (t.kind === 'body') return { body, shape: body.shape, info: undefined }
  if (t.kind === 'vertex') {
    if (!t.point) throw Error('A corner needs its point.')
    return { body, shape: makeVertex(t.point), info: { geom: 'POINT', center: t.point } as FaceInfo }
  }
  const faces = body.faces()
  const items: (FaceInfo | EdgeInfo)[] =
    t.kind === 'face' ? faceEntities(faces) : edgeEntities(body.shape, faces)
  const k = select('@' + t.name?.replace(/^@/, ''), items)[0]
  if (k === undefined) throw Error(`${t.name} is not on ${body.id} any more.`)
  return { body, shape: t.kind === 'face' ? body.shape.faces[k] : body.shape.edges[k], info: items[k] }
}
// Sizes of one entity, or the distance and angle between two.
export function measure(b: Built, targets: Target[]) {
  const [one, two] = targets.map((t) => resolve(b, t))
  if (!one) throw Error('Pick something to measure.')
  const out: Record<string, number> = {}
  const set = (k: string, v: number) => (out[k] = round3(v))
  if (!two) {
    const i = one.info as (EdgeInfo & FaceInfo) | undefined
    if (targets[0].kind === 'body') {
      set('volume', measureVolume(one.shape as Shape3D))
      set('area', measureArea(one.shape as Shape3D))
    } else if (targets[0].kind === 'face') set('area', measureArea(one.shape as never))
    else if (targets[0].kind === 'edge') set('length', i!.length)
    if (i?.radius && i.geom !== 'TORUS') set('diameter', i.radius * 2)
    return out
  }
  set('distance', measureDistanceBetween(one.shape, two.shape))
  const line = (i?: Partial<FaceInfo>) => i?.dir ?? i?.axis?.dir
  const round = (i?: Partial<FaceInfo>) => (i?.radius ? (i.axis?.at ?? i.center) : undefined)
  const [u, v] = [line(one.info), line(two.info)]
  if (u && v) {
    const c = Math.min(1, Math.abs(u[0] * v[0] + u[1] * v[1] + u[2] * v[2]))
    set('angle', (Math.acos(c) * 180) / Math.PI)
  }
  const [p, q] = [round(one.info), round(two.info)]
  if (p && q) {
    const d: Vec = [p[0] - q[0], p[1] - q[1], p[2] - q[2]]
    // Between two parallel axes, not between the points that define them.
    const n = (one.info as Partial<FaceInfo>)?.axis?.dir
    const along = n ? d[0] * n[0] + d[1] * n[1] + d[2] * n[2] : 0
    set(
      'centers',
      Math.hypot(d[0] - along * (n?.[0] ?? 0), d[1] - along * (n?.[1] ?? 0), d[2] - along * (n?.[2] ?? 0)),
    )
  }
  return out
}
export type Stats = {
  bodies: { id: string; volume: number; bounds: [Vec, Vec] }[]
  bounds?: [Vec, Vec]
}
export function stats(bodies: Body[]): Stats {
  const out: Stats['bodies'] = bodies.map((b) => {
    const bb = b.shape.boundingBox.bounds as [Vec, Vec]
    let volume = NaN
    try {
      volume = measureVolume(b.shape)
    } catch {}
    return {
      id: b.id,
      volume: Math.round(volume * 1000) / 1000,
      bounds: bb.map((p) => p.map(round3)) as [Vec, Vec],
    }
  })
  if (!out.length) return { bodies: out }
  const lo = [0, 1, 2].map((k) => Math.min(...out.map((b) => b.bounds[0][k]))) as Vec
  const hi = [0, 1, 2].map((k) => Math.max(...out.map((b) => b.bounds[1][k]))) as Vec
  return { bodies: out, bounds: [lo, hi] }
}
const round3 = (x: number) => Math.round(x * 1000) / 1000

export async function stepBytes(bodies: Body[]): Promise<Uint8Array> {
  if (!bodies.length) throw Error('Nothing to export: the part has no bodies.')
  const shape = bodies.length === 1 ? bodies[0].shape : makeCompound(bodies.map((b) => b.shape))
  const blob = shape.blobSTEP()
  return new Uint8Array(await blob.arrayBuffer())
}

// Binary STL of every body together.
export function stlBytes(meshes: BodyMesh[]): Uint8Array {
  const count = meshes.reduce((n, m) => n + m.triangles.length / 3, 0)
  if (!count) throw Error('Nothing to export: the part has no bodies.')
  const buf = new ArrayBuffer(84 + count * 50)
  const view = new DataView(buf)
  const header = 'Vector part (binary STL, mm)'
  for (let k = 0; k < header.length; k++) view.setUint8(k, header.charCodeAt(k))
  view.setUint32(80, count, true)
  let o = 84
  for (const m of meshes) {
    const v = m.vertices
    const t = m.triangles
    for (let k = 0; k < t.length; k += 3) {
      const a = t[k] * 3
      const b = t[k + 1] * 3
      const c = t[k + 2] * 3
      const ux = v[b] - v[a],
        uy = v[b + 1] - v[a + 1],
        uz = v[b + 2] - v[a + 2]
      const wx = v[c] - v[a],
        wy = v[c + 1] - v[a + 1],
        wz = v[c + 2] - v[a + 2]
      const n = unit([uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx]) || [0, 0, 0]
      for (const x of n) (view.setFloat32(o, x, true), (o += 4))
      for (const p of [a, b, c]) for (let q = 0; q < 3; q++) (view.setFloat32(o, v[p + q], true), (o += 4))
      view.setUint16(o, 0, true)
      o += 2
    }
  }
  return new Uint8Array(buf)
}
