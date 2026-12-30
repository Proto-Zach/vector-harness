import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Door, type Report, type Tunnel } from './door.js'
import { inbox } from './inbox.js'
import { project, thread, msg } from './store.js'
import { Web } from './web.js'

const key = 'k'.repeat(64)
const site = 'https://vector.example.test'

test('the door answers only the site, and still asks for pairing', async (t) => {
  const web = new Web(process.cwd(), async (op) => op)
  t.after(() => {
    web.closeDoor()
    web.close()
  })
  const base = 'http://127.0.0.1:' + (await web.openDoor(key))
  let cookie = ''
  const ask = (path: string, headers: Record<string, string> = {}, data?: object) =>
    fetch(base + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        'X-Vector-Door': key,
        'X-Vector-Origin': site,
        ...(data && { 'Content-Type': 'application/json', 'X-Vector': '1', Origin: site }),
        ...(cookie && { Cookie: cookie }),
        ...headers,
      },
      body: data && JSON.stringify(data),
    })
  // A stranger on the public address: nothing at all, not even the page or a guess at the code.
  const code = web.issue()
  for (const headers of [{ 'X-Vector-Door': '' }, { 'X-Vector-Door': 'x'.repeat(64) }]) {
    for (const path of ['/', '/session', '/events', '/assets/index.js'])
      assert.equal((await ask(path, headers)).status, 403, path)
    assert.equal((await ask('/pair', headers, { code })).status, 403)
    assert.equal((await ask('/rpc', headers, { op: 'view' })).status, 403)
  }
  for (const origin of ['', 'nonsense', 'http://vector.example.test', site + '/path'])
    assert.equal((await ask('/session', { 'X-Vector-Origin': origin })).status, 403, origin)
  // The site alone isn't enough either.
  assert.deepEqual(await (await ask('/session')).json(), { ok: false })
  assert.equal((await ask('/rpc', {}, { op: 'view' })).status, 401)
  assert.equal((await ask('/pair', { Origin: 'https://other.example.test' }, { code })).status, 403)
  const paired = await ask('/pair', {}, { code })
  assert.equal(paired.status, 200)
  assert.match(paired.headers.get('set-cookie')!, /^__Host-Vector=.*Secure$/)
  cookie = paired.headers.get('set-cookie')!.split(';')[0]
  assert.deepEqual(await (await ask('/rpc', {}, { op: 'inbox' })).json(), { result: 'inbox' })
  assert.equal((await ask('/rpc', {}, { op: 'lifeDoor' })).status, 403)
  // Paired for the site's address only.
  assert.equal(
    (await ask('/session', { 'X-Vector-Origin': 'https://else.example.test' })).ok &&
      (await (await ask('/session', { 'X-Vector-Origin': 'https://else.example.test' })).json()).ok,
    false,
  )
  const page = await (await ask('/')).text()
  assert.match(page, /<meta name="vector-root" content="\/pc"/)
  assert.ok(!page.includes('"./assets/'))
  // Live events arrive, and losing the private address doesn't close the door.
  const stream = (await ask('/events')).body!.getReader()
  await stream.read()
  web.send({ thread: 'a', text: 'hi' })
  assert.match(new TextDecoder().decode((await stream.read()).value), /"hi"/)
  web.close()
  assert.deepEqual(await (await ask('/session')).json(), { ok: true })
  web.closeDoor()
  await assert.rejects(ask('/session'))
})

test('a widget can read the inbox, answer and send, and nothing else', async (t) => {
  const calls: unknown[] = []
  const web = new Web(process.cwd(), async (op, data) => (calls.push([op, data]), op))
  t.after(() => {
    web.closeDoor()
    web.close()
  })
  const base = 'http://127.0.0.1:' + (await web.openDoor(key))
  let cookie = ''
  const ask = (path: string, data: object | undefined, scope = 'widget') =>
    fetch(base + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        'X-Vector-Door': key,
        'X-Vector-Origin': site,
        'X-Vector': '1',
        Origin: site,
        'Content-Type': 'application/json',
        Cookie: cookie,
        ...(scope && { 'X-Vector-Scope': scope }),
      },
      body: data && JSON.stringify(data),
    })
  assert.equal((await ask('/rpc', { op: 'inbox' })).status, 401)
  const res = await ask('/pair', { code: web.issue() })
  cookie = res.headers.get('set-cookie')!.split(';')[0]
  // The limit belongs to the pairing: it holds without the site's word too.
  for (const scope of ['widget', '']) {
    for (const op of ['inbox', 'send']) assert.equal((await ask('/rpc', { op }, scope)).status, 200, op)
    assert.equal(
      (await ask('/rpc', { op: 'approve', data: { id: 'a', decision: 'allow' } }, scope)).status,
      200,
    )
    assert.equal(
      (await ask('/rpc', { op: 'approve', data: { id: 'a', decision: 'save' } }, scope)).status,
      403,
    )
    for (const op of ['view', 'terminal', 'write', 'read', 'chatMode'])
      assert.equal((await ask('/rpc', { op }, scope)).status, 403, op)
    for (const path of ['/', '/events', '/session'])
      assert.equal((await ask(path, undefined, scope)).status, 403)
  }
  assert.equal(calls.length, 6)
})

