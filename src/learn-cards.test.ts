import { strict as assert } from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { graded, newEase, pause } from './learn/cards.js'
import { conceptId, day } from './learn/concepts.js'
import { Learn } from './learn/service.js'
import type { Stored } from './learn/tutor.js'
import type { Card, KnowledgeMap, LearnList, Lesson } from './learn/types.js'

const card: Card = {
  id: 'c',
  subject: 's',
  front: 'Q',
  back: 'A',
  added: 0,
  due: 0,
  interval: 0,
  ease: newEase,
}

test('a remembered card stays away longer each time', () => {
  let c = card
  const intervals: number[] = []
  for (let i = 0; i < 9; i++) intervals.push((c = graded(c, 'good', c.due)).interval)
  assert.deepEqual(intervals.slice(0, 4), [2, 5, 13, 33])
  assert.equal(intervals.at(-1), 365)
  assert.equal(graded(card, 'good', 1000).due, 1000 + 2 * day)
  assert.ok(
    graded({ ...card, interval: 10 }, 'hard', 0).interval <
      graded({ ...card, interval: 10 }, 'good', 0).interval,
  )
  assert.ok(
    graded({ ...card, interval: 10 }, 'easy', 0).interval >
      graded({ ...card, interval: 10 }, 'good', 0).interval,
  )
  // Even a hard card moves on by a day.
  assert.equal(graded({ ...card, interval: 1 }, 'hard', 0).interval, 2)
})

test('a forgotten card starts over and grows more slowly', () => {
  let c = graded({ ...card, interval: 40 }, 'again', 0)
  assert.equal(c.interval, 0)
  assert.equal(c.due, 10 * 60 * 1000)
  for (let i = 0; i < 20; i++) c = graded(c, 'again', 0)
  assert.equal(c.ease, 1.3)
})

test('the buttons say when a card comes back', () => {
  assert.equal(pause(card, 'again'), '10 min')
  assert.equal(pause(card, 'hard'), '1 day')
  assert.equal(pause(card, 'good'), '2 days')
  assert.equal(pause({ ...card, interval: 20 }, 'good'), '2 months')
  assert.equal(pause({ ...card, interval: 300 }, 'good'), '1 year')
})

const pair = (idea: string, front: string) => `@@card ${idea}\n${front}\n@@back\nBecause ${front}`

// A finished lesson with two learned ideas and a skipped one.
async function setup(t: TestContext, replies: string[]) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const prompts: string[] = []
  const opts = {
    infer: async (_m: unknown, _s: unknown, prompt: string) => {
      prompts.push(prompt)
      return replies.shift() ?? assert.fail('an unexpected tutor call')
    },
    models: () => [
      { id: 'm', provider: 'claude' as const, label: 'M', model: 'x', vision: false, tools: false },
    ],
    notify() {},
    usage() {},
    now: () => 1000,
  }
  new Learn(db, opts)
  const idea = (id: string, state: 'landed' | 'skipped') => ({
    id,
    title: id.toUpperCase(),
    claim: `Claim ${id}.`,
    needs: [],
    state,
  })
  // Without a kind, opening the database puts its ideas on the map.
  const lesson: Omit<Stored, 'kind'> = {
    id: 'l',
    subject: 's',
    title: 'T',
    titled: true,
    phase: 'done',
    working: false,
    goal: 'G',
    model: 'm',
    ideas: [idea('one', 'landed'), idea('two', 'landed'), idea('three', 'skipped')],
    entries: [{ type: 'tutor', id: 'e', at: 0, kind: 'summary', text: 'Bye.' }],
    misses: {},
    created: 0,
    updated: 0,
  }
  db.prepare('INSERT INTO learn_subjects VALUES(?,?)').run('s', 'Physics')
  db.prepare('INSERT INTO learn_lessons VALUES(?,?,?,?)').run('l', 's', 0, JSON.stringify(lesson))
  const learn = new Learn(db, opts)
  const run = async (op: string, data: object = {}) => {
    const result = await learn.handle(op, data)
    while (learn.busy()) await new Promise((r) => setTimeout(r, 2))
    return result
  }
  return { run, prompts, cards: async () => (await run('learnCards')) as Card[] }
}

