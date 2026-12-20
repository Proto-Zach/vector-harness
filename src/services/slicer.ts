// Main-process service for the Vector Slicer panel. The panel calls
// host.service(op, data); see src/services.ts.
//
//   status                      engine ready?, its version, download progress, vendors
//   locate                      use a different orca-slicer executable (desktop only)
//   download                    fetch Vector's own copy of the engine (also done by the first slice)
//   printers {vendor}           printer presets of a vendor
//   options {vendor, machine}   compatible processes and filaments, bed size
//   models                      .stl/.3mf files in the project
//   pick                        open a model with a file dialog (copied into models/ if outside the project)
//   mesh {file}                 model triangles for the preview
//   slice {file, vendor, machine, process, filament, overrides}
//                               slices with OrcaSlicer, writes <model>.gcode next to the model
//   preview {file}              toolpath of an existing .gcode file

import { app, dialog } from 'electron'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { registerService, type EngineHooks, type ServiceContext } from '../services.js'
import { findEngine, runEngine, sliceArgs, type Engine } from '../slicer/engine.js'
import { BUILDS, ENGINE_VERSION, installEngine, managedEngine, type Progress } from '../slicer/install.js'
import { parseGcode } from '../slicer/gcode.js'
import { readMesh } from '../slicer/mesh.js'
import { Profiles, type Overrides } from '../slicer/profiles.js'
import { encodeToolpath, toBase64 } from '../slicer/wire.js'

// Shown when the engine folder has no vendor list (an AppImage or a custom path).
const COMMON_VENDORS = [
  'BBL',
  'Creality',
  'Prusa',
  'Anycubic',
  'Elegoo',
  'Voron',
  'Qidi',
  'Sovol',
  'Artillery',
  'Flashforge',
  'Anker',
  'Snapmaker',
  'Ratrig',
  'Kingroon',
  'Tronxy',
  'Two Trees',
  'Custom',
]
// Profiles to use when the engine's version is unknown.
const FALLBACK_TAG = 'v' + ENGINE_VERSION

const root = () => path.join(app.getPath('userData'), 'slicer')
let engine: Promise<Engine | null> | undefined
const libraries = new Map<string, Profiles>()
const running = new Map<string, AbortController>()

async function config(): Promise<{ engine?: string }> {
  try {
    return JSON.parse(await fs.readFile(path.join(root(), 'config.json'), 'utf8'))
  } catch {
    return {}
  }
}
async function saveConfig(c: { engine?: string }) {
  await fs.mkdir(root(), { recursive: true })
  await fs.writeFile(path.join(root(), 'config.json'), JSON.stringify(c, null, 2))
}
const engines = () => path.join(root(), 'engines')
// Vector's own engine first; a different one only when chosen by hand (or
// VECTOR_ORCA, for development). An installed OrcaSlicer is never required.
function getEngine(refresh = false) {
  if (!engine || refresh)
    engine = config().then(async (c) =>
      findEngine([c.engine, await managedEngine(engines()), process.env.VECTOR_ORCA]),
    )
  return engine
}

// One download at a time, shared by the panel and agents.
let pending: { progress?: Progress; error?: string; done: Promise<Engine | null> } | undefined
function startDownload() {
  if (pending && !pending.error) return pending
  const build = BUILDS[process.platform]
  if (!build)
    throw Error(
      'Vector cannot download the slicing engine for this platform yet. Choose an OrcaSlicer executable instead.',
    )
  const state: NonNullable<typeof pending> = {
    done: installEngine(engines(), build, (p) => (state.progress = p)).then(
      () => getEngine(true),
      (e) => {
        state.error = e instanceof Error ? e.message : String(e)
        throw e
      },
    ),
  }
  state.done.catch(() => {})
  pending = state
  return state
}
async function requireEngine() {
  const e = await getEngine()
  if (e) return e
  const got = await startDownload().done
  if (!got) throw Error('The slicing engine could not be started.')
  return got
}
function library(e: Engine | null) {
  const tag = e?.version ? 'v' + e.version.replace(/^v/, '') : FALLBACK_TAG
  let lib = libraries.get(tag)
  if (!lib) {
    lib = new Profiles(path.join(root(), 'profiles'), tag, fetchProfile, e?.profiles)
    libraries.set(tag, lib)
  }
  return lib
}
async function fetchProfile(url: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw Error(`Could not download an OrcaSlicer profile (${res.status}): ${url}`)
  return res.text()
}

