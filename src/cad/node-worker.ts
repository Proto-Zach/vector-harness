// The CAD kernel thread. OpenCascade is single-threaded and a boolean or
// fillet can take seconds, so it runs in a worker thread and never blocks
// Vector's main process. Started by src/services/cad.ts.

import { parentPort } from 'node:worker_threads'
import { createRequire } from 'node:module'
import opencascade from 'replicad-opencascadejs'
import fs from 'node:fs'
import { importSTEP, loadFont, setOC } from 'replicad'
import { GcsWrapper, init_planegcs_module } from '@salusoft89/planegcs'
import { evaluate, parsePart, Sketch, type Part } from './doc.js'
import { loops, setSketchSolver, solveSketch, type P2 } from './sketch.js'
import {
  build,
  BuildCache,
  compare,
  difference,
  exportQuality,
  interference,
  measure,
  planeOf,
  meshBodies,
  stats,
  stepBytes,
  stlBytes,
  type Built,
  type Files,
  type GhostMesh,
  type Target,
} from './kernel.js'
import { printability, weld } from './analysis.js'
import { checkRules } from './rules.js'
import type { WireFile } from './files.js'
import { threeMF } from './threemf.js'
import { fullName, select } from './selectors.js'
import { edgeEntities, faceEntities, type EdgeInfo, type FaceInfo } from './names.js'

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
  const gcs = await init_planegcs_module({
    locateFile: () => require.resolve('@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm'),
    print: () => {},
    printErr: () => {},
  } as never)
  setSketchSolver(() => {
    const solver = new GcsWrapper(new gcs.GcsSystem())
    solver.debug_mode = 0
    return solver
  })
  for (const [family, file] of [
    ['regular', 'LiberationSans-Regular.ttf'],
    ['bold', 'LiberationSans-Bold.ttf'],
  ]) {
    const bytes = fs.readFileSync(new URL('../../fonts/' + file, import.meta.url))
    await loadFont(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      family,
    )
  }
})()

// Recent builds. The panel and agents often ask for a build, then stats, then
// an export of the same text; an edited text reuses the features before the edit.
const cache = new BuildCache()
let recent: { key: string; built: Built }[] = []
function built(text: string, upTo?: number, files?: Files) {
  const key = (upTo ?? '') + '\n' + [...(files?.values() ?? [])].map((f) => f.hash).join() + '\n' + text
  let hit = recent.find((r) => r.key === key)
  if (!hit) hit = { key, built: build(parsePart(text), upTo, cache, files) }
  recent = [hit, ...recent.filter((r) => r !== hit)].slice(0, 4)
  return hit.built
}
// Files placed as components, kept by hash. The main process sends a STEP
// file's bytes the first time only.
const steps = new Map<string, Awaited<ReturnType<typeof importSTEP>>>()
async function unpack(wire: Record<string, WireFile> | undefined): Promise<Files> {
  const files: Files = new Map()
  for (const [name, f] of Object.entries(wire ?? {})) {
    if (f.kind === 'part') {
      try {
        files.set(name, { kind: 'part', hash: f.hash, part: parsePart(f.text) })
      } catch (e) {
        files.set(name, { kind: 'error', hash: f.hash, message: `${name}: ${(e as Error).message}` })
      }
    } else if (f.kind === 'step') {
      let shape = steps.get(f.hash)
      if (!shape && f.data)
        try {
          shape = await importSTEP(new Blob([f.data as BlobPart]))
          steps.set(f.hash, shape)
        } catch {
          // OpenCascade throws bare numbers for files it cannot read.
        }
      files.set(
        name,
        shape
          ? { kind: 'step', hash: f.hash, shape }
          : { kind: 'error', hash: f.hash, message: `${name} is not a STEP file OpenCascade can read.` },
      )
    } else files.set(name, f)
  }
  return files
}
const b64 = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64')

async function handle(r: WorkerRequest): Promise<unknown> {
  await ready
  const files = await unpack(r.files as Record<string, WireFile> | undefined)
  if (r.op === 'flex') return flex(parsePart(r.text), String(r.name), r.values as (number | string)[], files)
  const upTo = typeof r.upTo === 'number' ? r.upTo : undefined
  const b = built(r.text, upTo, files)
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
        edgeParts: m.edgeParts,
        edgeInfo: m.edgeInfo,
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
      const items: (FaceInfo & Partial<EdgeInfo>)[] =
        kind === 'edges' ? edgeEntities(body.shape, body.faces()) : faceEntities(body.faces())
      const picked =
        typeof r.selector === 'string' && r.selector ? select(r.selector, items) : items.map((_, k) => k)
      const round = (v: number[]) => v.map((x) => Math.round(x * 1000) / 1000)
      return {
        body: body.id,
        kind,
        total: items.length,
        items: picked.slice(0, 200).map((k) => ({
          name: fullName(items[k]),
          geom: items[k].geom,
          center: round(items[k].center),
          dir: items[k].dir && round(items[k].dir!),
          diameter: items[k].radius && Math.round(items[k].radius! * 2000) / 1000,
          hole: items[k].hole || undefined,
          length: items[k].length && Math.round(items[k].length! * 1000) / 1000,
        })),
      }
    }
    case 'measure':
      return measure(b, r.targets as Target[])
    // What changed between text (before) and next (after).
    case 'compare':
      return compare(b, built(String(r.next), undefined, files))
    // A sketch being drawn, before it is part of the timeline. The part is
    // built up to the feature so a face it lies on can be found.
    case 'sketch': {
      const sketch = Sketch.parse(r.sketch)
      const params = { ...b.params, ...(r.params as Record<string, number>) }
      const solution = solveSketch(
        sketch,
        (x) => evaluate(x, params),
        r.drag as { point: string; to: P2 } | undefined,
      )
      let open: string | undefined
      let shapes = 0
      try {
        if (!solution.problem) shapes = loops(sketch, solution).length
      } catch (e) {
        open = (e as Error).message
      }
      return { ...solution, open, shapes }
    }
    case 'plane': {
      const f = planeOf(Sketch.shape.plane.parse(r.plane), b.bodies)
      const by = r.offset === undefined ? 0 : evaluate(r.offset as string | number, b.params)
      return { ...f, origin: f.origin.map((v, k) => v + f.z[k] * by) }
    }
    // Requirements stated in the part, checked against the build.
    case 'rules':
      return checkRules(parsePart(r.text), b)
    // upTo shows the part before a feature, nextUpTo the part with it, so the
    // preview is that feature's own effect.
    case 'preview': {
      const after = built(String(r.next), typeof r.nextUpTo === 'number' ? r.nextUpTo : undefined, files)
      const pack = (g: GhostMesh) => ({
        vertices: b64(g.vertices),
        normals: b64(g.normals),
        triangles: b64(g.triangles),
      })
      const { added, removed } = difference(b, after)
      return {
        status: after.status,
        error: after.error,
        added: added.map(pack),
        removed: removed.map(pack),
        changes: compare(b, after),
      }
    }
    case 'interference':
      return { bodies: b.bodies.length, clashes: interference(b) }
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
function flex(part: Part, name: string, values: (number | string)[], files: Files) {
  if (!(name in part.params)) throw Error('No parameter ' + name)
  if (!Array.isArray(values) || !values.length || values.length > 10)
    throw Error('values takes 1 to 10 values')
  return values.map((value) => {
    const b = build({ ...part, params: { ...part.params, [name]: value } }, undefined, cache, files)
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
