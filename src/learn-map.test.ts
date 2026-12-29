import test from 'node:test'
import assert from 'node:assert/strict'
import { inOrder, layoutKnowledge, type Placed } from './learn/layout.js'

const items = (needs: Record<string, string[]>): Placed[] =>
  Object.entries(needs).map(([id, list]) => ({ id, needs: list }))

function check(groups: { id: string; items: Placed[] }[], width: number) {
  const map = layoutKnowledge(groups, { width })
  const at = new Map(map.nodes.map((n) => [n.id, n]))
  assert.equal(at.size, groups.flatMap((g) => g.items).length)
  for (const n of map.nodes) {
    assert.ok(n.x >= -0.01 && n.x + n.w <= map.width + 0.01 && n.y >= 0 && n.y + n.h <= map.height + 0.01)
    assert.ok(n.w >= 125.9, `${n.id} can be read (${n.w})`)
    for (const o of map.nodes)
      if (n !== o)
        assert.ok(
          n.x + n.w <= o.x + 0.01 || o.x + o.w <= n.x + 0.01 || n.y + n.h < o.y || o.y + o.h < n.y,
          `${n.id} and ${o.id} do not overlap at ${width}`,
        )
  }
  for (const e of map.edges) {
    const from = at.get(e.from)!,
      to = at.get(e.to)!
    assert.ok(from.y + from.h < to.y, `${e.from} is above ${e.to}`)
    e.points.slice(1).forEach((p, i) => assert.ok(p.y > e.points[i].y, 'the line only goes down'))
    for (const n of map.nodes)
      if (n !== from && n !== to)
        for (const p of e.points)
          assert.ok(
            p.y <= n.y || p.y >= n.y + n.h || p.x < n.x + 0.01 || p.x > n.x + n.w - 0.01,
            `${e.from} to ${e.to} passes beside ${n.id}`,
          )
  }
  return map
}

test('order puts everything after what it rests on, even in a broken cycle', () => {
  const ids = (list: Placed[]) => inOrder(list).map((i) => i.id)
  assert.deepEqual(ids(items({ c: ['b'], a: [], b: ['a', 'gone'] })), ['a', 'b', 'c'])
  assert.equal(ids(items({ a: ['b'], b: ['a'] })).length, 2)
})

test('subjects are stacked, each inside its own area', () => {
  const map = check(
    [
      { id: 's1', items: items({ a: [], b: ['a'], c: ['b'] }) },
      { id: 'empty', items: [] },
      { id: 's2', items: items({ d: [], e: ['d', 'a'] }) },
    ],
    900,
  )
  const [one, two] = map.groups
  assert.deepEqual([one.id, two.id, map.groups.length], ['s1', 's2', 2])
  assert.ok(one.y + one.h < two.y)
  for (const n of map.nodes) {
    const g = 'abc'.includes(n.id) ? one : two
    assert.ok(n.y >= g.y && n.y + n.h <= g.y + g.h + 0.01)
  }
  // A line never leaves its subject; the details name what is elsewhere.
  assert.deepEqual(
    map.edges.map((e) => e.from + e.to),
    ['ab', 'bc', 'de'],
  )
})

test('separate lessons sit side by side when there is room', () => {
  const lessons = items({ a: [], b: ['a'], c: [], d: ['c'], e: [], f: ['e'] })
  const y = (width: number) => new Set(check([{ id: 's', items: lessons }], width).nodes.map((n) => n.y)).size
  assert.equal(y(900), 2)
  assert.ok(y(300) > 2)
})

test('200 concepts fit desktop and phone widths, and quickly', () => {
  let seed = 11
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (const links of [0, 0.3, 1]) {
    const needs: Record<string, string[]> = {}
    for (let lesson = 0; lesson < 25; lesson++)
      for (let i = 0; i < 8; i++) {
        const before = [...Array(i).keys()].map((n) => `${lesson}.${n}`)
        needs[`${lesson}.${i}`] = before.filter(() => random() < 1.5 / i)
        if (!i && lesson && random() < links)
          needs[`${lesson}.0`].push(`${Math.floor(random() * lesson)}.${Math.floor(random() * 8)}`)
      }
    for (const width of [350, 700, 1100]) {
      const start = performance.now()
      check([{ id: 's', items: items(needs) }], width)
      assert.ok(performance.now() - start < 4000)
    }
  }
})

test('nothing learned gives an empty map', () => {
  assert.deepEqual(layoutKnowledge([], { width: 600 }).nodes, [])
  assert.equal(layoutKnowledge([{ id: 's', items: items({ a: [] }) }], { width: 0 }).height, 0)
})
