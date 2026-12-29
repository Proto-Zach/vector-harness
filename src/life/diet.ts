// Writes the week's dinner menu for the self-care site. The site says which
// evenings are free, what is in the pantry and what to avoid. It also checks the
// menu itself, so a menu that breaks a rule comes back with the reason.
import { z } from 'zod'
import type { Handler } from './jobs.js'

const day = z.iso.date()
const line = (max: number) => z.string().trim().min(1).max(max)
// Vector's copy of the two operations it uses. The original is lib/diet/contract.ts
// on the site. Change it there first.
export const brief = z.union([
  z.object({ off: z.string() }),
  z.object({
    startsOn: day,
    servings: z.number(),
    evenings: z.array(z.object({ day, weekday: z.string(), minutes: z.number() })).min(1),
    spares: z.number(),
    pantry: z.array(
      z.object({ name: z.string(), amount: z.string(), place: z.string(), daysLeft: z.number() }),
    ),
    avoid: z.array(z.string()),
    budget: z.number().nullable(),
    favorites: z.array(z.string()),
    recent: z.array(z.object({ title: z.string(), outcome: z.string() })),
    // Sites from before recipes could be saved leave these out.
    targets: z.object({ calories: z.number().nullable(), protein: z.number().nullable() }).optional(),
    saved: z
      .array(
        z.object({
          id: z.guid(),
          title: z.string(),
          minutes: z.number(),
          servings: z.number(),
          calories: z.number().optional(),
          protein: z.number().optional(),
          ingredients: z.array(z.string()),
        }),
      )
      .default([]),
  }),
])
type Week = Exclude<z.output<typeof brief>, { off: string }>
export const recipe = z.object({
  title: line(80),
  minutes: z.number().int().min(5).max(240),
  servings: z.number().int().min(1).max(12),
  ingredients: z
    .array(
      z
        .object({
          name: line(80),
          amount: z.number().positive().max(100_000).nullish(),
          unit: z.enum(['each', 'g', 'kg', 'oz', 'lb', 'ml', 'l', 'fl-oz', 'tsp', 'tbsp', 'cup']).nullish(),
          place: z.enum(['fridge', 'freezer', 'pantry']),
          keepDays: z.number().int().min(1).max(3650),
        })
        // "To taste" has neither. The site refuses one without the other.
        .transform(({ amount, unit, ...rest }) =>
          amount ? { ...rest, amount, unit: unit ?? 'each' } : rest,
        ),
    )
    .min(2)
    .max(25),
  steps: z.array(line(400)).min(1).max(15),
})
const dish = z.union([z.object({ saved: z.guid() }), recipe])
const menu = z.object({
  dinners: z
    .array(z.object({ day, recipe: dish }))
    .min(1)
    .max(7),
  spares: z.array(dish).max(4),
  prep: z.array(line(200)).max(8),
})

