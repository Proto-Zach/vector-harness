// OrcaSlicer's printer, process and filament profiles, for Vector Slicer.
//
// Orca keeps one folder of JSON presets per vendor (resources/profiles/BBL,
// Creality, ...) and an index per vendor (BBL.json) naming each preset and
// its file. Presets inherit from each other by name ("inherits"). Release
// builds pack these into a binary .opc file, so Vector reads the JSON from a
// local Orca source tree when it has one, and otherwise downloads the files it
// needs from the Orca repository at the engine's exact version tag, caching
// them on disk.
//
// Before slicing, Vector flattens each chosen preset (walks its inherits chain
// and merges the values) and writes a standalone user preset. Orca's CLI then
// needs no preset bundle to resolve parents, and Vector's setting overrides
// (layer height, infill, ...) apply on top.
//
// The profiles are OrcaSlicer's, licensed AGPL-3.0:
// https://github.com/OrcaSlicer/OrcaSlicer/tree/main/resources/profiles

import fs from 'node:fs/promises'
import path from 'node:path'

export const ORCA_REPO = 'OrcaSlicer/OrcaSlicer'
export const LIBRARY = 'OrcaFilamentLibrary'

type Entry = { name: string; sub_path: string }
export type VendorIndex = {
  name: string
  version?: string
  machine_model_list?: Entry[]
  process_list?: Entry[]
  filament_list?: Entry[]
  machine_list?: Entry[]
}
export type Preset = Record<string, unknown> & { name?: string; inherits?: string; type?: string }
export type Fetcher = (url: string) => Promise<string>

export type Overrides = {
  layerHeight?: number
  infill?: number
  walls?: number
  supports?: boolean
  brim?: boolean
}

export type PrinterOptions = {
  processes: string[]
  filaments: string[]
  defaultProcess?: string
  defaultFilament?: string
  bed: { width: number; depth: number; height: number; origin: [number, number] }
}

export class Profiles {
  private indexes = new Map<string, Promise<VendorIndex>>()
  private files = new Map<string, Promise<Preset>>()
  constructor(
    // Where downloaded files are cached, e.g. <userData>/slicer/profiles.
    private cacheDir: string,
    // Git tag of the engine, e.g. 'v2.5.4'. Profiles must match the engine.
    readonly tag: string,
    private fetcher: Fetcher,
    // An Orca source tree's resources/profiles folder, used before the network.
    private localRoot?: string,
  ) {}

  private url(rel: string) {
    const parts = rel.split('/').map(encodeURIComponent).join('/')
    return `https://raw.githubusercontent.com/${ORCA_REPO}/${encodeURIComponent(this.tag)}/resources/profiles/${parts}`
  }

  private async text(rel: string): Promise<string> {
    if (rel.includes('..') || path.isAbsolute(rel)) throw Error('Bad profile path: ' + rel)
    if (this.localRoot) {
      const local = await fs.readFile(path.join(this.localRoot, rel), 'utf8').catch(() => undefined)
      if (local !== undefined) return local
    }
    const cached = path.join(this.cacheDir, this.tag, rel)
    const hit = await fs.readFile(cached, 'utf8').catch(() => undefined)
    if (hit !== undefined) return hit
    const body = await this.fetcher(this.url(rel))
    JSON.parse(body) // Only cache valid JSON.
    await fs.mkdir(path.dirname(cached), { recursive: true })
    await fs.writeFile(cached, body)
    return body
  }

  index(vendor: string): Promise<VendorIndex> {
    if (!/^[\w .+-]+$/.test(vendor)) return Promise.reject(Error('Unknown vendor: ' + vendor))
    let p = this.indexes.get(vendor)
    if (!p) {
      p = this.text(vendor + '.json').then((t) => JSON.parse(t) as VendorIndex)
      p.catch(() => this.indexes.delete(vendor))
      this.indexes.set(vendor, p)
    }
    return p
  }

  private file(vendor: string, sub: string): Promise<Preset> {
    const key = vendor + '/' + sub
    let p = this.files.get(key)
    if (!p) {
      p = this.text(key).then((t) => JSON.parse(t) as Preset)
      p.catch(() => this.files.delete(key))
      this.files.set(key, p)
    }
    return p
  }

