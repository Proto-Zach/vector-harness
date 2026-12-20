// Main-process service for the CAD panel: project files, and a worker thread
// running the OpenCascade kernel (src/cad/node-worker.ts). The panel view and
// the agent commands it declares both come through here.

import fs from 'node:fs/promises'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { registerService, type ServiceContext } from '../services.js'
import { blankPart, extension, guide, parsePart, stringify } from '../cad/doc.js'
import type { WorkerReply } from '../cad/node-worker.js'

// Long enough for a heavy fillet on a detailed part; a hung kernel is restarted.
const timeoutMs = 120_000

export class Kernel {
  private worker?: Worker
  private next = 1
  private waiting = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >()
  private start() {
    const w = new Worker(new URL('../cad/node-worker.js', import.meta.url))
    w.on('message', (r: WorkerReply) => {
      const p = this.waiting.get(r.id)
      if (!p) return
      this.waiting.delete(r.id)
      clearTimeout(p.timer)
      if (r.ok) p.resolve(r.value)
      else p.reject(Error(r.error))
    })
    const fail = (e: Error) => {
      if (this.worker === w) this.worker = undefined
      for (const p of this.waiting.values()) (clearTimeout(p.timer), p.reject(e))
      this.waiting.clear()
    }
    w.on('error', (e) => fail(Error('The CAD kernel crashed: ' + e.message)))
    w.on('exit', (code) => code && fail(Error('The CAD kernel stopped (exit ' + code + ').')))
    w.unref()
    this.worker = w
    return w
  }
  request(op: string, text: string, extra: Record<string, unknown> = {}): Promise<any> {
    const w = this.worker ?? this.start()
    const id = this.next++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(Error('The CAD kernel took longer than two minutes and was restarted.'))
        if (this.worker === w) this.worker = undefined
        void w.terminate()
      }, timeoutMs)
      this.waiting.set(id, { resolve, reject, timer })
      w.postMessage({ ...extra, id, op, text })
    })
  }
  async dispose() {
    await this.worker?.terminate()
    this.worker = undefined
  }
}

const skip = new Set(['node_modules', '.git', 'out', 'dist', '.venv', '__pycache__'])
async function findParts(root: string, dir = '', depth = 0, found: string[] = []) {
  if (depth > 4 || found.length >= 200) return found
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fs.readdir(path.join(root, dir), { withFileTypes: true })
  } catch {
    return found
  }
  for (const e of entries) {
    const rel = dir ? dir + '/' + e.name : e.name
    if (e.isDirectory() && !skip.has(e.name) && !e.name.startsWith('.'))
      await findParts(root, rel, depth + 1, found)
    else if (e.isFile() && e.name.toLowerCase().endsWith(extension)) found.push(rel)
  }
  return found
}

function partPath(ctx: ServiceContext, file: unknown) {
  if (typeof file !== 'string' || !file.toLowerCase().endsWith(extension))
    throw Error(`Part files end in ${extension}: ${String(file)}`)
  return ctx.resolve(file)
}
// Export path: next to the part unless the caller names one.
function exportPath(ctx: ServiceContext, file: string, format: string, out: unknown) {
  const rel = typeof out === 'string' && out ? out : file.slice(0, -extension.length) + '.' + format
  if (!rel.toLowerCase().endsWith('.' + format)) throw Error(`The export path must end in .${format}`)
  return { rel, full: ctx.resolve(rel) }
}

export function cadService(kernel = new Kernel()) {
  const source = async (ctx: ServiceContext, d: Record<string, unknown>) =>
    typeof d.text === 'string' ? d.text : await fs.readFile(partPath(ctx, d.file), 'utf8')
  return {
    kernel,
    async handle(op: string, d: Record<string, unknown>, ctx: ServiceContext) {
      switch (op) {
        case 'guide':
          return guide
        case 'list':
          return findParts(ctx.project.root)
        case 'read':
          return fs.readFile(partPath(ctx, d.file), 'utf8')
        case 'create': {
          const full = partPath(ctx, d.file)
          const text = typeof d.text === 'string' ? stringify(parsePart(d.text)) : stringify(blankPart())
          await fs.mkdir(path.dirname(full), { recursive: true })
          await fs.writeFile(full, text, { flag: 'wx' }).catch((e) => {
            throw e.code === 'EEXIST' ? Error(`${d.file} already exists.`) : e
          })
          return text
        }
        case 'write': {
          const full = partPath(ctx, d.file)
          const text = stringify(parsePart(String(d.text)))
          await fs.writeFile(full, text)
          return text
        }
        case 'build':
        case 'check':
          return kernel.request(op, await source(ctx, d), { upTo: d.upTo })
        case 'inspect':
          return kernel.request(op, await source(ctx, d), {
            kind: d.kind,
            selector: d.selector,
            body: d.body,
          })
        case 'interference':
          return kernel.request(op, await source(ctx, d))
        case 'flex':
          return kernel.request(op, await source(ctx, d), { name: d.name, values: d.values })
        case 'analyze':
          return kernel.request(op, await source(ctx, d), { bed: d.bed, overhang: d.overhang })
        case 'export': {
          const format = String(d.format || 'stl').toLowerCase()
          if (!['stl', 'step', '3mf'].includes(format)) throw Error('Export formats are stl, step and 3mf.')
          const file = String(d.file)
          const text = await source(ctx, d)
          const target = exportPath(ctx, file, format, d.out)
          const title = path.basename(file, extension)
          const bytes = Buffer.from(await kernel.request('export', text, { format, title }), 'base64')
          await fs.mkdir(path.dirname(target.full), { recursive: true })
          await fs.writeFile(target.full, bytes)
          return { file: target.rel, bytes: bytes.length }
        }
      }
      throw Error('Unknown CAD request ' + op)
    },
    dispose: () => kernel.dispose(),
  }
}

registerService('cad', cadService())
