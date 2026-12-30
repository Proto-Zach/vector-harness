import { DatabaseSync } from 'node:sqlite'
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { z } from 'zod'
import type { Job, Today } from './life/contract.js'
import type { Handler } from './life/jobs.js'
import { Life } from './life/service.js'
import type { LifeState } from './life/types.js'
import { defaults, type Model } from './shared.js'

const KEY = 'device-key-1234567890'
const SITE = 'https://life.example'
const fake: Model = { id: 'fake', provider: 'claude', label: 'Fake', model: 'x', vision: false, tools: false }
const ids = { run: randomUUID(), call: randomUUID(), pick: randomUUID(), walk: randomUUID() }
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString()

function sample(): Today {
  const item = { kind: 'workout', allDay: false, movable: true, detail: {} }
  return {
    now: hours(0),
    timezone: 'Europe/London',
    day: hours(0).slice(0, 10),
    items: [
      {
        ...item,
        id: ids.run,
        pillar: 'exercise',
        title: 'Run',
        startsAt: hours(-3),
        endsAt: hours(-2),
        status: 'done',
        activity: ids.walk,
      },
      {
        ...item,
        id: ids.call,
        pillar: 'social',
        title: 'Call',
        startsAt: hours(2),
        endsAt: hours(3),
        status: 'planned',
      },
    ],
    activities: [{ id: ids.walk, kind: 'walk', title: 'Walk', startedAt: hours(-3), source: 'watch' }],
    goals: [],
    suggestions: [
      {
        id: ids.pick,
        pillar: 'diet',
        title: 'Dinner',
        body: '',
        options: [
          { id: 'soup', label: 'Soup' },
          { id: 'rice', label: 'Rice' },
        ],
        status: 'open',
        expiresAt: hours(5),
        detail: {},
      },
    ],
    problems: [],
  }
}

type Call = { op: string; input: any }
type Answer = unknown | Response | Error | Promise<unknown>
// A site in memory. `on` replaces how an operation answers.
class Site {
  calls: Call[] = []
  offline = false
  jobs: Job[] = []
  finished: any[] = []
  on: Record<string, (input: any) => Answer> = {}
  requests: { url: string; init: RequestInit }[] = []
  fetch = (async (url: string, init: RequestInit) => {
    this.requests.push({ url, init })
    await null
    if (this.offline) throw TypeError('fetch failed')
    const op = url.split('/').at(-1)!
    const input = JSON.parse(String(init.body))
    this.calls.push({ op, input })
    if (new Headers(init.headers).get('authorization') !== 'Bearer ' + KEY) return refuse(401, 'Unknown key.')
    const cut = new Promise<never>((_, reject) =>
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true }),
    )
    cut.catch(() => {})
    const answer = await Promise.race([(this.on[op] ?? this.usual[op])(input), cut])
    if (answer instanceof Error) throw answer
    return answer instanceof Response ? answer : Response.json(answer)
  }) as unknown as typeof fetch
  private usual: Record<string, (input: any) => Answer> = {
    today: () => sample(),
    choose: (d) => ({ result: 'chosen', chosen: d.option }),
    move: () => ({ ok: true }),
    mark: () => ({ ok: true }),
    dismiss: () => ({ ok: true }),
    plan: (d) => ({ items: d.items.length }),
    claim: () => ({ job: this.jobs.shift() ?? null }),
    finish: (d) => {
      this.finished.push(d)
      return { ok: true }
    },
  }
  ops = (...names: string[]) => this.calls.filter((c) => names.includes(c.op))
}
const refuse = (status: number, error: string) => Response.json({ error }, { status })
const job = (part: Partial<Job> = {}): Job => ({
  id: randomUUID(),
  kind: 'test',
  payload: {},
  lease: randomUUID(),
  attempts: 1,
  dueAt: hours(-1),
  expiresAt: hours(24),
  ...part,
})

