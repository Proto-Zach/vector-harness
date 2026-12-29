import { strict as assert } from 'node:assert'
import test from 'node:test'
import type { Job } from './life/contract.js'
import { handlers, type JobContext } from './life/jobs.js'
import { parse } from './life/social.js'

const event = (id: string, title: string) => ({
  id,
  title,
  when: 'Tuesday 19:00',
  place: '',
  topics: [],
  repeats: true,
  about: '',
})
const job = {
  payload: {
    events: [event('a', 'Board games'), event('b', 'Last day to pay')],
    likes: ['games'],
    dislikes: [],
    goBack: [],
    step: 1,
    lean: 'quiet',
    home: { area: 'Sampleville', minutes: 20 },
  },
} as unknown as Job
const context = (infer: JobContext['infer']) =>
  ({ infer, step: (_: string, fn: () => unknown) => fn() }) as unknown as JobContext

test('it ranks the events the site sent, and only those', async () => {
  let asked = ''
  const result = await handlers['social.rank'].run(
    job,
    context(async (_, prompt) => {
      asked = prompt
      return '```json\n{"order":["a","b","made-up","a"],"skip":["b"],"why":{"a":"Easy to join.","made-up":"x"}}\n```'
    }),
  )
  assert.deepEqual(result, { order: ['a'], skip: ['b'], why: { a: 'Easy to join.' } })
  assert(asked.includes('Board games') && asked.includes('games'))
  assert(asked.includes('Sampleville') && asked.includes('20 minute'))
})

test('an answer that is no use fails the job, so it is tried again', async () => {
  for (const text of ['Sorry, I can’t.', '{"order":"a"}', '{"order":["zzz"]}'])
    await assert.rejects(async () =>
      handlers['social.rank'].run(
        job,
        context(async () => text),
      ),
    )
  assert.throws(() => parse('', ['a']))
})
