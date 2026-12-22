// Lasting names for faces and edges, so "the top of the lid" stays the same
// face when an earlier edit changes the part.
//
// Each feature names the faces it makes (lid.end, bore.side). After a cut,
// join or fillet every face of the result lies on the surface of a face it
// came from, so it inherits that face's name; what is left is new and named
// after the feature that made it. An edge is named by the two faces it lies
// between (bore.side|lid.end). Names come from how the part is built, not from
// coordinates or list positions, so they survive changed sizes.
//
// When one name covers several faces (a cut split it), the name picks all of
// them and name#2 picks one, counted by position.

import { getOC, type AnyShape, type Edge, type Face } from 'replicad'
import type { Entity, Vec } from './selectors.js'

export type FaceInfo = Entity & {
  // The axis of a cylinder, cone or torus, or the centre of a sphere.
  axis?: { at: Vec; dir: Vec }
  radius?: number
  // A second size: cone half angle, torus minor radius.
  other?: number
  // Any point on a plane. The centre costs an area integral, so matching
  // surfaces uses this and the centre is worked out only when shown.
  on?: Vec
  // The face curves around empty space, like a drilled hole.
  hole?: boolean
}
export type EdgeInfo = Entity & {
  radius?: number
  length: number
  ends: [Vec, Vec]
  // The names of the faces on both sides.
  between?: string[]
}

const tol = 1e-4
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const len = (a: Vec) => Math.hypot(...a)
const vec = (v: { x: number; y: number; z: number }): Vec => [v.x, v.y, v.z]
export function unit(v: Vec): Vec | undefined {
  const l = len(v)
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : undefined
}

// Descriptions are kept by topological identity: a boolean leaves most faces
// untouched, and describing one costs far more than recognising it.
type Known<T> = Map<number, { shape: AnyShape; back: boolean; info: T }[]>
const knownFaces: Known<FaceInfo> = new Map()
const knownEdges: Known<EdgeInfo> = new Map()
function remember<T>(known: Known<T>, shape: Face | Edge, make: () => T): T {
  const hash = shape.hashCode
  const back = shape.orientation === 'backward'
  const list = known.get(hash)
  const hit = list?.find((k) => k.back === back && k.shape.isSame(shape))
  if (hit) return hit.info
  const info = make()
  if (known.size > 20_000) known.clear()
  const entry = { shape, back, info }
  if (known.has(hash)) known.get(hash)!.push(entry)
  else known.set(hash, [entry])
  return info
}

type OcAxis = {
  Location: () => { X(): number; Y(): number; Z(): number }
  Direction: () => { X(): number; Y(): number; Z(): number }
}
const xyz = (p: { X(): number; Y(): number; Z(): number }): Vec => [p.X(), p.Y(), p.Z()]
const axisOf = (a: OcAxis) => ({ at: xyz(a.Location()), dir: xyz(a.Direction()) })

export function describeFace(face: Face): FaceInfo {
  return remember(knownFaces, face, () => {
    const geom = face.geomType as string
    let center: Vec | undefined
    const info = {
      geom,
      get center() {
        return (center ??= vec(face.center))
      },
    } as FaceInfo
    const oc = getOC() as any
    const a = new oc.BRepAdaptor_Surface(face.wrapped, false)
    try {
      if (geom === 'PLANE') {
        info.dir = unit(vec(face.normalAt()))
        info.on = xyz(a.Plane().Location())
      } else if (geom === 'CYLINDRE') {
        const c = a.Cylinder()
        info.axis = axisOf(c.Axis())
        info.radius = c.Radius()
        // A cylinder faces away from its axis unless it is turned inside out.
        info.hole = (face.orientation === 'backward') === c.Position().Direct()
      } else if (geom === 'SPHERE') {
        const s = a.Sphere()
        info.axis = { at: xyz(s.Location()), dir: [0, 0, 1] }
        info.radius = s.Radius()
      } else if (geom === 'CONE') {
        const c = a.Cone()
        info.axis = { at: xyz(c.Apex()), dir: xyz(c.Axis().Direction()) }
        info.other = Math.abs(c.SemiAngle())
      } else if (geom === 'TORUS') {
        const t = a.Torus()
        info.axis = axisOf(t.Axis())
        info.radius = t.MajorRadius()
        info.other = t.MinorRadius()
      }
    } catch {
      // Without its axis a face still has a type and a centre to match by.
    } finally {
      a.delete()
    }
    return info
  })
}