// `start` opens a new Life on the same database file, as a restart does.
// `kill` is a crash: the old one can no longer write.
function setup(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'life-'))
  const file = path.join(dir, 'life.sqlite')
  const site = new Site()
  const clock = { now: Date.now() }
  const failures: unknown[] = []
  let events = 0
  const open: { life: Life; db: DatabaseSync }[] = []
  t.after(() => {
    for (const o of open) {
      o.life.dispose()
      if (o.db.isOpen) o.db.close()
    }
    rmSync(dir, { recursive: true, force: true })
  })
  const start = (
    handlers: Record<string, Handler> = {},
    more: Partial<ConstructorParameters<typeof Life>[1]> = {},
  ) => {
    const db = new DatabaseSync(file)
    const life = new Life(db, {
      fetch: site.fetch,
      seal: (s) => 'sealed:' + Buffer.from(s).toString('base64'),
      open: (s) => {
        if (!s.startsWith('sealed:')) throw Error('unreadable')
        return Buffer.from(s.slice(7), 'base64').toString()
      },
      infer: async (_m, system, prompt) => `${system}/${prompt}`,
      models: () => [{ ...fake, id: 'demo', provider: 'demo' }, fake],
      notify: () => events++,
      usage: () => {},
      failed: (e) => failures.push(e),
      handlers,
      clock: () => clock.now,
      ...more,
    })
    open.push({ life, db })
    return {
      life,
      db,
      state: async () => (await life.handle('lifeState', {})) as LifeState,
      connect: async (key = KEY) => {
        await life.handle('lifeConnect', { site: SITE, key })
        await life.tick()
      },
      kill: () => {
        life.dispose()
        db.close()
      },
    }
  }
  return { site, clock, failures, start, events: () => events }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
const settle = () => new Promise((r) => setTimeout(r, 10))

test('connecting checks the key before saving it, and disconnecting removes it', async (t) => {
  const s = setup(t)
  const a = s.start()
  assert.deepEqual(await a.state(), { link: 'none', site: '', waiting: 0, notes: [] })
  await assert.rejects(a.life.handle('lifeConnect', { site: SITE, key: 'wrong' }), /didn’t accept the key/)
  assert.equal((await a.state()).link, 'none')
  await assert.rejects(a.life.handle('lifeConnect', { site: SITE, key: KEY }, true), /desktop app/)
  await assert.rejects(a.life.handle('lifeDisconnect', {}, true), /desktop app/)
  s.site.on.today = () => ({ hello: 'some other site' })
  await assert.rejects(a.life.handle('lifeConnect', { site: SITE, key: KEY }), /could not be read/)
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM life_state').get()!.n, 0)
  delete s.site.on.today
  await a.life.handle('lifeConnect', { site: ' life.example/today?x=1 ', key: ` ${KEY}\n` })
  const state = await a.state()
  assert.equal(state.link, 'ok')
  assert.equal(state.site, SITE)
  assert.equal(state.today?.items.length, 2)
  assert.equal(s.site.requests.at(-1)!.url, SITE + '/api/life/today')
  assert.ok(s.site.requests.every((r) => r.init.redirect === 'manual'))
  await a.life.handle('lifeDisconnect', {})
  assert.equal((await a.state()).link, 'none')
  for (const table of ['state', 'outbox', 'notes', 'jobs', 'steps'])
    assert.equal(a.db.prepare(`SELECT count(*) AS n FROM life_${table}`).get()!.n, 0)
})

test('only https addresses are accepted, except on this PC', async (t) => {
  const a = setup(t).start()
  const connect = (site: string) => a.life.handle('lifeConnect', { site, key: KEY })
  for (const site of [
    'http://life.example',
    'http://localhost.example',
    'ftp://life.example',
    'http://192.168.0.2',
  ])
    await assert.rejects(connect(site), /isn’t secure/)
  await assert.rejects(connect('https://me:pw@life.example'), /contains a password/)
  await assert.rejects(connect('https://'), /isn’t valid/)
  await assert.rejects(a.life.handle('lifeConnect', { site: SITE, key: 'two words' }), /look like a key/)
  await connect('http://localhost:3000')
  await connect('http://127.0.0.1:3000')
  assert.equal((await a.state()).site, 'http://127.0.0.1:3000')
})

