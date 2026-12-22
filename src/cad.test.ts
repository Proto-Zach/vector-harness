import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { blankPart, evaluate, parsePart, resolveParams, stringify } from './cad/doc.js'
import { select, type Entity } from './cad/selectors.js'
import { crc32, threeMF } from './cad/threemf.js'
import { printability, weld } from './cad/analysis.js'
import { cadService, Kernel } from './services/cad.js'
import { inside } from './services.js'
import type { Project } from './shared.js'

test('expressions use parameters, functions and precedence', () => {
  const scope = resolveParams({ w: 40, wall: '2mm', inner: 'w - 2*wall', half: 'inner/2', a: 'sin(30)' })
  assert.equal(scope.inner, 36)
  assert.equal(scope.half, 18)
  assert.ok(Math.abs(scope.a - 0.5) < 1e-12)
  assert.equal(evaluate('2^3^2', {}), 512)
  assert.equal(evaluate('-(1+2)*3', {}), -9)
  assert.equal(evaluate('max(1, 4, 2) + pi*0', {}), 4)
  assert.throws(() => evaluate('w + 1', {}), /Unknown parameter w/)
  assert.throws(() => evaluate('1/0', {}), /Division by zero/)
  assert.throws(() => evaluate('process.exit()', {}), /Unknown parameter process|Unexpected/)
  assert.throws(() => resolveParams({ a: 'b', b: 1 }), /Parameter a/)
})

test('parsePart validates and fills defaults', () => {
  const p = parsePart('{"features":[{"id":"b","type":"box","size":[1,2,3]}]}')
  assert.equal(p.features[0].type === 'box' && p.features[0].operation, 'new')
  assert.equal(p.units, 'mm')
  assert.throws(
    () =>
      parsePart(
        '{"features":[{"id":"b","type":"box","size":[1,2,3]},{"id":"b","type":"box","size":[1,2,3]}]}',
      ),
    /share the id/,
  )
  assert.throws(() => parsePart('{"features":[{"id":"1x","type":"box","size":[1,2,3]}]}'), /ids are/)
  assert.throws(() => parsePart('nope'), /Not valid JSON/)
  assert.deepEqual(parsePart(stringify(blankPart())), blankPart())
})

test('selectors pick CadQuery-style sets', () => {
  // Four vertical edges of a unit box and its top and bottom edges along X.
  const edges: Entity[] = [
    { geom: 'LINE', center: [0, 0, 0.5], dir: [0, 0, 1] },
    { geom: 'LINE', center: [1, 0, 0.5], dir: [0, 0, 1] },
    { geom: 'LINE', center: [1, 1, 0.5], dir: [0, 0, -1] },
    { geom: 'LINE', center: [0.5, 0, 1], dir: [1, 0, 0] },
    { geom: 'LINE', center: [0.5, 0, 0], dir: [1, 0, 0] },
    { geom: 'CIRCLE', center: [0.5, 0.5, 1] },
  ]
  assert.deepEqual(select('|Z', edges), [0, 1, 2])
  assert.deepEqual(select('|Z and >X', edges), [1, 2])
  assert.deepEqual(select('>Z', edges), [3, 5])
  assert.deepEqual(select('>Z and not %CIRCLE', edges), [3])
  assert.deepEqual(select('%CIRCLE or <Z', edges), [4, 5])
  assert.deepEqual(select('#Z', edges), [3, 4])
  assert.deepEqual(select('all', edges).length, 6)
  assert.deepEqual(select('(|Z or |X) and <Y and <X', edges), [0])
  assert.throws(() => select('>W', edges), /unknown term/)
  assert.throws(() => select('|Z and', edges), /ends early/)
  const faces: Entity[] = [
    { geom: 'PLANE', center: [0, 0, 1], dir: [0, 0, 1] },
    { geom: 'PLANE', center: [0, 0, 0], dir: [0, 0, -1] },
    { geom: 'CYLINDRE', center: [0, 0, 0.5] },
  ]
  assert.deepEqual(select('+Z', faces), [0])
  assert.deepEqual(select('-Z', faces), [1])
  assert.deepEqual(select('%CYLINDER', faces), [2])
})

test('3MF is a valid stored zip', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926)
  const bytes = threeMF([
    { name: 'a&b', vertices: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), triangles: Uint32Array.of(0, 1, 2) },
  ])
  const text = Buffer.from(bytes).toString('latin1')
  assert.ok(text.startsWith('PK\x03\x04'))
  assert.ok(
    text.includes('3D/3dmodel.model') &&
      text.includes('name="a&amp;b"') &&
      text.includes('unit="millimeter"'),
  )
  const dv = new DataView(bytes.buffer)
  assert.equal(dv.getUint32(bytes.length - 22, true), 0x06054b50)
  assert.equal(dv.getUint16(bytes.length - 22 + 10, true), 3)
})

