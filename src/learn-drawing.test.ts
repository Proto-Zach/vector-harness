import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  checkDrawings,
  color,
  describeDrawings,
  formula,
  readGraph,
  readSketch,
  settle,
  ticks,
} from './learn/drawing.js'

const fence = (kind: string, body: string) => '```' + kind + '\n' + body + '\n```'
const svg = (body: string) => `<svg viewBox="0 0 480 200"><title>A test</title>${body}</svg>`

test('a formula follows the usual order of operations', () => {
  const at = (f: string, x = 2) => formula(f)(x)
  assert.equal(at('1+2*x^2'), 9)
  assert.equal(at('-x^2'), -4)
  assert.equal(at('2^-1'), 0.5)
  assert.equal(at('2^3^2'), 512)
  assert.equal(at('10-3-2'), 5)
  assert.equal(at('3x(x+1)'), 18)
  assert.equal(at('2 sin(pi/2) − 1'), 1)
  assert.equal(at('if(x<=2, max(1, 5), 7)'), 5)
  assert.equal(at('mod(-1, 4)'), 3)
  assert.equal(at('1.5e2'), 150)
  assert.equal(at('2e', 0), 2 * Math.E)
  for (const bad of [
    '',
    'x+',
    '(x',
    'x)',
    'foo(x)',
    'constructor',
    'sin x',
    'min(1)',
    'if(x,1)',
    'x;1',
    'x=2',
    '__proto__',
  ])
    assert.throws(() => formula(bad), bad)
})

test('a graph reads its axes, curves, points and marks', () => {
  const g = readGraph(
    'title: T: with a colon\nx: Time (s), 0 to 2*pi\ny: Speed\ncurve A: y = sin(x)\npoints B: (1, 0.5) (2, -0.5)\nmark Here: 3',
  )
  assert.equal(g.title, 'T: with a colon')
  assert.deepEqual([g.x.label, g.x.from, g.x.to], ['Time (s)', 0, 2 * Math.PI])
  assert.ok(g.y.from < -1 && g.y.to > 1)
  assert.equal(g.curves[0].at(0), 0)
  assert.deepEqual(g.points[0].at[1], [2, -0.5])
  assert.deepEqual(g.marks, [{ name: 'Here', x: 3 }])
  assert.equal(readGraph('x: a, 0 to 9\ny: b\ncurve: x').y.from, 0)
  assert.throws(() => readGraph('x: a\ncurve A: x'), /needs a range/)
  assert.throws(() => readGraph('x: a, 0 to 1\ncurve A: ln(-1)'), /no values/)
  assert.throws(() => readGraph('x: a, 0 to 1\ny: b, 5 to 6\ncurve A: x'), /outside the y range/)
  assert.throws(() => readGraph('x: a, 0 to 1\n' + 'curve A: x\n'.repeat(5)), /at most 4/)
  assert.throws(() => readGraph('hello'), /must start with/)
  assert.deepEqual(ticks(0, 10, 5), [0, 2, 4, 6, 8, 10])
  assert.deepEqual(ticks(-0.3, 0.3, 6), [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3])
})

