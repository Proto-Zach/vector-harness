// Bambu printers print "sliced 3MF" files (.gcode.3mf): a zip with the G-code
// at Metadata/plate_<n>.gcode and its MD5 beside it. The slicer writes plain
// G-code, so Vector wraps it in the smallest package the firmware accepts.

import { createHash } from 'node:crypto'
import zlib from 'node:zlib'
import yauzl from 'yauzl'

// What the slicer recorded in the G-code's header and config comments.
export type GcodeInfo = { printerModel?: string; minutes?: number; filamentGrams?: number; nozzle?: number }

export function gcodeInfo(gcode: Buffer | string): GcodeInfo {
  // The header and the config block sit at the start and the end of the file.
  const text = typeof gcode === 'string' ? gcode : gcode.toString('utf8', 0, Math.min(gcode.length, 200_000))
  const tail =
    typeof gcode === 'string' ? '' : gcode.toString('utf8', Math.max(0, gcode.length - 400_000), gcode.length)
  const all = text + '\n' + tail
  const find = (re: RegExp) => all.match(re)?.[1]?.trim()
  const model = find(/^;\s*printer_model\s*=\s*(.+)$/m)
  const time = find(/^;\s*(?:model printing time|estimated printing time \(normal mode\)|total estimated time)\s*[:=]\s*([^;\n]+)/m)
  const grams = find(/^;\s*(?:total filament weight \[g\]|filament used \[g\])\s*[:=]\s*([\d.]+)/m)
  const nozzle = find(/^;\s*nozzle_diameter\s*=\s*([\d.]+)/m)
  return {
    printerModel: model,
    minutes: time ? durationMinutes(time) : undefined,
    filamentGrams: grams ? Number(grams) : undefined,
    nozzle: nozzle ? Number(nozzle) : undefined,
  }
}

export function durationMinutes(s: string) {
  let m = 0
  for (const [, n, unit] of s.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/g))
    m += Number(n) * ({ d: 1440, h: 60, m: 1, s: 1 / 60 } as Record<string, number>)[unit]
  return Math.round(m)
}

// Refuses G-code sliced for a printer that isn't a Bambu Lab one.
export function checkGcode(info: GcodeInfo) {
  if (info.printerModel && !/bambu/i.test(info.printerModel))
    throw Error(
      `This G-code was sliced for "${info.printerModel}". Slice it with a Bambu Lab printer profile before sending it.`,
    )
}

type Entry = { name: string; data: Buffer; deflate?: boolean }

// A plain zip writer (stored or deflated entries, no zip64).
export function zip(entries: Entry[]) {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  const time = 0, date = (2026 - 1980) << 9 | 1 << 5 | 1
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8')
    const body = e.deflate ? zlib.deflateRawSync(e.data, { level: 6 }) : e.data
    const crc = zlib.crc32(e.data) >>> 0
    const method = e.deflate ? 8 : 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(e.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const head = Buffer.alloc(46)
    head.writeUInt32LE(0x02014b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(20, 6)
    head.writeUInt16LE(0x0800, 8)
    head.writeUInt16LE(method, 10)
    head.writeUInt16LE(time, 12)
    head.writeUInt16LE(date, 14)
    head.writeUInt32LE(crc, 16)
    head.writeUInt32LE(body.length, 20)
    head.writeUInt32LE(e.data.length, 24)
    head.writeUInt16LE(name.length, 28)
    head.writeUInt32LE(offset, 42)
    parts.push(local, name, body)
    central.push(head, name)
    offset += 30 + name.length + body.length
  }
  const dir = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, dir, end])
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="png" ContentType="image/png"/>
 <Default Extension="gcode" ContentType="text/x.gcode"/>
</Types>
`
const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
`
const MODEL = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <metadata name="Application">Vector</metadata>
 <resources/>
 <build/>
</model>
`
const xml = (s: string) => s.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)

export function sliceInfo(info: GcodeInfo, plate = 1) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <header>
    <header_item key="X-BBL-Client-Type" value="slicer"/>
    <header_item key="X-BBL-Client-Version" value="01.10.00.00"/>
  </header>
  <plate>
    <metadata key="index" value="${plate}"/>
    <metadata key="printer_model_id" value="${xml(info.printerModel ?? '')}"/>
    <metadata key="nozzle_diameters" value="${info.nozzle ?? 0.4}"/>
    <metadata key="prediction" value="${Math.round((info.minutes ?? 0) * 60)}"/>
    <metadata key="weight" value="${info.filamentGrams ?? 0}"/>
  </plate>
</config>
`
}

// Wraps G-code into a .gcode.3mf the printer can start with project_file.
export function packageGcode(gcode: Buffer, plate = 1) {
  const info = gcodeInfo(gcode)
  checkGcode(info)
  const md5 = createHash('md5').update(gcode).digest('hex').toUpperCase()
  return {
    info,
    data: zip([
      { name: '[Content_Types].xml', data: Buffer.from(CONTENT_TYPES) },
      { name: '_rels/.rels', data: Buffer.from(RELS) },
      { name: '3D/3dmodel.model', data: Buffer.from(MODEL) },
      { name: `Metadata/plate_${plate}.gcode`, data: gcode, deflate: true },
      { name: `Metadata/plate_${plate}.gcode.md5`, data: Buffer.from(md5) },
      { name: 'Metadata/slice_info.config', data: Buffer.from(sliceInfo(info, plate)) },
    ]),
  }
}

// The plates (Metadata/plate_<n>.gcode) inside a 3MF file. An unsliced project
// 3MF has none and can't be printed directly.
export function platesIn(file: string) {
  return new Promise<number[]>((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (err, z) => {
      if (err || !z) return reject(err ?? Error('Not a zip file.'))
      const plates: number[] = []
      z.on('entry', (e) => {
        const m = /^Metadata\/plate_(\d+)\.gcode$/.exec(e.fileName)
        if (m) plates.push(Number(m[1]))
        z.readEntry()
      })
      z.on('end', () => resolve(plates.sort((a, b) => a - b)))
      z.on('error', reject)
      z.readEntry()
    })
  })
}
