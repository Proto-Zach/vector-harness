// Mesh checks that matter for 3D printing, so an agent can verify a part is
// printable before it hands it to the slicer. Pure functions over triangles.

export type Mesh = { vertices: Float32Array; triangles: Uint32Array }

// Merges vertices at the same position. The kernel meshes each face on its
// own, so faces do not share vertices; slicers want one closed surface.
export function weld(m: Mesh, precision = 1e-5): Mesh {
  const map = new Map<string, number>()
  const verts: number[] = []
  const remap = new Uint32Array(m.vertices.length / 3)
  for (let i = 0; i < remap.length; i++) {
    const x = m.vertices[i * 3],
      y = m.vertices[i * 3 + 1],
      z = m.vertices[i * 3 + 2]
    const key = Math.round(x / precision) + ',' + Math.round(y / precision) + ',' + Math.round(z / precision)
    let k = map.get(key)
    if (k === undefined) {
      k = verts.length / 3
      map.set(key, k)
      verts.push(x, y, z)
    }
    remap[i] = k
  }
  const tris: number[] = []
  for (let i = 0; i < m.triangles.length; i += 3) {
    const a = remap[m.triangles[i]],
      b = remap[m.triangles[i + 1]],
      c = remap[m.triangles[i + 2]]
    if (a !== b && b !== c && a !== c) tris.push(a, b, c)
  }
  return { vertices: Float32Array.from(verts), triangles: Uint32Array.from(tris) }
}

export type Printability = {
  triangles: number
  watertight: boolean
  openEdges: number
  size: [number, number, number]
  fitsBed: boolean
  bed: [number, number, number]
  // Area resting on the build plate (mm²).
  baseArea: number
  // Downward-facing area steeper than the overhang angle, above the plate (mm²).
  overhangArea: number
  overhangAngle: number
  notes: string[]
}

export function printability(
  meshes: Mesh[],
  { bed = [256, 256, 256] as [number, number, number], overhangAngle = 45 } = {},
): Printability {
  let tris = 0
  let open = 0
  let base = 0
  let over = 0
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const m of meshes) {
    for (let i = 0; i < m.vertices.length; i++) {
      const k = i % 3
      lo[k] = Math.min(lo[k], m.vertices[i])
      hi[k] = Math.max(hi[k], m.vertices[i])
    }
  }
  const floor = lo[2]
  const limit = -Math.cos((overhangAngle * Math.PI) / 180)
  for (const raw of meshes) {
    const m = weld(raw)
    tris += m.triangles.length / 3
    const edges = new Map<string, number>()
    const v = m.vertices
    for (let i = 0; i < m.triangles.length; i += 3) {
      const t = [m.triangles[i], m.triangles[i + 1], m.triangles[i + 2]]
      for (let e = 0; e < 3; e++) {
        const a = t[e],
          b = t[(e + 1) % 3]
        const key = a < b ? a + ':' + b : b + ':' + a
        edges.set(key, (edges.get(key) || 0) + 1)
      }
      const [a, b, c] = t.map((k) => [v[k * 3], v[k * 3 + 1], v[k * 3 + 2]])
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
      const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
      const nx = u[1] * w[2] - u[2] * w[1],
        ny = u[2] * w[0] - u[0] * w[2],
        nz = u[0] * w[1] - u[1] * w[0]
      const len = Math.hypot(nx, ny, nz)
      if (!len) continue
      const area = len / 2
      const z = nz / len
      const onFloor = Math.max(a[2], b[2], c[2]) - floor < 0.01
      if (z < -0.999 && onFloor) base += area
      else if (z < limit && !onFloor) over += area
    }
    for (const count of edges.values()) if (count !== 2) open++
  }
  const size = [0, 1, 2].map((k) => (tris ? Math.round((hi[k] - lo[k]) * 1000) / 1000 : 0)) as [
    number,
    number,
    number,
  ]
  const fits = size[0] <= bed[0] && size[1] <= bed[1] && size[2] <= bed[2]
  const notes: string[] = []
  if (!tris) notes.push('The part has no geometry.')
  if (open) notes.push(`${open} open or non-manifold edges: the mesh is not a closed solid.`)
  if (!fits) notes.push(`Larger than the ${bed.join(' x ')} mm build volume.`)
  if (tris && base < 1)
    notes.push('Almost nothing rests on the build plate: add a flat base or rotate the part.')
  if (over > 1)
    notes.push(
      `About ${Math.round(over)} mm² overhangs more than ${overhangAngle}°: needs supports or a chamfer under those faces.`,
    )
  return {
    triangles: tris,
    watertight: tris > 0 && !open,
    openEdges: open,
    size,
    fitsBed: fits,
    bed,
    baseArea: Math.round(base * 10) / 10,
    overhangArea: Math.round(over * 10) / 10,
    overhangAngle,
    notes,
  }
}

