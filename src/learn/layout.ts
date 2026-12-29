// Pure layout for Learn mode: where each idea sits on the plan map, and the
// order a lesson's entries are read in. No React or DOM, so both are tested
// directly (src/learn-layout.test.ts).
import type { Entry, Idea, Question } from './types.js'

export type MapNode = { id: string; x: number; y: number; w: number; h: number; row: number }
export type MapEdge = { from: string; to: string; points: { x: number; y: number }[]; d: string }
export type MapLayout = { width: number; height: number; nodes: MapNode[]; edges: MapEdge[] }

const GAP_X = 10,
  GAP_Y = 28,
  LANE = 8,
  LANE_GAP = 6

// The prerequisites worth drawing: known, earlier in the list, and not already
// implied by another prerequisite (a → b → c makes a → c redundant).
export function drawnNeeds(ideas: Idea[]) {
  const seen = new Map<string, Set<string>>()
  const result = new Map<string, string[]>()
  for (const idea of ideas) {
    const needs = [...new Set(idea.needs)].filter((id) => seen.has(id))
    const drawn = needs.filter((id) => !needs.some((other) => other !== id && seen.get(other)!.has(id)))
    const above = new Set(needs)
    for (const id of needs) for (const up of seen.get(id)!) above.add(up)
    seen.set(idea.id, above)
    result.set(idea.id, drawn)
  }
  return result
}

// One thing taking space in a row: an idea, or a lane an edge passes through.
type Cell = { id: string; lane: boolean; up: Cell[]; down: Cell[]; x: number; w: number }

function crossings(rows: Cell[][]) {
  let count = 0
  for (const row of rows.slice(0, -1)) {
    const ends: [number, number][] = []
    row.forEach((cell, i) => cell.down.forEach((d) => ends.push([i, d.x])))
    for (let a = 0; a < ends.length; a++)
      for (let b = a + 1; b < ends.length; b++)
        if ((ends[a][0] - ends[b][0]) * (ends[a][1] - ends[b][1]) < 0) count++
  }
  return count
}

// Centres that stay as close to `want` as possible, in order and in bounds.
function spread(cells: Cell[], want: number[], width: number, gap: number) {
  const n = cells.length
  const space = (i: number) => cells[i].w / 2 + cells[i + 1].w / 2 + gap
  const low: number[] = [],
    high: number[] = []
  for (let i = 0; i < n; i++) low[i] = i ? low[i - 1] + space(i - 1) : cells[0].w / 2
  for (let i = n - 1; i >= 0; i--) high[i] = i < n - 1 ? high[i + 1] - space(i) : width - cells[n - 1].w / 2
  const right: number[] = [],
    left: number[] = []
  const clamp = (i: number) => Math.min(Math.max(want[i], low[i]), Math.max(high[i], low[i]))
  for (let i = 0; i < n; i++) right[i] = i ? Math.max(clamp(i), right[i - 1] + space(i - 1)) : clamp(i)
  for (let i = n - 1; i >= 0; i--) left[i] = i < n - 1 ? Math.min(clamp(i), left[i + 1] - space(i)) : clamp(i)
  // Both are valid, one leaning right and one left; so is their average.
  cells.forEach((cell, i) => (cell.x = (right[i] + left[i]) / 2))
}

