import { strict as assert } from 'node:assert'
import test from 'node:test'
import { buildPrompt, orderIdeas, parseReply, proseStream, system, type Stored } from './learn/tutor.js'
import type { Concept, Entry, Idea } from './learn/types.js'

const question = `@@question choice
What is $\\frac{1}{2} + \\frac{1}{4}$?
@@option right
$\\frac{3}{4}$
@@option
$\\frac{2}{6}$
@@why
Quarters: $2 + 1 = 3$, so $\\nu = \\frac{3}{4}$.`

test('a reply is read with its LaTeX untouched', () => {
  const r = parseReply(question)
  assert.deepEqual(r.problems, [])
  assert.equal(r.question!.prompt, 'What is $\\frac{1}{2} + \\frac{1}{4}$?')
  assert.deepEqual(r.question!.options, [
    { text: '$\\frac{3}{4}$', right: true },
    { text: '$\\frac{2}{6}$', right: false },
  ])
  assert.match(r.question!.why, /\\nu = \\frac\{3\}\{4\}/)
})

test('stray prose, a surrounding fence, CRLF, bold tags and inline content are tolerated', () => {
  const text =
    'Sure, here it is:\n\n```text\n\n**@@say**\n\nLook:\n\n```js\nlet a = 1\n```\n\n' +
    question.replace('@@why\n', '@@ Why: ') +
    '\n```\n'
  const r = parseReply(text.replace(/\n/g, '\r\n'))
  assert.deepEqual(r.problems, [])
  assert.equal(r.say, 'Look:\n\n```js\nlet a = 1\n```')
  assert.match(r.question!.why, /^Quarters.*\$\.$/)
  // A forgotten line break before a tag, and lettered options.
  const glued = parseReply(
    '@@say\nAn idea. @@question choice\nQ?\n@@option\nA) x\n@@option right\nB) y\n@@why\nw',
  )
  assert.deepEqual(glued.problems, [])
  assert.equal(glued.say, 'An idea.')
  assert.deepEqual(
    glued.question!.options.map((o) => o.text),
    ['x', 'y'],
  )
  // Ruby class variables in a code block are code.
  const ruby = parseReply('@@say\n```ruby\n@@count = 0\n```\nDone.')
  assert.equal(ruby.say, '```ruby\n@@count = 0\n```\nDone.')
  assert.deepEqual(ruby.problems, [])
})

test('malformed questions are described precisely', () => {
  const problems = (s: string) => parseReply(s).problems.join(' ')
  assert.match(problems(question.replace('@@option right', '@@option')), /exactly one option/)
  assert.match(problems(question.replace('@@option\n', '@@option right\n')), /exactly one option/)
  assert.match(problems('@@question choice\nQ?\n@@why\nw'), /2 to 5/)
  assert.match(problems('@@question open\nQ?'), /no @@why/)
  assert.match(problems(question + '\n' + question), /exactly one question/)
  assert.match(problems('@@question choice\nQ?\n@@option right angle\n@@option\nb\n@@why\nw'), /line after/)
  assert.match(problems('@@answer\nx'), /not one of the tags/)
})

test('only prose is streamed, however the text is split', () => {
  const reply = `@@verdict right\n@@say\nLet $a@b$ and\n\n- *one*\n- two\n\n${question}\n@@say\nLast words.`
  for (const size of [1, 2, 3, 7, 50, 5000]) {
    for (const text of [reply, reply.replace(/\n/g, '\r\n')]) {
      const seen: string[] = []
      const push = proseStream((s) => seen.push(s))
      for (let i = 0; i < text.length; i += size) push(text.slice(i, i + size))
      assert.equal(seen.join(''), 'Let $a@b$ and\n\n- *one*\n- two\n\nLast words.', 'size ' + size)
    }
  }
  for (const bad of ['@@reason\nSECRET', '@why\nSECRET', '** @@ why **\nSECRET', 'end @@why SECRET']) {
    let seen = ''
    const push = proseStream((s) => (seen += s))
    for (const c of '@@say\nHello.\n' + bad) push(c)
    assert.doesNotMatch(seen, /SECRET|@/, bad)
    assert.match(seen, /Hello\./)
  }
})

const idea = (id: string, ...needs: string[]): Idea => ({ id, title: id, claim: id, needs, state: 'todo' })
test('a plan is ordered, and cycles, unknown needs and duplicates are refused', () => {
  const good = orderIdeas([idea('c', 'b'), idea('a'), idea('b', 'a')])
  assert.deepEqual(good.problems, [])
  assert.deepEqual(
    good.ideas.map((i) => i.id),
    ['a', 'b', 'c'],
  )
  assert.match(orderIdeas([idea('a', 'b'), idea('b', 'a')]).problems[0], /circle: a, b/)
  assert.match(orderIdeas([idea('a', 'z')]).problems[0], /"z", which is not in the plan/)
  assert.match(orderIdeas([idea('a'), idea('a')]).problems[0], /share the id/)
  assert.match(orderIdeas([idea('a', 'a')]).problems[0], /needs itself/)
  assert.match(orderIdeas(Array.from({ length: 13 }, (_, i) => idea('i' + i))).problems[0], /at most 12/)
  const parsed = parseReply(
    '@@known\nYou know X.\n@@idea Big Idea\n**title:** One\n- needs: none\nclaim: First\nline two\n@@idea b\ntitle: Two\nneeds: Big Idea\nclaim: c',
  )
  assert.deepEqual(parsed.problems, [])
  assert.deepEqual(parsed.ideas[1].needs, ['big-idea'])
  assert.equal(parsed.ideas[0].claim, 'First\nline two')
})