  // Finds a preset by name in the vendor, then in Orca's shared filament library.
  async preset(vendor: string, kind: 'machine' | 'process' | 'filament', name: string): Promise<Preset> {
    for (const v of vendor === LIBRARY ? [vendor] : [vendor, LIBRARY]) {
      const index = await this.index(v).catch(() => undefined)
      const entry = index && list(index, kind).find((e) => e.name === name)
      if (entry) return this.file(v, entry.sub_path)
    }
    throw Error(`OrcaSlicer ${kind} preset not found: ${name}`)
  }

  // The preset with its inherits chain merged in (parents first).
  async flatten(vendor: string, kind: 'machine' | 'process' | 'filament', name: string): Promise<Preset> {
    const chain: Preset[] = []
    let next: string | undefined = name
    while (next) {
      if (chain.length > 16) throw Error('Preset inherits too deeply: ' + name)
      const p = await this.preset(vendor, kind, next)
      chain.unshift(p)
      next = typeof p.inherits === 'string' && p.inherits ? p.inherits : undefined
    }
    const out: Preset = Object.assign({}, ...chain)
    delete out.inherits
    out.name = name
    out.from = 'User'
    return out
  }

  // Printers a person can pick: the vendor's machine presets that are not
  // shared bases. Each is a model plus nozzle, e.g. "Bambu Lab P1S 0.4 nozzle".
  async printers(vendor: string): Promise<string[]> {
    const index = await this.index(vendor)
    const names = list(index, 'machine').map((e) => e.name)
    const checked = await pool(names, 16, async (n) => {
      if (/common|^fdm_/i.test(n)) return undefined
      const p = await this.preset(vendor, 'machine', n).catch(() => undefined)
      return p && p.instantiation !== 'false' ? n : undefined
    })
    return checked.filter((n): n is string => !!n)
  }

  // Processes and filaments compatible with a printer, and its bed size.
  async options(
    vendor: string,
    machine: string,
    onProgress?: (done: number, total: number) => void,
  ): Promise<PrinterOptions> {
    const printer = await this.flatten(vendor, 'machine', machine)
    const index = await this.index(vendor)
    const library = vendor === LIBRARY ? undefined : await this.index(LIBRARY).catch(() => undefined)
    const jobs: { v: string; kind: 'process' | 'filament'; e: Entry }[] = []
    for (const kind of ['process', 'filament'] as const) {
      for (const e of list(index, kind)) jobs.push({ v: vendor, kind, e })
      if (kind === 'filament' && library)
        for (const e of list(library, kind)) jobs.push({ v: LIBRARY, kind, e })
    }
    let done = 0
    const fits = await pool(jobs, 24, async (j) => {
      const p = await this.file(j.v, j.e.sub_path).catch(() => undefined)
      onProgress?.(++done, jobs.length)
      if (!p || p.instantiation !== 'true') return undefined
      return compatible(p, machine, printer, j.v === LIBRARY) ? { kind: j.kind, name: j.e.name } : undefined
    })
    const processes = unique(fits.filter((f) => f?.kind === 'process').map((f) => f!.name))
    const filaments = unique(fits.filter((f) => f?.kind === 'filament').map((f) => f!.name))
    const defaultProcess =
      typeof printer.default_print_profile === 'string' ? printer.default_print_profile : undefined
    const df = printer.default_filament_profile
    const defaultFilament = Array.isArray(df) ? String(df[0]) : typeof df === 'string' ? df : undefined
    return {
      processes: sortByLayer(processes),
      filaments: filaments.sort((a, b) => a.localeCompare(b)),
      defaultProcess: defaultProcess && processes.includes(defaultProcess) ? defaultProcess : processes[0],
      defaultFilament:
        defaultFilament && filaments.includes(defaultFilament) ? defaultFilament : filaments[0],
      bed: bed(printer),
    }
  }

  // The three standalone presets Orca's CLI loads, with overrides applied.
  async build(vendor: string, machine: string, process: string, filament: string, overrides: Overrides = {}) {
    const [m, p, f] = await Promise.all([
      this.flatten(vendor, 'machine', machine),
      this.flatten(vendor, 'process', process),
      this.flatten(vendor, 'filament', filament),
    ])
    applyOverrides(p, overrides)
    // The CLI checks compatibility by name; these presets are already matched.
    for (const preset of [p, f]) {
      preset.compatible_printers = []
      preset.compatible_printers_condition = ''
      preset.compatible_prints = []
      preset.compatible_prints_condition = ''
    }
    return { machine: m, process: p, filament: f }
  }
}