test('printability finds open meshes, base and overhangs', () => {
  // A closed unit cube made of separate faces (as the kernel meshes it).
  const quad = (a: number[], b: number[], c: number[], d: number[]) => [a, b, c, a, c, d]
  const P = (x: number, y: number, z: number) => [x * 10, y * 10, z * 10]
  const tris = [
    ...quad(P(0, 0, 0), P(0, 1, 0), P(1, 1, 0), P(1, 0, 0)), // bottom, facing -Z
    ...quad(P(0, 0, 1), P(1, 0, 1), P(1, 1, 1), P(0, 1, 1)),
    ...quad(P(0, 0, 0), P(1, 0, 0), P(1, 0, 1), P(0, 0, 1)),
    ...quad(P(1, 0, 0), P(1, 1, 0), P(1, 1, 1), P(1, 0, 1)),
    ...quad(P(1, 1, 0), P(0, 1, 0), P(0, 1, 1), P(1, 1, 1)),
    ...quad(P(0, 1, 0), P(0, 0, 0), P(0, 0, 1), P(0, 1, 1)),
  ]
  const cube = {
    vertices: Float32Array.from(tris.flat()),
    triangles: Uint32Array.from(tris.map((_, k) => k)),
  }
  assert.equal(weld(cube).vertices.length / 3, 8)
  const r = printability([cube])
  assert.equal(r.watertight, true)
  assert.equal(r.baseArea, 100)
  assert.equal(r.overhangArea, 0)
  assert.deepEqual(r.size, [10, 10, 10])
  const open = { vertices: cube.vertices, triangles: cube.triangles.slice(6) }
  assert.equal(printability([open]).watertight, false)
  assert.equal(printability([cube], { bed: [5, 5, 5] }).fitsBed, false)
})

