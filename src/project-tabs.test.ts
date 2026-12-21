import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closeTab, liveTabs, openTab, parseTabs } from './project-tabs.js'

test('parseTabs tolerates bad storage and removes duplicates', () => {
  assert.deepEqual(parseTabs(null), [])
  assert.deepEqual(parseTabs('not json'), [])
  assert.deepEqual(parseTabs('{"a":1}'), [])
  assert.deepEqual(parseTabs('["a",2,"b","a"]'), ['a', 'b'])
})

test('openTab appends once and keeps order', () => {
  assert.deepEqual(openTab([], 'a'), ['a'])
  assert.deepEqual(openTab(['a', 'b'], 'c'), ['a', 'b', 'c'])
  const same = ['a', 'b']
  assert.equal(openTab(same, 'a'), same)
  assert.equal(openTab(same, ''), same)
})

test('liveTabs drops removed projects', () => {
  const tabs = ['a', 'b', 'c']
  assert.equal(liveTabs(tabs, ['a', 'b', 'c', 'd']), tabs)
  assert.deepEqual(liveTabs(tabs, ['c', 'a']), ['a', 'c'])
})

test('closeTab picks a neighbour only when closing the active tab', () => {
  assert.deepEqual(closeTab(['a', 'b', 'c'], 'b', 'a'), { tabs: ['a', 'c'] })
  assert.deepEqual(closeTab(['a', 'b', 'c'], 'b', 'b'), { tabs: ['a', 'c'], next: 'c' })
  assert.deepEqual(closeTab(['a', 'b', 'c'], 'c', 'c'), { tabs: ['a', 'b'], next: 'b' })
  assert.deepEqual(closeTab(['a'], 'a', 'a'), { tabs: [] })
  assert.deepEqual(closeTab(['a'], 'z', 'a'), { tabs: ['a'] })
})