test('connecting without a key: the site’s owner allows it, across a restart', async (t) => {
  const s = setup(t)
  const keys = new Set<string>()
  let status: unknown = { status: 'waiting' }
  const site = (async (url: string, init: RequestInit) => {
    keys.add(new Headers(init.headers).get('authorization')!)
    if (url.endsWith('/pair')) return status instanceof Error ? Promise.reject(status) : Response.json(status)
    return url.endsWith('/today') && (status as any).status === 'allowed'
      ? Response.json(sample())
      : Response.json({ job: null }, { status: url.endsWith('/claim') ? 200 : 401 })
  }) as unknown as typeof fetch
  s.site.fetch = site
  const a = s.start()
  await assert.rejects(a.life.handle('lifePair', { site: SITE }, true), /desktop app/)
  await a.life.handle('lifePair', { site: SITE })
  const { pairing, link } = await a.state()
  assert.equal(link, 'none')
  assert.match(pairing!.code!, /^\d{3} \d{3}$/)
  const key = [...keys][0].slice(7)
  assert.match(key, /^vlv_[\w-]{43}$/)
  assert(!JSON.stringify([await a.state(), a.db.prepare('SELECT * FROM life_state').all()]).includes(key))
  a.kill()
  // The site can't be reached for a while. It goes on with the same request.
  const b = s.start()
  status = Error('offline')
  s.clock.now += 5000
  await b.life.tick()
  await settle()
  assert.equal((await b.state()).pairing!.code, pairing!.code)
  status = { status: 'allowed' }
  s.clock.now += 5000
  await b.life.tick()
  await settle()
  const done = await b.state()
  assert.equal(done.link, 'ok')
  assert.equal(done.pairing, undefined)
  assert(done.today)
  assert.equal(keys.size, 1)
})

test('a request to connect ends when refused, cancelled or too old', async (t) => {
  const s = setup(t)
  let status = 'waiting'
  s.site.fetch = (async () => Response.json({ status })) as unknown as typeof fetch
  const a = s.start()
  const later = async (ms: number) => {
    s.clock.now += ms
    await a.life.tick()
    await settle()
    return (await a.state()).pairing
  }
  await a.life.handle('lifePair', { site: SITE })
  status = 'refused'
  assert.match((await later(5000))!.ended!, /wasn’t allowed/)
  status = 'waiting'
  await a.life.handle('lifePair', { site: SITE })
  assert((await later(5000))!.code)
  assert.match((await later(600_000))!.ended!, /ten minutes/)
  await a.life.handle('lifePair', { site: SITE })
  await a.life.handle('lifePairCancel', {})
  status = 'allowed'
  assert.equal(await later(5000), undefined)
  assert.equal((await a.state()).link, 'none')
})

test('a redirect is refused and never followed with the key', async (t) => {
  const s = setup(t)
  const a = s.start()
  s.site.on.today = () =>
    new Response(null, { status: 308, headers: { Location: 'https://elsewhere.example/' } })
  await assert.rejects(a.life.handle('lifeConnect', { site: SITE, key: KEY }), /leads to another one/)
  assert.equal(s.site.requests.length, 1)
})

test('the key never reaches a window and is not stored in the clear', async (t) => {
  const s = setup(t)
  const a = s.start()
  await a.connect()
  s.site.on.today = () => refuse(500, `Broken for ${KEY}`)
  s.site.on.mark = () => refuse(400, `No ${KEY}`)
  const results = [
    await a.life.handle('lifeRefresh', {}),
    await a.life.handle('lifeMark', { item: ids.call, status: 'done' }),
    await a.life.tick(),
    await a.state(),
  ]
  assert.match(JSON.stringify(results), /\[key\]/)
  assert.doesNotMatch(JSON.stringify(results), new RegExp(KEY))
  assert.doesNotMatch(JSON.stringify(a.db.prepare('SELECT * FROM life_state').all()), new RegExp(KEY))
})