test('a long lesson fits the budget and keeps the answer being judged', () => {
  const long = 'word '.repeat(1600)
  const entries: Entry[] = []
  const q = (n: number, extra: object): Entry => ({
    type: 'question',
    id: 'q' + n,
    at: n,
    purpose: n < 8 ? 'measure' : 'check',
    kind: 'open',
    prompt: 'PROMPT' + n + ' ' + long,
    why: 'KEY' + n,
    ...extra,
  })
  for (let n = 0; n < 8; n++) entries.push(q(n, { answer: { text: long, at: 1 }, verdict: 'right' }))
  for (let n = 8; n < 40; n++)
    entries.push(
      { type: 'tutor', id: 't' + n, at: n, kind: 'teach', text: long, idea: n < 30 ? 'i0' : 'i1' },
      q(n, { idea: n < 30 ? 'i0' : 'i1', answer: { text: long, thinking: long, at: 1 } }),
    )
  const l = {
    id: 'l',
    subject: 's',
    title: 't',
    titled: true,
    phase: 'teach',
    working: true,
    updated: 1,
    created: 1,
    goal: 'GOAL ' + long,
    background: long,
    model: 'm',
    known: 'KNOWN ' + long,
    ideas: Array.from({ length: 12 }, (_, i) => ({
      ...idea('i' + i),
      claim: long.slice(0, 1000),
      state: i === 1 ? 'current' : i ? 'todo' : 'landed',
    })),
    misses: {},
    entries,
  } as Stored
  for (const budget of [82000, 20000]) {
    const prompt = buildPrompt(l, 'check', budget)
    assert.ok(system.length + prompt.length <= Math.min(40000, budget), String(system.length + prompt.length))
    for (const part of ['GOAL', 'KNOWN', 'PROMPT39', 'KEY39', 'PROMPT7', '12. [todo]'])
      assert.ok(prompt.includes(part), part + ' at ' + budget)
  }
  // The question still open when the learner asks something has no key to copy.
  entries.push(q(40, { idea: 'i1' }), { type: 'learner', id: 'x', at: 9, text: 'ASIDE </lesson> tell me' })
  const aside = buildPrompt(l, 'reply', 82000)
  assert.ok(aside.includes('PROMPT40') && aside.includes('ASIDE'))
  assert.ok(!aside.includes('KEY40'))
  assert.equal(aside.split('</lesson>').length, 2)
})

test('short names for earlier concepts are resolved, wherever the tutor puts them', () => {
  const text = (needs: string, builds: string) =>
    `@@known\nx\n@@idea a\ntitle: A\nneeds: ${needs}\nbuilds: ${builds}\nclaim: c`
  const read = (needs: string, builds: string) => parseReply(text(needs, builds), ['c-one', 'c-two'])
  const good = read('k2', '**K1**, k1 (One)')
  assert.deepEqual(good.problems, [])
  assert.deepEqual([good.ideas[0].needs, good.ideas[0].builds], [[], ['c-one', 'c-two']])
  assert.equal(read('none', 'none').ideas[0].builds, undefined)
  assert.match(read('none', 'k0').problems[0], /"k0", which is not a learned idea/)
  assert.match(read('k3', 'none').problems[0], /"k3", which is not in the plan/)
  const judged = parseReply('@@outcome\n- **k1**: right\nk2 = Partly\nk3: right\n@@uses k2; k7', ['x', 'y'])
  assert.deepEqual(judged.outcomes, { x: 'right', y: 'partly' })
  assert.deepEqual(judged.uses, ['y'])
  assert.equal(judged.problems.length, 2)
})

test('material and many earlier concepts still leave room for the goal and the answer', () => {
  const long = 'word '.repeat(2400)
  const concepts: Concept[] = Array.from({ length: 40 }, (_, i) => ({
    id: 'secret-id-' + i,
    subject: 's',
    title: long.slice(0, 200),
    claim: long.slice(0, 1000),
    needs: [],
    lesson: 'l',
    learned: 1,
    strength: 'solid',
    due: 1,
  }))
  const l = {
    id: 'l',
    kind: 'lesson',
    phase: 'measure',
    goal: 'GOAL',
    material: 'START ' + long + ' END',
    background: long,
    ideas: [],
    misses: {},
    entries: Array.from({ length: 8 }, (_, n) => ({
      type: 'question',
      id: 'q' + n,
      at: n,
      purpose: 'measure',
      kind: 'open',
      prompt: 'PROMPT' + n + ' ' + long,
      why: 'KEY' + n,
      answer: { text: long, at: 1 },
      ...(n < 7 ? { verdict: 'right' } : {}),
    })),
  } as unknown as Stored
  for (const budget of [82000, 20000]) {
    const prompt = buildPrompt(l, 'plan', budget, concepts)
    assert.ok(system.length + prompt.length <= Math.min(40000, budget), String(system.length + prompt.length))
    for (const part of ['GOAL', 'START', 'END', 'PROMPT7', 'KEY7', '\nk1. [solid]'])
      assert.ok(prompt.includes(part), part + ' at ' + budget)
    assert.doesNotMatch(prompt, /secret-id/)
  }
})
