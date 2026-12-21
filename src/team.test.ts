import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, project, read, thread } from './store.js'
import { Engine } from './engine.js'
import { Tools } from './tools.js'

// Teams: workers post progress to a task board and can ask the coordinator
// questions, which the coordinator answers with team reply.
function fixture(t: import('node:test').TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'vector-team-'))
  const root = join(folder, 'project')
  mkdirSync(root)
  const store = new Store(join(folder, 'workspace.sqlite'))
  const p = project(root, 'Example')
  p.auto = true
  p.team = ['claude']
  store.save(p)
  const tools = new Tools(join(folder, 'profiles'))
  const app = new Engine(
    store,
    tools,
    () => {},
    async () => 'finished',
    null,
  )
  t.after(async () => {
    await tools.cleanup()
    store.db.close()
    rmSync(folder, { recursive: true, force: true })
  })
  return { p, lead: p.threads[0], app }
}
const action = (tool: string, args: object) => JSON.stringify({ vector: 1, tool, args })
const jobs = [{ model: 'claude', title: 'Paint', task: 'Paint the fence.' }]

test('a worker asks the coordinator, gets an answer and finishes', async (t) => {
  const { app, p, lead } = fixture(t)
  let board = ''
  app.infer = async (m, _system, prompt) => {
    if (m.id === 'claude') {
      if (prompt.includes('Coordinator: blue')) return 'painted blue'
      if (prompt.includes('Noted on the task board')) return action('ask_lead', { question: 'which color?' })
      return action('progress', { note: 'mixing paint' })
    }
    if (prompt.includes('painted blue')) return 'all done'
    if (prompt.includes('Answer sent')) return action('team', { action: 'wait' })
    if (prompt.includes('Task board:')) {
      board = prompt
      const worker = /\[([0-9a-f-]{36})\] · asking you/.exec(prompt)![1]
      return action('team', { action: 'reply', worker, text: 'blue' })
    }
    if (prompt.includes('which color?')) return action('team', { action: 'status' })
    return action('delegate', { jobs })
  }
  assert.equal(await app.run(p, lead, 'paint the fence'), 'all done')
  const worker = p.threads[1]
  assert.equal(worker.messages.at(-1)?.text, 'painted blue')
  assert.equal(worker.note, 'mixing paint')
  assert.equal(worker.question, undefined)
  assert.match(board, /mixing paint/)
  assert.equal(lead.state, 'Idle')
})

test('a coordinator that ends early still collects its workers', async (t) => {
  const { app, p, lead } = fixture(t)
  app.infer = async (m, _system, prompt) => {
    if (m.id === 'claude')
      return prompt.includes('finished its turn')
        ? 'guessed green'
        : action('ask_lead', { question: 'which color?' })
    return prompt.includes('which color?') ? 'replying now' : action('delegate', { jobs })
  }
  assert.equal(await app.run(p, lead, 'paint the fence'), 'replying now')
  assert.equal(p.threads[1].messages.at(-1)?.text, 'guessed green')
  assert.match(
    lead.messages.at(-1)!.text,
    /Workers finished after the coordinator replied[\s\S]*guessed green/,
  )
  assert.equal(lead.state, 'Idle')
})

test('a worker without a running coordinator is told to continue', async (t) => {
  const { app, p, lead } = fixture(t)
  const worker = thread('Paint', 'claude')
  worker.parentId = lead.id
  p.threads.push(worker)
  app.infer = async (_m, _system, prompt) =>
    prompt.includes('not available') ? 'continued' : action('ask_lead', { question: 'which color?' })
  assert.equal(await app.run(p, worker, 'paint'), 'continued')
})

test('team tools stay with their roles', async (t) => {
  const { app, p, lead } = fixture(t)
  app.infer = async () => action('ask_lead', { question: 'hello?' })
  assert.match(await app.run(p, lead, 'x'), /Only workers can ask/)
  const direct = thread('Direct', 'claude')
  p.threads.push(direct)
  app.infer = async () => action('team', { action: 'status' })
  assert.match(await app.run(p, direct, 'x'), /Only the team coordinator/)
})

