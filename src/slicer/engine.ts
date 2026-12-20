// Finds and runs the OrcaSlicer engine for Vector Slicer.
//
// Vector does not link OrcaSlicer's code: it runs Orca's own executable in
// command-line mode as a separate process (OrcaSlicer is AGPL-3.0; source at
// https://github.com/OrcaSlicer/OrcaSlicer). Orca slices with:
//   orca-slicer --load-settings "machine.json;process.json"
//               --load-filaments filament.json
//               --arrange 1 --slice 0 --outputdir <dir> model.stl
// and writes <dir>/plate_1.gcode.

import { spawn, execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export type Engine = {
  path: string
  version?: string
  // The engine's resources/profiles folder, when it has one on disk.
  profiles?: string
}

// Where OrcaSlicer usually lives, most specific first.
export function candidates(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string[] {
  const out: string[] = []
  if (env.VECTOR_ORCA) out.push(env.VECTOR_ORCA)
  if (platform === 'win32') {
    for (const base of [
      env.ProgramFiles,
      env['ProgramFiles(x86)'],
      env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs'),
    ]) {
      if (!base) continue
      for (const dir of ['OrcaSlicer', 'Orca Slicer', 'SoftFever\\OrcaSlicer'])
        out.push(path.win32.join(base, dir, 'orca-slicer.exe'))
    }
  } else if (platform === 'darwin') {
    out.push('/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer')
    if (env.HOME) out.push(path.join(env.HOME, 'Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer'))
  } else {
    out.push('/usr/bin/orca-slicer', '/usr/local/bin/orca-slicer', '/opt/OrcaSlicer/AppRun')
    if (env.HOME) out.push(path.join(env.HOME, 'Applications/OrcaSlicer/AppRun'))
  }
  return out
}

export async function findEngine(
  preferred?: string,
  env = process.env,
  platform = process.platform,
): Promise<Engine | null> {
  for (const file of [preferred, ...candidates(env, platform)]) {
    if (!file) continue
    const stat = await fs.stat(file).catch(() => undefined)
    if (!stat?.isFile()) continue
    return { path: file, profiles: await profilesDir(file), version: await engineVersion(file, platform) }
  }
  return null
}

// resources/profiles next to the executable (Windows, AppImage folder) or in
// the macOS bundle.
async function profilesDir(exe: string) {
  const dir = path.dirname(exe)
  for (const p of [path.join(dir, 'resources', 'profiles'), path.join(dir, '..', 'Resources', 'profiles')]) {
    if ((await fs.stat(p).catch(() => undefined))?.isDirectory()) return p
  }
  return undefined
}

export function parseVersion(text: string) {
  return /OrcaSlicer[- ]v?(\d+\.\d+\.\d+(?:[-.][\w.]+)?)/i.exec(text)?.[1]
}

// "OrcaSlicer-2.5.4:" is the first line of --help. Windows release builds are
// GUI programs that may print nothing, so Vector also asks for the file version.
export async function engineVersion(exe: string, platform = process.platform): Promise<string | undefined> {
  const help = await new Promise<string>((resolve) => {
    // Orca writes result.json to its working folder, so run it in the temp folder.
    execFile(
      exe,
      ['--help'],
      { cwd: os.tmpdir(), timeout: 20000, windowsHide: true, maxBuffer: 4 << 20 },
      (_e, out, err) => resolve(String(out || '') + String(err || '')),
    )
  })
  const v = parseVersion(help)
  if (v || platform !== 'win32') return v
  const ps = await new Promise<string>((resolve) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-Item -LiteralPath $env:VECTOR_EXE).VersionInfo.ProductVersion',
      ],
      { timeout: 20000, windowsHide: true, env: { ...process.env, VECTOR_EXE: exe } },
      (_e, out) => resolve(String(out || '').trim()),
    )
  })
  return /^\d+\.\d+\.\d+/.exec(ps)?.[0]
}

export function sliceArgs(files: {
  machine: string
  process: string
  filament: string
  model: string
  out: string
}) {
  return [
    '--load-settings',
    files.machine + ';' + files.process,
    '--load-filaments',
    files.filament,
    '--arrange',
    '1',
    '--slice',
    '0',
    '--outputdir',
    files.out,
    '--',
    files.model,
  ]
}

export type SliceResult = { gcode: string; log: string; ms: number }

export function runEngine(
  exe: string,
  args: string[],
  out: string,
  signal?: AbortSignal,
  onLine?: (line: string) => void,
  timeoutMs = 15 * 60_000,
): Promise<SliceResult> {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd: out,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LC_ALL: 'C' },
    })
    let log = ''
    let partial = ''
    const take = (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      log = (log + text).slice(-64 * 1024)
      const lines = (partial + text).split(/\r?\n/)
      partial = lines.pop() || ''
      for (const l of lines) if (l.trim()) onLine?.(l)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    const kill = () => child.kill()
    signal?.addEventListener('abort', kill, { once: true })
    const timer = setTimeout(kill, timeoutMs)
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(Error('Could not start OrcaSlicer: ' + e.message))
    })
    child.on('close', async (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', kill)
      if (signal?.aborted) return reject(Error('Slicing cancelled.'))
      const gcode = path.join(out, 'plate_1.gcode')
      const ok = (await fs.stat(gcode).catch(() => undefined))?.isFile()
      if (code === 0 && ok) return resolve({ gcode, log, ms: Date.now() - started })
      reject(
        Error(failure(code, log, await fs.readFile(path.join(out, 'result.json'), 'utf8').catch(() => ''))),
      )
    })
  })
}

// A readable reason from Orca's exit code, result.json and log.
export function failure(code: number | null, log: string, resultJson: string) {
  let reason = ''
  try {
    const r = JSON.parse(resultJson)
    if (r.error_string && r.error_string !== 'Success.') reason = String(r.error_string)
  } catch {}
  if (!reason) {
    const lines = log
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && /error|can not|cannot|failed|invalid|not found|empty/i.test(l))
    reason = lines.slice(-3).join(' ')
  }
  return `OrcaSlicer could not slice this model (exit ${code ?? 'killed'})${reason ? ': ' + reason : '.'}`
}
