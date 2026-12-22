// The shared CAD session: edits by several authors, undo, conflicts and the
// agent commands that run without an open panel.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parsePart, stringify } from './cad/doc.js'
import { applyOps, describeDiff, diffParts, replay, type CadOp } from './cad/ops.js'
import { CadSessions, person, type Author } from './cad/session.js'
import { cadCommands } from './cad/commands.js'
import { cadService, Kernel } from './services/cad.js'
import { inside } from './services.js'
import type { Project } from './shared.js'

const agent: Author = { id: 'a1', name: 'Ada', kind: 'agent' }
const other: Author = { id: 'a2', name: 'Bo', kind: 'agent' }
const plate = {
  params: { w: 40, d: 30, h: 6 },
  features: [
    { id: 'plate', type: 'box', size: ['w', 'd', 'h'] },
    { id: 'boss', type: 'cylinder', diameter: 10, height: 12, operation: 'join' },
    { id: 'round', type: 'fillet', radius: 1, edges: '@plate.front|plate.left' },
  ],
}
function folder() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vector-cad-'))
  const file = path.join(root, 'p.vcad.json')
  fs.writeFileSync(file, JSON.stringify(plate))
  return { root, file }
}

test('operations edit, diff and replay a part', () => {
  const a = parsePart(JSON.stringify(plate))
  const ops: CadOp[] = [
    { op: 'set_parameter', name: 'w', value: 50 },
    { op: 'move_feature', id: 'boss', after: null },
    { op: 'update_feature', id: 'round', changes: { radius: 2, name: 'Round' } },
    { op: 'set_note', note: { id: 'n', text: 'check' } },
  ]
  const b = applyOps(a, ops)
  assert.deepEqual(
    b.features.map((f) => f.id),
    ['boss', 'plate', 'round'],
  )
  const diff = diffParts(a, b)
  assert.deepEqual(replay(a, diff, false), b)
  assert.deepEqual(replay(b, diff, true), a)
  assert.match(describeDiff(diff), /w/)
  assert.equal(
    applyOps(b, [{ op: 'update_feature', id: 'round', changes: { name: null } }]).features[2].name,
    undefined,
  )
  assert.throws(() => applyOps(a, [{ op: 'remove_feature', id: 'nope' }]), /No feature nope/)
  assert.throws(
    () => applyOps(a, [{ op: 'add_feature', feature: { id: 'boss', type: 'box', size: [1, 1, 1] } }]),
    /share the id/,
  )
})

test('two people keep both edits, and each undoes their own', async () => {
  const { file } = folder()
  const s = await new CadSessions().get(file)
  s.look(agent)
  const base = s.rev
  // Both start from the same version and touch different things.
  await s.edit([{ op: 'set_parameter', name: 'w', value: 60 }], person, { base })
  await s.edit([{ op: 'set_parameter', name: 'h', value: 9 }], agent)
  assert.deepEqual(s.part!.params, { w: 60, d: 30, h: 9 })
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).params, { w: 60, d: 30, h: 9 })
  // Undo is per author and leaves the other edit alone.
  await s.undo(person)
  assert.deepEqual(s.part!.params, { w: 40, d: 30, h: 9 })
  await s.redo(person)
  assert.deepEqual(s.part!.params, { w: 60, d: 30, h: 9 })
  await assert.rejects(s.undo(other), /Nothing to undo/)
  // Any past edit can be undone by its version, whoever made it.
  const agents = s.state().history.find((h) => h.author.id === 'a1')!
  await s.undo(person, agents.rev)
  assert.equal(s.part!.params.h, 6)
})

test('a stale edit of the same thing is refused with who changed it', async () => {
  const { file } = folder()
  const s = await new CadSessions().get(file)
  s.look(agent)
  s.look(other)
  await s.edit([{ op: 'set_parameter', name: 'w', value: 60 }], agent)
  await assert.rejects(s.edit([{ op: 'set_parameter', name: 'w', value: 70 }], other), /Ada: /)
  // Having read the newer version, the same edit goes through.
  await s.edit([{ op: 'set_parameter', name: 'w', value: 70 }], other)
  assert.equal(s.part!.params.w, 70)
  // The first author can no longer undo an edit somebody built on.
  await assert.rejects(s.undo(agent), /Changed since/)
  assert.equal(s.news(agent).length, 1)
})

