// Holes, lofts, sweeps, text and parts made of other files.

import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cadService, Kernel } from './services/cad.js'
import { inside } from './services.js'
import { holeSizes } from './cad/screws.js'
import type { Project } from './shared.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vector-asm-'))
const kernel = new Kernel()
const cad = cadService(kernel)
const ctx = { project: { id: 'x', root } as Project, remote: false, resolve: (r: string) => inside(root, r) }
after(async () => {
  await kernel.dispose()
  fs.rmSync(root, { recursive: true, force: true })
})

const base = { id: 'base', type: 'box', size: [40, 30, 20] }
const check = async (features: object[], params = {}) => {
  const r: any = await cad.handle('check', { text: JSON.stringify({ params, features }) }, ctx)
  return { ...r, volume: r.stats.bodies[0]?.volume as number, bodies: r.stats.bodies.length as number }
}
const good = (r: { status: { ok: boolean; error?: string }[] }) =>
  assert.deepEqual(
    r.status.filter((s) => !s.ok).map((s) => s.error),
    [],
  )
const near = (a: number, b: number, by = 0.01) =>
  assert.ok(Math.abs(a - b) <= by * Math.abs(b), `${a} is not ${b}`)
const round = (d: number, h: number) => (Math.PI * d * d * h) / 4

test('holes use screw sizes', async () => {
  const hole = { id: 'h', type: 'hole', face: 'base.top', points: [[10, 5]] }
  const through = await check([base, { ...hole, size: 'M4' }])
  good(through)
  near(24000 - through.volume, round(4.5, 20))
  const sunk = await check([base, { ...hole, size: 'M4', head: 'socket' }])
  good(sunk)
  assert.ok(sunk.volume < through.volume)
  assert.equal(
    holeSizes({ use: 'clearance', size: 'M4', fit: 'normal', head: 'none' } as never).diameter,
    4.5,
  )
  const unsized = await check([base, { ...hole, use: 'plain' }])
  assert.equal(unsized.status[1].ok, false)
})

test('loft, sweep, ribs and text make solids', async () => {
  const square = { plane: 'XY', profiles: [{ type: 'rect', width: 20, height: 20 }] }
  const loft = await check([
    { id: 'l', type: 'loft', ruled: true, sections: [square, { ...square, offset: 10 }] },
  ])
  good(loft)
  near(loft.volume, 4000)
  const line = {
    plane: 'XZ',
    points: { a: [0, 0], b: [0, 30] },
    entities: [{ id: 'l', type: 'line', a: 'a', b: 'b' }],
  }
  const sweep = await check([
    { id: 's', type: 'sweep', path: line, sketch: { profiles: [{ type: 'circle', diameter: 6 }] } },
  ])
  good(sweep)
  near(sweep.volume, round(6, 30))
  const rib = await check([{ id: 'r', type: 'extrude', distance: 5, wall: 2, sketch: line }])
  good(rib)
  assert.ok(rib.volume >= 299)
  const text = (operation: string) =>
    check([base, { id: 't', type: 'text', text: 'V1', plane: { face: 'base.top' }, operation }])
  const [raised, cut] = [await text('join'), await text('cut')]
  good(raised)
  good(cut)
  assert.ok(raised.volume > 24000 && cut.volume < 24000)
})

test('extrude stops at a face and draft tilts sides', async () => {
  const pin = {
    id: 'pin',
    type: 'extrude',
    sketch: { offset: 40, profiles: [{ type: 'circle', diameter: 4 }] },
  }
  const r = await check([base, { ...pin, until: 'base.top', distance: -1, operation: 'join' }])
  good(r)
  near(r.volume - 24000, round(4, 20))
  const drafted = await check([base, { id: 'd', type: 'draft', faces: '#Z', angle: 5 }])
  good(drafted)
  assert.ok(drafted.volume !== 24000)
})

test('parts are placed, joined and moved', async () => {
  const write = (file: string, features: object[], params = {}) =>
    fs.writeFileSync(path.join(root, file), JSON.stringify({ params, features }))
  write(
    'arm.vcad.json',
    [
      { id: 'bar', type: 'box', size: ['L', 10, 4] },
      { id: 'pin', type: 'cylinder', diameter: 5, height: 4, at: ['-L/2+5', 0, 0], operation: 'cut' },
    ],
    { L: 40 },
  )
  write('floor.vcad.json', [
    { id: 'base', type: 'box', size: [50, 50, 6] },
    { id: 'post', type: 'cylinder', diameter: 4.8, height: 12, at: [10, 0, 0], operation: 'join' },
  ])
  const asm = (angle: number) => [
    { id: 'floor', type: 'component', file: 'floor.vcad.json' },
    { id: 'arm', type: 'component', file: 'arm.vcad.json', params: { L: 60 }, at: [0, 0, 50] },
    {
      id: 'j',
      type: 'joint',
      kind: 'revolute',
      move: 'arm',
      a: 'arm.pin-side|arm.bar-bottom',
      b: 'floor.base-top|floor.post-side',
      angle,
      max: 90,
    },
  ]
  const at = async (angle: number) => {
    const r = await check(asm(angle))
    good(r)
    return r.stats.bodies.find((b: { id: string }) => b.id.startsWith('arm')).bounds as number[][]
  }
  const start = await at(0)
  near(start[0][2], 6)
  near(start[1][0] - start[0][0], 60)
  const turned = await at(90)
  near(turned[1][1] - turned[0][1], 60)
  const clash: any = await cad.handle('interference', { text: JSON.stringify({ features: asm(0) }) }, ctx)
  assert.deepEqual(clash.clashes, [])
  // The same arm as a STEP file.
  const step: any = await cad.handle('export', { file: 'arm.vcad.json', format: 'step' }, ctx)
  const placed = await check([{ id: 'a', type: 'component', file: step.file }])
  good(placed)
  near(placed.volume, 40 * 10 * 4 - round(5, 4))
})

test('a missing or looping file is reported on its feature', async () => {
  const missing = await check([base, { id: 'a', type: 'component', file: 'nope.step' }])
  assert.equal(missing.status[1].ok, false)
  assert.equal(missing.bodies, 1)
  fs.writeFileSync(
    path.join(root, 'loop.vcad.json'),
    JSON.stringify({ features: [{ id: 'me', type: 'component', file: 'loop.vcad.json' }] }),
  )
  const loop = await check([{ id: 'l', type: 'component', file: 'loop.vcad.json' }])
  assert.equal(loop.status[0].ok, false)
  const outside = await check([{ id: 'o', type: 'component', file: '../secret.step' }])
  assert.equal(outside.status[0].ok, false)
})