test('the last Today opens offline after a restart, and says how old it is', async (t) => {
  const s = setup(t)
  const a = s.start()
  await a.connect()
  const at = s.clock.now
  a.kill()
  s.site.offline = true
  s.clock.now += 3_600_000
  const b = s.start()
  let state = await b.state()
  assert.equal(state.today?.items[1].title, 'Call')
  assert.equal(state.synced, at)
  await b.life.handle('lifeRefresh', {})
  state = await b.state()
  assert.match(state.error!, /can’t be reached/)
  assert.equal(state.synced, at)
  s.site.offline = false
  await b.life.handle('lifeRefresh', {})
  state = await b.state()
  assert.equal(state.error, undefined)
  assert.equal(state.synced, s.clock.now)
  assert.deepEqual(s.failures, [])
})

test('taps show at once, survive a restart and are sent once each, in order', async (t) => {
  const s = setup(t)
  const a = s.start()
  await a.connect()
  s.site.offline = true
  const later = hours(6)
  await a.life.handle('lifeChoose', { suggestion: ids.pick, option: 'rice' })
  await a.life.handle('lifeMove', { item: ids.call, startsAt: later })
  await a.life.handle('lifeMark', { item: ids.call, status: 'skipped' })
  await a.life.handle('lifeDismiss', { activity: ids.walk })
  const check = (state: LifeState) => {
    assert.equal(state.today!.suggestions[0].chosen, 'rice')
    const call = state.today!.items.find((i) => i.id === ids.call)!
    assert.equal(call.startsAt, later)
    assert.equal(Date.parse(call.endsAt) - Date.parse(later), 3_600_000)
    assert.equal(call.status, 'skipped')
    assert.equal(state.today!.activities.length, 0)
    // It was only done because of that activity. No record, not a failure.
    assert.equal(state.today!.items.find((i) => i.id === ids.run)!.status, 'unknown')
  }
  check(await a.state())
  assert.equal((await a.state()).waiting, 4)
  await a.life.tick()
  a.kill()
  s.site.offline = false
  const b = s.start()
  check(await b.state())
  // The site is asked for Today again only once it has every tap.
  s.site.calls = []
  await b.life.wake()
  assert.deepEqual(
    s.site.calls.map((c) => c.op),
    ['choose', 'move', 'mark', 'dismiss', 'today'],
  )
  assert.equal((await b.state()).waiting, 0)
  assert.deepEqual(s.failures, [])
})

test('sending waits longer after each failure and starts again when the site is back', async (t) => {
  const s = setup(t)
  const a = s.start()
  await a.connect()
  let broken: Response | Error = Error('down')
  s.site.on.mark = () => broken
  await a.life.handle('lifeMark', { item: ids.call, status: 'done' })
  await a.life.tick()
  const tries = () => s.site.ops('mark').length
  assert.equal(tries(), 1)
  await a.life.tick()
  assert.equal(tries(), 1)
  // None of these is the site saying no.
  for (const status of [408, 429, 500, 503]) {
    broken = refuse(status, 'Not now.')
    s.clock.now += 5 * 60_000
    await a.life.tick()
    broken = refuse(status, 'Not now.')
    await a.life.tick()
  }
  broken = new Response('<h1>Not here</h1>', { status: 404 })
  s.clock.now += 5 * 60_000
  await a.life.tick()
  assert.equal(tries(), 6)
  assert.equal((await a.state()).waiting, 1)
  delete s.site.on.mark
  await a.life.handle('lifeRefresh', {})
  await a.life.tick()
  assert.equal(tries(), 7)
  assert.equal((await a.state()).waiting, 0)
  assert.deepEqual((await a.state()).notes, [])
})