export function layoutPlan(
  ideas: Idea[],
  {
    width,
    minWidth = 118,
    maxWidth = 210,
    height = 58,
  }: Record<'width', number> & {
    minWidth?: number
    maxWidth?: number
    height?: number
  },
): MapLayout {
  if (!ideas.length || width <= 0) return { width, height: 0, nodes: [], edges: [] }
  const needs = drawnNeeds(ideas)
  // Longest path from the start, so every idea is below all it rests on.
  const layer = new Map<string, number>()
  for (const { id } of ideas) layer.set(id, Math.max(-1, ...needs.get(id)!.map((n) => layer.get(n)!)) + 1)
  const cells = new Map<string, Cell>(
    ideas.map(({ id }) => [id, { id, lane: false, up: [], down: [], x: 0, w: 0 }]),
  )
  // A layer too wide for the panel becomes several rows. Ideas in one layer
  // never rest on each other, so edges still only go down.
  const perRow = Math.max(1, Math.floor((width + GAP_X) / (minWidth + GAP_X)))
  const rows: Cell[][] = []
  const rowOf = new Map<string, number>()
  const place = new Map(ideas.map(({ id }, i) => [id, i]))
  for (let l = 0; l <= Math.max(...layer.values()); l++) {
    const members = ideas.filter(({ id }) => layer.get(id) === l).map(({ id }) => id)
    // Ideas that lean on the same earlier ones share a row.
    const rank = (id: string) => {
      const above = needs.get(id)!.map((n) => place.get(n)!)
      return above.length ? above.reduce((a, b) => a + b) / above.length : place.get(id)!
    }
    members.sort((a, b) => rank(a) - rank(b) || place.get(a)! - place.get(b)!)
    const count = Math.ceil(members.length / perRow),
      size = Math.ceil(members.length / count)
    for (let i = 0; i < members.length; i += size) {
      members.slice(i, i + size).forEach((id) => rowOf.set(id, rows.length))
      rows.push(members.slice(i, i + size).map((id) => cells.get(id)!))
    }
  }
  // Edges that pass a row get a lane through it. All of an idea's edges share
  // one lane per row, so a much-needed idea draws one line, not five.
  const paths = new Map<string, Cell[]>()
  for (const { id: from } of ideas) {
    const targets = ideas.filter(({ id }) => needs.get(id)!.includes(from)).map(({ id }) => id)
    const start = rowOf.get(from)!
    const trunk = [cells.get(from)!]
    const last = Math.max(start, ...targets.map((id) => rowOf.get(id)!))
    for (let r = start + 1; r < last; r++) {
      const lane: Cell = { id: from + ' ' + r, lane: true, up: [trunk.at(-1)!], down: [], x: 0, w: LANE }
      trunk.at(-1)!.down.push(lane)
      trunk.push(lane)
      rows[r].push(lane)
    }
    for (const to of targets) {
      const chain = trunk.slice(0, rowOf.get(to)! - start)
      chain.at(-1)!.down.push(cells.get(to)!)
      cells.get(to)!.up.push(chain.at(-1)!)
      paths.set(from + '\n' + to, [...chain, cells.get(to)!])
    }
  }
  // Order each row by where its neighbours are, sweeping down then up, and
  // keep the order with the fewest crossings.
  const index = () => rows.forEach((row) => row.forEach((cell, i) => (cell.x = i / row.length)))
  index()
  let best = rows.map((row) => [...row]),
    fewest = crossings(rows)
  const mean = (list: Cell[], fallback: number) =>
    list.length ? list.reduce((sum, c) => sum + c.x, 0) / list.length : fallback
  for (let sweep = 0; sweep < 12 && fewest; sweep++) {
    const down = sweep % 2 === 0
    for (const row of down ? rows : [...rows].reverse()) {
      const want = new Map(row.map((c) => [c, mean(down ? c.up : c.down, c.x)]))
      row.sort((a, b) => want.get(a)! - want.get(b)!)
      row.forEach((cell, i) => (cell.x = i / row.length))
    }
    const now = crossings(rows)
    if (now < fewest) {
      fewest = now
      best = rows.map((row) => [...row])
    }
  }
  rows.splice(0, rows.length, ...best)
  // Widths: one width for every idea in a row, whatever the lanes leave.
  const gaps = rows.map((row) => {
    const lanes = row.filter((c) => c.lane).length,
      nodes = row.length - lanes
    const gap = lanes ? LANE_GAP : GAP_X
    const room = (width - lanes * LANE - (row.length - 1) * gap) / Math.max(1, nodes)
    const w = Math.max(24, Math.min(maxWidth, room))
    row.forEach((cell) => (cell.w = cell.lane ? LANE : w))
    const used = lanes * LANE + nodes * w
    return row.length > 1 ? Math.max(0, Math.min(gap, (width - used) / (row.length - 1))) : 0
  })
  rows.forEach((row, r) => {
    const total = row.reduce((sum, c) => sum + c.w, 0) + (row.length - 1) * gaps[r]
    let x = (width - total) / 2
    for (const cell of row) {
      cell.x = x + cell.w / 2
      x += cell.w + gaps[r]
    }
  })
  for (let pass = 0; pass < 40; pass++)
    (pass % 2 ? [...rows.keys()].reverse() : [...rows.keys()]).forEach((r) =>
      spread(
        rows[r],
        rows[r].map((c) => mean([...c.up, ...c.down], c.x)),
        width,
        gaps[r],
      ),
    )
  const top = (r: number) => r * (height + GAP_Y)
  const nodes = ideas.map(({ id }): MapNode => {
    const cell = cells.get(id)!,
      row = rowOf.get(id)!
    return { id, x: cell.x - cell.w / 2, y: top(row), w: cell.w, h: height, row }
  })
  const edges = [...paths].map(([key, path]): MapEdge => {
    const [from, to] = key.split('\n')
    const start = rowOf.get(from)!
    const points = path.flatMap((cell, i) =>
      cell.lane
        ? [
            { x: cell.x, y: top(start + i) },
            { x: cell.x, y: top(start + i) + height },
          ]
        : [{ x: cell.x, y: i ? top(start + i) : top(start) + height }],
    )
    let d = `M${round(points[0].x)} ${points[0].y}`
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i],
        mid = (a.y + b.y) / 2
      d +=
        a.x === b.x
          ? `L${round(b.x)} ${b.y}`
          : `C${round(a.x)} ${mid} ${round(b.x)} ${mid} ${round(b.x)} ${b.y}`
    }
    return { from, to, points, d }
  })
  return { width, height: top(rows.length - 1) + height, nodes, edges }
}
const round = (n: number) => Math.round(n * 10) / 10

// The question waiting for an answer, if any.
export function openQuestion(entries: Entry[]) {
  return entries.findLast((e): e is Question => e.type === 'question' && !e.answer && !e.skipped)
}

// Reading order. A question asked before a side conversation is answered after
// it, so it moves to where the answer was given; the open one always comes last.
export function timeline(entries: Entry[]): Entry[] {
  const open = openQuestion(entries)
  const result = entries.filter((e) => e !== open)
  for (const q of entries) {
    if (q.type !== 'question' || !q.answer) continue
    const from = result.indexOf(q)
    let to = from
    while (to + 1 < result.length && result[to + 1].type !== 'question' && result[to + 1].at < q.answer.at)
      to++
    if (to > from) {
      result.splice(from, 1)
      result.splice(to, 0, q)
    }
  }
  return open ? [...result, open] : result
}
