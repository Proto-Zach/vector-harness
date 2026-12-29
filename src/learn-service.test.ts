import { DatabaseSync } from 'node:sqlite'
import { strict as assert } from 'node:assert'
import test, { type TestContext } from 'node:test'
import { Learn } from './learn/service.js'
import type { Stored } from './learn/tutor.js'
import type { AnswerInput, LearnList, Lesson, Question } from './learn/types.js'
import { defaults, type Live, type Model } from './shared.js'

const fake: Model = { id: 'fake', provider: 'claude', label: 'Fake', model: 'x', vision: false, tools: false }
type Reply = string | Error | ((signal: AbortSignal) => Promise<string>)

function setup(t: TestContext, replies: Reply[] = [], db = new DatabaseSync(':memory:')) {
  if (!db.location()) t.after(() => db.isOpen && db.close())
  const events: (Live | null)[] = []
  const failures: unknown[] = []
  const prompts: string[] = []
  let used = 0
  const learn = new Learn(db, {
    infer: async (_m, _system, prompt, image, signal, delta, onUsage) => {
      assert.equal(image, undefined)
      prompts.push(prompt)
      const next = replies.shift()
      assert.ok(next !== undefined, 'an unexpected tutor call')
      if (next instanceof Error) throw next
      const text = typeof next === 'string' ? next : await next(signal)
      await null
      for (let i = 0; i < text.length; i += 5) delta(text.slice(i, i + 5))
      onUsage?.({ inputTokens: 1, outputTokens: 1 })
      return text
    },
    models: () => [fake, ...defaults],
    notify: (e) => events.push(e),
    usage: () => used++,
    failed: (e) => failures.push(e),
  })
  const get = async (lesson: string) => (await learn.handle('learnGet', { lesson })) as Lesson
  const idle = async () => {
    while (learn.busy()) await new Promise((r) => setTimeout(r, 2))
  }
  return {
    db,
    learn,
    events,
    failures,
    prompts,
    replies,
    used: () => used,
    get,
    idle,
    stored: (id: string): Stored =>
      JSON.parse(String(db.prepare('SELECT body FROM learn_lessons WHERE id=?').get(id)!.body)),
    create: async (extra: object = {}) => {
      const { id } = (await learn.handle('learnCreate', { goal: 'Learn X', model: 'fake', ...extra })) as {
        id: string
      }
      await idle()
      return id
    },
    run: async (op: string, data: object) => {
      await learn.handle(op, data)
      await idle()
    },
    // Answers the open question; 'right' and 'wrong' pick an option by its key.
    answer: async (id: string, how: 'right' | 'wrong' | AnswerInput, extra: AnswerInput = {}) => {
      const l: Stored = JSON.parse(
        String(db.prepare('SELECT body FROM learn_lessons WHERE id=?').get(id)!.body),
      )
      const q = l.entries.findLast((e): e is Question => e.type === 'question' && !e.answer && !e.skipped)!
      const answer =
        typeof how === 'object'
          ? how
          : { choice: q.options!.find((o) => (o.id === q.correct) === (how === 'right'))!.id, ...extra }
      await learn.handle('learnAnswer', { lesson: id, question: q.id, answer })
      await idle()
      return q
    },
  }
}

const ask = (name: string) =>
  `@@question choice\n${name}?\n@@option right\ngood ${name}\n@@option\nbad ${name}\n@@option\nworse ${name}\n@@why\nSECRET ${name}`
const openAsk = (name: string) => `@@question open\n${name}?\n@@why\nSECRET ${name}`
const plan =
  '@@known\nYou hold a little.\n@@idea two\ntitle: Two\nneeds: one\nclaim: Second.\n@@idea one\ntitle: One\nneeds: none\nclaim: First.'
const last = (l: Lesson) => l.entries.at(-1) as Question
const toPlan = ['@@title\nX in short\n' + ask('m1'), ask('m2'), plan]

async function teaching(t: TestContext, ...more: Reply[]) {
  const s = setup(t, [...toPlan, ask('p1'), ...more])
  const id = await s.create()
  await s.answer(id, 'right')
  await s.answer(id, 'wrong')
  await s.run('learnBegin', { lesson: id })
  return { ...s, id }
}

