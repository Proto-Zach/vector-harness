// Main-process service for the PCB panel.
//
// Circuits are tscircuit files (*.circuit.tsx) in the project: React-style
// TypeScript that describes parts, footprints and connections. Agents write
// them with the normal write tool, then build them here to get the board and
// schematic drawings, a BOM and a list of problems, and export fabrication
// files (Gerbers, drill, pick-and-place) or a KiCad project.
//
// The circuit code runs in a child process (engines/pcb/worker.mjs), one job
// per process, with a time limit. The engine's packages live in their own
// folder and are installed on demand (setup wizard, Settings > Modules or the
// panel), because they are large and pin TypeScript 5 and zod 3, which
// conflict with Vector's own dependencies. In a checkout the folder is
// engines/pcb; the installed app copies engines/pcb from its resources into
// %APPDATA%\Vector\engines\pcb, because Program Files is read-only.
//
// KiCad is optional. When kicad-cli is installed, `drc` exports the design to
// KiCad and runs KiCad's design rule check, and `openKicad` opens the export
// in KiCad's PCB editor.

import { execFile, fork, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { appPaths, engineHome, packaged } from '../app-paths.js'
import { npm } from '../modules/npm.js'
import { registerService, type Service, type ServiceContext } from '../services.js'

export const FORMATS = ['gerber', 'kicad', 'bom', 'pnp', 'svg', 'json'] as const
export type Format = (typeof FORMATS)[number]

export type Issue = { level: 'error' | 'warning'; type: string; message: string }
export type BuildResult = {
  file: string
  pcbSvg: string
  schematicSvg: string
  bom: Record<string, unknown>[]
  stats: {
    components: number
    nets: number
    connections: number
    routed: number
    routingErrors: number
    unrouted: number
    vias: number
    board: { width: number; height: number } | null
  }
  issues: Issue[]
  placements: Placement[]
  outline?: {
    outline: [number, number][]
    thickness: number
    holes: { x: number; y: number; diameter: number }[]
  } | null
  ms: number
}
export type Placement = {
  name: string
  x: number
  y: number
  rotation: number
  width: number
  height: number
  layer: string
}

const here = path.dirname(fileURLToPath(import.meta.url))
// The engine's package.json, lock and worker as shipped with this version.
// out/services/pcb.js -> <checkout>/engines/pcb, or resources/engines/pcb.
function templateDir() {
  return packaged
    ? path.join(appPaths.resources, 'engines', 'pcb')
    : path.resolve(here, '..', '..', 'engines', 'pcb')
}
export function engineDir() {
  return process.env.VECTOR_PCB_ENGINE || (packaged ? engineHome('pcb') : templateDir())
}
const TEMPLATE = ['package.json', 'package-lock.json', 'worker.mjs']
const same = (a: string, b: string) => {
  try {
    return fs.readFileSync(a).equals(fs.readFileSync(b))
  } catch {
    return false
  }
}
// In the installed app, keeps the worker current after a Vector update and
// says whether the installed packages still match this version's lock file.
function current() {
  const from = templateDir()
  const to = engineDir()
  if (from === to || process.env.VECTOR_PCB_ENGINE) return true
  if (
    fs.existsSync(path.join(to, 'worker.mjs')) &&
    !same(path.join(from, 'worker.mjs'), path.join(to, 'worker.mjs'))
  )
    fs.copyFileSync(path.join(from, 'worker.mjs'), path.join(to, 'worker.mjs'))
  return same(path.join(from, 'package-lock.json'), path.join(to, 'package-lock.json'))
}
export function engineInstalled() {
  return fs.existsSync(path.join(engineDir(), 'node_modules', 'tscircuit', 'package.json'))
}

const BUILD_LIMIT = 120_000
const MAX_FILES = 300
const MAX_BYTES = 4_000_000
const SOURCE = /\.(tsx?|jsx?|json)$/i

export const STARTER = `// A tscircuit design. Vector's PCB panel builds this file into a board,
// a schematic, a BOM and fabrication files. Sizes are in mm unless a unit is given.
// Reference: https://docs.tscircuit.com

export default () => (
  <board width="30mm" height="20mm">
    <pinheader name="J1" pinCount={2} pitch="2.54mm" footprint="pinrow2" pcbX={-10} pcbRotation={90} />
    <resistor name="R1" resistance="330" footprint="0603" pcbX={0} pcbY={3} />
    <led name="D1" color="red" footprint="0603" pcbX={8} pcbY={3} />

    <trace from=".J1 > .pin1" to=".R1 > .pin1" />
    <trace from=".R1 > .pin2" to=".D1 > .anode" />
    <trace from=".D1 > .cathode" to=".J1 > .pin2" />
  </board>
)
`

// The circuit file and its neighbours (for local imports), keyed by path
// relative to the circuit's folder.
function collect(dir: string) {
  const files: Record<string, string> = {}
  let count = 0
  let bytes = 0
  let newest = 0
  const walk = (folder: string, prefix: string, depth: number) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const full = path.join(folder, entry.name)
      const key = prefix + entry.name
      if (entry.isDirectory()) {
        if (depth < 3 && !/-export$/.test(entry.name)) walk(full, key + '/', depth + 1)
        continue
      }
      if (!entry.isFile() || !SOURCE.test(entry.name) || /\.circuit\.json$/i.test(entry.name)) continue
      const stat = fs.statSync(full)
      if (++count > MAX_FILES || (bytes += stat.size) > MAX_BYTES)
        throw Error('The circuit folder has too many source files. Keep each design in its own folder.')
      newest = Math.max(newest, stat.mtimeMs)
      files[key] = fs.readFileSync(full, 'utf8')
    }
  }
  walk(dir, '', 0)
  return { files, newest }
}

