import test from 'node:test'
import assert from 'node:assert/strict'
import { lookVars } from './look.js'

test("Work and Learn take the site's saved colors, and keep their own without them", () => {
  const saved = JSON.stringify({
    version: 1,
    areas: {
      work: { '--text': '#fff', '--bg': '#123', 'color-scheme': 'dark', background: 'red', '--x': 4 },
    },
  })
  const vars = lookVars(saved, 'work')
  assert.equal(vars['--bg'], '#123')
  assert.equal(vars['--fg'], 'var(--text)')
  assert.ok(!('background' in vars) && !('--x' in vars))
  for (const text of [null, 'nonsense', '{}', '{"areas":{"work":{}}}', saved.replace('work', 'other')])
    assert.deepEqual(lookVars(text, 'work'), {})
})
