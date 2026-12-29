import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { cite, readResearch, renderResearch, researchSystem } from './learn/research.js'
import { Learn } from './learn/service.js'
import { buildPrompt, type Stored } from './learn/tutor.js'
import type { Lesson } from './learn/types.js'
import { claudeFound, codexProcess, complete, webPermission } from './providers.js'
import { defaults, type Model } from './shared.js'

const fake: Model = { id: 'fake', provider: 'claude', label: 'Fake', model: 'x', vision: false, tools: false }
const source = (n: number, url = `https://example.org/${n}`) =>
  `@@source\ntitle: Page ${n}\nurl: ${url}\nsays: Fact ${n}.\n`
const question = '@@question open\nWhy?\n@@why\nBecause.\n'
const plan =
  '@@verdict right\n@@known\nYou know a bit.\n@@idea one\ntitle: One\nneeds: none\nclaim: One is one.\n'

test('notes keep only pages the search returned', () => {
  const text =
    source(1, 'https://www.example.org/a/') +
    source(2, 'https://made-up.example/x') +
    source(3, 'javascript:alert(1)') +
    source(4, 'http://example.org/a') +
    '@@source\ntitle: No facts\nurl: https://example.org/b\n'
  const found = readResearch(text, ['https://example.org/a'])
  assert.deepEqual(found, [{ title: 'Page 1', url: 'https://www.example.org/a/', says: 'Fact 1.' }])
  // Nothing reported: only unusable addresses go.
  assert.equal(readResearch(text).length, 2)
  assert.match(renderResearch(found), /^\[s1\] Page 1 .*\nFact 1\.$/)
})

test('citations are read alone and in lists', () => {
  const mark = (n: number[]) => `<${n}>`
  assert.equal(cite('Hot [s1]. Cold [s2, s3]. a[1] [x]', mark), 'Hot<1>. Cold<2,3>. a[1] [x]')
})

test('Claude may open only pages its search returned', () => {
  const pages = claudeFound({
    query: 'x',
    results: [
      { tool_use_id: 't', content: [{ title: 'A', url: 'https://example.org/a' }] },
      'See https://b.example',
    ],
  })
  assert.deepEqual(pages, ['https://example.org/a'])
  // A page that was opened, and a refusal.
  assert.deepEqual(claudeFound({ result: 'Go to https://c.example', url: 'https://example.org/a' }), [])
  assert.deepEqual(claudeFound('Error: https://d.example'), [])
  const found = new Set(pages)
  const may = (tool: string, input: object) => webPermission(tool, input, found).behavior
  assert.equal(may('WebSearch', { query: 'x' }), 'allow')
  assert.equal(may('WebFetch', { url: 'https://example.org/a', prompt: 'p' }), 'allow')
  assert.equal(may('WebFetch', { url: 'https://example.org/a?leak=1' }), 'deny')
  assert.equal(may('WebFetch', { url: 'http://192.168.1.1/' }), 'deny')
  assert.equal(may('Bash', { command: 'ls' }), 'deny')
})

type Web = (addresses: string[]) => void
function setup(t: TestContext, look: (signal: AbortSignal, web: Web) => Promise<string>, tutor: string[]) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const prompts: string[] = []
  let looked = ''
  const opts: ConstructorParameters<typeof Learn>[1] = {
    infer: async (_m, system, prompt, _image, signal, _delta, _usage, web) => {
      if (system === researchSystem) {
        looked = prompt
        return look(signal, web!)
      }
      assert.equal(web, undefined, 'the tutor can’t search')
      prompts.push(prompt)
      const next = tutor.shift()
      assert.ok(next, 'an unexpected tutor call')
      return next
    },
    models: () => [fake, ...defaults],
    notify: () => {},
    usage: () => {},
  }
  const learn = new Learn(db, opts)
  const until = async (id: string, ready: (l: Lesson) => boolean) => {
    for (let i = 0; i < 500; i++) {
      const l = (await learn.handle('learnGet', { lesson: id })) as Lesson
      if (ready(l)) return l
      await new Promise((r) => setTimeout(r, 2))
    }
    throw Error('It never got there.')
  }
  const create = async (extra = {}) =>
    (
      (await learn.handle('learnCreate', {
        ...{ goal: 'Learn X', background: 'I am Sam', model: 'fake', research: true },
        ...extra,
      })) as Lesson
    ).id
  const answer = async (id: string) => {
    const l = await until(id, (l) => !l.working)
    const q = l.entries.at(-1)!
    await learn.handle('learnAnswer', { lesson: id, question: q.id, answer: { text: 'So' } })
  }
  return { db, opts, learn, prompts, until, create, answer, looked: () => looked }
}

test('the plan waits for the search and gets its notes', async (t) => {
  let finish = () => {}
  const s = setup(
    t,
    (_signal, web) =>
      new Promise((resolve) => {
        finish = () => {
          web(['https://example.org/1'])
          resolve(source(1) + source(2))
        }
      }),
    [question, '@@verdict right\n' + question, plan, plan],
  )
  const id = await s.create()
  await s.answer(id)
  await s.answer(id)
  // The tutor planned without the notes, so it is asked again with them.
  const waiting = await s.until(id, (l) => !!l.research?.awaited)
  assert.equal(waiting.working, true)
  assert.equal(waiting.ideas.length, 0)
  finish()
  const l = await s.until(id, (l) => !l.working)
  assert.equal(l.error, undefined)
  assert.equal(l.phase, 'plan')
  assert.deepEqual(l.research, {
    state: 'done',
    sources: [{ title: 'Page 1', url: 'https://example.org/1', says: 'Fact 1.' }],
  })
  assert.equal(s.prompts.length, 4)
  assert.ok(!s.prompts[2].includes('Notes from the web'))
  assert.match(s.prompts[3], /Notes from the web:\n\[s1\] Page 1/)
  // The search knows the goal, not the learner.
  assert.match(s.looked(), /Learn X/)
  assert.ok(!s.looked().includes('Sam'))
})

