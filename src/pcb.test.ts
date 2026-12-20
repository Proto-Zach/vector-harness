import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pcbService, engineInstalled, STARTER } from './services/pcb.js'
import { inside, type ServiceContext } from './services.js'
import { summarize, GUIDE, layoutText } from './panels/pcb/summary.js'

function context() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vector-pcb-'))
  return {
    project: { root } as any,
    remote: false,
    resolve: (rel: string) => inside(root, rel),
  } satisfies ServiceContext
}

test('pcb: create refuses bad names, overwrites and paths outside the project', async () => {
  const ctx = context()
  await assert.rejects(
    pcbService.handle('create', { file: 'board.tsx' }, ctx) as Promise<unknown>,
    /circuit\.tsx/,
  )
  await assert.rejects(
    pcbService.handle('create', { file: '../x.circuit.tsx' }, ctx) as Promise<unknown>,
    /outside/,
  )
  assert.deepEqual(await pcbService.handle('create', { file: 'hw/board.circuit.tsx' }, ctx), {
    file: 'hw/board.circuit.tsx',
  })
  assert.equal(fs.readFileSync(path.join(ctx.project.root, 'hw/board.circuit.tsx'), 'utf8'), STARTER)
  await assert.rejects(
    pcbService.handle('create', { file: 'hw/board.circuit.tsx' }, ctx) as Promise<unknown>,
    /already exists/,
  )
  const { stamp } = (await pcbService.handle('stamp', { file: 'hw/board.circuit.tsx' }, ctx)) as any
  assert.ok(stamp > 0)
})

test('pcb: remote clients cannot install the engine', async () => {
  await assert.rejects(
    pcbService.handle('install', {}, { ...context(), remote: true }) as Promise<unknown>,
    /desktop/,
  )
})

