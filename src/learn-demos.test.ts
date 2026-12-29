import { strict as assert } from 'node:assert'
import test from 'node:test'
import { checkDemo, readDemo } from './learn/demos.js'
import { checkDrawings, describeDrawings, settle } from './learn/drawing.js'
import { parseReply, system } from './learn/tutor.js'

const spring = `title: A mass on a spring
slider Mass (kg) m: 1 to 10, start 2, step 0.5
play Time (s) t: 0 to 6
let w: sqrt(20/m)
show Period (s): 2*pi/w
<svg viewBox="0 0 480 200"><line x1="20" y1="100" x2="{220+80*cos(w*t)}" y2="100"/><circle cx="{240+80*cos(w*t)}" cy="100" r="{12+2*m}" fill="blue"/><text x="20" y="30">Mass {m} kg</text></svg>`
const fenced = (body: string) => '```demo\n' + body + '\n```'

test('a demo gives a new picture for each position', () => {
  const demo = readDemo(spring)
  assert.deepEqual(demo.start, { m: 2, t: 0 })
  assert.equal(demo.sliders[0].label, 'Mass (kg)')
  assert.equal(demo.play!.speed, 1)
  const first = demo.at(demo.start)
  assert.equal(first.sketch!.shapes[1].attrs.cx, '320')
  assert.deepEqual(first.sketch!.shapes[2].children, ['Mass 2 kg'])
  assert.ok(Math.abs(first.shown[0].value - (2 * Math.PI) / Math.sqrt(10)) < 1e-9)
  const later = demo.at({ m: 5, t: Math.PI / 2 })
  assert.equal(later.sketch!.shapes[1].attrs.cx, '160')
  assert.equal(later.sketch!.shapes[1].attrs.r, '22')
  assert.deepEqual(checkDemo(spring), [])
})

test('a demo graph uses the slider values', () => {
  const demo = readDemo(
    'title: T\nslider Rate k: 0.1 to 1, start 0.5\nx: t, 0 to 10\ny: v, 0 to 1\ncurve v: exp(-k*x)\nmark half: ln(2)/k',
  )
  const at = (k: number) => demo.at({ k }).graph!
  assert.ok(Math.abs(at(1).curves[0].at(1) - Math.exp(-1)) < 1e-9)
  assert.ok(Math.abs(at(0.1).marks[0].x - Math.LN2 / 0.1) < 1e-9)
})

test('sliders get sensible steps and starts', () => {
  const of = (rest: string) =>
    readDemo(`slider A a: ${rest}\nx: x, 0 to 1\ny: y, 0 to 1\ncurve c: a*x`).sliders[0]
  assert.equal(of('0 to 10').step, 0.1)
  assert.equal(of('0 to 10').start, 5)
  assert.equal(of('0 to 2*pi, start pi').to, 2 * Math.PI)
  assert.throws(() => of('5 to 1'), /must go up/)
  assert.throws(() => of('0 to 1, start 4'), /outside its range/)
})

test('the tutor is told what is wrong with a demo', () => {
  const wrong = (body: string, reason: RegExp) => assert.match(checkDrawings(fenced(body)).join('\n'), reason)
  wrong(spring.replace('title: A mass on a spring\n', ''), /no title: line/)
  wrong(spring.replace('sqrt(20/m)', 'sqrt(20/q)'), /can't be read near "q"/)
  wrong(spring.replace('1 to 10', '0 to 10'), /has no value when m is 0/)
  wrong(spring.replace('220+80*cos(w*t)', '220+800*m'), /leaves the picture when/)
  wrong(spring.replace(/\{[^}]*\}/g, '10'), /Nothing in the sketch changes/)
  wrong(spring.replace('let w', 'let e'), /already means something/)
  wrong(spring.replace('let w', 'let m'), /given twice/)
  wrong('title: T\nx: x, 0 to 1\ny: y, 0 to 1\ncurve c: x', /no slider/)
  wrong('title: T\nslider A a: 0 to 1\nx: x, 0 to 1\ny: y\ncurve c: a*x', /both x: and y: need a range/)
  wrong('title: T\nslider A a: 0 to 1\nx: x, 0 to 1\ny: y, 0 to 1\ncurve c: x', /changes nothing/)
  wrong(spring + '\nalert(1)', /must start with/)
})

test('formulas fill in numbers and never markup', () => {
  // A brace can only hold a formula, so nothing can be smuggled through it.
  assert.throws(() => readDemo(spring.replace('{m}', '{"<script>"}')), /can't be read/)
  assert.throws(() => readDemo(spring.replace('{m}', '{constructor}')), /can't be read/)
  const html = spring.replace('<text', '<foreignObject><b/></foreignObject><text')
  assert.match(checkDrawings(fenced(html)).join(), /can't be used in a drawing/)
})

test('a demo is held back while it is written and described in the record', () => {
  assert.deepEqual(settle('Try it.\n```demo\ntitle: x\n<svg'), { text: 'Try it.\n', drawing: true })
  assert.equal(settle(fenced(spring)).drawing, false)
  assert.equal(
    describeDrawings(fenced(spring)),
    '[Interactive demo: A mass on a spring The learner can change Mass (kg) from 1 to 10; Time (s) from 0 to 6. It shows Period (s).]',
  )
})

test('a demo belongs in an explanation, not in a question', () => {
  const reply = (say: string, ask: string) =>
    parseReply(`@@say\n${say}\n@@question open\n${ask}\n@@why\nW`).drawings
  assert.deepEqual(reply('Try it.\n' + fenced(spring), 'Q?'), [])
  assert.match(reply('Hm.', 'Q?\n' + fenced(spring))[0], /can’t be part of a question/)
})

test('the example in the prompt works', () => {
  const example = /```demo\n[\s\S]*?\n```/.exec(system)![0]
  assert.deepEqual(checkDrawings(example), [])
})