// Vendor names: folders in the engine's resources/profiles (release builds
// keep a folder per vendor next to its packed .opc file).
async function vendors(e: Engine | null) {
  if (!e?.profiles) return COMMON_VENDORS
  const entries = await fs.readdir(e.profiles, { withFileTypes: true }).catch(() => [])
  const names = entries
    .filter((d) => d.isDirectory() || /\.(opc|json)$/i.test(d.name))
    .map((d) => d.name.replace(/\.(opc|json)$/i, ''))
    .filter((n) => n !== 'OrcaFilamentLibrary' && !/^(blacklist|check_unicode)/i.test(n))
  const unique = [...new Set(names)].sort((a, b) => a.localeCompare(b))
  return unique.length ? unique : COMMON_VENDORS
}

// STL and 3MF files in the project, nearest first.
async function findModels(root: string) {
  const found: string[] = []
  const skip = new Set(['node_modules', '.git', 'dist', 'out', '.venv', '__pycache__'])
  const walk = async (dir: string, depth: number) => {
    if (depth > 5 || found.length >= 500) return
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (e.isFile() && /\.(stl|3mf)$/i.test(e.name))
        found.push(path.relative(root, path.join(dir, e.name)).split(path.sep).join('/'))
    }
    for (const e of entries)
      if (e.isDirectory() && !skip.has(e.name) && !e.name.startsWith('.'))
        await walk(path.join(dir, e.name), depth + 1)
  }
  await walk(root, 0)
  return found.slice(0, 500)
}

function str(v: unknown, name: string) {
  if (typeof v !== 'string' || !v.trim() || v.length > 400) throw Error('Missing ' + name + '.')
  return v
}
function modelPath(ctx: ServiceContext, file: unknown) {
  const full = ctx.resolve(str(file, 'model file'))
  if (!/\.(stl|3mf)$/i.test(full)) throw Error('Vector Slicer opens .stl and .3mf models.')
  return full
}
function overridesOf(v: unknown): Overrides {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const num = (k: string) =>
    typeof o[k] === 'number' && Number.isFinite(o[k]) ? (o[k] as number) : undefined
  const bool = (k: string) => (typeof o[k] === 'boolean' ? (o[k] as boolean) : undefined)
  return {
    layerHeight: num('layerHeight'),
    infill: num('infill'),
    walls: num('walls'),
    supports: bool('supports'),
    brim: bool('brim'),
  }
}