// The thinnest wall, found by looking straight in from points on the surface to
// the opposite side. A sample, not a proof: tiny features between points can be
// missed. Fillets and sharp edges, where the far side is not a wall, are left out.
export function thinnest(m: Mesh, samples = 500): { mm: number; at: [number, number, number] } | undefined {
  const v = m.vertices
  const t = m.triangles
  const count = t.length / 3
  if (!count) return
  const corner = (k: number) => [v[t[k] * 3], v[t[k] * 3 + 1], v[t[k] * 3 + 2]]
  const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const cross = (a: number[], b: number[]) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  // Spread the points by area, so large faces get more of them.
  const areas = new Float64Array(count)
  const normals: number[][] = []
  let total = 0
  for (let k = 0; k < count; k++) {
    const a = corner(k * 3)
    const n = cross(sub(corner(k * 3 + 1), a), sub(corner(k * 3 + 2), a))
    const l = Math.hypot(...n)
    normals.push(l ? n.map((x) => x / l) : n)
    total += areas[k] = l / 2
  }
  const step = total / samples
  let best: { mm: number; at: [number, number, number] } | undefined
  let owed = 0
  for (let k = 0; k < count; k++) {
    if (!areas[k]) continue
    // Every triangle is tried at least once while there are few of them.
    owed += areas[k] / step
    const tries = Math.min(12, count < 4000 ? Math.max(1, Math.floor(owed)) : Math.floor(owed))
    owed -= Math.floor(owed)
    const [a, b, c] = [corner(k * 3), corner(k * 3 + 1), corner(k * 3 + 2)]
    for (let s = 0; s < tries; s++) {
      // A fixed spread inside the triangle, so results do not change by chance.
      const u = tries === 1 ? 1 / 3 : (0.5 + s) / tries
      const w = tries === 1 ? 1 / 3 : ((s * 0.618034) % 1) * (1 - u)
      const p = [0, 1, 2].map((q) => a[q] + (b[q] - a[q]) * u + (c[q] - a[q]) * w)
      const d = normals[k].map((x) => -x)
      let near = Infinity
      let far = -1
      for (let j = 0; j < count; j++) {
        if (j === k) continue
        const o = corner(j * 3)
        const e1 = sub(corner(j * 3 + 1), o)
        const e2 = sub(corner(j * 3 + 2), o)
        const h = cross(d, e2)
        const det = dot(e1, h)
        if (Math.abs(det) < 1e-12) continue
        const q = sub(p, o)
        const x = dot(q, h) / det
        if (x < 0 || x > 1) continue
        const r = cross(q, e1)
        const y = dot(d, r) / det
        if (y < 0 || x + y > 1) continue
        const at = dot(e2, r) / det
        if (at > 1e-4 && at < near) ((near = at), (far = j))
      }
      // The other side of a wall faces the other way.
      if (far >= 0 && dot(normals[k], normals[far]) < -0.7 && (!best || near < best.mm))
        best = { mm: near, at: p as [number, number, number] }
    }
  }
  return best && { mm: Math.round(best.mm * 1000) / 1000, at: best.at }
}