test('a refused tap is dropped with the reason and the rest still go', async (t) => {
  const s = setup(t)
  const a = s.start()
  await a.connect()
  s.site.on.move = () => refuse(409, 'That time is taken.')
  s.site.on.choose = () => ({ result: 'already', chosen: 'soup' })
  await a.life.handle('lifeMove', { item: ids.call, startsAt: hours(9) })
  await a.life.handle('lifeChoose', { suggestion: ids.pick, option: 'rice' })
  s.site.on.today = () => Error('down')
  await a.life.tick()
  const state = await a.state()
  assert.equal(state.waiting, 0)
  assert.deepEqual(
    state.notes.map((n) => n.text),
    ['“Call” wasn’t moved. That time is taken.', '“Dinner” was already answered: Soup.'],
  )
  assert.ok(Date.parse(state.today!.items.find((i) => i.id === ids.call)!.startsAt) < Date.parse(hours(3)))
  assert.equal(state.today!.suggestions[0].chosen, 'soup')
  await a.life.handle('lifeSeen', { note: state.notes[0].id })
  assert.equal((await a.state()).notes.length, 1)
})

test('a removed key stops everything until a new one, and keeps what is waiting', async (t) => {
  const s = setup(t)
  const a = s.start({ test: { run: async () => {} } })
  await a.connect()
  for (const op of ['mark', 'today']) s.site.on[op] = () => refuse(401, 'Unknown key.')
  await a.life.handle('lifeMark', { item: ids.call, status: 'done' })
  await a.life.tick()
  assert.equal((await a.state()).link, 'refused')
  assert.match((await a.state()).error!, /no longer accepts this key/)
  a.kill()
  const b = s.start({ test: { run: async () => {} } })
  const before = s.site.requests.length
  await b.life.wake()
  await b.life.handle('lifeRefresh', {})
  await b.life.handle('lifeMark', { item: ids.call, status: 'planned' })
  assert.equal(s.site.requests.length, before)
  assert.equal((await b.state()).link, 'refused')
  s.site.on = {}
  await b.connect()
  await settle()
  assert.equal((await b.state()).link, 'ok')
  assert.deepEqual(
    s.site.ops('mark').map((c) => c.input.status),
    ['done', 'done', 'planned'],
  )
  assert.equal((await b.state()).waiting, 0)
})

test('a key this PC cannot read asks for a new one', async (t) => {
  const s = setup(t)
  const a = s.start()
  await a.connect()
  a.db.exec("UPDATE life_state SET value='from another PC' WHERE name='key'")
  a.kill()
  const b = s.start()
  const state = await b.state()
  assert.equal(state.link, 'refused')
  assert.match(state.error!, /can’t read the saved key/)
  assert.ok(state.today)
})

test('another site starts empty', async (t) => {
  const s = setup(t)
  const a = s.start()
  await a.connect()
  s.site.offline = true
  await a.life.handle('lifeDismiss', { activity: ids.walk })
  await a.life.tick()
  s.site.offline = false
  await a.life.handle('lifeConnect', { site: 'https://other.example', key: KEY })
  await a.life.tick()
  assert.equal((await a.state()).waiting, 0)
  assert.equal(s.site.ops('dismiss').length, 0)
})

test('a Today asked for before a tap went through does not undo it', async (t) => {
  const s = setup(t)
  const a = s.start()
  await a.connect()
  const old = deferred<Today>()
  let asked = 0
  s.site.on.today = () => {
    if (!asked++) return old.promise
    const today = sample()
    today.items[1].status = 'skipped'
    return today
  }
  const refreshed = a.life.handle('lifeRefresh', {})
  await settle()
  await a.life.handle('lifeMark', { item: ids.call, status: 'skipped' })
  while ((await a.state()).waiting) await settle()
  old.resolve(sample())
  await refreshed
  assert.equal((await a.state()).today!.items[1].status, 'skipped')
  assert.equal(asked, 2)
})

test('without handlers no job is claimed', async (t) => {
  const s = setup(t)
  const a = s.start()
  await a.connect()
  await a.life.wake()
  assert.equal(s.site.ops('claim').length, 0)
})