test('a lesson runs from the first question to the summary', async (t) => {
  const s = await teaching(
    t,
    '@@say\nExplaining one.\n' + ask('c1'),
    ask('p2'),
    '@@say\nExplaining two.\n' + ask('c2'),
    '@@landed yes\n@@say\nAll done.',
  )
  let l = await s.get(s.id)
  assert.equal(l.title, 'X in short')
  assert.equal(l.phase, 'teach')
  assert.deepEqual(
    l.ideas.map((i) => [i.id, i.state]),
    [
      ['one', 'current'],
      ['two', 'todo'],
    ],
  )
  await s.answer(s.id, 'wrong')
  l = await s.get(s.id)
  assert.equal(last(l).purpose, 'check')
  await s.answer(s.id, 'right')
  l = await s.get(s.id)
  assert.equal(last(l).purpose, 'predict')
  assert.equal(last(l).idea, 'two')
  assert.equal(l.done, 1)
  await s.answer(s.id, { dontKnow: true })
  await s.answer(s.id, 'right', { confidence: 'sure' })
  l = await s.get(s.id)
  assert.equal(l.phase, 'done')
  assert.equal(l.done, 2)
  assert.deepEqual(l.entries.at(-1)?.type === 'tutor' && (l.entries.at(-1) as any).text, 'All done.')
  assert.equal(l.error, undefined)
  assert.deepEqual(s.failures, [])
  assert.equal(s.used(), 8)
  assert.equal(s.replies.length, 0)
  // Prose was streamed; keys and options never were.
  const streamed = s.events.map((e) => e?.text ?? '').join('')
  assert.match(streamed, /Explaining one\..*Explaining two\..*All done\./)
  assert.doesNotMatch(streamed, /SECRET|good|bad|@@/)
})

test('an answer key never reaches the window before the answer', async (t) => {
  const s = setup(t, [ask('m1'), ask('m2')])
  const id = await s.create()
  const q = last(await s.get(id))
  assert.deepEqual(
    q.options!.map((o) => o.id),
    ['a', 'b', 'c'],
  )
  for (const key of ['correct', 'why', 'verdict']) assert.equal(key in q, false, key)
  assert.doesNotMatch(
    JSON.stringify([await s.get(id), await s.learn.handle('learnList', {}), s.events]),
    /SECRET/,
  )
  await s.answer(id, 'right')
  const l = await s.get(id)
  const done = l.entries[0] as Question
  assert.equal(done.verdict, 'right')
  assert.equal(done.why, 'SECRET m1')
  assert.ok(done.correct)
  assert.doesNotMatch(JSON.stringify(l), /SECRET m2/)
})

test('a missed check is repaired with a new check, and three misses ask for a smaller step', async (t) => {
  const repair = (n: number) => `@@landed no\n@@say\nAnother way ${n}.\n` + ask('r' + n)
  const s = await teaching(
    t,
    '@@say\nExplaining.\n' + ask('c1'),
    repair(1),
    repair(2),
    repair(3),
    '@@landed yes\n' + ask('p2'),
  )
  await s.answer(s.id, 'right')
  await s.answer(s.id, 'wrong', { thinking: 'I thought it was heavier' })
  let l = await s.get(s.id)
  assert.equal(last(l).purpose, 'check')
  assert.equal(l.ideas[0].state, 'current')
  assert.equal((l.entries.at(-2) as any).kind, 'repair')
  assert.match(s.prompts.at(-1)!, /I thought it was heavier/)
  assert.doesNotMatch(s.prompts.at(-1)!, /much smaller step/)
  await s.answer(s.id, 'wrong')
  await s.answer(s.id, 'wrong')
  assert.match(s.prompts.at(-1)!, /much smaller step/)
  await s.answer(s.id, 'right')
  l = await s.get(s.id)
  assert.equal(l.ideas[0].state, 'landed')
  assert.equal(last(l).idea, 'two')
})