// *.circuit.tsx files in the project, shallow enough to stay fast.
export function listCircuits(root: string) {
  const found: string[] = []
  const walk = (folder: string, depth: number) => {
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || found.length >= 200) continue
      const full = path.join(folder, entry.name)
      if (entry.isDirectory() && depth < 5) walk(full, depth + 1)
      else if (entry.isFile() && /\.circuit\.tsx$/i.test(entry.name))
        found.push(path.relative(root, full).split(path.sep).join('/'))
    }
  }
  walk(root, 0)
  return found.sort()
}

function circuitPath(ctx: ServiceContext, file: unknown) {
  if (typeof file !== 'string' || !/\.(tsx|ts|jsx|js)$/i.test(file))
    throw Error('Give a circuit file, such as board.circuit.tsx.')
  const full = ctx.resolve(file)
  if (!fs.existsSync(full)) throw Error('No such file: ' + file)
  return full
}

// Runs one job in a fresh engine process.
export function runJob(job: Record<string, unknown>, limit = BUILD_LIMIT): Promise<any> {
  if (!engineInstalled())
    return Promise.reject(
      Error('The PCB engine is not installed. Install it in Settings > Modules, or from the PCB panel.'),
    )
  current()
  return new Promise((resolve, reject) => {
    const child = fork(path.join(engineDir(), 'worker.mjs'), [], {
      cwd: engineDir(),
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
    } as any)
    let stderr = ''
    let settled = false
    const done = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
      if (child.exitCode === null) child.kill()
    }
    const timer = setTimeout(
      () => done(() => reject(Error(`The build took longer than ${limit / 1000} seconds and was stopped.`))),
      limit,
    )
    child.stderr?.on('data', (d) => (stderr = (stderr + d).slice(-4000)))
    child.on('message', (reply: any) =>
      done(() =>
        reply?.ok ? resolve(reply.value) : reject(Error(String(reply?.error || 'The PCB engine failed.'))),
      ),
    )
    child.on('error', (e) => done(() => reject(e)))
    child.on('exit', (code) =>
      done(() =>
        reject(
          Error(
            `The PCB engine stopped (code ${code}).` +
              (stderr.trim() ? '\n' + stderr.trim().split('\n').slice(-6).join('\n') : ''),
          ),
        ),
      ),
    )
    child.send(job)
  })
}

const last = new Map<string, BuildResult>()

export async function build(ctx: ServiceContext, file: string): Promise<BuildResult> {
  const full = circuitPath(ctx, file)
  const dir = path.dirname(full)
  const started = Date.now()
  const { files } = collect(dir)
  const value = await runJob({ op: 'build', entry: path.basename(full), fsMap: files })
  const result: BuildResult = { file, ...value, ms: Date.now() - started }
  last.set(full, result)
  return result
}

export function exportFolder(full: string, format: Format) {
  const base = path.basename(full).replace(/(\.circuit)?\.(tsx|ts|jsx|js)$/i, '')
  return path.join(path.dirname(full), base + '-export', format)
}

