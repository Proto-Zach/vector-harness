import { strict as assert } from 'node:assert'
import test from 'node:test'
import { dietPhotos, photoPrompt } from './life/photos.js'
import type { Job } from './life/contract.js'
import type { JobContext } from './life/jobs.js'

const id = '3f0c6a52-9d0b-4c5e-8b53-0f1d2c3b4a59'
const image = 'data:image/jpeg;base64,AAAA'
function context(answers: (string | Error)[], photos: object[]) {
  const asked: unknown[][] = []
  const sent: any[] = []
  const ctx = {
    infer: async (...args: unknown[]) => {
      asked.push(args)
      const answer = answers.shift()!
      if (answer instanceof Error) throw answer
      return answer
    },
    pillar: async (path: string, input: any, schema: any) => {
      if (path === 'diet/looking') return schema.parse({ photo: photos.shift() ?? null })
      assert.equal(path, 'diet/seen')
      sent.push(input)
      return schema.parse({ ok: true })
    },
    step: (_: string, fn: () => unknown) => fn(),
  } as unknown as JobContext
  return { ctx, asked, sent }
}
const photo = { id, place: 'fridge', circled: true, image }

test('each photo goes to the model as a picture, and half an amount is dropped', async () => {
  const items = [
    { name: 'Eggs', amount: 6, unit: 'each' },
    { name: 'Milk', amount: 1, unit: null },
  ]
  const { ctx, asked, sent } = context(
    [JSON.stringify({ items, unsure: ['a jar'] }), '{"items":[]}'],
    [photo, photo],
  )
  assert.deepEqual(await dietPhotos.run({} as Job, ctx), { read: 2 })
  assert.equal(asked[0][3], image)
  assert.deepEqual(sent[0], {
    photo: id,
    items: [{ name: 'Eggs', amount: 6, unit: 'each' }, { name: 'Milk' }],
    unsure: ['a jar'],
  })
  assert.match(sent[1].problem, /no food/)
})

test('one photo no model can read does not hold up the rest, but a lost model does', async () => {
  const { ctx, sent } = context(['?', '?', '?', '{"items":[{"name":"Rice"}]}'], [photo, photo])
  await dietPhotos.run({} as Job, ctx)
  assert.match(sent[0].problem, /could not read/)
  assert.deepEqual(sent[1].items, [{ name: 'Rice' }])
  const lost = context([Error('Offline.')], [photo])
  await assert.rejects(async () => dietPhotos.run({} as Job, lost.ctx), /Offline/)
  assert.equal(lost.sent.length, 0)
})

test('the gray part is explained only when something was circled', () => {
  assert.match(photoPrompt('fridge', true), /someone else/)
  assert.doesNotMatch(photoPrompt('fridge', false), /someone else/)
})