test('worker results list changed files and review jobs run read-only', async (t) => {
  const { app, p, lead } = fixture(t)
  p.trusted = true
  let reviewer: import('./shared.js').Thread | undefined
  let systemSeen = ''
  app.infer = async (m, system, prompt) => {
    if (m.id === 'claude') {
      if (prompt.includes('Review notes.md')) {
        reviewer = p.threads.find((x) => x.title === 'Review')
        return prompt.includes('Plan mode blocked')
          ? 'looks fine'
          : action('write', { file: 'notes.md', text: 'x' })
      }
      return prompt.includes('Saved notes.md')
        ? 'wrote notes'
        : action('write', { file: 'notes.md', text: 'hello' })
    }
    systemSeen = system
    if (prompt.includes('Plan mode blocked write')) return 'reviewed'
    if (prompt.includes('Files changed: notes.md'))
      return action('delegate', {
        jobs: [{ model: 'claude', title: 'Review', task: 'Review notes.md', review: true }],
      })
    return action('delegate', { jobs })
  }
  assert.equal(await app.run(p, lead, 'write notes'), 'reviewed')
  assert.equal(reviewer?.mode, 'plan')
  // The reviewer's attempt to edit was blocked; the worker's edit stands.
  assert.equal(read(p, 'notes.md').text, 'hello')
  // Codex lead, Claude worker, default policy: review only risky or large
  // changes, and then by the other provider.
  assert.match(systemSeen, /review job only for risky or large changes.*different provider/)
})

test('a job without a model goes to the smallest teammate', async (t) => {
  const { app, p, lead } = fixture(t)
  p.team = ['claude:opus', 'claude', 'claude:haiku']
  const seen: string[] = []
  app.infer = async (m, system, prompt) => {
    if (m.id !== lead.model) {
      seen.push(m.id)
      return 'done'
    }
    if (prompt.includes('done')) return 'all done'
    assert.match(system, /claude:haiku \(small\)/)
    assert.match(system, /claude:opus \(large\)/)
    return action('delegate', { jobs: [{ title: 'Look', task: 'List the files.' }] })
  }
  assert.equal(await app.run(p, lead, 'list files'), 'all done')
  assert.deepEqual(seen, ['claude:haiku'])
})

test('a job with a card links the worker and moves the card to review when it finishes', async (t) => {
  const { app, p, lead } = fixture(t)
  // The engine owns the board and has already attached its settle hook.
  const card = app.kanban.add(p.id, { title: 'Paint the fence' }, 'user')
  let during: import('./board.js').Card | undefined
  app.infer = async (m, _system, prompt) => {
    if (m.id === 'claude') {
      during = app.kanban.get(p.id, card.id)
      return 'painted'
    }
    if (prompt.includes('painted')) return 'all done'
    return action('delegate', { jobs: [{ ...jobs[0], card: 'K-' + card.id }] })
  }
  assert.equal(await app.run(p, lead, 'paint the fence'), 'all done')
  const worker = p.threads.find((w) => w.parentId === lead.id)!
  assert.equal(worker.card, card.id)
  assert.equal(worker.state, 'Idle')
  assert.equal(during?.column, 'progress')
  assert.deepEqual(during?.threads, [worker.id])
  const after = app.kanban.get(p.id, card.id)!
  assert.equal(after.column, 'review')
  assert.deepEqual(after.threads, [worker.id])
  // One settle hook: the review move is logged once.
  assert.equal(after.history.filter((h) => /Ready for review/.test(h.text)).length, 1)
})

const many = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ model: 'claude', title: 'Job ' + i, task: 'Do part ' + i + '.' }))
const busy = (app: Engine, project: string, id: string) =>
  app.active.set(id, { controller: new AbortController(), project } as any)

