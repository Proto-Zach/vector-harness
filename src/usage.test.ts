import assert from 'node:assert/strict'
import test from 'node:test'
import { codexWindows, claudeWindows, responseTokens } from './usage.js'

test('Codex prefers one default bucket, converts epoch seconds, and handles a weekly-only plan', () => {
  const weekly = { usedPercent: 22, windowDurationMins: 10080, resetsAt: 1800000000 }
  const snapshot = {
    accountId: 'omit',
    rateLimits: { primary: weekly },
    rateLimitsByLimitId: { codex: { primary: weekly, secondary: null, credits: { balance: 300 } } },
  }
  assert.deepEqual(codexWindows(snapshot), [{ label: '7-day', usedPercent: 22, resetsAt: 1800000000000 }])
  assert.deepEqual(
    codexWindows({
      rateLimits: {
        primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: null },
        secondary: { usedPercent: 100, windowDurationMins: null },
      },
    }),
    [
      { label: '5-hour', usedPercent: 0 },
      { label: 'Secondary', usedPercent: 100 },
    ],
  )
})

test('Claude plan control reads expose only known windows, preserving fractional percentages', () => {
  const result = {
    session: { total_cost_usd: 123 },
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 1, utilization_precise: 0.8, resets_at: '2027-01-15T08:00:00+00:00' },
      seven_day: { utilization: 13, utilization_precise: null, resets_at: 'invalid' },
      seven_day_opus: null,
      seven_day_sonnet: { utilization: 10, resets_at: null },
      extra_usage: { utilization: 53, is_enabled: true, used_credits: 350 },
    },
  }
  assert.deepEqual(claudeWindows(result), [
    { label: '5-hour', usedPercent: 0.8, resetsAt: Date.UTC(2027, 0, 15, 8) },
    { label: '7-day', usedPercent: 13 },
    { label: '7-day · Sonnet', usedPercent: 10 },
  ])
  assert.deepEqual(claudeWindows({ ...result, rate_limits_available: false }), [])
})

test('absent or malformed telemetry is never reported as zero', () => {
  for (const value of [undefined, null, {}, '11', false, Number.NaN, Infinity, -1, 101]) {
    assert.deepEqual(
      claudeWindows({ rate_limits_available: true, rate_limits: { five_hour: { utilization: value } } }),
      [],
    )
    assert.deepEqual(codexWindows({ rateLimits: { primary: { usedPercent: value } } }), [])
  }
  assert.equal(responseTokens('codex', { inputTokens: 8.4, outputTokens: -1 }), undefined)
  assert.equal(responseTokens('claude', { output_tokens: 'not available' }), undefined)
})

test('token counts include each cache component once and exclude billing fields', () => {
  assert.deepEqual(
    responseTokens('claude', {
      input_tokens: 10,
      cache_read_input_tokens: 20,
      cache_creation_input_tokens: 30,
      output_tokens: 40,
      cache_creation: { ephemeral_5m_input_tokens: 30 },
      total_cost_usd: 0.5,
    }),
    { inputTokens: 60, outputTokens: 40, cacheReadTokens: 20, cacheWriteTokens: 30 },
  )
  assert.deepEqual(
    responseTokens('codex', {
      inputTokens: 60,
      cachedInputTokens: 20,
      cacheWriteInputTokens: 30,
      outputTokens: 40,
      reasoningOutputTokens: 19,
    }),
    { inputTokens: 60, outputTokens: 40, cacheReadTokens: 20 },
  )
})