test('Claude takes over while ChatGPT is at its usage limit, and only then', async (t) => {
  const s = setup(t)
  const asked: string[] = []
  const fails: Record<string, string> = { codex: 'You’ve hit your usage limit. Try again at 1:00 AM.' }
  const a = s.start(
    { test: { run: async (_j, ctx) => ({ text: await ctx.infer('sys', 'ask') }) } },
    {
      models: () => defaults,
      infer: async (m) => {
        asked.push(m.id)
        if (fails[m.id]) throw Error(fails[m.id])
        return m.id
      },
    },
  )
  s.site.jobs = [job()]
  await a.connect()
  assert.deepEqual(asked, ['codex', 'claude'])
  assert.deepEqual(s.site.finished.at(-1)!.result, { text: 'claude' })
  // Claude is no help either: the limit is what Zach should read.
  fails.claude = 'Sign in to Claude.'
  s.site.jobs = [job()]
  await a.life.wake()
  assert.match(s.site.finished.at(-1)!.error!, /usage limit/)
  // Any other problem is not a reason to switch.
  fails.codex = 'Provider exited before finishing.'
  asked.length = 0
  s.site.jobs = [job()]
  await a.life.wake()
  assert.deepEqual(asked, ['codex'])
})

test('jobs run one after another until none is left, then every minute', async (t) => {
  const s = setup(t)
  let running = 0
  const seen: unknown[] = []
  const a = s.start({
    test: {
      run: async (j, ctx) => {
        assert.equal(++running, 1)
        seen.push(j.payload.n)
        const text = await ctx.infer('sys', 'ask')
        await ctx.call('plan', { items: [] })
        running--
        return { text }
      },
    },
  })
  s.site.jobs = [job({ payload: { n: 1 } }), job({ payload: { n: 2 } })]
  await a.connect()
  assert.deepEqual(seen, [1, 2])
  assert.deepEqual(
    s.site.finished.map((f) => f.result),
    [{ text: 'sys/ask' }, { text: 'sys/ask' }],
  )
  assert.deepEqual(s.site.ops('claim')[0].input, { kinds: ['test'], started: true })
  assert.deepEqual(
    s.site.ops('claim').map((c) => c.input.started),
    [true, undefined, undefined],
  )
  s.clock.now += 50_000
  await a.life.tick()
  assert.equal(s.site.ops('claim').length, 3)
  s.clock.now += 60_000
  await a.life.tick()
  assert.equal(s.site.ops('claim').length, 4)
  await a.life.wake()
  assert.equal(s.site.ops('claim').length, 5)
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM life_jobs').get()!.n, 0)
})

test('a claim whose answer was lost is asked for again as a fresh start', async (t) => {
  const s = setup(t)
  const a = s.start({ test: { run: async () => {} } })
  await a.connect()
  s.site.on.claim = () => Error('cut off')
  await a.life.wake()
  delete s.site.on.claim
  await a.life.wake()
  assert.deepEqual(
    s.site.ops('claim').map((c) => c.input.started),
    [true, undefined, true],
  )
})

test('a failed job reports why, and its finished steps are kept for the next try', async (t) => {
  const s = setup(t)
  const did: string[] = []
  let broken = true
  const a = s.start({
    test: {
      run: async (_, { step }) => {
        const n = await step('ask', () => (did.push('ask'), 7))
        await step('nothing', () => void did.push('nothing'))
        if (broken) throw Error('No luck.')
        return { n }
      },
    },
  })
  const j = job()
  s.site.jobs = [j]
  await a.connect()
  assert.deepEqual(s.site.finished[0], { job: j.id, lease: j.lease, error: 'No luck.' })
  assert.equal(s.failures.length, 1)
  broken = false
  s.site.jobs = [{ ...j, lease: randomUUID(), attempts: 2 }]
  await a.life.wake()
  assert.deepEqual(s.site.finished[1].result, { n: 7 })
  assert.deepEqual(did, ['ask', 'nothing'])
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM life_steps').get()!.n, 0)
})

