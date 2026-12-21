// Voice dictation's engine: whisper.cpp and its base.en model, run locally.
//
// Both are downloaded from their official sources, checked against pinned
// SHA-256 values and kept in one folder on drive D: (D:\Vector\Modules\whisper)
// rather than in %APPDATA%. A different folder can be set in
// %APPDATA%\Vector\dictation.json as {"folder": "E:\\Speech"}. When the drive
// is missing, dictation says so and never falls back to C:.
//
// Each recording is written to <folder>\tmp, transcribed by whisper-cli and
// deleted. Transcripts are returned to the window and never logged or kept.
// whisper.cpp is MIT licensed: https://github.com/ggml-org/whisper.cpp

import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import { unzip } from '../slicer/install.js'
import { checkWav } from './wav.js'

export type Download = { url: string; sha256: string; bytes: number }
export const WHISPER_VERSION = '1.9.5'
export const DOWNLOADS: { engine: Download; model: Download } = {
  // Release build b5454 is the v1.9.5 tag's commit (d1be6fd); the v1.9.5
  // release itself carries no binaries. CPU build for Windows x64.
  engine: {
    url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip',
    sha256: '6ba69e3482d7826214f90a6a9c84ca07782aec1e1d0c6a7c30c994fd5d816ccb',
    bytes: 8928640,
  },
  // Pinned to a commit of the official model repository.
  model: {
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.en.bin',
    sha256: 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002',
    bytes: 147964211,
  },
}
export const DEFAULT_FOLDER = 'D:\\Vector\\Modules\\whisper'

const exe = (folder: string) => path.join(folder, 'engine', 'Release', 'whisper-cli.exe')
const model = (folder: string) => path.join(folder, 'model', 'ggml-base.en.bin')
const marker = (folder: string) => path.join(folder, 'installed.json')
const pins = () => JSON.stringify({ engine: DOWNLOADS.engine.sha256, model: DOWNLOADS.model.sha256 })

export const notInstalled = () =>
  Error('Voice dictation is not installed. Download it in Settings > Modules, then try again.')

// The folder from dictation.json, or the default. Only absolute paths with a
// drive letter count, so a typo can't land in the working folder.
export function chooseFolder(saved: unknown) {
  const folder = saved && typeof saved === 'object' ? (saved as { folder?: unknown }).folder : undefined
  if (folder === undefined) return DEFAULT_FOLDER
  if (typeof folder !== 'string' || !/^[A-Za-z]:\\/.test(folder))
    throw Error('The folder in dictation.json must be a full path such as D:\\Vector\\Modules\\whisper.')
  return path.win32.normalize(folder)
}

// Throws a plain-language error when the folder's drive is missing or, with
// write set, when Vector can't create files there.
export async function checkFolder(folder: string, write = false) {
  const drive = path.win32.parse(folder).root
  const letter = drive.replace(/\\$/, '')
  if (!(await fs.stat(drive).catch(() => undefined))?.isDirectory())
    throw Error(
      `Drive ${letter} is not available. Voice dictation keeps its speech engine in ${folder}. Connect the drive, then try again.`,
    )
  if (!write) return
  const probe = path.join(folder, '.write-test')
  try {
    await fs.mkdir(folder, { recursive: true })
    await fs.writeFile(probe, '')
    await fs.rm(probe, { force: true })
  } catch {
    throw Error(
      `Vector can't write to ${folder}. Check that drive ${letter} is not full or read-only and that you can save files there.`,
    )
  }
}

export async function isInstalled(folder: string) {
  const file = (f: string) => fs.stat(f).then((s) => s.isFile(), () => false)
  if (!(await file(exe(folder))) || !(await file(model(folder)))) return false
  return (await fs.readFile(marker(folder), 'utf8').catch(() => '')) === pins()
}

export type Progress = { phase: 'engine' | 'model' | 'unpack'; received: number; total: number }

// Downloads url into file, failing unless its SHA-256 matches.
async function fetchVerified(d: Download, file: string, onBytes: (n: number, total: number) => void, get: typeof fetch) {
  const res = await get(d.url)
  if (!res.ok || !res.body) throw Error(`Could not download voice dictation (HTTP ${res.status}). Try again later.`)
  const total = Number(res.headers.get('content-length')) || d.bytes
  const hash = createHash('sha256')
  let received = 0
  const meter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk)
      received += chunk.length
      onBytes(received, total)
      done(null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(res.body as any), meter, createWriteStream(file))
  if (hash.digest('hex') !== d.sha256)
    throw Error('A voice dictation download failed its checksum, so Vector did not use it. Try again.')
}

