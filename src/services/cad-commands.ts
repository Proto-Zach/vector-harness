// Agent commands on CAD parts, run in the main process (see src/cad/commands.ts
// for the list). Kept apart from cad.ts, which serves the panel.

import type { ServiceContext } from '../services.js'
import { guide } from '../cad/doc.js'
import type { CadOp } from '../cad/ops.js'
import type { Author, CadSession, Picked } from '../cad/session.js'
import type { FeatureStatus } from '../cad/kernel.js'

export type CommandTools = {
  session: (file: string, ctx: ServiceContext) => Promise<CadSession>
  request: (op: string, text: string, extra?: Record<string, unknown>) => Promise<any>
  handle: (op: string, d: Record<string, unknown>, ctx: ServiceContext) => Promise<any>
}
const fmt = (x: number) => (Math.round(x * 100) / 100).toString()

export function summarize(r: { error?: string; status: FeatureStatus[]; stats: any }) {
  const bad = r.status.filter((s) => !s.ok)
  const free = r.status.filter((s) => s.dof)
  const warn = r.status.filter((s) => s.warn)
  return [
    r.error ? 'Error: ' + r.error : '',
    bad.length
      ? 'Failing features: ' + bad.map((s) => `${s.id}: ${s.error}`).join('; ')
      : 'All features built.',
    warn.length ? 'Check: ' + warn.map((s) => `${s.id}: ${s.warn}`).join('; ') : '',
    free.length
      ? 'Sketches with sizes or places not fixed yet: ' +
        free.map((s) => `${s.id} (${s.dof} free)`).join(', ')
      : '',
    ...r.stats.bodies.map(
      (b: any) =>
        `Body ${b.id}: volume ${fmt(b.volume)} mm³, bounds [${b.bounds[0].map(fmt)}] to [${b.bounds[1].map(fmt)}]`,
    ),
  ]
    .filter(Boolean)
    .join('\n')
}

// The operations behind an edit command, or undefined for other commands.
export function editOps(name: string, a: Record<string, any>): CadOp[] | undefined {
  switch (name) {
    case 'set_parameter':
      return [{ op: 'set_parameter', name: a.name, value: a.value }]
    case 'add_feature':
      return [{ op: 'add_feature', feature: a.feature, after: a.after }]
    case 'update_feature':
      return [{ op: 'update_feature', id: a.id, changes: a.changes }]
    case 'remove_feature':
      return [{ op: 'remove_feature', id: a.id }]
    case 'move_feature':
      return [{ op: 'move_feature', id: a.id, after: a.after }]
    case 'apply':
      return a.ops
    case 'replace':
      return [{ op: 'replace', part: a.part }]
  }
}

async function selected(tools: CommandTools, s: CadSession, picks: Picked[]) {
  if (!picks.length) return 'Nothing is selected in the panel.'
  const lines: string[] = []
  for (const p of picks.slice(0, 20)) {
    const sizes = await tools
      .request('measure', s.text, { targets: [p] })
      .then((m) =>
        Object.entries(m)
          .map(([k, v]) => `${k} ${v}`)
          .join(', '),
      )
      .catch((e: Error) => e.message)
    lines.push(
      `${p.kind} ${p.name ? '@' + p.name : p.point ? '[' + p.point.map(fmt) + ']' : ''} on body ${p.body}` +
        (sizes ? ` (${sizes})` : ''),
    )
  }
  if (picks.length > 20) lines.push(`and ${picks.length - 20} more`)
  return lines.join('\n')
}

// Design rules the part breaks now.
async function broken(tools: CommandTools, s: CadSession): Promise<string[]> {
  if (!s.part?.rules?.length) return []
  const rules: { label: string; ok: boolean; found: string }[] = await tools.request('rules', s.text)
  return rules.filter((r) => !r.ok).map((r) => `Breaks the rule "${r.label}": ${r.found}.`)
}

export async function runCommand(
  tools: CommandTools,
  name: string,
  a: Record<string, any>,
  ctx: ServiceContext,
  author: Author,
): Promise<unknown> {
  if (name === 'guide') return guide
  if (name === 'list') return tools.handle('list', {}, ctx)
  if (name === 'new') {
    await tools.handle('create', { file: a.file, text: a.part ? JSON.stringify(a.part) : undefined }, ctx)
    const s = await tools.session(a.file, ctx)
    s.look(author)
    return `Created ${a.file}.\n` + summarize(await tools.request('check', s.text))
  }
  if (!a.file) throw Error('Name the part with file, or call an open CAD panel.')
  const s = await tools.session(a.file, ctx)
  const others = s.news(author)
  const ops = editOps(name, a)
  // Edits, undo and redo answer with what the change did to the shape.
  const report = async (before: string, label: string) => {
    const changes: string[] = await tools
      .request('compare', before, { next: s.text })
      .catch((e) => [e.message])
    return [
      `${label} (version ${s.rev}).`,
      ...changes,
      ...(await broken(tools, s)),
      ...(others.length ? ['Meanwhile: ' + others.join('; ')] : []),
    ].join('\n')
  }
  if (ops) {
    const before = s.text
    const done = await s.edit(ops, author, { label: a.why })
    return report(before, done.label)
  }
  switch (name) {
    case 'undo':
    case 'redo': {
      const before = s.text
      const done = await s[name](author, a.rev)
      return report(before, done.label)
    }
    case 'propose': {
      const p = await s.propose(a.ops, author, a.title)
      const r = await tools.request('compare', s.text, { next: JSON.stringify(s.preview(p.id)) })
      return (
        `Proposed "${p.title}". The person sees a preview and decides; do not make the change yourself.\n` +
        r.join('\n')
      )
    }
    case 'get': {
      s.look(author)
      return {
        file: a.file,
        version: s.rev,
        part: s.problem ? s.text : s.part,
        ...(s.problem ? { problem: s.problem } : { build: summarize(await tools.request('check', s.text)) }),
        ...(others.length ? { changed_by_others: others } : {}),
        ...(s.selection.length ? { selected: await selected(tools, s, s.selection) } : {}),
      }
    }
    case 'selection':
      return selected(tools, s, s.selection)
    case 'history':
      return (
        s
          .state(author)
          .history.slice(0, 40)
          .map((h) => `${h.rev} · ${h.author.name} · ${h.label}${h.undone ? ' (undone)' : ''}`)
          .join('\n') || 'No edits since Vector started.'
      )
    case 'highlight': {
      // Refuse names that are not there, so the agent never points at nothing.
      for (const t of a.items)
        if (t.kind !== 'vertex') await tools.request('measure', s.text, { targets: [t] })
      s.highlight = a.items.length ? { items: a.items, note: a.note, author, at: Date.now() } : undefined
      s.touch()
      return a.items.length ? 'Highlighted in the panel.' : 'Cleared the highlight.'
    }
    case 'check':
      return [summarize(await tools.request('check', s.text)), ...(await broken(tools, s))].join('\n')
    case 'inspect':
    case 'interference':
    case 'flex':
    case 'analyze':
    case 'export':
      return tools.handle(name, { ...a, text: s.text }, ctx)
    case 'measure':
      return tools.request('measure', s.text, { targets: a.targets })
  }
  throw Error('Unknown CAD command ' + name)
}