test('edits made outside Vector join the history', async () => {
  const { file } = folder()
  const s = await new CadSessions().get(file)
  const waiting = s.watch(s.epoch, s.tick, 5000)
  const next = structuredClone(plate)
  next.params.d = 33
  fs.writeFileSync(file, stringify(parsePart(JSON.stringify(next))))
  const state = await waiting
  assert.equal(JSON.parse(state.text).params.d, 33)
  assert.equal(state.history[0].author.kind, 'file')
  fs.writeFileSync(file, '{ broken')
  await s.load()
  assert.match(s.state().problem!, /Not valid JSON/)
  await assert.rejects(s.edit([{ op: 'set_parameter', name: 'w', value: 1 }], person), /problem/)
})

test('proposals wait for the person, who can adjust and undo them', async () => {
  const { file } = folder()
  const s = await new CadSessions().get(file)
  const p = await s.propose([{ op: 'set_parameter', name: 'h', value: 8 }], agent, 'Stiffer plate')
  assert.equal(s.part!.params.h, 6)
  assert.equal(s.preview(p.id).params.h, 8)
  await s.accept(p.id, [{ op: 'set_parameter', name: 'h', value: 7 }])
  assert.equal(s.part!.params.h, 7)
  assert.equal(s.proposals.length, 0)
  assert.equal(s.state().undo, 'Stiffer plate')
  await s.undo(person)
  assert.equal(s.part!.params.h, 6)
  await assert.rejects(
    s.propose([{ op: 'set_parameter', name: 'h', value: 6 }], agent, ''),
    /changes nothing/,
  )
})

test('agents work on a part with no panel open', { timeout: 120_000 }, async (t) => {
  const { root } = folder()
  const kernel = new Kernel()
  const cad = cadService(kernel)
  t.after(() => kernel.dispose())
  const ctx = { project: { root } as Project, remote: false, resolve: (rel: string) => inside(root, rel) }
  const caller = { id: 'a1', name: 'Ada' }
  const run = (name: string, args: Record<string, unknown> = {}) =>
    cad.agent.run(
      name,
      cadCommands[name].args.parse({ file: 'p.vcad.json', ...args }) as any,
      ctx,
      caller,
    ) as any
  const got = await run('get')
  assert.match(got.build, /All features built/)
  // Faces and edges carry lasting names.
  const names = (await run('inspect', { kind: 'faces', selector: 'all' })).items.map((f: any) => f.name)
  assert.ok(names.includes('plate.top') && names.includes('boss.end'), names.join())
  const said = await run('set_parameter', { name: 'w', value: 50, why: 'Wider' })
  assert.match(said, /Wider/)
  assert.match(said, /volume|size/i)
  // The rounded edge is still the same one after the width change.
  assert.match(await run('check'), /All features built/)
  await run('apply', { ops: [{ op: 'set_rule', rule: { id: 'r', type: 'max_size', x: 45 } }] })
  assert.match(await run('check'), /Breaks the rule/)
  await cad.handle(
    'select',
    { file: 'p.vcad.json', items: [{ kind: 'face', name: 'plate.top', body: 'plate' }] },
    ctx,
  )
  assert.match(await run('selection'), /@plate\.top on body plate \(.*area/)
  const m = await run('measure', {
    targets: [
      { kind: 'face', name: 'plate.top', body: 'plate' },
      { kind: 'face', name: 'plate.bottom', body: 'plate' },
    ],
  })
  assert.equal(m.distance, 6)
  assert.match(
    await run('propose', { title: 'Thicker', ops: [{ op: 'set_parameter', name: 'h', value: 8 }] }),
    /Proposed/,
  )
  const preview: any = await cad.handle(
    'preview',
    {
      file: 'p.vcad.json',
      proposal: ((await cad.handle('watch', { file: 'p.vcad.json' }, ctx)) as any).proposals[0].id,
    },
    ctx,
  )
  assert.ok(preview.added.length > 0)
  await assert.rejects(run('highlight', { items: [{ kind: 'face', name: 'nope.top' }] }))
  // An edit that waits for approval shows as a preview and goes away after.
  const done = await cad.agent.waiting(
    'set_parameter',
    { file: 'p.vcad.json', name: 'h', value: 3 },
    ctx,
    caller,
    'ap1',
  )
  const during: any = await cad.handle('watch', { file: 'p.vcad.json' }, ctx)
  assert.equal(during.proposals.at(-1).approval, 'ap1')
  done()
  const after: any = await cad.handle('watch', { file: 'p.vcad.json' }, ctx)
  assert.equal(after.proposals.length, 1)
})
