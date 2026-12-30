// The background jobs Vector can do for the site, by kind. A pillar adds its
// handler to `handlers`; service.ts claims, runs and reports. docs/LIFE.md has
// the rules a handler must follow to survive a restart.
import type { z } from 'zod'
import type { Input, Job, Op, Output } from './contract.js'
import { dietMenu } from './diet.js'
import { dietPhotos } from './photos.js'
import { dietEstimate, dietFoods, dietInbox } from './recipes.js'
import { rankEvents } from './social.js'
import { answerWatch } from './watch.js'

export type JobContext = {
  // Aborts when Vector quits, or 18 minutes after the job was claimed.
  signal: AbortSignal
  // Asks a model, without tools. Uses the first available one unless told. An
  // image is a JPEG or PNG data URL, and goes to a model that can see.
  infer: (system: string, prompt: string, model?: string, image?: string) => Promise<string>
  call: <K extends Exclude<Op, 'claim' | 'finish'>>(op: K, input: Input<K>) => Promise<Output<K>>
  // The same for a pillar's own address on the site: 'diet/pantry' is /api/diet/pantry.
  pillar: <T>(path: string, input: unknown, schema: z.ZodType<T>) => Promise<T>
  // Runs fn once per job and name, and saves what it returns (as JSON). When
  // the job runs again, the saved value comes back instead.
  step: <T>(name: string, fn: () => T | Promise<T>) => Promise<T>
}
// What run returns goes to the site as the job's result. If it throws, the site
// gets the message and decides whether to offer the job again.
export type Handler = { run: (job: Job, ctx: JobContext) => Promise<Record<string, unknown> | void> }

export const handlers: Record<string, Handler> = {
  'diet.menu': dietMenu,
  'diet.inbox': dietInbox,
  'diet.foods': dietFoods,
  'diet.estimate': dietEstimate,
  'diet.photos': dietPhotos,
  'social.rank': rankEvents,
  'watch.ask': answerWatch,
}
