import test from 'node:test'
import assert from 'node:assert/strict'
import { drawnNeeds, layoutPlan, openQuestion, timeline } from './learn/layout.js'
import { dollars } from './learn/Prose.js'
import type { Entry, Idea, Question } from './learn/types.js'

const plan = (needs: Record<string, string[]>): Idea[] =>
  Object.entries(needs).map(([id, list]) => ({ id, title: id, claim: id, needs: list, state: 'todo' }))

function check(ideas: Idea[], width: number) {
  const map = layoutPlan(ideas, { width })
  assert.equal(map.nodes.length, ideas.length)
  const at = new Map(map.nodes.map((n) => [n.id, n]))
  for (const n of map.nodes) {
    assert.ok(n.x >= -0.01 && n.x + n.w <= width + 0.01, `${n.id} is inside ${width}`)
    assert.ok(n.y >= 0 && n.y + n.h <= map.height)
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
    assert.equal(e.points[0].y, from.y + from.h)
    assert.equal(e.points.at(-1)!.y, to.y)
    e.points.slice(1).forEach((p, i) => assert.ok(p.y > e.points[i].y, 'the line only goes down'))
    // Lines pass beside the ideas between their ends, not behind them.
    for (const n of map.nodes)
      if (n !== from && n !== to)
        for (const p of e.points)
          assert.ok(p.y < n.y || p.y > n.y + n.h || p.x < n.x + 0.01 || p.x > n.x + n.w - 0.01)
  }
  return map
}

test('ideas sit below everything they rest on', () => {
  const ideas = plan({ a: [], b: ['a'], c: ['a'], d: ['b', 'c'], e: ['a', 'd'] })
  const map = check(ideas, 280)
  const row = (id: string) => map.nodes.find((n) => n.id === id)!.row
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(row), [0, 1, 1, 2, 3])
})

test('implied, unknown and later prerequisites are not drawn', () => {
  const needs = drawnNeeds(plan({ a: ['c', 'gone'], b: ['a'], c: ['a', 'b', 'c'] }))
  assert.deepEqual([...needs.values()], [[], ['a'], ['b']])
})

test('siblings are ordered so their lines do not cross', () => {
  const map = check(plan({ a: [], b: [], c: ['b'], d: ['a'] }), 300)
  const x = (id: string) => map.nodes.find((n) => n.id === id)!.x
  assert.equal(x('a') < x('b'), x('d') < x('c'))
})

test('a wide layer wraps instead of shrinking', () => {
  const map = check(plan({ a: [], b: ['a'], c: ['a'], d: ['a'], e: ['a'], f: ['b', 'c', 'd', 'e'] }), 270)
  assert.ok(map.nodes.every((n) => n.w >= 90))
})

test('any plan fits any panel without overlaps', () => {
  let seed = 7
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < 400; i++) {
    const needs: Record<string, string[]> = {}
    const count = 1 + Math.floor(random() * 14)
    for (let n = 0; n < count; n++) needs['i' + n] = Object.keys(needs).filter(() => random() < 1.6 / (n + 1))
    check(plan(needs), [240, 268, 340, 680][i % 4])
  }
})

test('an empty plan has no map', () => {
  assert.deepEqual(layoutPlan([], { width: 300 }).nodes, [])
})

const question = (id: string, at: number, answered?: number): Question => ({
  type: 'question',
  id,
  at,
  purpose: 'check',
  kind: 'open',
  prompt: id,
  ...(answered && { answer: { at: answered, text: 'x' } }),
})
const said = (id: string, at: number): Entry => ({ type: 'learner', id, at, text: id })

test('a question reads where it was answered, and the open one comes last', () => {
  const ids = (list: Entry[]) => timeline(list).map((e) => e.id)
  assert.deepEqual(ids([question('q', 1), said('aside', 2), said('reply', 3)]), ['aside', 'reply', 'q'])
  assert.deepEqual(ids([question('q', 1, 4), said('aside', 2), said('reply', 3), said('next', 5)]), [
    'aside',
    'reply',
    'q',
    'next',
  ])
  assert.deepEqual(ids([question('q', 1, 2), said('next', 2), question('r', 3)]), ['q', 'next', 'r'])
  assert.equal(openQuestion([{ ...question('q', 1), skipped: true }]), undefined)
})

test('backslash math becomes dollar math, except in code', () => {
  assert.equal(dollars('Let \\( x \\) be \\[y^2\\]'), 'Let $x$ be $$y^2$$')
  assert.equal(dollars('`\\(x\\)` and\n```\n\\[y\\]\n```'), '`\\(x\\)` and\n```\n\\[y\\]\n```')
  assert.equal(dollars('So\n  \\[ y \\]\n$$z$$'), 'So\n  $$\n  y\n  $$\n$$\nz\n$$')
  assert.equal(dollars('$5 stays'), '$5 stays')
})