test('a failed or unused search leaves the lesson running', async (t) => {
  for (const look of [
    async () => {
      throw Error('No network')
    },
    // Notes without a search are only what the model remembers.
    async () => source(1),
  ]) {
    const s = setup(t, look, [question])
    const id = await s.create()
    const l = await s.until(id, (l) => !l.working && l.research?.state !== 'working')
    assert.equal(l.research?.state, 'failed')
    assert.ok(l.research?.error)
    assert.equal(l.error, undefined)
    assert.equal(l.entries.length, 1)
  }
})

test('the learner can go on without the search', async (t) => {
  // This provider never notices that it was stopped.
  const s = setup(t, () => new Promise(() => {}), [question, '@@verdict right\n' + question, plan])
  const id = await s.create()
  await s.answer(id)
  await s.answer(id)
  await s.until(id, (l) => !!l.research?.awaited)
  await s.learn.handle('learnNoResearch', { lesson: id })
  const l = await s.until(id, (l) => !l.working)
  assert.equal(l.research?.state, 'stopped')
  // The plan it already had is used.
  assert.equal(l.ideas.length, 1)
  assert.equal(s.learn.busy(), false)
})

test('a restart and a deletion end the search', async (t) => {
  const s = setup(t, () => new Promise(() => {}), [question, question])
  const id = await s.create()
  await s.until(id, (l) => !l.working)
  s.learn.dispose()
  const again = new Learn(s.db, s.opts)
  const l = (await again.handle('learnGet', { lesson: id })) as Lesson
  assert.equal(l.research?.state, 'failed')
  const other = await s.create()
  await s.learn.handle('learnDelete', { lesson: other })
  assert.equal(s.learn.busy(), false)
})

test('models that can’t search start a lesson without one', async (t) => {
  const s = setup(t, () => assert.fail('it searched'), [])
  const id = await s.create({ model: 'demo' })
  const l = await s.until(id, (l) => !l.working)
  assert.equal(l.research, undefined)
})

test('long notes leave room for the lesson', () => {
  const sources = Array.from({ length: 8 }, (_, i) => ({
    ...{ title: 'Page ' + i, url: 'https://example.org/' + i, says: 'x'.repeat(900) },
  }))
  const l = {
    ...{ id: 'l', goal: 'The goal', phase: 'measure', entries: [], ideas: [], misses: {}, titled: true },
    research: { state: 'done', sources },
  } as unknown as Stored
  const prompt = buildPrompt(l, 'measure', 20000)
  assert.ok(prompt.length < 20000)
  assert.match(prompt, /The goal/)
})

test('Codex searches its index only when asked to', async (t) => {
  const { path, stream } = codexProcess
  t.after(() => Object.assign(codexProcess, { path, stream }))
  let args: string[] = []
  let queue: any[] = []
  codexProcess.path = async () => 'codex'
  codexProcess.stream = async function* (
    _exe: string,
    given: string[],
    _cwd: unknown,
    _s: unknown,
    init: any,
  ) {
    args = given
    const mode = /web_search="(\w+)"/.exec(given.join(' '))![1]
    const features = Object.fromEntries(
      given.flatMap((a) => /^features\.(\w+)=false$/.exec(a)?.[1] ?? []).map((k) => [k, false]),
    )
    const results: Record<string, unknown> = {
      initialize: {},
      'account/read': { account: { type: 'chatgpt' } },
      'config/read': { config: { features, web_search: mode } },
      'thread/start': {
        ...{ modelProvider: 'openai', approvalPolicy: 'never' },
        ...{ sandbox: { type: 'readOnly', networkAccess: false }, thread: { id: 'th' } },
      },
      'mcpServerStatus/list': { data: [] },
      'turn/start': {},
    }
    const send = (m: any) => {
      if (m.id === undefined) return
      queue.push({ id: m.id, result: results[m.method] })
      if (m.method !== 'turn/start') return
      const item = { type: 'webSearch', id: 'w', query: 'x', results: [{ url: 'https://example.org/1' }] }
      queue.push({ method: 'item/completed', params: { threadId: 'th', item } })
      queue.push({
        method: 'item/completed',
        params: { threadId: 'th', item: { type: 'agentMessage', text: 'Notes' } },
      })
      queue.push({ method: 'turn/completed', params: { threadId: 'th', turn: { status: 'completed' } } })
    }
    init(send)
    while (queue.length) yield { data: queue.shift(), send }
  } as typeof stream
  const model: Model = { ...fake, provider: 'codex' }
  const seen: string[] = []
  const signal = new AbortController().signal
  const ask = (web?: Web) => complete(model, 's', 'p', undefined, signal, () => {}, undefined, web)
  assert.equal(await ask((found) => seen.push(...found)), 'Notes')
  assert.deepEqual(seen, ['https://example.org/1'])
  assert.ok(args.includes('web_search="cached"'))
  queue = []
  await ask()
  assert.ok(args.includes('web_search="disabled"'))
})
