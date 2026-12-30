import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { project } from './store.js'
import { systemPrompt } from './prompt.js'
import { offered, specs } from './actions.js'
import { defaults } from './shared.js'

const model = { ...defaults.find((m) => m.tools)!, tools: true }

test('the JSON loop lists every basic tool, the native loop only gives guidance', () => {
  const p = project(tmpdir(), 'Example', model.id)
  const t = p.threads[0]
  const legacy = systemPrompt({ p, t, m: model, lead: false, native: false, desktop: false })
  for (const name of offered({ delegate: false, desktop: false }))
    assert.match(legacy, new RegExp(' ' + name + ' \\{'))
  assert.match(legacy, /"vector":1/)
  assert.match(legacy, /Delegation is disabled/)
  const native = systemPrompt({ p, t, m: model, lead: false, native: true, desktop: false })
  assert.doesNotMatch(native, /"vector":1/)
})

test('delegate and desktop are offered only when they apply', () => {
  assert.deepEqual(offered({ delegate: false, desktop: false }).sort(), [
    'board',
    'browse',
    'command',
    'edit',
    'list',
    'memory',
    'read',
    'search',
    'write',
  ])
  const all = offered({ delegate: true, desktop: true, worker: true, panels: true, notepad: true })
  assert.deepEqual([...all].sort(), Object.keys(specs).sort())
  const p = project(tmpdir(), 'Example', model.id)
  p.team = [model.id]
  const lead = systemPrompt({ p, t: p.threads[0], m: model, lead: true, native: false, desktop: true })
  assert.match(lead, /delegate \{"jobs"/)
  assert.match(lead, /A desktop window is shared/)
})
