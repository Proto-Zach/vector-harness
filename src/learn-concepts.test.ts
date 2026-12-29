import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  day,
  mostDue,
  newConcept,
  practiced,
  publicConcept,
  reconnect,
  relevant,
  type StoredConcept,
} from './learn/concepts.js'
import type { Idea } from './learn/types.js'

const concept = (id: string, extra: Partial<StoredConcept> = {}): StoredConcept => ({
  id,
  subject: 's',
  title: id,
  claim: id,
  needs: [],
  lesson: 'l',
  learned: 0,
  strength: 'new',
  due: day,
  streak: 0,
  ...extra,
})
const ids = (list: { id: string }[]) => list.map((c) => c.id)
const well = { outcome: 'right', hints: 0, guessed: false } as const

test('successes at their time earn longer pauses, up to 60 days', () => {
  let c = concept('a')
  const pauses: number[] = []
  for (let i = 0; i < 6; i++) {
    const now = c.due
    c = practiced(c, well, now)
    assert.equal(c.strength, 'solid')
    assert.equal(c.practiced, now)
    pauses.push((c.due - now) / day)
  }
  assert.deepEqual(pauses, [2, 5, 12, 30, 60, 60])
  // Too early to prove more: the pause starts again but doesn't grow.
  let early = practiced(concept('b'), well, 100)
  early = practiced(practiced(early, well, 200), well, 300)
  assert.equal(early.due, 300 + 2 * day)
  assert.equal('streak' in publicConcept(early), false)
})

test('help, luck and misses make a concept shaky and start the pauses over', () => {
  const solid = concept('a', { strength: 'solid', streak: 4, due: 50 * day })
  const now = 50 * day
  for (const how of [
    { ...well, hints: 1 },
    { ...well, guessed: true },
    { ...well, outcome: 'partly' as const },
  ]) {
    const c = practiced(solid, how, now)
    assert.deepEqual([c.strength, c.due], ['shaky', now + day])
    assert.equal(practiced(c, well, c.due).due, c.due + 2 * day)
  }
  const missed = practiced(solid, { ...well, outcome: 'wrong' }, now)
  assert.deepEqual([missed.strength, missed.due], ['shaky', now])
  assert.equal(solid.strength, 'solid')
})

test('overdue and shaky concepts come first', () => {
  const now = 10 * day
  const all = [
    concept('later', { due: 20 * day, strength: 'solid' }),
    concept('shaky-later', { due: 11 * day, strength: 'shaky' }),
    concept('due', { due: day }),
    concept('longer-due', { due: 0 }),
    concept('shaky-due', { due: 9 * day, strength: 'shaky' }),
  ]
  assert.deepEqual(ids(mostDue(all, now)), ['shaky-due', 'longer-due', 'due', 'shaky-later', 'later'])
})

test('a concept rests on landed ideas, past skipped ones, and on what it builds on', () => {
  const idea = (id: string, state: Idea['state'], needs: string[], builds?: string[]): Idea => ({
    id,
    title: id,
    claim: id,
    needs,
    state,
    ...(builds ? { builds } : {}),
  })
  const ideas = [
    idea('a', 'landed', []),
    idea('b', 'skipped', ['a'], ['old']),
    idea('c', 'skipped', ['b', 'a']),
    idea('d', 'landed', ['c', 'a'], ['old', 'gone']),
  ]
  const made = newConcept({ id: 'l', subject: 's', ideas }, ideas[3], (c) => c !== 'gone', 5)
  assert.deepEqual(made.needs.sort(), ['l:a', 'old'])
  assert.deepEqual([made.id, made.strength, made.due], ['l:d', 'new', 5 + day])
})

test('forgetting a concept joins the ones around it', () => {
  const all = [
    concept('a'),
    concept('b', { needs: ['a'] }),
    concept('c', { needs: ['b', 'a'] }),
    concept('d', { needs: ['b'] }),
  ]
  assert.deepEqual(
    reconnect(all, all[1]).map((c) => [c.id, c.needs]),
    [
      ['c', ['a']],
      ['d', ['a']],
    ],
  )
})

test('a plan sees at most 40 concepts, those it uses first, then its subject', () => {
  const all = Array.from({ length: 60 }, (_, i) =>
    concept('c' + i, { learned: i, subject: i % 2 ? 's' : 'other' }),
  )
  const idea: Idea = { id: 'x', title: 'x', claim: 'x', needs: [], builds: ['c0'], state: 'todo' }
  const seen = relevant({ subject: 's', ideas: [idea] }, all)
  assert.equal(seen.length, 40)
  assert.deepEqual(ids(seen.slice(0, 3)), ['c0', 'c59', 'c57'])
  assert.equal(seen.at(-1)!.subject, 'other')
})