// The engine is installed on demand (about 800 MB), so CI skips these unless
// it is present. Run `npm ci` in engines/pcb to include them.
test(
  'pcb: builds the starter and exports fabrication files',
  { skip: !engineInstalled() && 'PCB engine not installed' },
  async () => {
    const ctx = context()
    await pcbService.handle('create', { file: 'board.circuit.tsx' }, ctx)
    const built = (await pcbService.handle('build', { file: 'board.circuit.tsx' }, ctx)) as any
    assert.match(built.pcbSvg, /^<svg/)
    assert.match(built.schematicSvg, /^<svg/)
    assert.equal(built.stats.components, 3)
    assert.deepEqual(
      built.issues.filter((i: any) => i.level === 'error'),
      [],
    )
    assert.deepEqual(await pcbService.handle('last', { file: 'board.circuit.tsx' }, ctx), built)
    assert.deepEqual(built.placements.map((p: any) => p.name).sort(), ['D1', 'J1', 'R1'])
    assert.match(layoutText(built), /No overlapping parts and nothing off the board/)

    const img = (await pcbService.handle(
      'image',
      { file: 'board.circuit.tsx', view: 'pcb', width: 600 },
      ctx,
    )) as any
    assert.match(img.image, /^data:image\/png;base64,iVBOR/)
    assert.equal(img.width, 600)

    const gerber = (await pcbService.handle(
      'export',
      { file: 'board.circuit.tsx', format: 'gerber' },
      ctx,
    )) as any
    assert.equal(gerber.folder, 'board-export/gerber')
    assert.ok(gerber.files.includes('board-export/gerber/F_Cu.gbr'))
    assert.ok(gerber.files.includes('board-export/gerber/drill_plated.drl'))
    const kicad = (await pcbService.handle(
      'export',
      { file: 'board.circuit.tsx', format: 'kicad' },
      ctx,
    )) as any
    const pcb = fs.readFileSync(path.join(ctx.project.root, 'board-export/kicad/board.kicad_pcb'), 'utf8')
    assert.match(pcb, /^\(kicad_pcb/)
    assert.equal(kicad.files.length, 3)
  },
)

test(
  'pcb: reports code errors and local imports work',
  { skip: !engineInstalled() && 'PCB engine not installed' },
  async () => {
    const ctx = context()
    fs.writeFileSync(
      path.join(ctx.project.root, 'part.tsx'),
      'export const Led = (p: any) => <led name={p.name} color="green" footprint="0603" />\n',
    )
    fs.writeFileSync(
      path.join(ctx.project.root, 'main.circuit.tsx'),
      'import { Led } from "./part"\nexport default () => (<board width="10mm" height="10mm"><Led name="D1" /></board>)\n',
    )
    const built = (await pcbService.handle('build', { file: 'main.circuit.tsx' }, ctx)) as any
    assert.equal(built.stats.components, 1)
    fs.writeFileSync(
      path.join(ctx.project.root, 'bad.circuit.tsx'),
      'export default () => { throw new Error("boom") }\n',
    )
    await assert.rejects(
      pcbService.handle('build', { file: 'bad.circuit.tsx' }, ctx) as Promise<unknown>,
      /boom/,
    )
  },
)

test('pcb: build summary leads with numbers, folds repeats and hides routine notices', () => {
  const issue = (level: 'error' | 'warning', type: string, message: string) => ({ level, type, message })
  const text = summarize({
    file: 'b.circuit.tsx',
    pcbSvg: '',
    schematicSvg: '',
    bom: [],
    ms: 1500,
    placements: [],
    stats: {
      components: 3,
      nets: 1,
      connections: 3,
      routed: 0,
      routingErrors: 1,
      unrouted: 2,
      vias: 0,
      board: { width: 30, height: 20 },
    },
    issues: [
      issue('warning', 'source_unnamed_trace_warning', 'trace is missing a name'),
      issue('warning', 'source_pin_missing_trace_warning', 'Port pin3 on J1 is missing a trace'),
      issue('error', 'pcb_courtyard_overlap_error', 'Courtyard of SW1 overlaps with courtyard of J1'),
      issue('error', 'pcb_courtyard_overlap_error', 'Courtyard of SW1 overlaps with courtyard of J1'),
    ],
  })
  const lines = text.split('\n')
  assert.equal(lines[0], 'Built b.circuit.tsx in 1.5 s.')
  assert.match(lines[1], /30 x 20 mm.*Components: 3.*Unrouted ports: 2/)
  assert.equal(lines[2], '2 error(s), 1 warning(s), 1 routine notices hidden:')
  assert.equal(lines[3], '- error: Courtyard of SW1 overlaps with courtyard of J1 (x2)')
  assert.equal(lines[4], '- warning: Port pin3 on J1 is missing a trace')
  assert.match(text, /Nothing is routed yet/)
  assert.match(GUIDE, /<board width=/)
})

test(
  'pcb: kicad drc parses the report',
  {
    skip:
      (process.platform === 'win32' || !engineInstalled()) && 'needs the engine and a POSIX fake kicad-cli',
  },
  async () => {
    const ctx = context()
    const fake = path.join(ctx.project.root, 'fake-kicad-cli')
    fs.writeFileSync(
      fake,
      `#!/usr/bin/env node
const out = process.argv[process.argv.indexOf('--output') + 1]
require('fs').writeFileSync(out, JSON.stringify({ violations: [{ severity: 'error', type: 'clearance', description: 'Clearance violation' }], unconnected_items: [], schematic_parity: [] }))
`,
    )
    fs.chmodSync(fake, 0o755)
    process.env.VECTOR_KICAD_CLI = fake
    try {
      await pcbService.handle('create', { file: 'board.circuit.tsx' }, ctx)
      const r = (await pcbService.handle('drc', { file: 'board.circuit.tsx' }, ctx)) as any
      assert.equal(r.pcb, 'board-export/kicad/board.kicad_pcb')
      assert.deepEqual(r.violations, [
        { severity: 'error', type: 'clearance', message: 'Clearance violation' },
      ])
    } finally {
      delete process.env.VECTOR_KICAD_CLI
    }
  },
)

test('pcb: layout calls out overlaps and parts off the board', () => {
  const part = (name: string, x: number, y: number, rotation = 0) => ({
    name,
    x,
    y,
    rotation,
    width: 4,
    height: 2,
    layer: 'top',
  })
  const text = layoutText({
    stats: { board: { width: 20, height: 10 } },
    placements: [part('R1', 0, 0), part('R2', 1, 0.5), part('J1', 9.5, 0, 90), part('U1', -5, 0)],
  } as any)
  assert.match(text, /- R1: \(0, 0\), 4 x 2, 0 deg, top/)
  assert.match(text, /overlapping: R1 and R2\./)
  assert.match(text, /Off the board edge: J1\./)
})
