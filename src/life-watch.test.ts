import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { Job } from './life/contract.js'
import { handlers, type JobContext } from './life/jobs.js'
import { parse } from './life/watch.js'

const milk = randomUUID()
const job = {
  id: randomUUID(),
  payload: { question: 'did I get milk', todos: [{ id: milk, title: 'Milk' }] },
} as unknown as Job
type Fakes = { infer: JobContext['infer']; done?: (input: any) => string[]; signal?: AbortSignal }
const ask = ({ infer, done, signal }: Fakes) =>
  handlers['watch.ask'].run(job, {
    infer,
    signal: signal ?? new AbortController().signal,
    step: (_: string, fn: () => unknown) => fn(),
    pillar: async (path: string, input: unknown) => {
      assert.equal(path, 'watch/done')
      return { problems: done?.(input) ?? assert.fail('no change was asked for') }
    },
  } as unknown as JobContext)

test('it answers from what the site sent, and changes nothing unasked', async () => {
  let asked = ''
  const result = await ask({
    infer: async (_, prompt) => ((asked = prompt), 'Sure: {"answer":"Not yet, it is still on your list."}'),
  })
  assert.deepEqual(result, { answer: 'Not yet, it is still on your list.' })
  assert(asked.includes(milk) && asked.endsWith('did I get milk'))
})

test('a change goes to the site, and what fails is said', async () => {
  const infer = async () => JSON.stringify({ answer: 'Ticked off.', changes: [{ do: 'tick', id: milk }] })
  const seen: unknown[] = []
  assert.deepEqual(await ask({ infer, done: (input) => (seen.push(input), []) }), { answer: 'Ticked off.' })
  assert.deepEqual(seen, [{ job: job.id, changes: [{ do: 'tick', id: milk }] }])
  const failed = await ask({ infer, done: () => ['That one is no longer on the list.'] })
  assert.match((failed as { answer: string }).answer, /no longer on the list/)
})

test('trouble is an answer too, except quitting and a lost connection', async () => {
  for (const infer of [async () => 'no idea', async () => '{"answer":"x","changes":[{"do":"delete"}]}'])
    assert.match(((await ask({ infer })) as { answer: string }).answer, /Ask again/)
  const limited = await ask({ infer: () => Promise.reject(Error('You hit your usage limit.')) })
  assert.match((limited as { answer: string }).answer, /usage limit/)
  await assert.rejects(
    ask({ infer: () => Promise.reject(Object.assign(Error('offline'), { definite: false })) }),
  )
  const quit = new AbortController()
  quit.abort(Error('quitting'))
  await assert.rejects(ask({ infer: () => Promise.reject(Error('cut')), signal: quit.signal }), /quitting/)
  assert.throws(() => parse('{"answer":""}'))
})