test('a project runs up to 10 chats at once, the coordinator included', async (t) => {
  const { app, p, lead } = fixture(t)
  app.infer = async (m, _system, prompt) => {
    if (m.id === 'claude') return 'part done'
    return prompt.includes('part done') ? 'all done' : action('delegate', { jobs: many(4) })
  }
  // Four at once used to fail with "Too many active workers."
  assert.equal(await app.run(p, lead, 'split it up'), 'all done')
  assert.equal(p.threads.filter((w) => w.parentId === lead.id).length, 4)
  // The running coordinator is one of the 10: nine workers fit, ten do not.
  busy(app, p.id, lead.id)
  await assert.rejects(
    app.delegate(p, lead, many(10), new AbortController().signal),
    /Too many active chats in this project/,
  )
  assert.equal(p.threads.filter((w) => w.parentId === lead.id).length, 4)
  // Chats that are not workers (a scheduled task, a board chat) count too.
  busy(app, p.id, 'board-chat')
  await assert.rejects(
    app.delegate(p, lead, many(9), new AbortController().signal),
    /Too many active chats in this project/,
  )
  app.active.delete('board-chat')
  await app.delegate(p, lead, many(9), new AbortController().signal)
  assert.equal(p.threads.filter((w) => w.parentId === lead.id).length, 13)
})

test('delegate refuses a card named twice, or already running, before starting anyone', async (t) => {
  const { app, p, lead } = fixture(t)
  const card = app.kanban.add(p.id, { title: 'Paint the fence' }, 'user')
  const before = p.threads.length
  busy(app, p.id, lead.id)
  await assert.rejects(
    app.delegate(
      p,
      lead,
      [
        { ...jobs[0], card: 'K-' + card.id },
        { ...jobs[0], title: 'Paint again', card: card.id },
      ],
      new AbortController().signal,
    ),
    /K-1 appears in more than one job/,
  )
  assert.equal(p.threads.length, before)
  assert.deepEqual(app.kanban.get(p.id, card.id)?.threads, [])
  // A card whose linked chat is still running.
  const other = thread('Earlier', 'claude')
  p.threads.push(other)
  app.kanban.link(p, other, card.id)
  busy(app, p.id, other.id)
  await assert.rejects(
    app.delegate(p, lead, [{ ...jobs[0], card: card.id }], new AbortController().signal),
    /K-1 already has a running chat/,
  )
  assert.deepEqual(app.kanban.get(p.id, card.id)?.threads, [other.id])
})

test('delegate checks capacity and cards again after the share approval', async (t) => {
  const { app, p, lead } = fixture(t)
  const card = app.kanban.add(p.id, { title: 'Paint the fence' }, 'user')
  busy(app, p.id, lead.id)
  lead.sensitive = true
  const before = p.threads.length
  // While the approval is open, other chats fill the project.
  app.ask = async () => {
    for (let n = 0; n < 8; n++) busy(app, p.id, 'other-' + n)
    return 'allow'
  }
  await assert.rejects(app.delegate(p, lead, many(2), new AbortController().signal), /Too many active chats/)
  assert.equal(p.threads.length, before)
  for (let n = 0; n < 8; n++) app.active.delete('other-' + n)
  // While the approval is open, the card gets a running chat elsewhere.
  app.ask = async () => {
    const other = thread('Started by hand', 'claude')
    p.threads.push(other)
    app.kanban.link(p, other, card.id)
    busy(app, p.id, other.id)
    return 'allow'
  }
  await assert.rejects(
    app.delegate(p, lead, [{ ...jobs[0], card: card.id }], new AbortController().signal),
    /K-1 already has a running chat/,
  )
  assert.equal(app.kanban.get(p.id, card.id)?.threads.length, 1)
  assert.equal(p.threads.filter((w) => w.parentId === lead.id).length, 0)
})
