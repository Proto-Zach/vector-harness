// Turns sliced G-code into a compact toolpath for the Vector Slicer preview.
// Pure (no Node or Electron imports) so the main process and tests share it.
//
// Each extrusion move becomes one line segment (two points, six floats) with
// a feature type taken from the slicer's ";TYPE:" comments. Travel moves are
// not drawn. Layers are found from ";LAYER_CHANGE" comments (OrcaSlicer,
// PrusaSlicer) or, failing that, from the Z height of the first extrusion at a
// new height.

export type Toolpath = {
  // x0 y0 z0 x1 y1 z1 per segment.
  positions: Float32Array
  // Index into typeNames per segment.
  types: Uint8Array
  typeNames: string[]
  // Segment index where each layer starts, and its Z height.
  layers: { z: number; start: number }[]
  stats: GcodeStats
}
export type GcodeStats = {
  layers: number
  segments: number
  // Seconds, from the slicer's estimate.
  time?: number
  filamentMeters?: number
  filamentGrams?: number
  generator?: string
  bounds?: { min: [number, number, number]; max: [number, number, number] }
  // True when the preview stopped early at the segment limit.
  truncated?: boolean
}

const LIMIT = 4_000_000

export function parseGcode(text: string, limit = LIMIT): Toolpath {
  let cap = 1 << 16
  let positions = new Float32Array(cap * 6)
  let types = new Uint8Array(cap)
  let count = 0
  const typeNames: string[] = []
  const typeIndex = new Map<string, number>()
  const layers: { z: number; start: number }[] = []
  const stats: GcodeStats = { layers: 0, segments: 0 }
  let x = 0,
    y = 0,
    z = 0,
    e = 0
  let absolute = true,
    absoluteE = true
  let type = typeOf('Unknown')
  let pendingLayer = false
  let markers = false
  let lastLayerZ = -Infinity
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]

  function typeOf(name: string) {
    let i = typeIndex.get(name)
    if (i === undefined) {
      i = typeNames.length
      typeNames.push(name)
      typeIndex.set(name, i)
    }
    return i
  }
  function push(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    if (count >= limit) {
      stats.truncated = true
      return
    }
    if (pendingLayer || (!markers && z1 > lastLayerZ + 1e-6)) {
      layers.push({ z: z1, start: count })
      lastLayerZ = z1
      pendingLayer = false
    }
    if (count === cap) {
      cap *= 2
      const p = new Float32Array(cap * 6)
      p.set(positions)
      positions = p
      const t = new Uint8Array(cap)
      t.set(types)
      types = t
    }
    const o = count * 6
    positions[o] = x0
    positions[o + 1] = y0
    positions[o + 2] = z0
    positions[o + 3] = x1
    positions[o + 4] = y1
    positions[o + 5] = z1
    types[count] = type
    count++
    for (const [px, py, pz] of [
      [x0, y0, z0],
      [x1, y1, z1],
    ]) {
      if (px < min[0]) min[0] = px
      if (py < min[1]) min[1] = py
      if (pz < min[2]) min[2] = pz
      if (px > max[0]) max[0] = px
      if (py > max[1]) max[1] = py
      if (pz > max[2]) max[2] = pz
    }
  }

  let start = 0
  const n = text.length
  while (start < n) {
    let end = text.indexOf('\n', start)
    if (end < 0) end = n
    const line = text.slice(start, end).trim()
    start = end + 1
    if (!line) continue
    if (line[0] === ';') {
      comment(line)
      continue
    }
    const semi = line.indexOf(';')
    const code = (semi >= 0 ? line.slice(0, semi) : line).trim().toUpperCase()
    if (!code) continue
    const words = code.split(/\s+/)
    const cmd = words[0]
    const args: Record<string, number> = {}
    for (let i = 1; i < words.length; i++) {
      const w = words[i]
      const v = Number(w.slice(1))
      if (w.length > 1 && Number.isFinite(v)) args[w[0]] = v
    }
    switch (cmd) {
      case 'G0':
      case 'G1':
      case 'G2':
      case 'G3': {
        const nx = 'X' in args ? (absolute ? args.X : x + args.X) : x
        const ny = 'Y' in args ? (absolute ? args.Y : y + args.Y) : y
        const nz = 'Z' in args ? (absolute ? args.Z : z + args.Z) : z
        let extruding = false
        if ('E' in args) {
          const ne = absoluteE ? args.E : e + args.E
          extruding = ne - e > 1e-9
          e = ne
        }
        if (extruding && (nx !== x || ny !== y || nz !== z)) {
          if (cmd === 'G2' || cmd === 'G3') arc(cmd === 'G2', nx, ny, nz, args)
          else push(x, y, z, nx, ny, nz)
        }
        x = nx
        y = ny
        z = nz
        break
      }
      case 'G90':
        absolute = true
        absoluteE = true
        break
      case 'G91':
        absolute = false
        absoluteE = false
        break
      case 'M82':
        absoluteE = true
        break
      case 'M83':
        absoluteE = false
        break
      case 'G92':
        if ('E' in args) e = args.E
        if ('X' in args) x = args.X
        if ('Y' in args) y = args.Y
        if ('Z' in args) z = args.Z
        break
    }
  }

  function arc(clockwise: boolean, nx: number, ny: number, nz: number, args: Record<string, number>) {
    if (!('I' in args) && !('J' in args)) return push(x, y, z, nx, ny, nz)
    const cx = x + (args.I || 0)
    const cy = y + (args.J || 0)
    const r = Math.hypot(x - cx, y - cy)
    let a0 = Math.atan2(y - cy, x - cx)
    let a1 = Math.atan2(ny - cy, nx - cx)
    if (clockwise && a1 >= a0) a1 -= Math.PI * 2
    if (!clockwise && a1 <= a0) a1 += Math.PI * 2
    const sweep = a1 - a0
    const steps = Math.max(2, Math.min(64, Math.ceil((Math.abs(sweep) * r) / 0.5)))
    let px = x,
      py = y,
      pz = z
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      const a = a0 + sweep * t
      const qx = i === steps ? nx : cx + r * Math.cos(a)
      const qy = i === steps ? ny : cy + r * Math.sin(a)
      const qz = z + (nz - z) * t
      push(px, py, pz, qx, qy, qz)
      px = qx
      py = qy
      pz = qz
    }
  }

  function comment(line: string) {
    const body = line.replace(/^;+\s*/, '')
    if (body.startsWith('TYPE:')) type = typeOf(body.slice(5).trim() || 'Unknown')
    else if (body === 'LAYER_CHANGE' || body.startsWith('LAYER:') || body === 'CHANGE_LAYER') {
      markers = true
      pendingLayer = true
    } else if (body.startsWith('TIME:')) stats.time = Number(body.slice(5)) || stats.time
    else if (/^estimated printing time/i.test(body)) {
      const t = duration(body.slice(body.indexOf('=') + 1))
      if (t && !stats.time) stats.time = t
    } else if (/^Filament used:/i.test(body)) {
      const m = /([\d.]+)\s*m/.exec(body)
      if (m) stats.filamentMeters = Number(m[1])
    } else if (/^(total )?filament used \[g\]/i.test(body)) {
      const v = Number(body.slice(body.indexOf('=') + 1).split(',')[0])
      if (Number.isFinite(v)) stats.filamentGrams = v
    } else if (/^filament used \[mm\]/i.test(body) && stats.filamentMeters === undefined) {
      const v = Number(body.slice(body.indexOf('=') + 1).split(',')[0])
      if (Number.isFinite(v)) stats.filamentMeters = v / 1000
    } else if (/^generated by /i.test(body))
      stats.generator = body
        .slice(13)
        .replace(/ on \d{4}-.*$/, '')
        .trim()
  }

  stats.layers = layers.length
  stats.segments = count
  if (count) stats.bounds = { min, max }
  return { positions: positions.slice(0, count * 6), types: types.slice(0, count), typeNames, layers, stats }
}

// "1h 2m 3s" or "2d 1h 3m" to seconds.
export function duration(text: string): number | undefined {
  let total = 0
  let found = false
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/g)) {
    found = true
    total += Number(m[1]) * { d: 86400, h: 3600, m: 60, s: 1 }[m[2] as 'd' | 'h' | 'm' | 's']
  }
  return found ? total : undefined
}

export function formatDuration(seconds?: number) {
  if (!seconds) return '—'
  const h = Math.floor(seconds / 3600)
  const m = Math.round((seconds % 3600) / 60)
  return h ? `${h}h ${m}m` : `${m}m`
}