test('a job can use its pillar’s own address, with the same key and checks, and no other', async (t) => {
  const s = setup(t)
  const errors: string[] = []
  s.site.on.pantry = () => ({ items: ['rice'] })
  s.site.on.broken = () => ({ items: 5 })
  const a = s.start({
    test: {
      run: async (_, { pillar }) => {
        const answer = z.object({ items: z.array(z.string()) })
        for (const path of ['diet/broken', '../login', 'diet/pantry?x=1', 'https://evil.example/a'])
          await pillar(path, {}, answer).catch((e: Error) => errors.push(e.message))
        return await pillar('diet/pantry', { all: true }, answer)
      },
    },
  })
  s.site.jobs = [job()]
  await a.connect()
  assert.deepEqual(s.site.finished[0].result, { items: ['rice'] })
  assert.match(errors[0], /could not be read/)
  assert.equal(errors.filter((e) => e.startsWith('Not a pillar address')).length, 3)
  const sent = s.site.requests.filter((r) => !r.url.includes('/api/life/'))
  assert.deepEqual(
    sent.map((r) => r.url),
    [SITE + '/api/diet/broken', SITE + '/api/diet/pantry'],
  )
  assert(sent.every((r) => r.init.redirect === 'manual'))
})

test('a crash in the middle of a job: it is claimed again and finished steps do not repeat', async (t) => {
  const s = setup(t)
  const did: string[] = []
  const reached = deferred<void>()
  const j = job()
  s.site.jobs = [j]
  const a = s.start({
    test: {
      run: async (_, { step }) => {
        await step('first', () => void did.push('first'))
        reached.resolve()
        await new Promise(() => {})
      },
    },
  })
  await a.life.handle('lifeConnect', { site: SITE, key: KEY })
  await reached.promise
  a.kill()
  await settle()
  assert.equal(s.site.finished.length, 0)
  assert.deepEqual(s.failures, [])
  s.site.jobs = [{ ...j, lease: randomUUID() }]
  const b = s.start({
    test: {
      run: async (_, { step }) => {
        await step('first', () => void did.push('first again'))
        await step('second', () => void did.push('second'))
        return { done: true }
      },
    },
  })
  await b.life.wake()
  assert.deepEqual(did, ['first', 'second'])
  assert.equal(s.site.ops('claim')[1].input.started, true)
  assert.equal(s.site.finished.length, 1)
})

test('a crash after a job, before the site heard: the result is sent first and nothing reruns', async (t) => {
  const s = setup(t)
  let runs = 0
  const handlers = { test: { run: async () => ({ run: ++runs }) } }
  const j = job()
  s.site.jobs = [j]
  s.site.on.finish = () => Error('down')
  const a = s.start(handlers)
  await a.connect()
  a.kill()
  delete s.site.on.finish
  s.site.calls = []
  const b = s.start(handlers)
  await b.life.wake()
  assert.deepEqual(s.site.finished, [{ job: j.id, lease: j.lease, result: { run: 1 } }])
  assert.deepEqual(
    s.site.ops('finish', 'claim').map((c) => c.op),
    ['finish', 'claim'],
  )
  assert.equal(runs, 1)
})

test('a crash before a claimed job ran: the next launch claims and runs it once', async (t) => {
  const s = setup(t)
  let runs = 0
  const handlers = { test: { run: async () => void runs++ } }
  const a = s.start(handlers)
  await a.connect()
  const answer = deferred<unknown>()
  s.site.on.claim = () => answer.promise
  void a.life.wake()
  await settle()
  a.kill()
  const j = job()
  answer.resolve({ job: j })
  await settle()
  assert.equal(runs, 0)
  delete s.site.on.claim
  s.site.jobs = [j]
  await s.start(handlers).life.wake()
  assert.equal(runs, 1)
  assert.equal(s.site.finished.length, 1)
})

test('a lost lease ends the round, and the result is used if the job comes back', async (t) => {
  const s = setup(t)
  let runs = 0
  const j = job()
  s.site.jobs = [j, { ...j, lease: randomUUID() }]
  s.site.on.finish = () => ({ ok: false })
  const a = s.start({ test: { run: async () => ({ run: ++runs }) } })
  await a.connect()
  assert.equal(s.site.ops('finish').length, 1)
  assert.equal(s.site.ops('claim').length, 1)
  delete s.site.on.finish
  await a.life.wake()
  assert.equal(runs, 1)
  assert.deepEqual(s.site.finished[0].result, { run: 1 })
  assert.notEqual(s.site.finished[0].lease, j.lease)
})

