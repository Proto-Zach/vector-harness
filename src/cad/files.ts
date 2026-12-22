// The files a part places as components, read in the main process: other
// Vector parts, STEP files and circuit boards. The kernel worker keeps what it
// was sent by hash, so a large STEP file crosses over once.

import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { extension, parsePart } from './doc.js'
import type { Board } from './kernel.js'

export type WireFile = { hash: string } & (
  | { kind: 'step'; data?: Uint8Array }
  | { kind: 'part'; text: string }
  | { kind: 'board'; board: Board }
  | { kind: 'error'; message: string }
)
export type Reader = {
  resolve: (file: string) => string
  board: (file: string) => Promise<{ key: string; board: Board }>
}
const maxStep = 100 * 1024 * 1024
const sha = (...parts: (string | Uint8Array)[]) => {
  const h = createHash('sha1')
  for (const p of parts) h.update(p)
  return h.digest('hex')
}

export const componentFiles = (text: string): string[] => {
  // Cheap check first: most parts place nothing.
  if (!text.includes('"component"')) return []
  try {
    return [...new Set(parsePart(text).features.flatMap((f) => (f.type === 'component' ? [f.file] : [])))]
  } catch {
    // A broken part is reported by the build itself.
    return []
  }
}
export async function gather(texts: string[], reader: Reader): Promise<Record<string, WireFile>> {
  const out: Record<string, WireFile> = {}
  const read = async (file: string, above: string[]): Promise<WireFile> => {
    if (above.includes(file)) return fail(`${file} places itself, through ${above.at(-1)}.`)
    if (out[file]) return out[file]
    const lower = file.toLowerCase()
    try {
      if (lower.endsWith(extension)) {
        const text = await fs.readFile(reader.resolve(file), 'utf8')
        const inner: string[] = []
        for (const f of componentFiles(text)) inner.push((await read(f, [...above, file])).hash)
        return (out[file] = { kind: 'part', text, hash: sha(text, ...inner) })
      }
      if (/\.(step|stp)$/.test(lower)) {
        const full = reader.resolve(file)
        if ((await fs.stat(full)).size > maxStep) throw Error(`${file} is larger than 100 MB.`)
        const data = await fs.readFile(full)
        return (out[file] = { kind: 'step', data, hash: sha(data) })
      }
      if (lower.endsWith('.circuit.tsx')) {
        const { key, board } = await reader.board(file)
        return (out[file] = { kind: 'board', board, hash: sha(key, JSON.stringify(board)) })
      }
      throw Error(`${file} is not a part (${extension}), a STEP file or a circuit (.circuit.tsx).`)
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException
      return (out[file] = fail(code === 'ENOENT' ? `There is no file ${file}.` : message))
    }
  }
  const fail = (message: string): WireFile => ({ kind: 'error', message, hash: sha(message) })
  for (const text of texts) for (const f of componentFiles(text)) await read(f, [])
  return out
}