async function handle(op: string, d: Record<string, unknown>, ctx: ServiceContext) {
  switch (op) {
    case 'status': {
      const e = await getEngine(d.refresh === true)
      return {
        engine: e && { path: e.path, version: e.version },
        vendors: await vendors(e),
        tag: library(e).tag,
        platform: process.platform,
        downloadable: !!BUILDS[process.platform],
        size: BUILDS[process.platform]?.bytes,
        download:
          pending && !(e && !pending.error) ? { progress: pending.progress, error: pending.error } : null,
      }
    }
    case 'locate': {
      if (ctx.remote) throw Error('Choose the engine from the desktop app.')
      const pick = await dialog.showOpenDialog({
        title: 'Choose OrcaSlicer',
        properties: ['openFile'],
        filters: process.platform === 'win32' ? [{ name: 'OrcaSlicer', extensions: ['exe'] }] : [],
      })
      if (pick.canceled || !pick.filePaths[0]) return null
      await saveConfig({ ...(await config()), engine: pick.filePaths[0] })
      const e = await getEngine(true)
      if (!e) throw Error('That file could not be used as OrcaSlicer.')
      return { path: e.path, version: e.version }
    }
    case 'download':
      startDownload()
      return null
    case 'models':
      return findModels(ctx.project.root)
    case 'pick': {
      if (ctx.remote) throw Error('Open models from the desktop app.')
      const pick = await dialog.showOpenDialog({
        title: 'Open a model',
        properties: ['openFile'],
        filters: [{ name: '3D models', extensions: ['stl', '3mf'] }],
      })
      const chosen = pick.filePaths[0]
      if (pick.canceled || !chosen) return null
      const rel = path.relative(ctx.project.root, chosen)
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/')
      // Outside the project: copy it into models/ so agents and the panel can reach it.
      const dir = path.join(ctx.project.root, 'models')
      await fs.mkdir(dir, { recursive: true })
      const ext = path.extname(chosen)
      const base = path.basename(chosen, ext)
      let target = path.join(dir, base + ext)
      for (
        let i = 2;
        await fs.stat(target).then(
          () => true,
          () => false,
        );
        i++
      )
        target = path.join(dir, `${base} (${i})${ext}`)
      await fs.copyFile(chosen, target)
      return path.relative(ctx.project.root, target).split(path.sep).join('/')
    }
    case 'printers':
      return library(await getEngine()).printers(str(d.vendor, 'vendor'))
    case 'options':
      return library(await getEngine()).options(str(d.vendor, 'vendor'), str(d.machine, 'printer'))
    case 'mesh': {
      const full = modelPath(ctx, d.file)
      const stat = await fs.stat(full)
      if (stat.size > 512 * 1024 * 1024) throw Error('This model is larger than 512 MB.')
      const mesh = await readMesh(full, await fs.readFile(full))
      return { positions: toBase64(mesh.positions), triangles: mesh.triangles, min: mesh.min, max: mesh.max }
    }
    case 'preview': {
      const full = ctx.resolve(str(d.file, 'G-code file'))
      if (!/\.gcode$/i.test(full)) throw Error('Preview opens .gcode files.')
      return encodeToolpath(parseGcode(await fs.readFile(full, 'utf8')))
    }
    case 'cancel':
      running.get(ctx.project.id)?.abort()
      return null
    case 'slice': {
      const e = await requireEngine()
      const model = modelPath(ctx, d.file)
      const vendor = str(d.vendor, 'vendor')
      const presets = await library(e).build(
        vendor,
        str(d.machine, 'printer'),
        str(d.process, 'process'),
        str(d.filament, 'filament'),
        overridesOf(d.overrides),
      )
      running.get(ctx.project.id)?.abort()
      const controller = new AbortController()
      running.set(ctx.project.id, controller)
      const work = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-slicer-'))
      try {
        const files = {
          machine: path.join(work, 'machine.json'),
          process: path.join(work, 'process.json'),
          filament: path.join(work, 'filament.json'),
          model,
          out: path.join(work, 'out'),
        }
        await fs.writeFile(files.machine, JSON.stringify(presets.machine))
        await fs.writeFile(files.process, JSON.stringify(presets.process))
        await fs.writeFile(files.filament, JSON.stringify(presets.filament))
        await fs.mkdir(files.out)
        const result = await runEngine(e.path, sliceArgs(files), files.out, controller.signal)
        const target = model.replace(/\.(stl|3mf)$/i, '.gcode')
        await fs.copyFile(result.gcode, target)
        const toolpath = parseGcode(await fs.readFile(target, 'utf8'))
        return {
          gcode: path.relative(ctx.project.root, target).split(path.sep).join('/'),
          ms: result.ms,
          toolpath: encodeToolpath(toolpath),
        }
      } finally {
        if (running.get(ctx.project.id) === controller) running.delete(ctx.project.id)
        await fs.rm(work, { recursive: true, force: true }).catch(() => {})
      }
    }
    default:
      throw Error('Unknown slicer operation: ' + op)
  }
}

// Settings > Modules and the setup wizard (src/modules.ts). Only Vector's own
// copy of the engine counts and is removed; an OrcaSlicer chosen by hand is
// left alone.
const engineHooks: EngineHooks = {
  async status() {
    const own = await managedEngine(engines())
    const busy = !!pending && !pending.error && !own
    const p = pending?.progress
    return {
      installed: !!own,
      busy,
      ...(busy && p ? { progress: p.total ? p.received / p.total : undefined } : {}),
      ...(busy && p
        ? {
            detail:
              p.phase === 'download'
                ? 'Downloading'
                : p.phase === 'verify'
                  ? 'Checking the download'
                  : 'Unpacking',
          }
        : own
          ? { detail: 'OrcaSlicer ' + ENGINE_VERSION }
          : {}),
      ...(pending?.error && !own ? { error: pending.error } : {}),
    }
  },
  async install() {
    if (await managedEngine(engines())) return
    await startDownload().done
  },
  async remove() {
    if (pending && !pending.error && !(await managedEngine(engines())))
      throw Error('The slicing engine is still downloading.')
    pending = undefined
    await fs.rm(engines(), { recursive: true, force: true, maxRetries: 3 })
    engine = undefined
  },
}

registerService('slicer', {
  handle,
  engine: engineHooks,
  dispose() {
    for (const c of running.values()) c.abort()
  },
})
