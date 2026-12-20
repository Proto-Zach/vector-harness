// Vector Slicer's own copy of the slicing engine.
//
// Vector does not need OrcaSlicer to be installed. The first time it slices,
// it downloads OrcaSlicer's portable build for this platform from the official
// GitHub release, checks it against a pinned SHA-256, and unpacks it into
// Vector's data folder (<userData>/slicer/engines). It is only ever run in
// command-line mode; Orca's window never opens. OrcaSlicer is AGPL-3.0 and its
// source is at https://github.com/OrcaSlicer/OrcaSlicer.

import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import yauzl from 'yauzl'

export type Build = {
  url: string
  sha256: string
  bytes: number
  kind: 'zip' | 'appimage'
  // The executable inside the unpacked folder.
  exe: string
}
export const ENGINE_VERSION = '2.5.4'
const release = `https://github.com/OrcaSlicer/OrcaSlicer/releases/download/v${ENGINE_VERSION}/`
export const BUILDS: Partial<Record<NodeJS.Platform, Build>> = {
  win32: {
    url: release + `OrcaSlicer_Windows_V${ENGINE_VERSION}_x64_portable.zip`,
    sha256: '8378dc73f1915dd7bb7dae8fcb6c660e6e8aa875e47cdc4ba5340d344bebcf2d',
    bytes: 202134508,
    kind: 'zip',
    exe: 'orca-slicer.exe',
  },
  linux: {
    url: release + `OrcaSlicer_Linux_AppImage_Ubuntu2404_V${ENGINE_VERSION}.AppImage`,
    sha256: 'aea86c5739040cec064a9e39b60ed3ac2eaa9e8955d2f5a72a2dc021cb91f594',
    bytes: 201214456,
    kind: 'appimage',
    exe: 'squashfs-root/AppRun',
  },
}

export type Progress = { phase: 'download' | 'verify' | 'unpack'; received: number; total: number }

export function engineFolder(root: string, version = ENGINE_VERSION) {
  return path.join(root, 'orca-' + version)
}

// The managed engine's executable if it is fully unpacked.
export async function managedEngine(
  root: string,
  build = BUILDS[process.platform],
  version = ENGINE_VERSION,
) {
  if (!build) return undefined
  const exe = path.join(engineFolder(root, version), build.exe)
  return (await fs.stat(exe).catch(() => undefined))?.isFile() ? exe : undefined
}

export async function installEngine(
  root: string,
  build: Build,
  onProgress: (p: Progress) => void = () => {},
  options: { fetch?: typeof fetch; signal?: AbortSignal; version?: string } = {},
): Promise<string> {
  const version = options.version ?? ENGINE_VERSION
  const target = engineFolder(root, version)
  const partial = target + '.partial'
  const download = path.join(root, path.basename(new URL(build.url).pathname) + '.part')
  await fs.mkdir(root, { recursive: true })
  await fs.rm(partial, { recursive: true, force: true })
  try {
    const res = await (options.fetch ?? fetch)(build.url, { signal: options.signal })
    if (!res.ok || !res.body) throw Error(`Could not download the slicing engine (HTTP ${res.status}).`)
    const total = Number(res.headers.get('content-length')) || build.bytes
    const hash = createHash('sha256')
    let received = 0
    let last = 0
    const meter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        hash.update(chunk)
        received += chunk.length
        if (received - last > 1 << 20 || received === total) {
          last = received
          onProgress({ phase: 'download', received, total })
        }
        done(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(res.body as any), meter, createWriteStream(download), {
      signal: options.signal,
    })
    onProgress({ phase: 'verify', received, total })
    const digest = hash.digest('hex')
    if (digest !== build.sha256)
      throw Error('The downloaded engine failed its checksum, so Vector did not use it.')
    await fs.mkdir(partial, { recursive: true })
    if (build.kind === 'zip')
      await unzip(download, partial, (n, t) => onProgress({ phase: 'unpack', received: n, total: t }))
    else await unpackAppImage(download, partial)
    const exe = path.join(partial, build.exe)
    if (!(await fs.stat(exe).catch(() => undefined))?.isFile())
      throw Error('The engine package did not contain ' + build.exe)
    await fs.rm(target, { recursive: true, force: true })
    await fs.rename(partial, target)
    return path.join(target, build.exe)
  } catch (e) {
    await fs.rm(partial, { recursive: true, force: true }).catch(() => {})
    throw e
  } finally {
    await fs.rm(download, { force: true }).catch(() => {})
  }
}

async function unpackAppImage(file: string, dir: string) {
  await fs.chmod(file, 0o755)
  await new Promise<void>((resolve, reject) =>
    execFile(file, ['--appimage-extract'], { cwd: dir, timeout: 10 * 60_000, maxBuffer: 64 << 20 }, (e) =>
      e ? reject(Error('Could not unpack the engine: ' + e.message)) : resolve(),
    ),
  )
}

// Extracts a zip, refusing entries that would land outside dir.
export function unzip(file: string, dir: string, onProgress?: (done: number, total: number) => void) {
  const root = path.resolve(dir)
  return new Promise<void>((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err || Error('Bad zip'))
      let done = 0
      const fail = (e: unknown) => {
        zip.close()
        reject(e)
      }
      zip.on('error', fail)
      zip.on('end', () => resolve())
      zip.on('entry', async (entry: yauzl.Entry) => {
        try {
          const out = path.resolve(root, entry.fileName)
          if (out !== root && !out.startsWith(root + path.sep))
            throw Error('Unsafe path in engine package: ' + entry.fileName)
          if (/\/$/.test(entry.fileName)) {
            await fs.mkdir(out, { recursive: true })
          } else {
            await fs.mkdir(path.dirname(out), { recursive: true })
            const stream = await new Promise<Readable>((res, rej) =>
              zip.openReadStream(entry, (e, s) => (e || !s ? rej(e) : res(s))),
            )
            await pipeline(stream, createWriteStream(out))
          }
          onProgress?.(++done, zip.entryCount)
          zip.readEntry()
        } catch (e) {
          fail(e)
        }
      })
      zip.readEntry()
    })
  })
}
