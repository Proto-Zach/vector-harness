import test from 'node:test'
import assert from 'node:assert/strict'
import { areaOf, going, sitePath } from './site-link.js'

const homes = new Set(['https://vector.example', 'https://old.example'])
const page = 'https://vector.example/life/diet'

test('the site’s pages stay in the window, and Work and Learn are Vector’s own', () => {
  assert.equal(going('https://vector.example/notes#abc', page, homes), 'here')
  assert.equal(going('https://old.example/api/x', page, homes), 'here')
  assert.equal(going('https://vector.example/work', page, homes), 'work')
  assert.equal(going('https://vector.example/learn', page, homes), 'learn')
  assert.equal(going('https://vector.example/workouts', page, homes), 'here')
})

test('links to other sites open in the browser, but connecting a service goes through here', () => {
  assert.equal(going('https://www.instagram.com/reel/1', page, homes), 'outside')
  assert.equal(going('https://vector.example.evil.test/', page, homes), 'outside')
  assert.equal(going('https://login.kroger.test/step2', 'https://login.kroger.test/step1', homes), 'here')
})

test('files, scripts and plain http go nowhere', () => {
  for (const url of ['file:///C:/x', 'javascript:alert(1)', 'http://vector.example/', 'ms-settings:x', ''])
    assert.equal(going(url, page, homes), 'no', url)
})

test('only paths of the site can be opened', () => {
  for (const path of ['/', '/notes', '/life/diet/recipes', '/login?next=/notes'])
    assert.equal(sitePath(path), path)
  for (const path of [
    '//evil.test',
    '/\\evil.test',
    'https://evil.test',
    '',
    "/x'];alert(1)//",
    '/api/state',
    null,
  ])
    assert.equal(sitePath(path), undefined, String(path))
})

test('each page belongs to an area of the menu', () => {
  assert.deepEqual(['/', '/notes', '/workouts', '/life/diet/recipes', '/life/social'].map(areaOf), [
    'today',
    'today',
    'workouts',
    'food',
    'social',
  ])
})
