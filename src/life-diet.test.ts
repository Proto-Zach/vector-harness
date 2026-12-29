import { strict as assert } from 'node:assert'
import test from 'node:test'
import { brief, dietMenu, prompt, read } from './life/diet.js'
import type { Job } from './life/contract.js'
import type { JobContext } from './life/jobs.js'

const week = {
  startsOn: '2027-01-10',
  servings: 2,
  spares: 1,
  evenings: [
    { day: '2027-01-11', weekday: 'Monday', minutes: 45 },
    { day: '2027-01-12', weekday: 'Tuesday', minutes: 20 },
  ],
  pantry: [{ name: 'Rice', amount: '2 lb', place: 'pantry', daysLeft: 90 }],
  avoid: ['shellfish'],
  budget: 80,
  favorites: [],
  recent: [],
}
const dish = (title: string, minutes = 20) => ({
  title,
  minutes,
  servings: 2,
  ingredients: [
    { name: 'Rice', amount: 1, unit: 'cup', place: 'pantry', keepDays: 300 },
    { name: 'Salt', amount: null, unit: 'tsp', place: 'pantry', keepDays: 900 },
  ],
  steps: ['Cook it.'],
})
const good = {
  dinners: week.evenings.map((e, n) => ({ day: e.day, recipe: dish('Dish ' + n) })),
  spares: [dish('Spare')],
  prep: [],
}
const parsed = brief.parse(week) as Parameters<typeof read>[1]

function context(answers: string[], site: (input: any) => unknown, saved = new Map<string, unknown>()) {
  const asked: string[] = []
  const sent: any[] = []
  const ctx = {
    signal: new AbortController().signal,
    infer: async (_: string, text: string) => {
      asked.push(text)
      return answers.shift()!
    },
    pillar: async (path: string, input: unknown, schema: any) => {
      if (path === 'diet/brief') return schema.parse(week)
      sent.push(input)
      return schema.parse(await site(input))
    },
    step: async (name: string, fn: () => unknown) => {
      if (!saved.has(name)) saved.set(name, await fn())
      return saved.get(name)
    },
  } as unknown as JobContext
  return { ctx, asked, sent, saved }
}
const ok = () => ({ menu: '3f0c6a52-9d0b-4c5e-8b53-0f1d2c3b4a59' })
const refusal = (message: string, definite: boolean) => Object.assign(Error(message), { definite })

test('a menu is read out of whatever surrounds it, and a wrong one says what is wrong', () => {
  const menu = read('Here you go:\n```json\n' + JSON.stringify(good) + '\n```', parsed)
  const first = menu.dinners[0].recipe
  assert('ingredients' in first)
  assert.deepEqual(first.ingredients[1], { name: 'Salt', place: 'pantry', keepDays: 900 })
  assert.throws(() => read('Sorry, no.', parsed), /not one complete JSON/)
  assert.throws(() => read(JSON.stringify({ ...good, dinners: [good.dinners[0]] }), parsed), /2027-01-12/)
  assert.throws(
    () => read(JSON.stringify({ ...good, spares: [dish('Roast', 40)] }), parsed),
    /40 minutes; 20/,
  )
  assert.match(prompt(parsed), /shellfish/)
})

test('a refused menu is written again with the reason', async () => {
  let n = 0
  const c = context([JSON.stringify(good), 'nonsense', JSON.stringify(good)], () => {
    if (!n++) throw refusal('“Dish 0” has shrimp.', true)
    return ok()
  })
  assert.deepEqual(await dietMenu.run({} as Job, c.ctx), { planned: 2 })
  assert.equal(c.asked.length, 3)
  assert.match(c.asked[1], /has shrimp/)
  assert.match(c.asked[2], /not one complete JSON/)
  assert.equal(c.sent[0].startsOn, '2027-01-10')
})

test('when the site is away the job fails, and the next run sends the same menu without a new model call', async () => {
  const first = context([JSON.stringify(good)], () => {
    throw refusal('Your site can’t be reached.', false)
  })
  await assert.rejects(async () => dietMenu.run({} as Job, first.ctx), /can’t be reached/)
  const second = context([], ok, first.saved)
  assert.deepEqual(await dietMenu.run({} as Job, second.ctx), { planned: 2 })
  assert.equal(second.asked.length, 0)
})

test('three bad menus end the job, and a site that is switched off costs nothing', async () => {
  const c = context(['a', 'b', 'c'], ok)
  await assert.rejects(async () => dietMenu.run({} as Job, c.ctx), /No menu passed/)
  const off = context([], ok)
  off.ctx.pillar = (async () => ({ off: 'Dinner planning is switched off.' })) as JobContext['pillar']
  assert.deepEqual(await dietMenu.run({} as Job, off.ctx), { skipped: 'Dinner planning is switched off.' })
  assert.equal(off.asked.length, 0)
})

test('a saved recipe is named by its id, and only one from the list that fits', () => {
  const saved = { id: ok().menu, title: 'Turkey mac', minutes: 25, servings: 4, ingredients: ['Turkey'] }
  const own = brief.parse({
    ...week,
    saved: [saved],
    targets: { calories: 800, protein: null },
  }) as typeof parsed
  assert.match(prompt(own), /Turkey mac/)
  const first = { ...good.dinners[0], recipe: { saved: saved.id } }
  const menu = { ...good, dinners: [first, good.dinners[1]] }
  assert.deepEqual(read(JSON.stringify(menu), own).dinners[0].recipe, { saved: saved.id })
  assert.throws(() => read(JSON.stringify(menu), parsed), /no saved recipe/)
  assert.throws(() => read(JSON.stringify({ ...good, spares: [{ saved: saved.id }] }), own), /25 minutes; 20/)
})