test('a result the site refuses is reported as a failure instead of blocking the queue', async (t) => {
  const s = setup(t)
  s.site.on.finish = (d) => (d.result ? refuse(400, 'Too big.') : (s.site.finished.push(d), { ok: true }))
  s.site.jobs = [job(), job()]
  const a = s.start({ test: { run: async () => ({ big: true }) } })
  await a.connect()
  assert.deepEqual(
    s.site.finished.map((f) => f.error),
    Array(2).fill('The site refused the result. Too big.'),
  )
})

test('a job is stopped after 18 minutes, before its lease ends', async (t) => {
  const s = setup(t)
  const started = deferred<AbortSignal>()
  s.site.jobs = [job()]
  const a = s.start({
    test: {
      run: async (_, ctx) => {
        started.resolve(ctx.signal)
        // Ignores the signal, which must not hold up the queue.
        await new Promise(() => {})
      },
    },
  })
  await a.life.handle('lifeConnect', { site: SITE, key: KEY })
  const signal = await started.promise
  s.clock.now += 17 * 60_000
  void a.life.tick()
  await settle()
  assert.equal(signal.aborted, false)
  s.clock.now += 60_000
  await a.life.tick()
  assert.equal(signal.aborted, true)
  assert.match(s.site.finished[0].error, /longer than 18 minutes/)
})

test('agents read the notepad while connected, and a site without one says so', async (t) => {
  const s = setup(t)
  const pad = {
    now: hours(0),
    timezone: 'UTC',
    day: '2027-01-05',
    todos: [
      { title: 'Water bill', day: '2027-01-02' },
      { title: 'Drill bit', doneAt: hours(-1) },
    ],
    events: [
      { title: 'Dentist', startsAt: '2027-01-05T15:00:00Z', endsAt: '2027-01-05T16:00:00Z', allDay: false },
    ],
    notes: [
      { text: 'Shelf\n72 inches', updatedAt: hours(0) },
      { text: 'Long\n' + 'x'.repeat(50_000), updatedAt: hours(-1) },
    ],
  }
  let there = true
  const a = s.start(
    {},
    {
      fetch: (async (url: string, init: RequestInit) =>
        String(url).endsWith('/api/notes/view')
          ? Response.json(there ? pad : { error: 'Unknown request.' }, { status: there ? 200 : 404 })
          : s.site.fetch(url, init)) as typeof fetch,
    },
  )
  assert.equal(a.life.ready(), false)
  await a.connect()
  assert.equal(a.life.ready(), true)
  const all = await a.life.notepad('')
  assert.match(all, /- \[ \] Water bill \(2027-01-02, late\)\n- \[x\] Drill bit/)
  assert.match(all, /Jan 5, 3:00\sPM: Dentist/)
  assert.match(all, /Shelf\n72 inches[^]*Long\nx+\n\[cut\]/)
  assert.ok(all.length < 30_000)
  const some = await a.life.notepad(' SHELF ')
  assert.ok(some.includes('72 inches') && !some.includes('Water bill') && !some.includes('Long'))
  there = false
  await assert.rejects(a.life.notepad(''), /Unknown request/)
  assert.equal((await a.state()).link, 'ok')
})

test('disconnecting stops a running job without reporting it', async (t) => {
  const s = setup(t)
  const started = deferred<AbortSignal>()
  s.site.jobs = [job()]
  const a = s.start({
    test: { run: async (_, ctx) => (started.resolve(ctx.signal), new Promise<void>(() => {})) },
  })
  await a.life.handle('lifeConnect', { site: SITE, key: KEY })
  const signal = await started.promise
  await a.life.handle('lifeDisconnect', {})
  await settle()
  assert.equal(signal.aborted, true)
  assert.equal(s.site.finished.length, 0)
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM life_jobs').get()!.n, 0)
  assert.deepEqual(s.failures, [])
})