test('only plain shapes and values survive a sketch', () => {
  const s = readSketch(
    svg(
      `<defs><marker id="a"><script>x</script></marker></defs>
       <g onclick="evil()" stroke="red"><line x1="1" y1="2" x2="3" y2="4" marker-end="url(#a)" href="javascript:x"/></g>
       <rect width="9" height="9" fill="url(http://evil)" style="stroke:#00f;background:url(x)"/>
       <circle r="1e3" cx="calc(1px)"/><text class="a" stroke="blue">F &lt; $G$</text>`,
    ),
  )
  assert.deepEqual(s.shapes, [
    {
      tag: 'g',
      attrs: { stroke: 'orange' },
      children: [
        {
          tag: 'line',
          attrs: {
            x1: '1',
            y1: '2',
            x2: '3',
            y2: '4',
            'marker-end': 'arrow',
            fill: 'none',
            stroke: 'orange',
          },
          children: [],
        },
      ],
    },
    { tag: 'rect', attrs: { width: '9', height: '9', fill: 'ink', stroke: 'blue' }, children: [] },
    { tag: 'circle', attrs: { r: '1e3', fill: 'none', stroke: 'ink' }, children: [] },
    { tag: 'text', attrs: { fill: 'ink' }, children: ['F < G'] },
  ])
  for (const tag of ['script', 'image', 'foreignObject', 'use', 'a', 'animate', 'iframe'])
    assert.throws(() => readSketch(svg(`<${tag}></${tag}>`)), /can't be used/, tag)
  assert.throws(() => readSketch(svg('<g><line/>')), /closes nothing/)
  assert.throws(() => readSketch('<svg viewBox="0 0 1 1"><g>'), /never closed/)
  assert.throws(() => readSketch(svg('')), /draws nothing/)
  assert.throws(() => readSketch(svg('<line/>'.repeat(500))), /more than 400/)
  assert.throws(() => readSketch('<svg><line/></svg>'), /viewBox/)
})

test('any color becomes one that shows on the background', () => {
  assert.equal(color('#ff0000', 'stroke'), 'orange')
  assert.equal(color('#4a90d9', 'stroke'), 'blue')
  assert.equal(color('#2a2', 'fill'), 'green')
  assert.equal(color('#000', 'stroke'), 'ink')
  assert.equal(color('white', 'fill'), 'paper')
  assert.equal(color('white', 'text'), 'ink')
  assert.equal(color('none', 'fill'), 'none')
  assert.equal(color('var(--x)', 'fill'), 'ink')
})

test('problems a model can fix are named', () => {
  const problems = (body: string) =>
    checkDrawings('Look:\n\n' + fence('svg', svg(body)) + '\n\nSo.').join(' ')
  assert.equal(problems('<text x="10" y="50">Load</text><text x="10" y="80">Force</text>'), '')
  assert.match(
    problems('<text x="10" y="50">Load</text><text x="20" y="54">Force</text>'),
    /"Load" and "Force" overlap/,
  )
  assert.match(problems('<text x="460" y="50">A long label here</text>'), /runs off the edge/)
  assert.match(
    problems('<g transform="translate(400 0)"><text x="50" y="50">A long label here</text></g>'),
    /runs off the edge/,
  )
  assert.match(checkDrawings(fence('graph', 'x: a, 0 to 1\ncurve A: x+'))[0], /graph can't be shown.*"x\+"/)
  assert.match(checkDrawings(fence('graph', 'x: a, 0 to 1\ncurve A: x'))[0], /no title/)
  assert.deepEqual(checkDrawings(fence('js', '<svg>')), [])
})

test('an unfinished drawing is held back, and a bare one gets its fence', () => {
  const whole = 'Before\n\n' + fence('svg', svg('<line/>')) + '\n\nAfter'
  assert.deepEqual(settle(whole), { text: whole, drawing: false })
  for (let end = whole.indexOf('```svg') + 6; end < whole.indexOf('</svg>') + 9; end++)
    assert.deepEqual(settle(whole.slice(0, end)), { text: 'Before\n\n', drawing: true }, String(end))
  assert.deepEqual(settle('Before\n\n' + svg('<line/>').slice(0, 40)), { text: 'Before\n\n', drawing: true })
  assert.equal(settle('Before\n' + svg('<line/>')).text, 'Before\n\n' + fence('svg', svg('<line/>')) + '\n')
  const code = '```html\n<svg><line/></svg>\n```\nand `<b>`'
  assert.deepEqual(settle(code), { text: code, drawing: false })
})

test('later prompts carry a drawing in words', () => {
  const text =
    'A\n' +
    fence('svg', svg('<text x="1" y="20">Load</text>')) +
    '\nB\n' +
    fence('graph', 'title: T\ncurve A: x')
  assert.equal(describeDrawings(text), 'A\n[Drawing: A test Labels: Load]\nB\n[Graph. title: T; curve A: x]')
})