export async function install(
  folder: string,
  onProgress: (p: Progress) => void = () => {},
  options: { fetch?: typeof fetch; downloads?: typeof DOWNLOADS } = {},
) {
  const get = options.fetch ?? fetch
  const d = options.downloads ?? DOWNLOADS
  await checkFolder(folder, true)
  const zip = path.join(folder, 'engine.zip.part')
  const partial = path.join(folder, 'engine.partial')
  const modelPart = path.join(folder, 'model.part')
  try {
    await fs.rm(marker(folder), { force: true })
    await fetchVerified(d.engine, zip, (received, total) => onProgress({ phase: 'engine', received, total }), get)
    await fs.rm(partial, { recursive: true, force: true })
    await unzip(zip, partial, (received, total) => onProgress({ phase: 'unpack', received, total }))
    // The zip holds Release\whisper-cli.exe and its DLLs; partial becomes <folder>\engine.
    if (!(await fs.stat(path.join(partial, 'Release', 'whisper-cli.exe')).catch(() => undefined))?.isFile())
      throw Error('The speech engine package did not contain whisper-cli.exe.')
    await fs.rm(path.join(folder, 'engine'), { recursive: true, force: true })
    await fs.rename(partial, path.join(folder, 'engine'))
    if (!(await fs.stat(model(folder)).catch(() => undefined))?.isFile() || !(await sameHash(model(folder), d.model.sha256))) {
      await fetchVerified(d.model, modelPart, (received, total) => onProgress({ phase: 'model', received, total }), get)
      await fs.mkdir(path.dirname(model(folder)), { recursive: true })
      await fs.rename(modelPart, model(folder))
    }
    await fs.writeFile(marker(folder), pins())
  } finally {
    await Promise.all([zip, partial, modelPart].map((f) => fs.rm(f, { recursive: true, force: true }).catch(() => {})))
  }
}

async function sameHash(file: string, sha256: string) {
  const hash = createHash('sha256')
  await pipeline((await fs.open(file)).createReadStream(), hash)
  return hash.digest('hex') === sha256
}

// Deletes only what install created, then the folder if that left it empty.
export async function remove(folder: string) {
  for (const name of ['installed.json', 'engine', 'model', 'tmp', 'engine.partial', 'engine.zip.part', 'model.part'])
    await fs.rm(path.join(folder, name), { recursive: true, force: true, maxRetries: 3 })
  // Left in place when the user keeps other files there.
  await fs.rmdir(folder).catch(() => {})
}

// whisper-cli prints one line per segment, and markers like [BLANK_AUDIO]
// for stretches without speech.
export function cleanTranscript(out: string) {
  return out
    .replace(/\[[A-Z_ ]+\]|\((?:music|silence|inaudible|blank audio)[^)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export type Runner = (exe: string, args: string[], cwd: string) => Promise<string>
const runWhisper: Runner = (file, args, cwd) =>
  new Promise((resolve, reject) =>
    execFile(
      file,
      args,
      { cwd, windowsHide: true, timeout: 180_000, maxBuffer: 4 << 20, encoding: 'utf8' },
      (e, stdout) => (e ? reject(e) : resolve(stdout)),
    ),
  )

// Transcribes one recording (a WAV from encodeWav). The temporary file is
// deleted whatever happens.
export async function transcribe(folder: string, wav: Uint8Array, run: Runner = runWhisper) {
  checkWav(wav)
  await checkFolder(folder)
  if (!(await isInstalled(folder))) throw notInstalled()
  const tmp = path.join(folder, 'tmp')
  await fs.mkdir(tmp, { recursive: true })
  const work = await fs.mkdtemp(path.join(tmp, 'rec-'))
  try {
    const audio = path.join(work, 'audio.wav')
    await fs.writeFile(audio, wav)
    const threads = String(Math.max(1, Math.min(4, os.availableParallelism() - 1)))
    let out: string
    try {
      out = await run(exe(folder), ['-m', model(folder), '-f', audio, '-l', 'en', '-t', threads, '-nt', '-np'], path.dirname(exe(folder)))
    } catch {
      // whisper's own output is not passed on: it may quote the recording.
      throw Error('Transcription failed. Try again. If it keeps failing, remove and reinstall voice dictation in Settings > Modules.')
    }
    return cleanTranscript(out)
  } finally {
    await fs.rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}