test('the tutor may hold back a lucky right choice but cannot land a wrong one', async (t) => {
  const s = await teaching(
    t,
    '@@say\nExplaining.\n' + ask('c1'),
    '@@landed no\n@@say\nLet us be sure.\n' + ask('c2'),
    '@@landed yes\n' + ask('p2'),
    '@@landed no\n@@say\nNot yet.\n' + ask('c3'),
  )
  await s.answer(s.id, 'right')
  await s.answer(s.id, 'right', { confidence: 'guess' })
  assert.equal((await s.get(s.id)).ideas[0].state, 'current')
  await s.answer(s.id, 'wrong')
  assert.match(s.prompts.at(-1)!, /@@landed must be no/)
  assert.equal((await s.get(s.id)).ideas[0].state, 'current')
  assert.equal(last(await s.get(s.id)).prompt, 'c3?')
})

test('the tutor judges open answers, and "I don’t know" needs no judge', async (t) => {
  const s = setup(t, [openAsk('m1'), ask('m2'), '@@verdict partly\n' + openAsk('m2'), ask('m3')])
  const id = await s.create()
  await assert.rejects(s.answer(id, { text: '  ' }), /Write an answer/)
  await s.answer(id, { text: 'something', confidence: 'unsure' })
  let l = await s.get(id)
  // The first reply had no verdict, so it was sent back once.
  assert.equal(s.prompts.length, 3)
  assert.match(s.prompts[2], /@@verdict/)
  assert.equal((l.entries[0] as Question).verdict, 'partly')
  await s.answer(id, { dontKnow: true })
  l = await s.get(id)
  assert.equal((l.entries[1] as Question).verdict, 'wrong')
  assert.equal(last(l).prompt, 'm3?')
})

test('an unreadable reply is repaired once, then fails with a way to retry', async (t) => {
  const s = setup(t, ['What do you know?', ask('m1'), 'nope', 'still SECRET nope', ask('m2')])
  const id = await s.create()
  assert.equal(last(await s.get(id)).prompt, 'm1?')
  assert.match(s.prompts[1], /could not be used:\n- There was no @@question/)
  await s.answer(id, 'right')
  let l = await s.get(id)
  assert.match(l.error!, /could not be read/)
  assert.equal(l.working, false)
  assert.equal(s.failures.length, 1)
  assert.doesNotMatch(JSON.stringify(s.events) + l.error, /SECRET|nope/)
  await s.run('learnRetry', { lesson: id })
  l = await s.get(id)
  assert.equal(l.error, undefined)
  assert.equal(last(l).prompt, 'm2?')
  await assert.rejects(s.run('learnRetry', { lesson: id }), /nothing to try again/)
})

test('plans with a cycle or an unknown idea are sent back', async (t) => {
  const cycle = plan.replace('needs: none', 'needs: two')
  const s = setup(t, [ask('m1'), ask('m2'), cycle, plan, plan.replace('needs: one', 'needs: nine'), plan])
  const id = await s.create()
  await s.answer(id, 'right')
  await s.answer(id, 'right')
  assert.match(s.prompts.at(-1)!, /in a circle/)
  await s.run('learnAsk', { lesson: id, text: 'Shorter please' })
  assert.match(s.prompts.at(-2)!, /Shorter please/)
  assert.match(s.prompts.at(-1)!, /"nine", which is not in the plan/)
  const l = await s.get(id)
  assert.equal(l.phase, 'plan')
  assert.deepEqual(
    l.ideas.map((i) => i.id),
    ['one', 'two'],
  )
})

test('the questions stop at eight', async (t) => {
  const s = setup(t, [...Array.from({ length: 8 }, (_, i) => ask('m' + i)), plan])
  const id = await s.create()
  for (let i = 0; i < 8; i++) await s.answer(id, 'right')
  assert.match(s.prompts.at(-1)!, /The questions are over/)
  assert.equal((await s.get(id)).phase, 'plan')
})

