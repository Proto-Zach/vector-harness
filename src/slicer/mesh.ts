// Reads STL and 3MF models into a flat triangle list (nine floats per
// triangle) for the slicer's model preview. Runs in the main process.

import yauzl from 'yauzl'

export type Mesh = {
  positions: Float32Array
  triangles: number
  min: [number, number, number]
  max: [number, number, number]
}

export async function readMesh(name: string, data: Buffer): Promise<Mesh> {
  const lower = name.toLowerCase()
  if (lower.endsWith('.stl')) return finish(parseStl(data))
  if (lower.endsWith('.3mf')) return finish(await parse3mf(data))
  throw Error('Vector Slicer opens .stl and .3mf models.')
}

export function parseStl(data: Buffer): Float32Array {
  if (data.length >= 84) {
    const count = data.readUInt32LE(80)
    if (84 + count * 50 === data.length) {
      const out = new Float32Array(count * 9)
      for (let i = 0; i < count; i++) {
        const o = 84 + i * 50 + 12
        for (let k = 0; k < 9; k++) out[i * 9 + k] = data.readFloatLE(o + k * 4)
      }
      return out
    }
  }
  const text = data.toString('utf8')
  if (!/^\s*solid/.test(text) || !text.includes('vertex')) throw Error('Not a valid STL file.')
  const values: number[] = []
  for (const m of text.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) values.push(+m[1], +m[2], +m[3])
  if (values.length % 9 || values.some((v) => !Number.isFinite(v))) throw Error('Not a valid STL file.')
  return Float32Array.from(values)
}

// The 3MF core spec: meshes live in 3D/*.model files as <vertex x y z> and
// <triangle v1 v2 v3>. Build items can carry a 3x4 transform; objects made of
// components (common in slicer project files) are placed by those transforms.
export async function parse3mf(data: Buffer): Promise<Float32Array> {
  const files = await unzipModels(data)
  type Obj = { tris: Float32Array; components: { path?: string; id: string; m?: number[] }[] }
  const objects = new Map<string, Obj>() // key: path#id
  let mainPath = ''
  for (const [file, xml] of files) {
    if (!mainPath || /3D\/3dmodel\.model$/i.test(file)) mainPath = file
    for (const m of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
      const id = attr(m[1], 'id')
      if (!id) continue
      const body = m[2]
      const verts: number[] = []
      for (const v of body.matchAll(/<vertex\b([^>]*)\/?>/g)) {
        verts.push(+attr(v[1], 'x')!, +attr(v[1], 'y')!, +attr(v[1], 'z')!)
      }
      const tris: number[] = []
      for (const t of body.matchAll(/<triangle\b([^>]*)\/?>/g)) {
        for (const key of ['v1', 'v2', 'v3']) {
          const i = Number(attr(t[1], key)) * 3
          tris.push(verts[i], verts[i + 1], verts[i + 2])
        }
      }
      const components = [...body.matchAll(/<component\b([^>]*)\/?>/g)].map((c) => ({
        id: attr(c[1], 'objectid') || '',
        path: attr(c[1], 'p:path') || attr(c[1], 'path'),
        m: matrix(attr(c[1], 'transform')),
      }))
      objects.set(file + '#' + id, { tris: Float32Array.from(tris), components })
    }
  }
  const out: number[] = []
  const emit = (file: string, id: string, m: number[] | undefined, depth: number) => {
    const o = objects.get(file + '#' + id)
    if (!o || depth > 8) return
    for (let i = 0; i < o.tris.length; i += 3) {
      const [x, y, z] = apply(m, o.tris[i], o.tris[i + 1], o.tris[i + 2])
      out.push(x, y, z)
    }
    for (const c of o.components) {
      const target = c.path ? c.path.replace(/^\//, '') : file
      emit(target, c.id, multiply(m, c.m), depth + 1)
    }
  }
  const main = files.get(mainPath) || ''
  const items = [...main.matchAll(/<item\b([^>]*)\/?>/g)]
  if (items.length) {
    for (const it of items) emit(mainPath, attr(it[1], 'objectid') || '', matrix(attr(it[1], 'transform')), 0)
  } else {
    for (const key of objects.keys()) {
      const [file, id] = key.split('#')
      emit(file, id, undefined, 0)
    }
  }
  if (!out.length) throw Error('No mesh found in this 3MF file.')
  return Float32Array.from(out)
}

function attr(text: string, name: string) {
  const m = new RegExp('(?:^|\\s)' + name.replace(':', '\\:') + '="([^"]*)"').exec(text)
  return m?.[1]
}
// 3MF transform: "m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32" (row vectors).
function matrix(text?: string) {
  if (!text) return undefined
  const v = text.trim().split(/\s+/).map(Number)
  return v.length === 12 && v.every(Number.isFinite) ? v : undefined
}
function apply(m: number[] | undefined, x: number, y: number, z: number): [number, number, number] {
  if (!m) return [x, y, z]
  return [
    x * m[0] + y * m[3] + z * m[6] + m[9],
    x * m[1] + y * m[4] + z * m[7] + m[10],
    x * m[2] + y * m[5] + z * m[8] + m[11],
  ]
}
// Component transform applied first, then the parent's.
function multiply(parent?: number[], child?: number[]) {
  if (!parent) return child
  if (!child) return parent
  const r: number[] = []
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 3; col++)
      r.push(
        child[row * 3] * parent[col] +
          child[row * 3 + 1] * parent[3 + col] +
          child[row * 3 + 2] * parent[6 + col],
      )
  const t = apply(parent, child[9], child[10], child[11])
  return [...r, ...t]
}

function finish(positions: Float32Array): Mesh {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k]
      if (v < min[k]) min[k] = v
      if (v > max[k]) max[k] = v
    }
  }
  if (!positions.length) throw Error('The model has no triangles.')
  return { positions, triangles: positions.length / 9, min, max }
}

function unzipModels(data: Buffer): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(data, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err || Error('Not a valid 3MF file.'))
      const files = new Map<string, string>()
      zip.on('error', reject)
      zip.on('end', () => resolve(files))
      zip.on('entry', (entry: yauzl.Entry) => {
        if (!/\.model$/i.test(entry.fileName) || entry.uncompressedSize > 512 * 1024 * 1024)
          return zip.readEntry()
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e)
          const chunks: Buffer[] = []
          stream.on('data', (c: Buffer) => chunks.push(c))
          stream.on('error', reject)
          stream.on('end', () => {
            files.set(entry.fileName, Buffer.concat(chunks).toString('utf8'))
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}
