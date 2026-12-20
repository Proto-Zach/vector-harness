// Text the PCB panel gives agents: a build summary and a design guide. Kept
// apart from the view so the tests can check it without React.

import type { BuildResult, Issue, Placement } from '../../services/pcb.js'

// Warnings tscircuit raises on nearly every design that say nothing about
// whether the board works. They stay visible in the panel's Issues tab.
const QUIET = new Set([
  'source_unnamed_trace_warning',
  'schematic_missing_sheet_warning',
  'source_missing_manufacturer_part_number_warning',
])

export function importantIssues(issues: Issue[]) {
  return issues.filter((i) => !QUIET.has(i.type))
}

// What a model reads after build or inspect: numbers first, then problems,
// errors before warnings, repeated messages folded together.
export function summarize(r: BuildResult, limit = 25) {
  const s = r.stats
  const lines = [
    `Built ${r.file} in ${(r.ms / 1000).toFixed(1)} s.`,
    `Board: ${s.board ? `${s.board.width} x ${s.board.height} mm` : 'none'}. Components: ${s.components}. Nets: ${s.nets}. Connections: ${s.connections}. Trace segments: ${s.routed}. Vias: ${s.vias}. ${s.unrouted || s.routingErrors ? `Unrouted ports: ${s.unrouted}.` : 'Fully routed.'}`,
  ]
  const shown = importantIssues(r.issues).sort((a, b) =>
    a.level === b.level ? 0 : a.level === 'error' ? -1 : 1,
  )
  const errors = shown.filter((i) => i.level === 'error').length
  const quiet = r.issues.length - shown.length
  if (!shown.length)
    lines.push('No errors or warnings' + (quiet ? ` (${quiet} routine notices hidden).` : '.'))
  else {
    lines.push(
      `${errors} error(s), ${shown.length - errors} warning(s)${quiet ? `, ${quiet} routine notices hidden` : ''}:`,
    )
    const seen = new Map<string, number>()
    for (const i of shown)
      seen.set(`${i.level}: ${i.message}`, (seen.get(`${i.level}: ${i.message}`) ?? 0) + 1)
    let n = 0
    for (const [text, times] of seen) {
      if (n++ >= limit) {
        lines.push(`... and ${seen.size - limit} more. Open the Issues tab or call inspect for the rest.`)
        break
      }
      lines.push('- ' + text + (times > 1 ? ` (x${times})` : ''))
    }
  }
  if (s.connections && !s.routed)
    lines.push('Nothing is routed yet. Placement errors stop the autorouter; fix those first.')
  else if (s.unrouted)
    lines.push('Some connections have no copper yet. Move parts apart or widen the board, then build again.')
  lines.push('Status: built in Vector, not checked against datasheets, not fabricated.')
  return lines.join('\n')
}

// Part positions as text, with overlapping bounding boxes called out.
export function layoutText(r: BuildResult) {
  const p = r.placements ?? []
  const b = r.stats.board
  const lines = [
    b ? `Board ${b.width} x ${b.height} mm, origin at the centre, +x right, +y up.` : 'No board.',
    'Part: centre (x, y) mm, size w x h mm, rotation, layer',
  ]
  for (const c of p)
    lines.push(`- ${c.name}: (${c.x}, ${c.y}), ${c.width} x ${c.height}, ${c.rotation} deg, ${c.layer}`)
  const box = (c: Placement) => {
    const turned = Math.abs(c.rotation % 180) === 90
    const w = turned ? c.height : c.width
    const h = turned ? c.width : c.height
    return { l: c.x - w / 2, r: c.x + w / 2, b: c.y - h / 2, t: c.y + h / 2 }
  }
  const overlaps: string[] = []
  const outside: string[] = []
  for (let i = 0; i < p.length; i++) {
    const a = box(p[i])
    if (b && (a.l < -b.width / 2 || a.r > b.width / 2 || a.b < -b.height / 2 || a.t > b.height / 2))
      outside.push(p[i].name)
    for (let j = i + 1; j < p.length; j++) {
      const c = box(p[j])
      if (p[i].layer === p[j].layer && a.l < c.r && c.l < a.r && a.b < c.t && c.b < a.t)
        overlaps.push(`${p[i].name} and ${p[j].name}`)
    }
  }
  if (overlaps.length) lines.push('Pad areas overlapping: ' + overlaps.join('; ') + '.')
  if (outside.length) lines.push('Off the board edge: ' + outside.join(', ') + '.')
  if (!overlaps.length && !outside.length && p.length)
    lines.push('No overlapping parts and nothing off the board.')
  return lines.join('\n')
}

export const GUIDE = `PCB design in Vector

Designs are tscircuit files (name.circuit.tsx): TypeScript that returns JSX. Write them with the write tool, then use the pcb panel's build command to compile, place, autoroute and check them. Local imports from sibling files work.

Core elements (sizes in mm unless a unit is given):
  <board width="40mm" height="25mm">...</board>         the board outline; children are placed on it
  <resistor name="R1" resistance="10k" footprint="0402" />
  <capacitor name="C1" capacitance="100nF" footprint="0402" />
  <led name="D1" color="red" footprint="0603" />
  <diode name="D2" footprint="sod123" />
  <transistor name="Q1" type="npn" footprint="sot23" />    pins: .base .collector .emitter
  <pushbutton name="SW1" footprint="pushbutton" />
  <pinheader name="J1" pinCount={4} footprint="pinrow4" />
  <chip name="U1" footprint="soic8" pinLabels={{ pin1: "VCC", pin4: "GND" }} />   any IC; label pins you use
  <net name="GND" />                                       a named net
  <trace from=".R1 > .pin2" to=".D1 > .anode" />           a connection; use "net.GND" to join a net
  <group name="power">...</group>                          group parts; groups can be their own component files
Placement: pcbX, pcbY (mm from board centre), pcbRotation (degrees), layer="bottom"; schematic: schX, schY.
Footprints: 0402 0603 0805 1206, soic8, sot23, sod123, qfn16, tssop20, pinrow<N>, dip8, to220, and more.
Reference: https://docs.tscircuit.com

Workflow:
1. Pin out every IC from its datasheet before writing traces. Name pins with pinLabels so traces read like the schematic.
2. Build. Fix errors first: placement overlaps stop the autorouter, and unconnected ports mean a trace is missing.
3. Call look for a picture of the board or schematic, or layout to see where every part sits (centre, size, rotation, layer) and which parts overlap, then adjust pcbX, pcbY and pcbRotation.
4. Export gerber (fab house), pnp and bom (assembly), or kicad (to finish in KiCad). drc runs KiCad's rule check when KiCad is installed.

Electrical review before calling a board done:
- Every IC has its supply and ground pins connected, with a decoupling capacitor (typically 100nF) close to each supply pin.
- Logic levels match between parts (3.3 V vs 5 V); add level shifting or dividers where they do not.
- Current and power: check regulator, trace and connector ratings against the load. Never drive motors, relays, solenoids or speakers straight from a GPIO pin; use a transistor or driver, with a flyback diode on inductive loads.
- Pull-ups or pull-downs on buses (I2C), resets, enables and boot or strapping pins.
- Connectors are labelled and oriented so a cable cannot short power to ground.

Report status honestly: "Built" (compiled and checked by tscircuit), "DRC clean" (KiCad rule check passed), "Fabricated" and "Bench-tested" only when the user confirms it. A clean build does not prove the circuit works.`