export function applyOverrides(p: Preset, o: Overrides) {
  if (o.layerHeight !== undefined) {
    if (!(o.layerHeight >= 0.04 && o.layerHeight <= 1))
      throw Error('Layer height must be between 0.04 and 1 mm.')
    p.layer_height = String(o.layerHeight)
  }
  if (o.infill !== undefined) {
    if (!(o.infill >= 0 && o.infill <= 100)) throw Error('Infill must be between 0 and 100%.')
    p.sparse_infill_density = Math.round(o.infill) + '%'
  }
  if (o.walls !== undefined) {
    if (!(Number.isInteger(o.walls) && o.walls >= 1 && o.walls <= 20))
      throw Error('Walls must be a whole number from 1 to 20.')
    p.wall_loops = String(o.walls)
  }
  if (o.supports !== undefined) p.enable_support = o.supports ? '1' : '0'
  if (o.brim !== undefined) p.brim_type = o.brim ? 'outer_only' : 'no_brim'
  return p
}

function list(index: VendorIndex, kind: 'machine' | 'process' | 'filament'): Entry[] {
  const l =
    kind === 'machine' ? index.machine_list : kind === 'process' ? index.process_list : index.filament_list
  return Array.isArray(l)
    ? l.filter((e) => e && typeof e.name === 'string' && typeof e.sub_path === 'string')
    : []
}

// Orca lists compatible printers by name. Shared-library filaments list none
// and rely on a condition; Vector offers those to every printer.
export function compatible(p: Preset, machine: string, printer: Preset, shared: boolean) {
  const names = p.compatible_printers
  if (Array.isArray(names) && names.length) return names.includes(machine)
  const condition =
    typeof p.compatible_printers_condition === 'string' ? p.compatible_printers_condition.trim() : ''
  if (!condition) return shared
  return matchesCondition(condition, printer) ?? shared
}

// A small evaluator for the most common condition form:
// printer_notes=~/.*PRINTER_VENDOR_X.*/ and nozzle_diameter[0]==0.4, joined by and/or.
function matchesCondition(condition: string, printer: Preset): boolean | undefined {
  const parts = condition.split(/\s+(and|or)\s+/i)
  let result: boolean | undefined
  let op = 'and'
  for (let i = 0; i < parts.length; i++) {
    if (i % 2) {
      op = parts[i].toLowerCase()
      continue
    }
    const term = parts[i].replace(/^\(+|\)+$/g, '').trim()
    let value: boolean | undefined
    const re = /^(!?)(\w+)(?:\[\d+\])?\s*(=~|==|!=)\s*(.+)$/.exec(term)
    if (!re) return undefined
    const raw = printer[re[2]]
    const actual = Array.isArray(raw) ? String(raw[0]) : raw === undefined ? '' : String(raw)
    const target = re[4].trim()
    if (re[3] === '=~') {
      const m = /^\/(.*)\/(\w*)$/.exec(target)
      if (!m) return undefined
      try {
        value = new RegExp(m[1], m[2].replace(/[^ims]/g, '')).test(actual)
      } catch {
        return undefined
      }
    } else {
      const t = target.replace(/^"|"$/g, '')
      const equal = Number.isFinite(+t) && Number.isFinite(+actual) ? +t === +actual : t === actual
      value = re[3] === '==' ? equal : !equal
    }
    if (re[1]) value = !value
    result = result === undefined ? value : op === 'or' ? result || value : result && value
  }
  return result
}

export function bed(printer: Preset): PrinterOptions['bed'] {
  const area = Array.isArray(printer.printable_area) ? printer.printable_area.map(String) : []
  const pts = area
    .map((s) => s.split('x').map(Number))
    .filter((p) => p.length === 2 && p.every(Number.isFinite))
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const height = Number(printer.printable_height)
  if (!pts.length)
    return { width: 220, depth: 220, height: Number.isFinite(height) ? height : 250, origin: [0, 0] }
  return {
    width: Math.max(...xs) - Math.min(...xs),
    depth: Math.max(...ys) - Math.min(...ys),
    height: Number.isFinite(height) && height > 0 ? height : 250,
    origin: [Math.min(...xs), Math.min(...ys)],
  }
}

function sortByLayer(names: string[]) {
  const h = (n: string) => Number(/^([\d.]+)mm/.exec(n)?.[1] ?? 99)
  return names.sort((a, b) => h(a) - h(b) || a.localeCompare(b))
}
function unique(a: string[]) {
  return [...new Set(a)]
}
async function pool<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
      }
    }),
  )
  return out
}
