import type { Project } from './shared.js'

// Worker model defaults. Most delegated jobs are simple (look something up,
// rename, write a test, summarise a file), and a small model does them for a
// fraction of the tokens. The coordinator sees each teammate's size and is
// told to pick the smallest one that can do the job; a job that names no
// model gets the smallest teammate.

export type Tier = 'small' | 'standard' | 'large'

// Sizes come from the model name, because neither provider reports one.
// Local Ollama models count as small: they cost no subscription tokens and
// are usually far weaker than the cloud models.
export function tier(id: string): Tier {
  const [provider] = id.split(/[:/]/)
  const name = id.slice(provider.length + 1).toLowerCase()
  if (provider === 'ollama') return 'small'
  if (/haiku|mini|nano|flash|lite|small/.test(name)) return 'small'
  if (/opus|max|\bpro\b|ultra/.test(name)) return 'large'
  return 'standard'
}

const rank: Record<Tier, number> = { small: 0, standard: 1, large: 2 }

// The team's smallest model, keeping the user's team order on ties.
export function smallest(team: string[]) {
  return team.reduce<string | undefined>(
    (best, id) => (best === undefined || rank[tier(id)] < rank[tier(best)] ? id : best),
    undefined,
  )
}

// Team IDs with their sizes, as the coordinator reads them.
export function describeTeam(team: string[]) {
  return team.map((id) => id + ' (' + tier(id) + ')').join(', ')
}

// When the coordinator should have one worker's changes reviewed by another.
// Reviewing every change doubles the tokens for little gain, so by default
// only risky or large changes get a review.
export type ReviewPolicy = NonNullable<Project['review']>
export const reviewPolicies: { id: ReviewPolicy; label: string }[] = [
  { id: 'risky', label: 'Only risky or large changes' },
  { id: 'always', label: 'Every change' },
  { id: 'off', label: 'Only when I ask' },
]
export const reviewPolicy = (p: Project): ReviewPolicy => p.review ?? 'risky'

export function reviewGuidance(p: Project, providers: number) {
  const other = providers > 1 ? ' from a different provider' : ''
  switch (reviewPolicy(p)) {
    case 'always':
      return (
        'When a worker changes files, have a teammate' +
        other +
        ' review them with a review job before you finish.'
      )
    case 'off':
      return 'Do not start review jobs unless the user asks for a review.'
    default:
      return (
        'Start a review job only for risky or large changes: security, credentials or permissions, deleting or migrating data, payments, concurrency, public interfaces, or roughly 200+ changed lines across several files. Skip review for docs, tests, comments and small fixes. When you do review, use a teammate' +
        other +
        '.'
      )
  }
}

export const modelGuidance =
  'Pick the smallest teammate that can do each job: small for lookups, summaries, renames, small edits and running tests; standard for ordinary features and fixes; large only for hard design or debugging. Omit model to get the smallest teammate.'