function setup(on = false) {
  const db = new DatabaseSync(':memory:')
  let now = 1_000_000
  const log: string[] = []
  const tunnel = {
    up: false,
    end: (_: string) => {},
    link: (_: string) => {},
    address: async () => 'https://pc.tail.ts.net:8443',
    start(port: number, on: Parameters<Tunnel['start']>[1]) {
      log.push('start ' + port)
      Object.assign(tunnel, on)
    },
    ready: async () => tunnel.up,
    stop: () => void log.push('stop'),
  }
  const say = { answer: { state: 'waiting', key } as Report, fail: '' }
  const make = () =>
    new Door(db, {
      tunnel,
      web: { openDoor: async () => (log.push('open'), 4000), closeDoor: () => void log.push('close') },
      report: async (address) => {
        log.push('report ' + address)
        if (say.fail) throw Error(say.fail)
        return say.answer
      },
      changed: () => {},
      clock: () => now,
    })
  return { tunnel, say, log, make, door: make(), later: (ms: number) => void (now += ms), on }
}
const settle = () => new Promise((r) => setTimeout(r, 5))

test('the door is off until turned on, and follows both approvals', async () => {
  const { tunnel, say, log, make, door, later } = setup()
  await door.tick()
  assert.deepEqual([door.state(), log], [{ on: false, state: 'off' }, []])
  await door.turn(true)
  await settle()
  assert.deepEqual(log, ['report https://pc.tail.ts.net:8443', 'open', 'start 4000'])
  tunnel.link('https://login.tailscale.com/f/funnel?node=1')
  assert.equal(door.state().state, 'enable')
  await door.tick()
  assert.equal(door.state().state, 'enable')
  // Waiting for Tailscale's permission must not start it over.
  assert.equal(log.filter((x) => x.startsWith('start')).length, 1)
  tunnel.up = true
  await door.tick()
  assert.equal(door.state().state, 'waiting')
  say.answer = { state: 'allowed', key }
  await door.tick()
  assert.equal(door.open(), true)
  // Allowed: the site is told again only now and then, and nothing is reopened.
  const before = log.length
  await door.tick()
  assert.equal(log.length, before)
  later(11 * 60_000)
  await door.tick()
  assert.deepEqual(log.slice(before), ['report https://pc.tail.ts.net:8443'])
  // It comes back by itself after a restart, and after the tunnel fails.
  assert.deepEqual(make().state(), { on: true, state: 'starting' })
  tunnel.end('It stopped.')
  assert.equal(door.state().state, 'error')
  await door.tick()
  assert.equal(door.state().state, 'error')
  later(16_000)
  await door.tick()
  assert.equal(door.open(), true)
  // Turned off, it stays shut even when the site can't be told.
  say.fail = 'offline'
  assert.deepEqual(await door.turn(false), { on: false, state: 'off' })
  assert.ok(log.slice(-3).includes('close'))
  assert.equal(make().state().on, false)
})

test('a new key from the site reopens the door with it', async () => {
  const { tunnel, say, log, door, later } = setup()
  tunnel.up = true
  say.answer = { state: 'allowed', key }
  await door.turn(true)
  await settle()
  say.answer = { state: 'allowed', key: 'n'.repeat(64) }
  later(11 * 60_000)
  await door.tick()
  assert.equal(log.filter((x) => x === 'open').length, 2)
  assert.equal(door.open(), true)
})

test('the inbox lists what needs the owner', () => {
  const p = project(process.cwd(), 'Shop', 'demo')
  const make = (title: string, state: any, text: string) => {
    const t = thread(title, 'demo')
    t.state = state
    t.messages.push(msg('agent', text))
    p.threads.push(t)
    return t
  }
  const asks = make('Deploy', 'Waiting on you', 'May I?')
  const replies = make('Colors', 'Needs reply', 'Blue  or\ngreen? ' + 'x'.repeat(500))
  const busy = make('Tests', 'Working', 'Running')
  const got = inbox(
    [p],
    [{ id: 'q1', project: p.id, thread: asks.id, title: 'Run command', detail: 'npm test' }],
    [busy.id, asks.id],
  )
  assert.deepEqual(got.approvals, [
    {
      project: p.id,
      projectName: 'Shop',
      thread: asks.id,
      title: 'Deploy',
      id: 'q1',
      action: 'Run command',
      detail: 'npm test',
    },
  ])
  assert.deepEqual(
    got.waiting.map((x) => [x.thread, x.text.length, x.text.slice(0, 14)]),
    [[replies.id, 300, 'Blue or green?']],
  )
  assert.deepEqual(
    got.working.map((x) => x.thread),
    [busy.id],
  )
})

test('the site can ask for a look at the waiting work, and nobody else can', async (t) => {
  let nudges = 0
  const web = new Web(
    process.cwd(),
    async (op) => op,
    undefined,
    () => void nudges++,
  )
  t.after(() => {
    web.closeDoor()
    web.close()
  })
  const base = 'http://127.0.0.1:' + (await web.openDoor(key))
  const nudge = (door: string, method = 'POST') =>
    fetch(base + '/nudge', { method, headers: { 'X-Vector-Door': door, 'X-Vector-Origin': site } })
  assert.equal((await nudge('x'.repeat(64))).status, 403)
  assert.equal((await nudge('')).status, 403)
  assert.equal((await nudge(key, 'GET')).status, 404)
  assert.equal(nudges, 0)
  assert.equal((await nudge(key)).status, 200)
  assert.equal(nudges, 1)
})