test('CAD service builds, inspects, analyzes and exports a part', { timeout: 120_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vector-cad-'))
  const kernel = new Kernel()
  const cad = cadService(kernel)
  t.after(() => kernel.dispose())
  const ctx = { project: { root } as Project, remote: false, resolve: (rel: string) => inside(root, rel) }
  await assert.rejects(cad.handle('read', { file: '../x.vcad.json' }, ctx), /outside the project/)
  await assert.rejects(cad.handle('read', { file: 'x.txt' }, ctx), /end in .vcad.json/)

  const part = {
    params: { w: 40, d: 30, h: 12, hole: 8 },
    features: [
      {
        id: 'base',
        type: 'extrude',
        sketch: { plane: 'XY', profiles: [{ type: 'rect', width: 'w', height: 'd' }] },
        distance: 'h',
      },
      { id: 'bore', type: 'cylinder', diameter: 'hole', height: 'h', operation: 'cut' },
      { id: 'pin', type: 'cylinder', diameter: 3, height: 'h', at: [14, 0, 0], operation: 'cut' },
      { id: 'pins', type: 'pattern', feature: 'pin', kind: 'circular', count: 4 },
      { id: 'round', type: 'fillet', radius: 2, edges: '|Z and not %CIRCLE' },
      { id: 'tooBig', type: 'fillet', radius: 50, edges: '>Z' },
      { id: 'lip', type: 'chamfer', distance: 0.5, edges: '>Z and %CIRCLE' },
    ],
  }
  const text = await cad.handle(
    'create',
    { file: 'parts/bracket.vcad.json', text: JSON.stringify(part) },
    ctx,
  )
  assert.match(String(text), /"bracket"|"base"/)
  assert.deepEqual(await cad.handle('list', {}, ctx), ['parts/bracket.vcad.json'])
  await assert.rejects(cad.handle('create', { file: 'parts/bracket.vcad.json' }, ctx), /already exists/)

  const file = 'parts/bracket.vcad.json'
  const built: any = await cad.handle('build', { file }, ctx)
  const byId = Object.fromEntries(built.status.map((s: any) => [s.id, s]))
  assert.equal(
    byId.base.ok && byId.bore.ok && byId.pins.ok && byId.round.ok && byId.lip.ok,
    true,
    JSON.stringify(built.status),
  )
  assert.equal(byId.tooBig.ok, false)
  assert.match(byId.tooBig.error, /fillet/)
  assert.equal(built.meshes.length, 1)
  assert.ok(Buffer.from(built.meshes[0].triangles, 'base64').length > 0)
  const expected = 40 * 30 * 12 - Math.PI * 16 * 12 - 4 * Math.PI * 2.25 * 12 - 4 * (4 - Math.PI) * 12
  const volume = built.stats.bodies[0].volume
  assert.ok(Math.abs(volume - expected) < expected * 0.01, `volume ${volume} vs ${expected}`)
  assert.deepEqual(built.stats.bounds, [
    [-20, -15, 0],
    [20, 15, 12],
  ])

  // Building up to a feature shows the part at that point in the timeline.
  const early: any = await cad.handle('check', { file, upTo: 0 }, ctx)
  assert.equal(early.stats.bodies[0].volume, 40 * 30 * 12)

  const top: any = await cad.handle('inspect', { file, kind: 'faces', selector: '>Z' }, ctx)
  assert.equal(top.items.length, 1)
  assert.deepEqual(top.items[0].dir, [0, 0, 1])

  await assert.rejects(cad.handle('export', { file, format: 'stl' }, ctx), /Fix the failing features/)
  const fixed = { ...part, features: part.features.filter((f) => f.id !== 'tooBig') }
  await cad.handle('write', { file, text: JSON.stringify(fixed) }, ctx)
  const report: any = await cad.handle('analyze', { file }, ctx)
  assert.equal(report.watertight, true, JSON.stringify(report))
  assert.ok(report.baseArea > 1000)
  for (const format of ['stl', 'step', '3mf']) {
    const r: any = await cad.handle('export', { file, format }, ctx)
    assert.equal(r.file, 'parts/bracket.' + format)
    assert.ok(fs.statSync(path.join(root, r.file)).size > 1000)
  }
  assert.match(fs.readFileSync(path.join(root, 'parts/bracket.step'), 'latin1'), /^ISO-10303-21/)

  // Flex: the bracket rebuilds at small and large holes; a hole wider than the
  // plate breaks the fillet step or empties the part, without touching the file.
  const before = fs.readFileSync(path.join(root, file), 'utf8')
  const flexed: any = await cad.handle('flex', { file, name: 'hole', values: [4, 12] }, ctx)
  assert.deepEqual(
    flexed.map((r: any) => r.ok),
    [true, true],
    JSON.stringify(flexed),
  )
  assert.ok(flexed[0].volume > flexed[1].volume)
  await assert.rejects(cad.handle('flex', { file, name: 'nope', values: [1] }, ctx), /No parameter nope/)
  assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), before)

  const two = {
    features: [
      { id: 'a', type: 'box', size: [10, 10, 10] },
      { id: 'b', type: 'box', size: [10, 10, 10], at: [8, 0, 5] },
      { id: 'c', type: 'box', size: [10, 10, 10], at: [40, 0, 5] },
    ],
  }
  const clash: any = await cad.handle('interference', { text: JSON.stringify(two) }, ctx)
  assert.deepEqual(clash.clashes, [{ a: 'a', b: 'b', volume: 200 }])

  // Shell, revolve, mirror and a broken expression.
  const cup = {
    params: { r: 20 },
    features: [
      {
        id: 'cup',
        type: 'revolve',
        sketch: {
          plane: 'XZ',
          profiles: [
            {
              type: 'polygon',
              points: [
                [0, 0],
                ['r', 0],
                ['r', 30],
                [0, 30],
              ],
            },
          ],
        },
        axis: 'y',
      },
      { id: 'open', type: 'shell', thickness: 2, faces: '>Z' },
      { id: 'side', type: 'box', size: [10, 10, 10], at: [30, 0, 5] },
      { id: 'twin', type: 'mirror', plane: 'YZ' },
      { id: 'bad', type: 'box', size: ['nope', 1, 1], operation: 'join' },
    ],
  }
  const c: any = await cad.handle('check', { text: JSON.stringify(cup) }, ctx)
  const s = Object.fromEntries(c.status.map((x: any) => [x.id, x]))
  assert.equal(s.cup.ok && s.open.ok && s.side.ok && s.twin.ok, true, JSON.stringify(c.status))
  assert.match(s.bad.error, /Unknown parameter nope/)
  assert.equal(c.stats.bodies.length, 2)
  assert.deepEqual(
    c.stats.bodies[1].bounds.map((p: number[]) => p[0]),
    [-35, 35],
  )
  assert.ok(c.stats.bodies[0].volume < Math.PI * 400 * 30 * 0.4)
})
