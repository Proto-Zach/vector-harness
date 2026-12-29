import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Incidents } from './incidents.js'

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return { db, inbox: new Incidents(db) }
}

test('bug inbox only persists fixed labels, never supplied names, messages or stacks', (t) => {
  const { db, inbox } = fixture(t)
  const secret = 'sensitive-content-818'
  const failure = new Error('ENOENT ' + secret)
  failure.stack = 'private-stack-' + secret
  inbox.record('agent', 'read', failure)
  inbox.record('desktop', 'https://example.invalid/' + secret, secret)
  inbox.record('browser', 'constructor', {
    message: secret,
    toString() {
      throw Error(secret)
    },
  })
  inbox.record('renderer', 'error', {
    get message() {
      throw Error(secret)
    },
  })
  inbox.record(secret as 'agent', 'list', failure)
  assert.equal(inbox.list().length, 4)
  assert.deepEqual(
    inbox.list().map((r) => r.source),
    ['error', 'unknown', 'unknown', 'read'],
  )
  const stored = JSON.stringify(db.prepare('SELECT * FROM incidents').all())
  assert.ok(!stored.includes(secret))
  assert.match(stored, /File or folder missing/)
  assert.match(stored, /Renderer exception/)
})

test('equivalent errors aggregate, move to the front and stay resolved after reopening', (t) => {
  const { db, inbox } = fixture(t)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  inbox.record('agent', 'list', 'Restricted path')
  const first = inbox.list()[0]
  inbox.record('agent', 'delegate', new Error('The coordinator returned an invalid handoff.'))
  inbox.record('agent', 'list', 'Invalid project path.')
  assert.deepEqual(inbox.list()[0], { ...first, count: 2 })
  assert.match(inbox.list()[1].kind, /Invalid tool/)
  inbox.resolve(first.id)
  const reopened = new Incidents(db)
  assert.equal(reopened.list().length, 1)
  reopened.record('agent', 'list', 'Restricted project path')
  reopened.resolve(first.id)
  assert.equal(reopened.list()[0].count, 1)
  assert.notEqual(reopened.list()[0].id, first.id)
})

test('user decisions and authentication failures are excluded, timeouts and provider failures are distinct', (t) => {
  const { inbox } = fixture(t)
  for (const error of [
    'Permission denied.',
    'Approval expired or invalid.',
    'Host access was revoked.',
    'Stopped by you.',
    'Command cancelled.',
    'User canceled',
    'AbortError',
    'Unauthorized',
    'HTTP 403',
    'Authentication failed',
    'Run codex login and sign in with ChatGPT.',
    new DOMException('Operation aborted', 'AbortError'),
  ])
    inbox.record('agent', 'run', error)
  assert.deepEqual(inbox.list(), [])
  inbox.record('agent', 'run', 'Model is unavailable. Refresh connections or choose another model.')
  inbox.record('agent', 'run', 'Blocked a native Codex request.')
  inbox.record('agent', 'run', 'CLI timed out.')
  assert.equal(inbox.list().length, 3)
  assert.match(inbox.list()[0].kind, /timed out/)
})

test('only the forty most recently updated incident groups are retained', (t) => {
  const { db, inbox } = fixture(t)
  for (const area of ['agent', 'browser', 'desktop', 'renderer'] as const)
    for (const source of [
      'read',
      'list',
      'write',
      'send',
      'view',
      'model',
      'history',
      'settings',
      'browser',
      'host',
      'version',
    ])
      inbox.record(area, source, 'ENOENT')
  assert.equal(inbox.list().length, 40)
  assert.equal(db.prepare('SELECT count(*) AS n FROM incidents').get()?.n, 40)
  assert.equal(inbox.list()[0].source, 'version')
  assert.ok(!inbox.list().some((item) => item.source === 'read' && item.area === 'agent'))
})

test('Learn mode refusals are not defects, but an unreadable tutor reply is', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const incidents = new Incidents(db)
  incidents.record('desktop', 'learnAnswer', Error('You have already answered this question.'))
  incidents.record('browser', 'learnCreate', Error('Your goal is too long. Keep it under 4,000 characters.'))
  incidents.record(
    'desktop',
    'learnPractice',
    Error('There is nothing to practice yet. Learn an idea in a lesson first.'),
  )
  assert.equal(db.prepare('SELECT count(*) AS n FROM incidents').get()!.n, 0)
  incidents.record('agent', 'learn', Error('The tutor’s reply could not be read. Try again.'))
  const row = db.prepare('SELECT source, kind FROM incidents').get()!
  assert.deepEqual({ ...row }, { source: 'learn', kind: 'Invalid tool reply or handoff' })
})

test('Life mode refusals are not defects, but a failed job is', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const incidents = new Incidents(db)
  incidents.record('desktop', 'lifeConnect', Error('The site’s own words.'))
  incidents.record('browser', 'lifeMove', Error('Connect your site first.'))
  assert.equal(incidents.list().length, 0)
  incidents.record('agent', 'life', Error('Something broke.'))
  assert.equal(incidents.list()[0].source, 'life')
})