export async function exportDesign(ctx: ServiceContext, file: string, format: Format) {
  if (!FORMATS.includes(format)) throw Error('Export format must be one of: ' + FORMATS.join(', '))
  const full = circuitPath(ctx, file)
  const { files } = collect(path.dirname(full))
  const value = await runJob({ op: 'export', entry: path.basename(full), fsMap: files, format })
  const folder = exportFolder(full, format)
  fs.mkdirSync(folder, { recursive: true })
  const written: string[] = []
  for (const [name, text] of Object.entries(value.files as Record<string, string>)) {
    const target = path.join(folder, path.basename(name))
    fs.writeFileSync(target, text)
    written.push(path.relative(ctx.project.root, target).split(path.sep).join('/'))
  }
  return {
    folder: path.relative(ctx.project.root, folder).split(path.sep).join('/'),
    files: written,
    issues: value.issues as Issue[],
  }
}

// kicad-cli, if KiCad is installed.
export function findKicadCli(): string | undefined {
  const env = process.env.VECTOR_KICAD_CLI
  if (env && fs.existsSync(env)) return env
  const exe = process.platform === 'win32' ? 'kicad-cli.exe' : 'kicad-cli'
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir && fs.existsSync(path.join(dir, exe))) return path.join(dir, exe)
  }
  const roots =
    process.platform === 'win32'
      ? [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'KiCad')]
      : process.platform === 'darwin'
        ? ['/Applications/KiCad/KiCad.app/Contents/MacOS']
        : []
  for (const root of roots) {
    if (!fs.existsSync(root)) continue
    if (fs.existsSync(path.join(root, exe))) return path.join(root, exe)
    const versions = fs
      .readdirSync(root)
      .filter((v) => /^\d/.test(v))
      .sort((a, b) => parseFloat(b) - parseFloat(a))
    for (const v of versions) {
      const candidate = path.join(root, v, 'bin', exe)
      if (fs.existsSync(candidate)) return candidate
    }
  }
}

function exec(file: string, args: string[], limit = 120_000) {
  return new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
    execFile(
      file,
      args,
      { timeout: limit, windowsHide: true, maxBuffer: 20_000_000 },
      (error, stdout, stderr) =>
        resolve({
          stdout: String(stdout),
          stderr: String(stderr),
          code: error ? Number((error as any).code) || 1 : 0,
        }),
    )
  })
}

export async function kicadDrc(ctx: ServiceContext, file: string) {
  const cli = findKicadCli()
  if (!cli)
    throw Error(
      'KiCad is not installed (kicad-cli was not found). Install KiCad 9 or newer, or set VECTOR_KICAD_CLI.',
    )
  const exported = await exportDesign(ctx, file, 'kicad')
  const pcb = exported.files.find((f) => f.endsWith('.kicad_pcb'))!
  const report = path.join(os.tmpdir(), `vector-drc-${process.pid}-${Date.now()}.json`)
  const run = await exec(cli, [
    'pcb',
    'drc',
    '--format',
    'json',
    '--severity-all',
    '--output',
    report,
    ctx.resolve(pcb),
  ])
  if (!fs.existsSync(report))
    throw Error('KiCad DRC failed: ' + (run.stderr || run.stdout).trim().slice(0, 1500))
  const data = JSON.parse(fs.readFileSync(report, 'utf8'))
  fs.rmSync(report, { force: true })
  const items = (list: any[] = []) =>
    list.map((v) => ({
      severity: String(v.severity ?? ''),
      type: String(v.type ?? ''),
      message: String(v.description ?? ''),
    }))
  return {
    pcb,
    violations: items(data.violations),
    unconnected: items(data.unconnected_items),
    footprintErrors: items(data.schematic_parity),
  }
}

export function openInKicad(ctx: ServiceContext, pcbFile: string) {
  const cli = findKicadCli()
  if (!cli) throw Error('KiCad is not installed.')
  const bin = path.dirname(cli)
  const editor = path.join(bin, process.platform === 'win32' ? 'pcbnew.exe' : 'pcbnew')
  const target = ctx.resolve(pcbFile)
  if (!target.endsWith('.kicad_pcb') || !fs.existsSync(target)) throw Error('Export to KiCad first.')
  spawn(
    fs.existsSync(editor) ? editor : path.join(bin, process.platform === 'win32' ? 'kicad.exe' : 'kicad'),
    [target],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    },
  ).unref()
  return { opened: pcbFile }
}