export function describeEdge(edge: Edge): EdgeInfo {
  return remember(knownEdges, edge, () => {
    const geom = edge.geomType as string
    const s = vec(edge.startPoint)
    const t = vec(edge.endPoint)
    const info: EdgeInfo = { geom, center: s, length: edge.length, ends: [s, t] }
    if (geom === 'LINE') {
      info.center = [(s[0] + t[0]) / 2, (s[1] + t[1]) / 2, (s[2] + t[2]) / 2]
      info.dir = unit(sub(t, s))
      return info
    }
    // Curves: the centre of their bounding box, which for a circle is its centre.
    const b = edge.boundingBox.bounds
    info.center = [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2, (b[0][2] + b[1][2]) / 2]
    if (geom === 'CIRCLE') {
      const oc = getOC() as any
      const a = new oc.BRepAdaptor_Curve(edge.wrapped)
      try {
        const c = a.Circle()
        info.radius = c.Radius()
        info.center = xyz(c.Location())
      } catch {
        // The bounding box centre above is close enough.
      } finally {
        a.delete()
      }
    }
    return info
  })
}

const parallel = (a: Vec, b: Vec) => Math.abs(Math.abs(dot(a, b)) - 1) < 1e-6
const near = (a = 0, b = 0) => Math.abs(a - b) < tol
function offAxis(p: Vec, axis: { at: Vec; dir: Vec }) {
  const d = sub(p, axis.at)
  const along = dot(d, axis.dir)
  return len(sub(d, axis.dir.map((x) => x * along) as Vec))
}
// Whether two faces lie on the same surface.
export function sameSurface(a: FaceInfo, b: FaceInfo) {
  if (a.geom !== b.geom) return false
  if (a.geom === 'PLANE')
    return (
      !!a.dir &&
      !!b.dir &&
      parallel(a.dir, b.dir) &&
      near(dot(sub(a.on ?? a.center, b.on ?? b.center), a.dir))
    )
  if (a.axis && b.axis) {
    if (!near(a.radius, b.radius) || !near(a.other, b.other)) return false
    if (a.geom === 'SPHERE') return len(sub(a.axis.at, b.axis.at)) < tol
    if (!parallel(a.axis.dir, b.axis.dir) || offAxis(b.axis.at, a.axis) > tol) return false
    return a.geom === 'CYLINDRE' || len(sub(a.axis.at, b.axis.at)) < tol
  }
  return len(sub(a.center, b.center)) < tol
}
// Whether b is a moved inward or outward by distance, as shell makes them.
function isOffset(a: FaceInfo, b: FaceInfo, distance: number) {
  if (a.geom !== b.geom) return false
  if (a.geom === 'PLANE')
    return (
      !!a.dir &&
      !!b.dir &&
      parallel(a.dir, b.dir) &&
      near(Math.abs(dot(sub(a.on ?? a.center, b.on ?? b.center), a.dir)), distance)
    )
  if (a.geom === 'CYLINDRE' && a.axis && b.axis)
    return (
      parallel(a.axis.dir, b.axis.dir) &&
      offAxis(b.axis.at, a.axis) < tol &&
      near(Math.abs((a.radius ?? 0) - (b.radius ?? 0)), distance)
    )
  return false
}

type Box = [Vec, Vec]
function boxOf(face: Face): Box {
  const oc = getOC() as any
  const b = new oc.Bnd_Box()
  oc.BRepBndLib.Add(face.wrapped, b, false)
  const lo = b.CornerMin()
  const hi = b.CornerMax()
  const out: Box = [xyz(lo), xyz(hi)]
  b.delete()
  return out
}
const overlap = (a: Box, b: Box) =>
  [0, 1, 2].reduce(
    (n, k) => n * Math.max(0, Math.min(a[1][k], b[1][k]) - Math.max(a[0][k], b[0][k]) + 0.01),
    1,
  )

export type NamedFace = { face: Face; info: FaceInfo; name: string }

const short = (text: string) => {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return (h >>> 0).toString(36).slice(-5)
}

// Names the faces of a tool (a box, an extrusion) with the given roles.
export function nameTool(shape: AnyShape, role: (info: FaceInfo, k: number) => string): NamedFace[] {
  return shape.faces.map((face, k) => {
    const info = describeFace(face)
    return { face, info, name: role(info, k) }
  })
}