test('skipping goes to the plan, then past ideas, then to the summary', async (t) => {
  const s = setup(t, [ask('m1'), plan, ask('p1'), ask('p2'), '@@say\nWhat you skipped rests on trust.'])
  const id = await s.create()
  await s.run('learnSkip', { lesson: id })
  let l = await s.get(id)
  assert.equal(l.phase, 'plan')
  assert.equal((l.entries[0] as Question).skipped, true)
  assert.equal('why' in l.entries[0], false)
  await assert.rejects(s.run('learnSkip', { lesson: id }), /nothing to skip/)
  await s.run('learnBegin', { lesson: id })
  await assert.rejects(s.run('learnBegin', { lesson: id }), /already started/)
  await s.run('learnSkip', { lesson: id })
  l = await s.get(id)
  assert.deepEqual(
    l.ideas.map((i) => i.state),
    ['skipped', 'current'],
  )
  await s.run('learnSkip', { lesson: id })
  l = await s.get(id)
  assert.equal(l.phase, 'done')
  assert.equal(l.done, 2)
})

test('asking something keeps the question open and does not advance', async (t) => {
  const s = await teaching(t, 'Plain words without a tag.', '@@say\nSure.\n' + ask('extra'))
  const before = last(await s.get(s.id))
  await s.run('learnAsk', { lesson: s.id, text: 'What is a wave?' })
  assert.doesNotMatch(s.prompts.at(-1)!, /SECRET p1|\(the right one\)[^]*Open question/)
  assert.doesNotMatch(s.prompts.at(-1)!.split('Open question:')[1], /the right one\)|SECRET/)
  await s.run('learnAsk', { lesson: s.id, text: 'And light?' })
  const l = await s.get(s.id)
  assert.deepEqual(
    l.entries.slice(-4).map((e) => e.type),
    ['learner', 'tutor', 'learner', 'tutor'],
  )
  assert.equal(l.ideas[0].state, 'current')
  assert.equal(l.entries.filter((e) => e.type === 'question' && !e.answer).length, 1)
  s.replies.push('@@say\nExplaining.\n' + ask('c1'))
  await s.learn.handle('learnAnswer', { lesson: s.id, question: before.id, answer: { choice: 'a' } })
  await s.idle()
  assert.equal(last(await s.get(s.id)).purpose, 'check')
})

test('stopping is not a failure, and the late reply is ignored', async (t) => {
  let release = (_: string) => {}
  // A provider that ignores the abort signal.
  const s = setup(t, [ask('m1'), () => new Promise<string>((r) => (release = r)), ask('again')])
  const id = await s.create()
  const q = last(await s.get(id))
  const send = () =>
    s.learn.handle('learnAnswer', { lesson: id, question: q.id, answer: { choice: 'a', thinking: 'mine' } })
  await send()
  assert.equal((await s.get(id)).working, true)
  await assert.rejects(send(), /already answered/)
  await assert.rejects(s.learn.handle('learnAsk', { lesson: id, text: 'Hi' }), /still working/)
  await s.learn.handle('learnStop', { lesson: id })
  assert.equal(s.learn.busy(), false)
  let l = await s.get(id)
  assert.match(l.error!, /^Stopped\./)
  assert.equal(l.working, false)
  release(ask('late'))
  await new Promise((r) => setTimeout(r, 5))
  assert.equal((await s.get(id)).entries.length, 1)
  // A note written now goes along with the interrupted step.
  await s.run('learnAsk', { lesson: id, text: 'Go easier' })
  l = await s.get(id)
  assert.equal(last(l).prompt, 'again?')
  assert.match(s.prompts.at(-1)!, /Go easier/)
  assert.deepEqual(s.failures, [])
  await assert.rejects(
    s.learn.handle('learnAnswer', { lesson: id, question: 'gone', answer: { dontKnow: true } }),
    /no longer open/,
  )
})

test('a provider failure keeps the input and can be retried with another model', async (t) => {
  const s = setup(t, [Error('Provider exited before finishing.'), ask('m1')])
  const id = await s.create()
  assert.match((await s.get(id)).error!, /Provider exited/)
  assert.equal(s.failures.length, 1)
  await assert.rejects(s.run('learnModel', { lesson: id, model: 'missing' }), /unavailable/)
  await s.run('learnModel', { lesson: id, model: 'fake' })
  await s.run('learnRename', { lesson: id, title: 'Mine' })
  await s.run('learnRetry', { lesson: id })
  assert.equal(last(await s.get(id)).prompt, 'm1?')
  assert.equal((await s.get(id)).title, 'Mine')
})

