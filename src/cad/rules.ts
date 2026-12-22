// Design rules: requirements a person or agent states once and that are checked
// after every change, whoever made it.

import { evaluate, type Part, type Rule } from './doc.js'
import { thinnest } from './analysis.js'
import { interference, meshBodies, stats, type Built } from './kernel.js'

export type RuleResult = {
  id: string
  label: string
  ok: boolean
  found: string
  // Where the problem is, when it has a place.
  at?: [number, number, number]
}
const fmt = (x: number) => String(Math.round(x * 100) / 100)

export function ruleLabel(r: Rule) {
  if (r.label) return r.label
  switch (r.type) {
    case 'min_wall':
      return `Walls at least ${r.value} mm`
    case 'max_size':
      return `Fits in ${[r.x, r.y, r.z].map((v) => v ?? 'any').join(' × ')} mm`
    case 'max_volume':
      return `Volume at most ${r.value} cm³`
    case 'no_interference':
      return 'Bodies do not overlap'
    case 'compare':
      return `${r.left} ${r.is} ${r.right}`
  }
}

export function checkRules(part: Part, b: Built): RuleResult[] {
  const num = (x: number | string) => evaluate(x, b.params)
  const one = (r: Rule): Omit<RuleResult, 'id' | 'label'> => {
    const s = stats(b.bodies)
    switch (r.type) {
      case 'min_wall': {
        const thin = meshBodies(b.bodies)
          .map((m) => thinnest(m))
          .filter((x) => x !== undefined)
          .sort((p, q) => p.mm - q.mm)[0]
        if (!thin) return { ok: true, found: 'no walls' }
        const ok = thin.mm >= num(r.value) - 1e-3
        return { ok, found: `thinnest ${fmt(thin.mm)} mm`, at: ok ? undefined : thin.at }
      }
      case 'max_size': {
        const size = s.bounds ? [0, 1, 2].map((k) => s.bounds![1][k] - s.bounds![0][k]) : [0, 0, 0]
        const limits = [r.x, r.y, r.z]
        return {
          ok: limits.every((l, k) => l === undefined || size[k] <= num(l) + 1e-3),
          found: size.map(fmt).join(' × ') + ' mm',
        }
      }
      case 'max_volume': {
        const v = s.bodies.reduce((n, x) => n + x.volume, 0) / 1000
        return { ok: v <= num(r.value), found: fmt(v) + ' cm³' }
      }
      case 'no_interference': {
        const clash = interference(b)
        return {
          ok: !clash.length,
          found: clash.length
            ? clash.map((c) => `${c.a} and ${c.b}: ${c.volume} mm³`).join('; ')
            : 'none overlap',
        }
      }
      case 'compare': {
        const [l, q] = [num(r.left), num(r.right)]
        const same = Math.abs(l - q) < 1e-6
        const ok = { '<': l < q, '<=': l < q || same, '=': same, '>=': l > q || same, '>': l > q }[r.is]
        return { ok, found: `${fmt(l)} and ${fmt(q)}` }
      }
    }
  }
  return (part.rules ?? []).map((r) => {
    try {
      return { id: r.id, label: ruleLabel(r), ...one(r) }
    } catch (e) {
      return { id: r.id, label: ruleLabel(r), ok: false, found: (e as Error).message }
    }
  })
}