test('the tutor writes cards for learned ideas, once', async (t) => {
  const s = await setup(t, [[pair('one', 'Q1'), pair('one', 'Q2'), pair('two', 'Q3')].join('\n')])
  await s.run('learnMakeCards', { lesson: 'l' })
  const l = (await s.run('learnGet', { lesson: 'l' })) as Lesson
  assert.equal(l.error, undefined)
  assert.equal(l.phase, 'done')
  assert.equal(l.entries.length, 1)
  assert.equal('cards' in l, false)
  assert.match(s.prompts[0], /"ONE" \(id: one\)/)
  assert.equal(s.prompts[0].includes('"THREE" (id: three)'), false)
  const cards = await s.cards()
  assert.deepEqual(
    cards.map((c) => [c.front, c.back, c.concept, c.subject, c.due]),
    [
      ['Q1', 'Because Q1', conceptId('l', 'one'), 's', 1000],
      ['Q2', 'Because Q2', conceptId('l', 'one'), 's', 1000],
      ['Q3', 'Because Q3', conceptId('l', 'two'), 's', 1000],
    ],
  )
  await assert.rejects(s.run('learnMakeCards', { lesson: 'l' }), /no learned idea left/)
})

test('unusable cards get one correction, and a failure can be tried again', async (t) => {
  const bad = [pair('one', 'Q1'), pair('three', 'Q2'), '@@card two\nNo back'].join('\n')
  const s = await setup(t, [bad, bad, [pair('one', 'Q1'), pair('two', 'Q2')].join('\n')])
  await s.run('learnMakeCards', { lesson: 'l' })
  assert.match(s.prompts[1], /is for "three", which is not one of the ideas/)
  assert.match(s.prompts[1], /"No back" needs both/)
  assert.ok(((await s.run('learnGet', { lesson: 'l' })) as Lesson).error)
  assert.equal((await s.cards()).length, 0)
  await s.run('learnRetry', { lesson: 'l' })
  assert.equal((await s.cards()).length, 2)
})

test('cards are added, changed, graded and deleted by the learner', async (t) => {
  const s = await setup(t, [])
  await assert.rejects(s.run('learnSaveCard', { front: ' ', back: 'A' }), /Write a question first/)
  await assert.rejects(s.run('learnSaveCard', { subject: 'gone', front: 'Q', back: 'A' }), /no longer exists/)
  await s.run('learnSaveCard', { front: 'Q', back: 'A' })
  const [c] = await s.cards()
  await s.run('learnGrade', { card: c.id, grade: 'good' })
  await s.run('learnSaveCard', { card: c.id, front: 'Q better', back: 'A' })
  const [changed] = await s.cards()
  assert.deepEqual([changed.front, changed.interval, changed.due], ['Q better', 2, 1000 + 2 * day])
  await assert.rejects(s.run('learnGrade', { card: c.id, grade: 'perfect' }))
  const names = async () => ((await s.run('learnList')) as LearnList).subjects.map((x) => x.name)
  assert.deepEqual(await names(), ['Physics', 'General'])
  await s.run('learnDropCard', { card: c.id })
  assert.deepEqual(await names(), ['Physics'])
  await assert.rejects(s.run('learnGrade', { card: c.id, grade: 'good' }), /no longer exists/)
})

test('cards outlive their lesson but not their idea', async (t) => {
  const s = await setup(t, [[pair('one', 'Q1'), pair('two', 'Q2')].join('\n')])
  await s.run('learnMakeCards', { lesson: 'l' })
  await s.run('learnDelete', { lesson: 'l' })
  assert.equal((await s.cards()).length, 2)
  const { concepts } = (await s.run('learnMap')) as KnowledgeMap
  for (const { id } of concepts.filter((c) => c.title === 'ONE')) await s.run('learnForget', { concept: id })
  assert.deepEqual(
    (await s.cards()).map((c) => c.front),
    ['Q2'],
  )
})
