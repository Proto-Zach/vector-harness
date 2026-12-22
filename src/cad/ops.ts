// Edits to a part as small operations, so a person and several agents can work
// on the same part without erasing each other's work. Pure: session.ts keeps
// the live document and history, this module only computes.
//
// A part is treated as keyed items (each parameter, feature, note and rule).
// The difference between two versions is a list of Changes, and a Change can be
// applied or reverted on a later version as long as nobody touched that item
// since. That one mechanism gives conflict checks, undo of any past edit (not
// only the newest) and redo.

import { z } from 'zod'
import { Expr, Feature, Note, Rule, parsePart, type Part } from './doc.js'

const id = z.string().min(1).max(64)
const loose = z.record(z.string(), z.unknown())
export const CadOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set_parameter'), name: id, value: Expr }),
  z.object({ op: z.literal('remove_parameter'), name: id }),
  // after: a feature id, null for the start of the timeline, omitted for the end.
  z.object({ op: z.literal('add_feature'), feature: loose, after: id.nullable().optional() }),
  // Shallow merge; null removes a field.
  z.object({ op: z.literal('update_feature'), id, changes: loose }),
  z.object({ op: z.literal('remove_feature'), id }),
  z.object({ op: z.literal('move_feature'), id, after: id.nullable() }),
  z.object({ op: z.literal('set_note'), note: Note }),
  z.object({ op: z.literal('remove_note'), id }),
  z.object({ op: z.literal('set_rule'), rule: Rule }),
  z.object({ op: z.literal('remove_rule'), id }),
  z.object({ op: z.literal('replace'), part: loose }),
])
export type CadOp = z.infer<typeof CadOp>
export const CadOps = z.array(CadOp).min(1).max(200)

function find(part: Part, featureId: string) {
  const k = part.features.findIndex((f) => f.id === featureId)
  if (k < 0) {
    const ids = part.features.map((f) => f.id).join(', ')
    throw Error(`No feature ${featureId}. Features: ${ids || 'none'}.`)
  }
  return k
}
function put<T extends { id: string }>(list: T[] | undefined, item: T) {
  const next = [...(list ?? [])]
  const k = next.findIndex((x) => x.id === item.id)
  if (k < 0) next.push(item)
  else next[k] = item
  return next
}

// Applies operations in order and validates the result as a whole.
export function applyOps(part: Part, ops: CadOp[]): Part {
  let next = structuredClone(part) as Part
  for (const o of ops) {
    switch (o.op) {
      case 'set_parameter':
        next.params[o.name] = o.value
        break
      case 'remove_parameter':
        if (!(o.name in next.params)) throw Error('No parameter ' + o.name)
        delete next.params[o.name]
        break
      case 'add_feature': {
        const at =
          o.after === undefined ? next.features.length : o.after === null ? 0 : find(next, o.after) + 1
        next.features.splice(at, 0, o.feature as Feature)
        break
      }
      case 'update_feature': {
        const k = find(next, o.id)
        const merged: Record<string, unknown> = { ...next.features[k], ...o.changes }
        for (const [name, value] of Object.entries(o.changes)) if (value === null) delete merged[name]
        next.features[k] = merged as Feature
        break
      }
      case 'remove_feature':
        next.features.splice(find(next, o.id), 1)
        break
      case 'move_feature': {
        const [f] = next.features.splice(find(next, o.id), 1)
        next.features.splice(o.after === null ? 0 : find(next, o.after) + 1, 0, f)
        break
      }
      case 'set_note':
        next.notes = put(next.notes, o.note)
        break
      case 'remove_note':
        next.notes = next.notes?.filter((n) => n.id !== o.id)
        break
      case 'set_rule':
        next.rules = put(next.rules, o.rule)
        break
      case 'remove_rule':
        next.rules = next.rules?.filter((r) => r.id !== o.id)
        break
      case 'replace':
        next = o.part as Part
    }
  }
  return parsePart(JSON.stringify(next))
}

// ---- Differences ------------------------------------------------------

type Section = 'params' | 'features' | 'notes' | 'rules'
export type Change = {
  section: Section
  key: string
  // JSON text; undefined when the item does not exist on that side.
  from?: string
  to?: string
  // The items before this one, nearest first, to put it back where it was.
  before: string[]
}
// A changed order of the items both versions have.
export type Reorder = { section: Section; from: string[]; to: string[] }
export type Diff = { changes: Change[]; order: Reorder[] }

const sections: Section[] = ['params', 'features', 'notes', 'rules']
function items(part: Part, s: Section): Map<string, string> {
  if (s === 'params') return new Map(Object.entries(part.params).map(([k, v]) => [k, JSON.stringify(v)]))
  return new Map(((part[s] ?? []) as { id: string }[]).map((x) => [x.id, JSON.stringify(x)]))
}
function rebuild(part: Part, s: Section, map: Map<string, string>) {
  if (s === 'params') part.params = Object.fromEntries([...map].map(([k, v]) => [k, JSON.parse(v)]))
  else {
    const list = [...map.values()].map((v) => JSON.parse(v))
    if (s === 'features') part.features = list
    else if (list.length) part[s] = list
    else delete part[s]
  }
}
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, k) => x === b[k])

