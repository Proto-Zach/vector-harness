import test from 'node:test'
import assert from 'node:assert/strict'
import { reviewGuidance, smallest, tier } from './team-models.js'
import type { Project } from './shared.js'

test('model sizes come from the name', () => {
  assert.equal(tier('claude:haiku'), 'small')
  assert.equal(tier('claude:sonnet'), 'standard')
  assert.equal(tier('claude:opus'), 'large')
  assert.equal(tier('claude'), 'standard')
  assert.equal(tier('codex'), 'standard')
  assert.equal(tier('codex:gpt-5.1-codex-mini'), 'small')
  assert.equal(tier('codex:gpt-5.1-codex-max'), 'large')
  assert.equal(tier('codex:gpt-5.2'), 'standard')
  assert.equal(tier('ollama:qwen3:32b'), 'small')
})

test('the smallest teammate wins, team order breaks ties', () => {
  assert.equal(smallest(['claude:opus', 'codex', 'claude:haiku', 'codex:gpt-5.1-codex-mini']), 'claude:haiku')
  assert.equal(smallest(['claude:opus', 'codex', 'claude']), 'codex')
  assert.equal(smallest([]), undefined)
})

test('cross-provider review is opt-in beyond risky changes', () => {
  const p = {} as Project
  assert.match(reviewGuidance(p, 2), /only for risky or large changes.*different provider/)
  assert.match(
    reviewGuidance({ ...p, review: 'always' }, 2),
    /When a worker changes files.*different provider/,
  )
  assert.doesNotMatch(reviewGuidance({ ...p, review: 'always' }, 1), /different provider/)
  assert.match(reviewGuidance({ ...p, review: 'off' }, 2), /unless the user asks/)
})