test('closing during a call leaves the lesson ready to retry', async (t) => {
  const hang = () => new Promise<string>(() => {})
  const s = setup(t, [ask('m1'), hang])
  const id = await s.create()
  const q = last(await s.get(id))
  await s.learn.handle('learnAnswer', { lesson: id, question: q.id, answer: { dontKnow: true } })
  s.learn.dispose()
  const again = setup(t, [ask('m2')], s.db)
  let l = await again.get(id)
  assert.equal(l.working, false)
  assert.match(l.error!, /Vector closed/)
  assert.equal((l.entries[0] as Question).answer?.dontKnow, true)
  await again.run('learnRetry', { lesson: id })
  l = await again.get(id)
  assert.equal(last(l).prompt, 'm2?')
})

test('subjects are shared by name and leave with their last lesson', async (t) => {
  const s = setup(t, [ask('a'), ask('b'), ask('c'), () => new Promise<string>(() => {})])
  const one = await s.create({ subjectName: 'Physics' })
  const two = await s.create({ subjectName: ' physics ' })
  await s.create()
  let list = (await s.learn.handle('learnList', {})) as LearnList
  assert.deepEqual(
    list.subjects.map((x) => x.name),
    ['Physics', 'General'],
  )
  await s.run('learnDelete', { lesson: one })
  await s.learn.handle('learnAsk', { lesson: two, text: 'Hm' })
  await s.learn.handle('learnDelete', { lesson: two })
  assert.equal(s.learn.busy(), false)
  list = (await s.learn.handle('learnList', {})) as LearnList
  assert.deepEqual(
    list.subjects.map((x) => x.name),
    ['General'],
  )
  assert.equal(list.lessons.length, 1)
  await assert.rejects(s.get(two), /no longer exists/)
  await assert.rejects(s.create({ subject: 'gone' }), /subject no longer exists/)
})

test('input is checked and limited', async (t) => {
  const s = setup(t)
  await assert.rejects(s.create({ goal: ' ' }), /Write what you want/)
  await assert.rejects(s.create({ goal: 'x'.repeat(4001) }), /under 4,000 characters/)
  await assert.rejects(s.learn.handle('learnAsk', { lesson: 'x', text: 'y'.repeat(8001) }), /under 8,000/)
  await assert.rejects(s.learn.handle('learnGet', null))
  await assert.rejects(s.learn.handle('learnDance', {}), /Unknown learn operation: learnDance/)
})

test('the offline demo teaches its whole lesson, with a repair and an aside', async (t) => {
  const s = setup(t)
  const id = await s.create({ model: 'demo', goal: 'Anything' })
  assert.match((await s.get(id)).title, /sky is blue/)
  await s.answer(id, 'right')
  await s.answer(id, { text: 'Many colors mixed together' })
  await s.run('learnAsk', { lesson: id, text: 'Why these?' })
  let l = await s.get(id)
  assert.equal(l.phase, 'plan')
  assert.equal((l.entries[1] as Question).verdict, 'right')
  await s.run('learnBegin', { lesson: id })
  for (let i = 0; i < 3; i++) {
    await s.answer(id, 'wrong')
    await s.run('learnAsk', { lesson: id, text: 'Hm?' })
    for (let miss = 0; miss < i; miss++) await s.answer(id, 'wrong')
    await s.answer(id, 'right', { confidence: 'guess' })
  }
  l = await s.get(id)
  assert.equal(l.error, undefined)
  assert.equal(l.phase, 'done')
  assert.equal(l.done, 3)
  assert.equal(l.entries.filter((e) => e.type === 'tutor' && e.kind === 'repair').length, 3)
  await s.run('learnAsk', { lesson: id, text: 'Thanks' })
  assert.equal((await s.get(id)).phase, 'done')
  assert.deepEqual(s.failures, [])
  const streamed = s.events.map((e) => e?.text ?? '').join('')
  assert.doesNotMatch(streamed, /@@|Filters only remove/)
})