export function diffParts(a: Part, b: Part): Diff {
  const out: Diff = { changes: [], order: [] }
  for (const s of sections) {
    const from = items(a, s)
    const to = items(b, s)
    const behind = (m: Map<string, string>, key: string) => {
      const keys = [...m.keys()]
      return keys.slice(0, keys.indexOf(key)).reverse()
    }
    for (const [key, v] of from) {
      const w = to.get(key)
      if (w !== v) out.changes.push({ section: s, key, from: v, to: w, before: behind(from, key) })
    }
    for (const [key, w] of to)
      if (!from.has(key)) out.changes.push({ section: s, key, to: w, before: behind(to, key) })
    const was = [...from.keys()].filter((k) => to.has(k))
    const is = [...to.keys()].filter((k) => from.has(k))
    if (!same(was, is)) out.order.push({ section: s, from: was, to: is })
  }
  return out
}
export const isEmpty = (d: Diff) => !d.changes.length && !d.order.length

// What a diff touches, for conflict checks: 'features:lid', 'features:order'.
export const touched = (d: Diff) => [
  ...d.changes.map((c) => c.section + ':' + c.key),
  ...d.order.map((o) => o.section + ':order'),
]

const nouns: Record<Section, string> = {
  params: 'parameter',
  features: 'feature',
  notes: 'note',
  rules: 'rule',
}

// Applies a past diff again (redo) or backwards (undo). Items somebody has
// changed since are a conflict, never overwritten.
export function replay(part: Part, d: Diff, backwards: boolean): Part {
  const next = structuredClone(part) as Part
  const clashes: string[] = []
  for (const s of sections) {
    const changes = d.changes.filter((c) => c.section === s)
    const order = d.order.find((o) => o.section === s)
    if (!changes.length && !order) continue
    let map = items(next, s)
    for (const c of changes) {
      const expect = backwards ? c.to : c.from
      const want = backwards ? c.from : c.to
      if (map.get(c.key) !== expect) {
        clashes.push(`${nouns[s]} ${c.key}`)
        continue
      }
      if (want === undefined) map.delete(c.key)
      else if (map.has(c.key)) map.set(c.key, want)
      else {
        const anchor = c.before.find((k) => map.has(k))
        const list = [...map]
        list.splice(anchor === undefined ? 0 : list.findIndex(([k]) => k === anchor) + 1, 0, [c.key, want])
        map = new Map(list)
      }
    }
    if (order) {
      const expect = backwards ? order.to : order.from
      const want = backwards ? order.from : order.to
      const moved = new Set(want)
      if (
        !same(
          [...map.keys()].filter((k) => moved.has(k)),
          expect,
        )
      )
        clashes.push('the order of ' + s)
      else {
        // Refill the slots the moved items hold; newer items stay in place.
        const queue = [...want]
        map = new Map(
          [...map.keys()].map((k) => (moved.has(k) ? queue.shift()! : k)).map((k) => [k, map.get(k)!]),
        )
      }
    }
    rebuild(next, s, map)
  }
  if (clashes.length)
    throw Error(`Changed since then: ${[...new Set(clashes)].join(', ')}. Undo the newer change first.`)
  return parsePart(JSON.stringify(next))
}

// A few words for the history list, such as "Set wall to 3".
export function describeDiff(d: Diff): string {
  const words = d.changes.map((c) => {
    if (c.section === 'params') {
      if (c.to === undefined) return `Removed ${c.key}`
      const v = JSON.parse(c.to)
      return c.from === undefined ? `Added ${c.key} = ${v}` : `Set ${c.key} to ${v}`
    }
    if (c.section !== 'features')
      return `${c.to === undefined ? 'Removed' : c.from === undefined ? 'Added' : 'Changed'} ${nouns[c.section]}`
    const item = JSON.parse((c.to ?? c.from)!)
    const name = item.name || item.id
    if (c.to === undefined) return `Removed ${name}`
    if (c.from === undefined) return `Added ${name}`
    const old = JSON.parse(c.from)
    const fields = [...new Set([...Object.keys(old), ...Object.keys(item)])].filter(
      (k) => JSON.stringify(old[k]) !== JSON.stringify(item[k]),
    )
    if (fields.length === 1 && fields[0] === 'suppressed')
      return `${item.suppressed ? 'Suppressed' : 'Unsuppressed'} ${name}`
    return `Changed ${name}: ${fields.slice(0, 3).join(', ')}`
  })
  for (const o of d.order) words.push('Reordered ' + o.section)
  return words.slice(0, 3).join('; ') + (words.length > 3 ? `; and ${words.length - 3} more` : '')
}
