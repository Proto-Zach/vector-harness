// SyncTeX: maps source lines to places in the PDF and back. The engine writes
// <name>.synctex.gz next to the PDF; this reads it (format version 1) and
// answers forward searches (line -> boxes on a page) and inverse searches
// (click on a page -> file and line). Coordinates are PDF points measured from
// the top-left corner of the page, the way the preview draws.
// Written for Vector from the published file format; no SyncTeX code is used.

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

type Kind = '[' | '(' | 'v' | 'h' | 'x' | 'k' | 'g' | '$'
export type SyncRecord = {
  kind: Kind
  input: number
  line: number
  page: number
  x: number
  y: number
  // Boxes only: width, height above the baseline and depth below it.
  w: number
  h: number
  d: number
}
export type Rect = { x: number; y: number; w: number; h: number }
export type SyncData = { inputs: Map<number, string>; records: SyncRecord[]; pages: number }

const RECORD = /^([[(vhxkg$])(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+)(?::(-?\d+),(-?\d+),(-?\d+)|:(-?\d+))?/

export function parseSynctex(text: string): SyncData {
  const inputs = new Map<number, string>()
  const records: SyncRecord[] = []
  let unit = 1
  let mag = 1000
  let xOff = 0
  let yOff = 0
  let page = 0
  let pages = 0
  let content = false
  // sp -> PDF big points.
  const bp = (v: number) => ((v * unit * (mag / 1000)) / 65536) * (72 / 72.27)
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd()
    if (!content) {
      const head = /^([A-Za-z ]+):(.*)$/.exec(line)
      if (!head) continue
      const [, key, value] = head
      if (key === 'Input') {
        const m = /^(\d+):(.*)$/.exec(value)
        if (m) inputs.set(Number(m[1]), m[2])
      } else if (key === 'Unit') unit = Number(value) || 1
      else if (key === 'Magnification') mag = Number(value) || 1000
      else if (key === 'X Offset') xOff = Number(value) || 0
      else if (key === 'Y Offset') yOff = Number(value) || 0
      else if (key === 'Content') content = true
      continue
    }
    const c = line[0]
    if (c === '{') {
      page = Number(line.slice(1)) || page + 1
      pages = Math.max(pages, page)
      continue
    }
    if (c === 'I' && line.startsWith('Input:')) {
      const m = /^Input:(\d+):(.*)$/.exec(line)
      if (m) inputs.set(Number(m[1]), m[2])
      continue
    }
    const m = RECORD.exec(line)
    if (!m || !page) continue
    const kind = m[1] as Kind
    records.push({
      kind,
      input: Number(m[2]),
      line: Number(m[3]),
      page,
      x: bp(Number(m[4]) + xOff),
      y: bp(Number(m[5]) + yOff),
      w: bp(Number(m[6] ?? m[9] ?? 0)),
      h: bp(Number(m[7] ?? 0)),
      d: bp(Number(m[8] ?? 0)),
    })
  }
  return { inputs, records, pages }
}

const cache = new Map<string, { mtime: number; data: SyncData }>()
export function loadSynctex(file: string): SyncData | null {
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  const hit = cache.get(file)
  if (hit && hit.mtime === stat.mtimeMs) return hit.data
  const buf = fs.readFileSync(file)
  const text = (file.endsWith('.gz') ? zlib.gunzipSync(buf) : buf).toString('utf8')
  const data = parseSynctex(text)
  cache.set(file, { mtime: stat.mtimeMs, data })
  if (cache.size > 20) cache.delete(cache.keys().next().value!)
  return data
}

// Input ids whose path is the given file. Paths in the file may be absolute,
// "./relative" to the folder the engine ran in, or use either slash.
function inputIds(data: SyncData, file: string, cwd: string) {
  const want = norm(path.resolve(cwd, file))
  const ids: number[] = []
  for (const [id, name] of data.inputs) if (norm(path.resolve(cwd, name)) === want) ids.push(id)
  if (ids.length) return ids
  // Fall back to the file name alone (engines differ in how they print paths).
  const base = path.basename(file).toLowerCase()
  for (const [id, name] of data.inputs)
    if (path.basename(name.replace(/\\/g, '/')).toLowerCase() === base) ids.push(id)
  return ids
}
const norm = (p: string) =>
  p
    .replace(/\\/g, '/')
    .replace(/\/\.\//g, '/')
    .toLowerCase()

// Source line -> page and highlight rectangles. Uses the closest line that
// produced output when the line itself produced none (a comment, say).
export function forward(data: SyncData, cwd: string, file: string, line: number) {
  const ids = new Set(inputIds(data, file, cwd))
  if (!ids.size) return null
  const mine = data.records.filter((r) => ids.has(r.input) && r.line > 0)
  if (!mine.length) return null
  let best = Infinity
  for (const r of mine) {
    const gap = r.line >= line ? r.line - line : (line - r.line) * 1.5
    if (gap < best) best = gap
  }
  const target = mine.filter((r) => (r.line >= line ? r.line - line : (line - r.line) * 1.5) === best)
  const page = mostCommon(target.map((r) => r.page))
  const onPage = target.filter((r) => r.page === page)
  const boxes = onPage.filter((r) => (r.kind === '(' || r.kind === 'h') && r.w > 0)
  let rects: Rect[] = boxes.map((r) => ({ x: r.x, y: r.y - r.h, w: r.w, h: r.h + r.d }))
  if (!rects.length) {
    // Only glyph-level records on this line: highlight the line boxes that
    // hold them (a paragraph's lines are boxes tagged with its first line).
    const lineBoxes = data.records.filter((r) => r.page === page && r.kind === '(' && r.w > 0)
    for (const p of onPage) {
      const box = lineBoxes
        .filter((b) => p.y >= b.y - b.h - 1 && p.y <= b.y + b.d + 1 && p.x >= b.x - 1 && p.x <= b.x + b.w + 1)
        .sort((a, b) => a.w * (a.h + a.d) - b.w * (b.h + b.d))[0]
      rects.push(
        box
          ? { x: box.x, y: box.y - box.h, w: box.w, h: box.h + box.d }
          : { x: p.x, y: p.y - 8, w: Math.max(p.w, 4), h: 10 },
      )
    }
  }
  return { page, line: target[0].line, rects: merge(rects) }
}

// Click on a page -> file and line. Prefers the smallest line box holding
// the point, then the nearest glyph-level record inside it.
export function inverse(data: SyncData, cwd: string, page: number, x: number, y: number) {
  const onPage = data.records.filter((r) => r.page === page && r.line > 0)
  if (!onPage.length) return null
  const holding = onPage
    .filter((r) => (r.kind === '(' || r.kind === 'h' || r.kind === '[' || r.kind === 'v') && r.w > 0)
    .filter((r) => x >= r.x && x <= r.x + r.w && y >= r.y - r.h - 1 && y <= r.y + r.d + 1)
    .sort((a, b) => a.w * (a.h + a.d) - b.w * (b.h + b.d))
  let hit: SyncRecord | undefined
  const box = holding.find((r) => r.kind === '(' || r.kind === 'h') ?? holding[0]
  if (box) {
    const inside = onPage.filter(
      (r) =>
        r.input === box.input &&
        r.y >= box.y - box.h - 1 &&
        r.y <= box.y + box.d + 1 &&
        'xkg$'.includes(r.kind),
    )
    hit = nearest(inside, x, y) ?? box
  } else hit = nearest(onPage, x, y)
  if (!hit) return null
  const name = data.inputs.get(hit.input)
  if (!name) return null
  return { file: path.resolve(cwd, name), line: hit.line }
}

function nearest(records: SyncRecord[], x: number, y: number) {
  let best: SyncRecord | undefined
  let dist = Infinity
  for (const r of records) {
    const dx = x < r.x ? r.x - x : r.w > 0 && x > r.x + r.w ? x - r.x - r.w : r.w > 0 ? 0 : x - r.x
    const dy = (y - r.y) * 3
    const d = dx * dx + dy * dy
    if (d < dist) ((dist = d), (best = r))
  }
  return best
}

function mostCommon(values: number[]) {
  const count = new Map<number, number>()
  for (const v of values) count.set(v, (count.get(v) ?? 0) + 1)
  return [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0]
}

// Joins rectangles on the same text line so a paragraph shows as a few bars.
function merge(rects: Rect[]) {
  const out: Rect[] = []
  for (const r of [...rects].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = out[out.length - 1]
    if (last && Math.abs(last.y - r.y) < 2 && Math.abs(last.h - r.h) < 4) {
      const right = Math.max(last.x + last.w, r.x + r.w)
      last.x = Math.min(last.x, r.x)
      last.w = right - last.x
    } else out.push({ ...r })
  }
  return out.slice(0, 40)
}
