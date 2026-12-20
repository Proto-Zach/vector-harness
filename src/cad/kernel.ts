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
  makeBox,
  makeCompound,
  makeCylinder,
  makePlane,
  makeSphere,
  measureVolume,
  type AnyShape,
  type Drawing,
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
import { select, type Entity, type Vec } from './selectors.js'

export type FeatureStatus = {
  id: string
  type: string
  ok: boolean
  skipped?: boolean
  error?: string
  ms: number
}
export type Body = { id: string; shape: Shape3D }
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
}
function explain(f: Feature, e: unknown) {
  if (e instanceof Error && e.message) return e.message
  const hint = hints[f.type]
  return `OpenCascade could not compute this ${f.type}` + (hint ? `: ${hint}.` : '.')
}

export function build(part: Part, upTo?: number): Built {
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

  const bodies: Body[] = []
  // Each solid feature's tool shape and operation, for pattern.
  const tools = new Map<string, { shape: Shape3D; operation: string; body?: string }>()
  const status: FeatureStatus[] = []

  const targetIndex = (body: string | undefined) => {
    if (!bodies.length) throw Error('There is no body yet; start with an extrude, revolve or primitive.')
    if (!body) return bodies.length - 1
    const k = bodies.findIndex((b) => b.id === body)
    if (k < 0) throw Error(`No body ${body}. Bodies: ${bodies.map((b) => b.id).join(', ')}`)
    return k
  }
  const combine = (id: string, tool: Shape3D, operation: string, body?: string) => {
    if (operation === 'new' || (operation === 'join' && !bodies.length && !body)) {
      bodies.push({ id, shape: tool })
      return
    }
    const k = targetIndex(body)
    const b = bodies[k].shape
    const next = operation === 'join' ? b.fuse(tool) : operation === 'cut' ? b.cut(tool) : b.intersect(tool)
    bodies[k] = { id: bodies[k].id, shape: next as Shape3D }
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
  const sketchDrawing = (s: Sketch) => {
    let d: Drawing | undefined
    const cuts: Drawing[] = []
    s.profiles.forEach((p, k) => {
      const one = profileDrawing(p, `profile ${k + 1} (${p.type})`)
      if (p.cut) cuts.push(one)
      else d = d ? d.fuse(one) : one
    })
    if (!d) throw Error('A sketch needs at least one profile without cut: true')
    for (const c of cuts) d = d.cut(c)
    return d
  }
  const plane = (s: Sketch, shift = 0) =>
    makePlane(s.plane, (s.offset === undefined ? 0 : num(s.offset, 'sketch offset')) + shift)

  const run = (f: Feature) => {
    switch (f.type) {
      case 'extrude': {
        const distance = num(f.distance, 'distance')
        if (distance === 0) throw Error('distance must not be 0')
        const d = sketchDrawing(f.sketch)
        const pl = plane(f.sketch, f.symmetric ? -Math.abs(distance) / 2 : 0)
        const solid = d.sketchOnPlane(pl).extrude(f.symmetric ? Math.abs(distance) : distance) as Shape3D
        tools.set(f.id, { shape: solid, operation: f.operation, body: f.body })
        return combine(f.id, solid, f.operation, f.body)
      }
      case 'revolve': {
        const angle = num(f.angle, 'angle')
        const pl = plane(f.sketch)
        const dir = f.axis === 'x' ? pl.xDir : pl.yDir
        const solid = sketchDrawing(f.sketch)
          .sketchOnPlane(pl)
          .revolve([dir.x, dir.y, dir.z], {
            origin: [pl.origin.x, pl.origin.y, pl.origin.z],
            angle,
          }) as Shape3D
        tools.set(f.id, { shape: solid, operation: f.operation, body: f.body })
        return combine(f.id, solid, f.operation, f.body)
      }
      case 'box': {
        const [x, y, z] = f.size.map((v, k) => pos(v, 'size ' + 'xyz'[k]))
        const c = f.at ? vec(f.at, 'at') : [0, 0, z / 2]
        const solid = makeBox(
          [c[0] - x / 2, c[1] - y / 2, c[2] - z / 2],
          [c[0] + x / 2, c[1] + y / 2, c[2] + z / 2],
        )
        tools.set(f.id, { shape: solid, operation: f.operation, body: f.body })
        return combine(f.id, solid, f.operation, f.body)
      }
      case 'cylinder': {
        const solid = makeCylinder(
          pos(f.diameter, 'diameter') / 2,
          pos(f.height, 'height'),
          vec(f.at, 'at'),
          axisVec[f.direction],
        )
        tools.set(f.id, { shape: solid, operation: f.operation, body: f.body })
        return combine(f.id, solid, f.operation, f.body)
      }
      case 'sphere': {
        const solid = makeSphere(pos(f.diameter, 'diameter') / 2).translate(vec(f.at, 'at'))
        tools.set(f.id, { shape: solid, operation: f.operation, body: f.body })
        return combine(f.id, solid, f.operation, f.body)
      }
      case 'fillet':
      case 'chamfer': {
        const k = targetIndex(f.body)
        const shape = bodies[k].shape
        const size = f.type === 'fillet' ? pos(f.radius, 'radius') : pos(f.distance, 'distance')
        const edges = shape.edges
        const picked = select(f.edges, edges.map(describeEdge))
        if (!picked.length) throw Error(`edges "${f.edges}" selects no edges`)
        const list = picked.map((i) => edges[i])
        const next =
          f.type === 'fillet'
            ? shape.fillet(size, (e) => e.inList(list))
            : shape.chamfer(size, (e) => e.inList(list))
        bodies[k] = { id: bodies[k].id, shape: next }
        return
      }
      case 'shell': {
        const k = targetIndex(f.body)
        const shape = bodies[k].shape
        const faces = shape.faces
        const picked = select(f.faces, faces.map(describeFace))
        if (!picked.length) throw Error(`faces "${f.faces}" selects no faces`)
        const list = picked.map((i) => faces[i])
        bodies[k] = {
          id: bodies[k].id,
          shape: shape.shell(pos(f.thickness, 'thickness'), (q) => q.inList(list)),
        }
        return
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
          combine(`${f.id}-${n}`, copy, tool.operation === 'new' ? 'join' : tool.operation, body)
        }
        return
      }
      case 'mirror': {
        const k = targetIndex(f.body)
        const shape = bodies[k].shape
        const image = shape.clone().mirror(f.plane) as Shape3D
        bodies[k] = { id: bodies[k].id, shape: f.keep ? (shape.fuse(image) as Shape3D) : image }
        return
      }
      case 'move': {
        const k = targetIndex(f.body)
        let shape = bodies[k].shape
        if (f.rotate) shape = shape.rotate(num(f.rotate.angle, 'angle'), [0, 0, 0], axisVec[f.rotate.axis])
        if (f.translate) shape = shape.translate(vec(f.translate, 'translate'))
        bodies[k] = { id: bodies[k].id, shape }
        return
      }
    }
  }

  part.features.forEach((f, k) => {
    if (f.suppressed || (upTo !== undefined && k > upTo)) {
      status.push({ id: f.id, type: f.type, ok: true, skipped: true, ms: 0 })
      return
    }
    const t = performance.now()
    try {
      run(f)
      status.push({ id: f.id, type: f.type, ok: true, ms: Math.round(performance.now() - t) })
    } catch (e) {
      status.push({
        id: f.id,
        type: f.type,
        ok: false,
        error: explain(f, e),
        ms: Math.round(performance.now() - t),
      })
    }
  })
  return { bodies, status, params }
}

