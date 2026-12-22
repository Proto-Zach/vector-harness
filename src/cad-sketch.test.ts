// The sketch editor's helpers, without the solver.
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, Sketch } from './cad/doc.js'
import { loops, type Solution } from './cad/sketch.js'
import { Kernel } from './services/cad.js'
import { measured, offers, toDrawn, without } from './panels/cad/drawn.js'

const params = { w: 40, h: 20 }
const kernel = new Kernel()
test.after(() => kernel.dispose())
const solve = (sketch: unknown, drag?: unknown) =>
  kernel.request('sketch', '{}', { sketch, drag, params }) as Promise<
    Solution & { open?: string; shapes: number }
  >
const drawn = (profiles: unknown[]) => toDrawn(Sketch.parse({ profiles }), (x) => evaluate(x, params))

test('profiles become fully defined drawings of the same size', async () => {
  for (const radius of [undefined, 3]) {
    const s = drawn([
      { type: 'rect', width: 'w', height: 'h', ...(radius && { radius }) },
      { type: 'circle', diameter: 6, center: ['-w/4', 2], cut: true },
    ])
    const r = await solve(s)
    assert.equal(r.problem, undefined)
    assert.equal(r.dof, 0, JSON.stringify(r))
    assert.deepEqual(r.redundant, [])
    assert.equal(r.shapes, 2)
    const x = Object.values(r.points).map((p) => p[0])
    assert.deepEqual([Math.min(...x), Math.max(...x)], [-20, 20])
  }
  const slot = drawn([{ type: 'slot', length: 20, width: 5 }])
  assert.equal(slot.profiles.length, 1)
})

test('dragging follows the constraints and conflicts are named', async () => {
  const s = drawn([{ type: 'rect', width: 'w', height: 10 }])
  s.constraints = s.constraints.filter((c) => c.value !== 'w')
  const corner = s.entities[0].type === 'line' ? s.entities[0].b : ''
  const r = await solve(s, { point: corner, to: [33, 50] })
  assert.ok(Math.abs(r.points[corner][0] - 33) < 1e-6)
  assert.equal(r.points[corner][1], -5)
  const top = s.entities[2].id
  const bad = await solve({
    ...s,
    constraints: [
      ...s.constraints,
      { id: 'x1', type: 'distance', a: s.entities[0].id, value: 10 },
      { id: 'x2', type: 'distance', a: top, value: 12 },
    ],
  })
  assert.match(bad.problem!, /contradict/)
  assert.ok(bad.conflicts.includes('x2'))
  const again = await solve({
    ...s,
    constraints: [...s.constraints, { id: 'x1', type: 'parallel', a: s.entities[0].id, b: top }],
  })
  assert.deepEqual(again.redundant, ['x1'])
})

test('open and branching sketches say where', () => {
  const s = drawn([
    {
      type: 'polygon',
      points: [
        [0, 0],
        [10, 0],
        [10, 10],
      ],
    },
  ])
  const solution = { points: s.points, radii: {}, dof: 0, conflicts: [], redundant: [] }
  assert.equal(loops(s, solution).length, 1)
  assert.throws(() => loops({ ...s, entities: s.entities.slice(1) }, solution), /open at \(/)
  const spoke = { ...s, entities: [...s.entities, { id: 'z', type: 'line' as const, a: 'p1', b: 'origin' }] }
  assert.throws(() => loops(spoke, solution), /./)
  // A hole inside an island inside a plate.
  const nested = drawn([30, 20, 10].map((diameter) => ({ type: 'circle', diameter })))
  const found = loops(nested, { ...solution, radii: {} })
  assert.deepEqual(
    found.map((l) => l.hole),
    [false, true, false],
  )
})

test('a selection offers what fits it', () => {
  const s = drawn([{ type: 'rect', width: 30, height: 20 }])
  const [a, b] = s.entities.map((e) => e.id)
  assert.deepEqual(
    offers(s, [a])
      .map((o) => o.type)
      .slice(0, 2),
    ['distance', 'distance_x'],
  )
  assert.equal(measured(s, offers(s, [a])[0]), 30)
  assert.equal(measured(s, { type: 'angle', a, b }), 90)
  assert.ok(offers(s, [a, b]).some((o) => o.type === 'perpendicular'))
  // Removing a corner takes its lines, their constraints and loose points.
  const corner = Object.keys(s.points)[0]
  const less = without(s, [corner])
  assert.equal(less.entities.length, 2)
  assert.ok(less.constraints.every((c) => less.entities.some((e) => e.id === c.a) || c.a === 'origin'))
})
