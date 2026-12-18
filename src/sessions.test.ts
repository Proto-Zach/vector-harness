import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Web } from './web.js'

const hour = 3_600_000
const year = 365 * 24 * hour
const loopback = { ip: '127.0.0.1', host: '127.0.0.1', port: 0 }

async function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'vector-sessions-'))
  const file = join(home, 'sessions.sqlite')
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let db = new DatabaseSync(file)
  const open = () => new Web(home, async (op) => op, db)
  let web = open()
  t.after(() => {
    web.close()
    db.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const origin = await web.listen(loopback)
  const port = Number(new URL(origin).port)
  async function restart() {
    web.close()
    db.close()
    db = new DatabaseSync(file)
    web = open()
    assert.equal(await web.listen({ ...loopback, port }), origin)
  }
  async function request(path: string, cookie: string, body?: object, address = origin) {
    const response = await fetch(address + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Vector': '1',
        Origin: address,
        Cookie: cookie,
        Connection: 'close',
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    return {
      status: response.status,
      cookie: response.headers.get('set-cookie') || '',
      data: (await response.json()) as { ok?: boolean; result?: string },
    }
  }
  async function pair() {
    const response = await request('/pair', '', { code: web.issue() })
    assert.equal(response.status, 200)
    assert.match(response.cookie, /;\s*Max-Age=31536000(?:;|$)/i)
    assert.match(response.cookie, /;\s*HttpOnly(?:;|$)/i)
    assert.match(response.cookie, /;\s*SameSite=Strict(?:;|$)/i)
    return response.cookie.split(';')[0]
  }
  function persisted(cookie: string) {
    const token = cookie.slice(cookie.indexOf('=') + 1)
    assert.ok(token.length > 0)
    const digest = createHash('sha256').update(token).digest('hex')
    const row = db.prepare('SELECT * FROM web_sessions WHERE digest = ?').get(digest)
    assert.ok(row, 'The server persisted a token digest')
    assert.equal(row.origin, origin)
    for (const entry of readdirSync(home)) {
      if (!entry.startsWith('sessions.sqlite')) continue
      const bytes = readFileSync(join(home, entry))
      assert.ok(!bytes.includes(token), 'The raw session token must not be written to SQLite or its journal')
    }
    return row
  }
  async function signed(cookie: string, expected: boolean, address = origin) {
    const response = await request('/session', cookie, undefined, address)
    assert.equal(response.status, 200)
    assert.equal(response.data.ok, expected)
    const rpc = await request('/rpc', cookie, { op: 'view' }, address)
    assert.equal(rpc.status, expected ? 200 : 401)
    if (expected) assert.equal(rpc.data.result, 'view')
    return response
  }
  return {
    pair,
    request,
    signed,
    persisted,
    restart,
    open,
    revoke: () => web.revoke(),
    advance: (ms: number) => {
      now += ms
    },
  }
}

test('a pairing survives twelve hours and a disk reopen, with daily renewal and a fixed pairing time', async (t) => {
  const app = await fixture(t)
  const paired = Date.now()
  const cookie = await app.pair()
  const initial = app.persisted(cookie)
  assert.equal(initial.paired, paired)
  assert.equal(initial.expires, paired + year)
  app.advance(13 * hour)
  await app.restart()
  const early = await app.signed(cookie, true)
  assert.equal(early.cookie, '')
  assert.equal(app.persisted(cookie).expires, paired + year)
  app.advance(12 * hour)
  const renewal = await app.signed(cookie, true)
  assert.match(renewal.cookie, /;\s*Max-Age=31536000(?:;|$)/i)
  const renewed = renewal.cookie.split(';')[0]
  assert.equal(app.persisted(renewed).expires, Date.now() + year)
  await app.restart()
  assert.equal(app.persisted(renewed).paired, paired)
  assert.equal((await app.signed(renewed, true)).cookie, '')
  assert.equal((await app.request('/passkey/register/options', renewed, {})).status, 403)
  // The extended expiry must be honored even after the original deadline.
  app.advance(year - 24 * hour)
  await app.restart()
  await app.signed(renewed, true)
})

test('pairing authorizes ordinary requests beyond the ten-minute passkey setup window', async (t) => {
  const app = await fixture(t)
  const cookie = await app.pair()
  app.advance(10 * 60_000 + 1)
  await app.restart()
  assert.equal((await app.request('/passkey/register/options', cookie, {})).status, 403)
  await app.signed(cookie, true)
})

test('pairings cannot cross origins even when two loopback listeners share the database', async (t) => {
  const app = await fixture(t)
  const cookie = await app.pair()
  const other = app.open()
  try {
    const secondOrigin = await other.listen(loopback)
    await app.signed(cookie, false, secondOrigin)
  } finally {
    other.close()
  }
  await app.restart()
  await app.signed(cookie, true)
})

test('logout removes one device and revoke-all removes every remaining device across restarts', async (t) => {
  const app = await fixture(t)
  const first = await app.pair()
  const second = await app.pair()
  const logout = await app.request('/logout', first, {})
  assert.equal(logout.status, 200)
  assert.match(logout.cookie, /;\s*Max-Age=0(?:;|$)/i)
  await app.restart()
  await app.signed(first, false)
  await app.signed(second, true)
  const third = await app.pair()
  app.revoke()
  await app.restart()
  for (const cookie of [first, second, third]) await app.signed(cookie, false)
})

test('a year of inactivity expires a pairing and session checks cannot revive it', async (t) => {
  const app = await fixture(t)
  const cookie = await app.pair()
  app.advance(year + 1)
  await app.signed(cookie, false)
  await app.restart()
  await app.signed(cookie, false)
})
