import test from 'node:test'
import assert from 'node:assert/strict'
import { Desktop, native } from './desktop.js'

test(
  'compiled native client rejects stale window identifiers without acting',
  { skip: process.platform !== 'win32' },
  async () => {
    await assert.rejects(native({ op: 'inspect', window: 'invalid' }), /Select an open supported app/)
  },
)
test('desktop controls are project-specific, confirmed, one-use and revocable', async () => {
  const actions: string[] = []
  const desktop = new Desktop(async (d) => {
    if (d.op === 'windows') return [{ id: '1', title: 'Untitled', app: 'Notepad' }]
    if (d.op === 'inspect')
      return { text: 'secret=abc', controls: [{ label: 'Test', id: 'button', op: 'press' }] }
    actions.push(d.op)
    return { text: 'OK' }
  })
  const s = new AbortController().signal
  const yes = async () => true
  await desktop.select('a', '1')
  await assert.rejects(desktop.request('b', { action: 'inspect' }, s, yes), /No window/)
  const first = await desktop.request('a', { action: 'inspect' }, s, yes)
  assert.doesNotMatch(first, /abc/)
  const press = { action: 'press', key: '1' }
  await assert.rejects(
    desktop.request('a', press, s, async () => {
      throw Error('denied')
    }),
    /denied/,
  )
  assert.equal(actions.length, 0)
  await desktop.request('a', press, s, yes)
  await assert.rejects(desktop.request('a', press, s, yes), /Inspect/)
  await desktop.request('a', { action: 'inspect' }, s, yes)
  await assert.rejects(
    desktop.request('a', { ...press, key: '2' }, s, async () => desktop.select('a', '')),
    /ended/,
  )
  assert.deepEqual(actions, ['press'])
})