const toVec = (v: { x: number; y: number; z: number }): Vec => [v.x, v.y, v.z]
function unit(v: Vec): Vec | undefined {
  const l = Math.hypot(...v)
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : undefined
}
type EdgeLike = AnyShape & {
  geomType: string
  startPoint: { x: number; y: number; z: number }
  endPoint: { x: number; y: number; z: number }
  pointAt: (t?: number) => { x: number; y: number; z: number }
}
export function describeEdge(e: unknown): Entity {
  const edge = e as EdgeLike
  const geom = edge.geomType
  const s = toVec(edge.startPoint)
  const t = toVec(edge.endPoint)
  if (geom === 'LINE') {
    return {
      geom,
      center: [(s[0] + t[0]) / 2, (s[1] + t[1]) / 2, (s[2] + t[2]) / 2],
      dir: unit([t[0] - s[0], t[1] - s[1], t[2] - s[2]]),
    }
  }
  // Curves: centre of their bounding box, which for a circle is its centre.
  const b = edge.boundingBox.bounds
  return { geom, center: [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2, (b[0][2] + b[1][2]) / 2] }
}
type FaceLike = AnyShape & {
  geomType: string
  center: { x: number; y: number; z: number }
  normalAt: () => { x: number; y: number; z: number }
}
export function describeFace(f: unknown): Entity {
  const face = f as FaceLike
  const geom = face.geomType
  return {
    geom,
    center: toVec(face.center),
    dir: geom === 'PLANE' ? unit(toVec(face.normalAt())) : undefined,
  }
}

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
  faceInfo: Entity[]
}
export type Quality = { tolerance: number; angularTolerance: number }
export const viewQuality: Quality = { tolerance: 0.05, angularTolerance: 0.3 }
export const exportQuality: Quality = { tolerance: 0.01, angularTolerance: 0.1 }

export function meshBodies(bodies: Body[], quality = viewQuality): BodyMesh[] {
  return bodies.map((b) => {
    const m = b.shape.mesh(quality)
    const e = b.shape.meshEdges(quality)
    return {
      id: b.id,
      vertices: Float32Array.from(m.vertices),
      normals: Float32Array.from(m.normals),
      triangles: Uint32Array.from(m.triangles),
      edges: Float32Array.from(e.lines),
      faces: m.faceGroups.map((g) => ({ start: g.start, count: g.count })),
      faceInfo: b.shape.faces.map(describeFace),
    }
  })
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
