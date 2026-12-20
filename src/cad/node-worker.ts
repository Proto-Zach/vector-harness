// The CAD kernel thread. OpenCascade is single-threaded and a boolean or
// fillet can take seconds, so it runs in a worker thread and never blocks
// Vector's main process. Started by src/services/cad.ts.

import { parentPort } from 'node:worker_threads'
import { createRequire } from 'node:module'
import opencascade from 'replicad-opencascadejs'
import { measureVolume, setOC } from 'replicad'
import { parsePart, type Part } from './doc.js'
import {
  build,
  describeEdge,
  describeFace,
  exportQuality,
  meshBodies,
  stats,
  stepBytes,
  stlBytes,
  type Built,
} from './kernel.js'
import { printability, weld } from './analysis.js'
import { threeMF } from './threemf.js'
import { select } from './selectors.js'

export type WorkerRequest = { id: number; op: string; text: string; [key: string]: unknown }
export type WorkerReply = { id: number; ok: boolean; value?: unknown; error?: string }

const require = createRequire(import.meta.url)
const ready = (async () => {
  // print/printErr silence OpenCascade's STEP writer banner on stdout.
  const oc = await opencascade({
    locateFile: () => require.resolve('replicad-opencascadejs/wasm'),
    print: () => {},
    printErr: () => {},
  } as never)
  setOC(oc as never)
})()

// The last build, reused while the document text is unchanged (the panel and
// an agent often ask for a build, then stats, then an export of the same text).
let last: { key: string; built: Built } | undefined
function built(text: string, upTo?: number) {
  const key = (upTo ?? '') + '\n' + text
  if (last?.key !== key) last = { key, built: build(parsePart(text), upTo) }
  return last.built
}
const b64 = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64')

async function handle(r: WorkerRequest): Promise<unknown> {
  await ready
  if (r.op === 'flex') return flex(parsePart(r.text), String(r.name), r.values as (number | string)[])
  const upTo = typeof r.upTo === 'number' ? r.upTo : undefined
  const b = built(r.text, upTo)
  switch (r.op) {
    case 'build': {
      const meshes = meshBodies(b.bodies).map((m) => ({
        id: m.id,
        vertices: b64(m.vertices),
        normals: b64(m.normals),
        triangles: b64(m.triangles),
        edges: b64(m.edges),
        faces: m.faces,
        faceInfo: m.faceInfo,
      }))
      return { status: b.status, error: b.error, params: b.params, stats: stats(b.bodies), meshes }
    }
    case 'check':
      return { status: b.status, error: b.error, params: b.params, stats: stats(b.bodies) }
    case 'inspect': {
      // Faces or edges of one body with selector-ready descriptions, so an
      // agent can pick ">Z" or "|Z and >X" with confidence.
      const body = b.bodies.find((x) => x.id === r.body) ?? b.bodies.at(-1)
      if (!body) throw Error('The part has no bodies.')
      const kind = r.kind === 'edges' ? 'edges' : 'faces'
      const shapes = kind === 'edges' ? body.shape.edges : body.shape.faces
      const items = shapes.map(kind === 'edges' ? describeEdge : describeFace)
      const picked =
        typeof r.selector === 'string' && r.selector ? select(r.selector, items) : items.map((_, k) => k)
      const round = (v: number[]) => v.map((x) => Math.round(x * 1000) / 1000)
      return {
        body: body.id,
        kind,
        total: items.length,
        items: picked.slice(0, 200).map((k) => ({
          index: k,
          geom: items[k].geom,
          center: round(items[k].center),
          dir: items[k].dir && round(items[k].dir!),
        })),
      }
    }
    case 'interference': {
      // Overlap between every pair of bodies; parts that should fit together
      // must not share volume.
      const pairs: { a: string; b: string; volume: number }[] = []
      for (let i = 0; i < b.bodies.length; i++)
        for (let j = i + 1; j < b.bodies.length; j++) {
          let volume = 0
          try {
            volume = measureVolume(b.bodies[i].shape.intersect(b.bodies[j].shape) as never)
          } catch {}
          if (volume > 1e-6)
            pairs.push({ a: b.bodies[i].id, b: b.bodies[j].id, volume: Math.round(volume * 1000) / 1000 })
        }
      return { bodies: b.bodies.length, clashes: pairs }
    }
    case 'analyze': {
      const meshes = meshBodies(b.bodies, exportQuality)
      const bed = Array.isArray(r.bed) ? (r.bed as [number, number, number]) : undefined
      return printability(meshes, {
        bed,
        overhangAngle: typeof r.overhang === 'number' ? r.overhang : undefined,
      })
    }
    case 'export': {
      failIfBroken(b)
      const format = String(r.format)
      if (format === 'step') return b64(await stepBytes(b.bodies))
      const meshes = meshBodies(b.bodies, exportQuality).map((m) => ({ ...m, ...weld(m) }))
      if (format === 'stl') return b64(stlBytes(meshes))
      if (format === '3mf')
        return b64(
          threeMF(
            meshes.map((m) => ({ name: m.id, vertices: m.vertices, triangles: m.triangles })),
            String(r.title || 'Vector part'),
          ),
        )
      throw Error('Unknown export format ' + format)
    }
  }
  throw Error('Unknown CAD operation ' + r.op)
}
// Rebuilds with one parameter set to each value in turn, so an agent can
// prove a model reshapes cleanly across its range (a robustness check from
// parametric CAD practice). The file is not changed.
function flex(part: Part, name: string, values: (number | string)[]) {
  if (!(name in part.params)) throw Error('No parameter ' + name)
  if (!Array.isArray(values) || !values.length || values.length > 10)
    throw Error('values takes 1 to 10 values')
  return values.map((value) => {
    const b = build({ ...part, params: { ...part.params, [name]: value } })
    const s = stats(b.bodies)
    const failing = b.status.filter((x) => !x.ok).map((x) => `${x.id}: ${x.error}`)
    return {
      value,
      ok: !b.error && !failing.length,
      error: b.error,
      failing,
      bodies: s.bodies.length,
      bounds: s.bounds,
      volume: s.bodies.reduce((n, x) => n + x.volume, 0),
    }
  })
}
function failIfBroken(b: Built) {
  if (b.error) throw Error(b.error)
  const bad = b.status.filter((s) => !s.ok)
  if (bad.length)
    throw Error(
      'Fix the failing features before exporting: ' + bad.map((s) => `${s.id} (${s.error})`).join('; '),
    )
}

parentPort?.on('message', async (r: WorkerRequest) => {
  try {
    parentPort!.postMessage({ id: r.id, ok: true, value: await handle(r) } satisfies WorkerReply)
  } catch (e) {
    const error = e instanceof Error ? e.message : 'The CAD kernel failed: ' + String(e)
    parentPort!.postMessage({ id: r.id, ok: false, error } satisfies WorkerReply)
  }
})