const system = `You plan home-cooked dinners for one household. You answer with one JSON object and nothing else.`
export function prompt(week: Week): string {
  const { startsOn: _, evenings, spares, ...rest } = week
  return `Write a dinner menu.

Facts, as data:
${JSON.stringify({ evenings, ...rest }, null, 1)}

Rules:
- One dinner for each evening, using its "day". "minutes" is the most that dinner may take from start to plate, so count honestly.
- ${spares} spare dinners as well. Any of them may replace any dinner, so each must fit the shortest evening.
- Never use anything in "avoid", nor anything that usually contains it. Treat each entry as an allergy.
- Use up what is in the pantry, soonest "daysLeft" first, and call it by exactly the same name as there.
- Share fresh ingredients between dinners so that little is left over. "budget" is dollars for the whole shop; null means no limit.
- Food that spoils soonest goes on the earliest evenings.
- Vary the main ingredient and the style. You may bring back a favorite, but nothing from "recent" that is not one. An outcome of "out" or "skipped" says little about the dish. "turned down" means this week's menu was just refused: never repeat those, and pick clearly different dishes.
- "saved" are recipes this household chose. Use them first where they fit the evening, the pantry and the variety, about half the dinners when there are enough. Give one as {"saved":"its id"} in place of a recipe, and don't write it out or change it.
- "targets" is what one portion of dinner should bring, on average over the week. Build the dinners you write around enough lean protein to come close, with real portions. null or absent means no target.
- Real food that is satisfying after training and simple to cook well. Each recipe serves "servings".
- Name ingredients as a grocery store does, without brands or preparation: "Yellow onion", not "1 onion, diced".
- Weigh meat, rice, pasta and cheese in lb or oz, count whole vegetables and eggs as each, and measure liquids and spices in cup, tbsp or tsp. Leave amount and unit out for "to taste".
- "keepDays" is how long it keeps at home, unopened, in its "place".
- Steps are short, in order, with times and heat.
- "prep": up to 4 things worth doing ahead on the day the groceries arrive, which is the first day listed or earlier.

Shape:
{"dinners":[{"day":"YYYY-MM-DD","recipe":{"title":"","minutes":20,"servings":${week.servings},"ingredients":[{"name":"","amount":1,"unit":"lb","place":"fridge","keepDays":3}],"steps":[""]}}],"spares":[{"title":"","minutes":20,"servings":${week.servings},"ingredients":[],"steps":[]}],"prep":[""]}
unit is one of each, g, kg, oz, lb, ml, l, fl-oz, tsp, tbsp, cup. place is fridge, freezer or pantry.`
}
// The menu in a model's answer, or an error that says what to fix.
export function read(text: string, week: Week): z.output<typeof menu> {
  let data: unknown
  try {
    data = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
  } catch {
    throw Error('That was not one complete JSON object.')
  }
  const result = menu.safeParse(data)
  if (!result.success) {
    const { path, message } = result.error.issues[0]
    throw Error(`${path.join('.')}: ${message}`)
  }
  const days = result.data.dinners.map((d) => d.day)
  const wanted = week.evenings.map((e) => e.day)
  if (days.length !== wanted.length || wanted.some((d) => !days.includes(d)))
    throw Error(`There must be one dinner for each of ${wanted.join(', ')}.`)
  const shortest = Math.min(...week.evenings.map((e) => e.minutes))
  const dishes = [...result.data.dinners.map((d) => d.recipe), ...result.data.spares]
  const unknown = dishes.find((d) => 'saved' in d && !week.saved.some((s) => s.id === d.saved))
  if (unknown && 'saved' in unknown) throw Error(`There is no saved recipe ${unknown.saved}.`)
  const spares = result.data.spares.map((s) => ('saved' in s ? week.saved.find((x) => x.id === s.saved)! : s))
  const slow = spares.find((s) => s.minutes > shortest)
  if (slow) throw Error(`The spare “${slow.title}” takes ${slow.minutes} minutes; ${shortest} is the most.`)
  return result.data
}

export const dietMenu: Handler = {
  async run(_job, { step, infer, pillar }) {
    const week = await step('brief', () => pillar('diet/brief', {}, brief))
    if ('off' in week) return { skipped: week.off }
    const ask = prompt(week)
    let problem = ''
    let last = ''
    for (let n = 1; n <= 3; n++) {
      const text = await step(`write-${n}`, () =>
        infer(
          system,
          problem
            ? `${ask}\n\nYour last answer was refused: ${problem}\nFix that and answer again in full. Your last answer:\n${last}`
            : ask,
        ),
      )
      last = text
      try {
        await pillar(
          'diet/draft',
          { startsOn: week.startsOn, ...read(text, week) },
          z.object({ menu: z.guid() }),
        )
        return { planned: week.evenings.length }
      } catch (error) {
        // Only a definite no is worth another try at writing. When the site can't be
        // reached, the job fails and comes back later with this same menu.
        const { definite, message } = error as Error & { definite?: boolean }
        if (definite === false) throw error
        problem = message
      }
    }
    throw Error('No menu passed the checks. The last problem: ' + problem)
  },
}