// Names the faces of a result from the faces it was made of. id names the
// feature for faces that are new.
export function inherit(
  shape: AnyShape,
  sources: NamedFace[],
  id: string,
  options: { shell?: number } = {},
): NamedFace[] {
  const byHash = new Map<number, NamedFace[]>()
  for (const s of sources) {
    const h = s.face.hashCode
    if (byHash.has(h)) byHash.get(h)!.push(s)
    else byHash.set(h, [s])
  }
  const boxes = new Map<NamedFace, Box>()
  const boxFor = (s: NamedFace) => boxes.get(s) ?? (boxes.set(s, boxOf(s.face)), boxes.get(s)!)
  const out: NamedFace[] = []
  const fresh: NamedFace[] = []
  for (const face of shape.faces) {
    const info = describeFace(face)
    let from = byHash.get(face.hashCode)?.find((s) => s.face.isSame(face))
    if (!from) {
      const candidates = sources.filter((s) => sameSurface(s.info, info))
      if (new Set(candidates.map((c) => c.name)).size <= 1) from = candidates[0]
      else {
        const mine = boxOf(face)
        let best = -1
        for (const c of candidates) {
          const score = overlap(boxFor(c), mine)
          if (score > best * 1.000001) ((best = score), (from = c))
        }
      }
    }
    const named = { face, info, name: from?.name ?? '' }
    out.push(named)
    if (!from) fresh.push(named)
  }
  if (!fresh.length) return out
  if (options.shell)
    for (const f of fresh) {
      const outer = sources.find((s) => isOffset(s.info, f.info, options.shell!))
      if (outer) f.name = `${id}.in-${short(outer.name)}`
    }
  // The rest are named after their neighbours: the round between two faces
  // keeps its name while those two faces keep theirs. Corner patches touch
  // only new faces, so they wait for a second pass.
  const edges = adjacency(out)
  for (let pass = 0; pass < 3; pass++) {
    const ready: [NamedFace, string][] = []
    for (const f of fresh) {
      if (f.name) continue
      const around = [...new Set(neighbours(edges, f).map((n) => n.name))].filter(Boolean).sort()
      if (around.length > 1 || (pass && around.length)) ready.push([f, `${id}.${short(around.join('|'))}`])
    }
    for (const [f, name] of ready) f.name = name
  }
  fresh.forEach((f, k) => (f.name ||= `${id}.n${k + 1}`))
  return out
}

type Adjacent = Map<number, { edge: Edge; faces: NamedFace[] }[]>
function adjacency(faces: NamedFace[]): Adjacent {
  const map: Adjacent = new Map()
  for (const f of faces)
    for (const edge of f.face.edges) {
      const h = edge.hashCode
      const list = map.get(h) ?? []
      if (!map.has(h)) map.set(h, list)
      const known = list.find((x) => x.edge.isSame(edge))
      if (known) known.faces.push(f)
      else list.push({ edge, faces: [f] })
    }
  return map
}
function neighbours(edges: Adjacent, f: NamedFace) {
  const out: NamedFace[] = []
  for (const list of edges.values())
    for (const e of list) if (e.faces.includes(f)) for (const g of e.faces) if (g !== f) out.push(g)
  return out
}

const byPlace = (a: Vec, b: Vec) => {
  for (let k = 0; k < 3; k++) if (Math.abs(a[k] - b[k]) > tol) return a[k] - b[k]
  return 0
}
// Adds name#k to entities that share a name.
function number<T extends Entity>(list: T[]): T[] {
  const groups = new Map<string, T[]>()
  for (const e of list) {
    if (!e.name) continue
    const g = groups.get(e.name)
    if (g) g.push(e)
    else groups.set(e.name, [e])
  }
  for (const g of groups.values())
    if (g.length > 1) g.sort((a, b) => byPlace(a.center, b.center)).forEach((e, k) => (e.nth = k + 1))
  return list
}

export const faceEntities = (faces: NamedFace[]) =>
  number(
    faces.map((f) => {
      const { on: _, ...info } = f.info
      return { ...info, name: f.name, nth: undefined as number | undefined }
    }),
  )

// Edges in the shape's own order, named by the faces on both sides.
export function edgeEntities(shape: AnyShape, faces: NamedFace[]) {
  const map = adjacency(faces)
  return number(
    shape.edges.map((edge) => {
      const sides = map.get(edge.hashCode)?.find((x) => x.edge.isSame(edge))?.faces ?? []
      const between = [...new Set(sides.map((f) => f.name))].sort()
      return { ...describeEdge(edge), between, name: between.join('|'), nth: undefined as number | undefined }
    }),
  )
}
