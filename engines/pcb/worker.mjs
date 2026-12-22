// PCB engine worker. Vector's pcb service starts this in a child process for
// one job, sends one message, reads one reply and the process exits. Running
// the circuit code here, not in Vector's main process, means a runaway or
// crashing design can be killed without taking Vector down.
//
// Job:   { op: 'build' | 'export', entry, fsMap, format? } or { op: 'png', svg, width }
//   entry  the circuit file, as a key of fsMap ('board.circuit.tsx')
//   fsMap  the circuit file and its sibling .ts/.tsx files, by relative path
// Reply: { ok: true, value } or { ok: false, error }

import { runTscircuitCode } from 'tscircuit'
import { convertCircuitJsonToPcbSvg, convertCircuitJsonToSchematicSvg } from 'circuit-to-svg'
import {
  convertCircuitJsonToGerberCommands,
  stringifyGerberCommandLayers,
  convertCircuitJsonToExcellonDrillCommands,
  stringifyExcellonDrill,
} from 'circuit-json-to-gerber'
import { convertCircuitJsonToBomRows, convertBomRowsToCsv } from 'circuit-json-to-bom-csv'
import { convertCircuitJsonToPickAndPlaceCsv } from 'circuit-json-to-pnp-csv'
import {
  CircuitJsonToKicadPcbConverter,
  CircuitJsonToKicadSchConverter,
  CircuitJsonToKicadProConverter,
} from 'circuit-json-to-kicad'

const count = (cj, type) => cj.filter((e) => e.type === type).length

function issues(cj) {
  return cj
    .filter((e) => /_(error|warning)$/.test(e.type))
    .map((e) => ({
      level: e.type.endsWith('_error') ? 'error' : 'warning',
      type: e.type,
      message: String(e.message ?? e.type),
    }))
}

function stats(cj) {
  const board = cj.find((e) => e.type === 'pcb_board')
  const connections = count(cj, 'source_trace')
  const failed = cj.filter((e) => e.type === 'pcb_trace_error' || e.type === 'pcb_autorouting_error').length
  // Ports a schematic connection reaches but no copper does.
  const unrouted = count(cj, 'pcb_port_not_connected_error')
  return {
    components: count(cj, 'source_component'),
    nets: count(cj, 'source_net'),
    connections,
    routed: count(cj, 'pcb_trace'),
    routingErrors: failed,
    unrouted,
    vias: count(cj, 'pcb_via'),
    board: board ? { width: board.width, height: board.height } : null,
  }
}

// The board as a solid needs it: its edge, thickness and larger holes.
// CAD places it in enclosures (src/cad/files.ts).
function outline(cj) {
  const b = cj.find((e) => e.type === 'pcb_board')
  if (!b) return null
  const { x, y } = b.center ?? { x: 0, y: 0 }
  const [w, h] = [(b.width ?? 0) / 2, (b.height ?? 0) / 2]
  const edge = b.outline?.length
    ? b.outline.map((p) => [p.x, p.y])
    : [
        [x - w, y - h],
        [x + w, y - h],
        [x + w, y + h],
        [x - w, y + h],
      ]
  const holes = cj
    .filter((e) => (e.type === 'pcb_hole' || e.type === 'pcb_plated_hole') && e.hole_diameter >= 1.5)
    .map((e) => ({ x: e.x, y: e.y, diameter: e.hole_diameter }))
  return { outline: edge, thickness: b.thickness ?? 1.6, holes }
}

// Where each part sits on the board, so a model can reason about layout
// without seeing the picture.
function placements(cj) {
  const names = new Map(
    cj.filter((e) => e.type === 'source_component').map((e) => [e.source_component_id, e.name]),
  )
  const r = (n) => Math.round(n * 100) / 100
  return cj
    .filter((e) => e.type === 'pcb_component')
    .map((e) => ({
      name: names.get(e.source_component_id) ?? e.pcb_component_id,
      x: r(e.center?.x ?? 0),
      y: r(e.center?.y ?? 0),
      rotation: r(e.rotation ?? 0),
      width: r(e.width ?? 0),
      height: r(e.height ?? 0),
      layer: e.layer ?? 'top',
    }))
}

async function bomRows(cj) {
  try {
    return await convertCircuitJsonToBomRows({ circuitJson: cj })
  } catch {
    return []
  }
}

function kicad(Converter, cj) {
  const c = new Converter(cj)
  c.runUntilFinished()
  return c.getOutputString()
}

async function exportFiles(cj, format, base) {
  switch (format) {
    case 'gerber': {
      const files = {}
      const layers = stringifyGerberCommandLayers(convertCircuitJsonToGerberCommands(cj))
      for (const [layer, text] of Object.entries(layers)) files[layer + '.gbr'] = text
      files['drill_plated.drl'] = stringifyExcellonDrill(
        convertCircuitJsonToExcellonDrillCommands({ circuitJson: cj, is_plated: true }),
      )
      files['drill_unplated.drl'] = stringifyExcellonDrill(
        convertCircuitJsonToExcellonDrillCommands({ circuitJson: cj, is_plated: false }),
      )
      return files
    }
    case 'kicad':
      return {
        [base + '.kicad_pcb']: kicad(CircuitJsonToKicadPcbConverter, cj),
        [base + '.kicad_sch']: kicad(CircuitJsonToKicadSchConverter, cj),
        [base + '.kicad_pro']: kicad(CircuitJsonToKicadProConverter, cj),
      }
    case 'bom':
      return { [base + '-bom.csv']: await convertBomRowsToCsv(await bomRows(cj)) }
    case 'pnp':
      return { [base + '-pnp.csv']: convertCircuitJsonToPickAndPlaceCsv(cj) }
    case 'svg':
      return {
        [base + '-pcb.svg']: convertCircuitJsonToPcbSvg(cj),
        [base + '-schematic.svg']: convertCircuitJsonToSchematicSvg(cj),
      }
    case 'json':
      return { [base + '.circuit.json']: JSON.stringify(cj, null, 1) }
    default:
      throw Error('Unknown export format: ' + format)
  }
}

// Rasterizes an SVG the service already has. No design code runs.
async function png({ svg, width }) {
  const { Resvg } = await import('@resvg/resvg-js')
  const image = new Resvg(svg, { fitTo: { mode: 'width', value: width }, background: '#000000' }).render()
  return { png: image.asPng().toString('base64'), width: image.width, height: image.height }
}

async function job({ op, entry, fsMap, format, svg, width }) {
  if (op === 'png') return png({ svg, width })
  const circuitJson = await runTscircuitCode(fsMap, { mainComponentPath: entry })
  if (op === 'build') {
    return {
      pcbSvg: convertCircuitJsonToPcbSvg(circuitJson),
      schematicSvg: convertCircuitJsonToSchematicSvg(circuitJson),
      bom: await bomRows(circuitJson),
      stats: stats(circuitJson),
      placements: placements(circuitJson),
      outline: outline(circuitJson),
      issues: issues(circuitJson),
    }
  }
  if (op === 'export') {
    const base = entry
      .split('/')
      .pop()
      .replace(/(\.circuit)?\.tsx?$/, '')
    return { files: await exportFiles(circuitJson, format, base), issues: issues(circuitJson) }
  }
  throw Error('Unknown job: ' + op)
}

process.once('message', async (message) => {
  let reply
  try {
    reply = { ok: true, value: await job(message) }
  } catch (e) {
    reply = { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  process.send(reply, () => process.exit(0))
})