let installing: Promise<unknown> | undefined
let installLine = ''
let installError = ''
let installProgress: number | undefined
function install() {
  installing ??= (async () => {
    installError = ''
    installLine = 'Preparing'
    const dir = engineDir()
    fs.mkdirSync(dir, { recursive: true })
    if (dir !== templateDir() && !process.env.VECTOR_PCB_ENGINE)
      for (const f of TEMPLATE) fs.copyFileSync(path.join(templateDir(), f), path.join(dir, f))
    // Progress: one `http fetch GET 200 .../<name>/-/<file>.tgz` line per
    // package in the lock file.
    let total = 0
    try {
      total = Object.keys(
        JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8')).packages ?? {},
      ).length
    } catch {}
    let fetched = 0
    installProgress = total ? 0 : undefined
    const onLine = (line: string) => {
      const got = /http fetch GET 200 \S*?registry\.npmjs\.org\/(\S+?)\/-\//.exec(line)
      if (got) {
        fetched++
        installLine = 'Downloading ' + decodeURIComponent(got[1])
        if (total) installProgress = Math.min(0.99, fetched / total)
      } else if (/^npm (warn|error)/i.test(line) || /added \d+ packages/.test(line))
        installLine = line.slice(0, 160)
    }
    try {
      await npm(dir, ['ci', '--no-audit', '--no-fund', '--loglevel=http'], onLine)
    } catch (e) {
      throw Error(
        'Installing the PCB engine failed:\n' + (e instanceof Error ? e.message : String(e)).slice(-3000),
      )
    }
    if (!engineInstalled()) throw Error('Installing the PCB engine failed: tscircuit is missing afterwards.')
  })()
    .catch((e) => {
      installError = e instanceof Error ? e.message : String(e)
      throw e
    })
    .finally(() => {
      installing = undefined
      installLine = ''
      installProgress = undefined
    })
  return installing
}

async function remove() {
  if (installing) throw Error('The PCB engine is still installing.')
  const dir = engineDir()
  // A checkout keeps the template files and drops only the packages.
  const target = dir === templateDir() ? path.join(dir, 'node_modules') : dir
  await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 3 })
}

export const pcbService: Service = {
  async handle(op, data, ctx) {
    const file = data.file as string
    switch (op) {
      case 'status':
        return { installed: engineInstalled(), installing: !!installing, kicad: findKicadCli() ?? null }
      case 'install':
        if (ctx.remote) throw Error('Install the PCB engine from the desktop window.')
        await install()
        return { installed: true }
      case 'create': {
        if (typeof file !== 'string' || !/\.circuit\.tsx$/i.test(file))
          throw Error('New circuits are named like board.circuit.tsx.')
        const full = ctx.resolve(file)
        if (fs.existsSync(full)) throw Error('That file already exists: ' + file)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, STARTER)
        return { file }
      }
      case 'list':
        return { files: listCircuits(ctx.project.root) }
      case 'stamp': {
        // Newest change to the circuit or the sources next to it, so the view
        // can rebuild when an agent or editor saves.
        const full = circuitPath(ctx, file)
        return { stamp: collect(path.dirname(full)).newest }
      }
      case 'build':
        return build(ctx, file)
      case 'last': {
        const hit = last.get(circuitPath(ctx, file))
        return hit ?? null
      }
      case 'image': {
        // A PNG of the last build's board or schematic, for vision models.
        const hit = last.get(circuitPath(ctx, file))
        if (!hit) throw Error('Nothing built yet. Call build first.')
        const svg = data.view === 'schematic' ? hit.schematicSvg : hit.pcbSvg
        const width = Math.min(2000, Math.max(400, Number(data.width) || 1200))
        const r = await runJob({ op: 'png', svg, width }, 30_000)
        return { image: 'data:image/png;base64,' + r.png, width: r.width, height: r.height }
      }
      case 'export':
        return exportDesign(ctx, file, data.format as Format)
      case 'drc':
        return kicadDrc(ctx, file)
      case 'openKicad':
        if (ctx.remote) throw Error('Open KiCad from the desktop window.')
        return openInKicad(ctx, data.pcb as string)
      default:
        throw Error('Unknown PCB operation: ' + op)
    }
  },
}

pcbService.engine = {
  status() {
    const installed = engineInstalled()
    const fresh = installed && current()
    return {
      installed,
      busy: !!installing,
      ...(installing && installProgress !== undefined ? { progress: installProgress } : {}),
      ...(installing
        ? { detail: installLine || 'Installing' }
        : installed && !fresh
          ? { detail: 'An update for the engine is available. Install again to get it.' }
          : findKicadCli()
            ? { detail: 'KiCad found for design rule checks.' }
            : {}),
      ...(installError && !installing ? { error: installError } : {}),
    }
  },
  install,
  remove,
}
registerService('pcb', pcbService)
