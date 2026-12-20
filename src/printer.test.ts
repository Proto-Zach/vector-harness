import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'
import { BambuPrinter, cameraAuth, merge, printCommand, readFrame, summarize } from './printer/bambu.js'
import { durationMinutes, gcodeInfo, packageGcode, platesIn } from './printer/package.js'
import { Printers, modelOf, remoteName, type Sealer } from './printer/printers.js'
import { FAKE_JPEG, startMockPrinter } from './printer/mock.js'

const GCODE = `; HEADER_BLOCK_START
; BambuStudio 02.00.00.00
; model printing time: 1h 35m 12s; total estimated time: 1h 41m 3s
; total layer number: 120
; HEADER_BLOCK_END
G28
G1 X10 Y10 F3000
; CONFIG_BLOCK_START
; printer_model = Bambu Lab P1S
; nozzle_diameter = 0.4
; CONFIG_BLOCK_END
`

// Reads a zip's entries (stored or deflated) without a library.
function unzip(b: Buffer) {
  const out = new Map<string, Buffer>()
  let i = 0
  while (b.readUInt32LE(i) === 0x04034b50) {
    const method = b.readUInt16LE(i + 8)
    const size = b.readUInt32LE(i + 18)
    const nameLen = b.readUInt16LE(i + 26)
    const extra = b.readUInt16LE(i + 28)
    const name = b.toString('utf8', i + 30, i + 30 + nameLen)
    const body = b.subarray(i + 30 + nameLen + extra, i + 30 + nameLen + extra + size)
    out.set(name, method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body))
    i += 30 + nameLen + extra + size
  }
  return out
}

test('G-code is wrapped into a .gcode.3mf with its MD5', async () => {
  const { data, info } = packageGcode(Buffer.from(GCODE))
  assert.equal(info.printerModel, 'Bambu Lab P1S')
  assert.equal(info.minutes, 95)
  const files = unzip(data)
  assert.equal(files.get('Metadata/plate_1.gcode')!.toString(), GCODE)
  assert.equal(
    files.get('Metadata/plate_1.gcode.md5')!.toString(),
    createHash('md5').update(GCODE).digest('hex').toUpperCase(),
  )
  assert.ok(files.has('[Content_Types].xml') && files.has('_rels/.rels') && files.has('3D/3dmodel.model'))
  // yauzl (a real zip reader) agrees.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-3mf-'))
  await fs.writeFile(path.join(dir, 'a.gcode.3mf'), data)
  assert.deepEqual(await platesIn(path.join(dir, 'a.gcode.3mf')), [1])
  await fs.rm(dir, { recursive: true })
})

test('G-code sliced for another brand is refused', () => {
  assert.throws(() => packageGcode(Buffer.from('; printer_model = Creality Ender-3 V3\nG28\n')), /Creality/)
  assert.equal(gcodeInfo('G28\n').printerModel, undefined)
  assert.equal(durationMinutes('2d 3h 4m 30s'), 2 * 1440 + 3 * 60 + 5)
})

test('names, models and the print command', () => {
  assert.equal(remoteName('models/My Part (v2).gcode'), 'My_Part_v2_.gcode.3mf')
  assert.equal(remoteName('a/b.gcode.3mf'), 'b.gcode.3mf')
  assert.equal(modelOf('01P00A123456789'), 'P1S')
  assert.equal(modelOf('01S00C000000000'), 'P1P')
  const c = printCommand('part.gcode.3mf', '7', { useAms: true, amsMapping: [2], plate: 2 })
  assert.equal(c.print.command, 'project_file')
  assert.equal(c.print.param, 'Metadata/plate_2.gcode')
  assert.equal(c.print.url, 'file:///sdcard/part.gcode.3mf')
  assert.equal(c.print.subtask_name, 'part')
  assert.deepEqual(c.print.ams_mapping, [2])
  assert.equal(printCommand('x.3mf', '1').print.use_ams, false)
})

test('partial reports merge and summarize', () => {
  const r = {}
  merge(r, { print: { gcode_state: 'RUNNING', mc_percent: 10, nozzle_temper: 219.6, nozzle_target_temper: 220 } })
  merge(r, { print: { mc_percent: 11, hms: [{ attr: 0x03000100, code: 0x00010001 }] } })
  const s = summarize(r)
  assert.equal(s.state, 'RUNNING')
  assert.equal(s.percent, 11)
  assert.deepEqual(s.nozzle, { now: 220, target: 220 })
  assert.deepEqual(s.errors, ['HMS 0300_0100_0001_0001'])
})

test('camera sign-in packet and frame reader', () => {
  const a = cameraAuth('abcd1234')
  assert.equal(a.length, 80)
  assert.equal(a.readUInt32LE(0), 0x40)
  assert.equal(a.readUInt32LE(4), 0x3000)
  assert.equal(a.toString('ascii', 16, 20), 'bblp')
  assert.equal(a.toString('ascii', 48, 56), 'abcd1234')
  const head = Buffer.alloc(16)
  head.writeUInt32LE(FAKE_JPEG.length, 0)
  const frame = Buffer.concat([head, FAKE_JPEG])
  assert.equal(readFrame(frame.subarray(0, 20)), undefined)
  assert.deepEqual(readFrame(Buffer.concat([frame, Buffer.from([1])]))!.jpeg, FAKE_JPEG)
})

const sealer: Sealer = { seal: (s) => 'sealed:' + s.split('').reverse().join(''), open: (s) => s.slice(7).split('').reverse().join(''), secure: true }

test('a mock P1S: add, status, camera, send, pause, stop', async (t) => {
  const mock = await startMockPrinter()
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-printer-'))
  const printers = new Printers(path.join(dir, 'printers.json'), sealer, 3000)
  t.after(async () => {
    printers.close()
    await mock.close()
    await fs.rm(dir, { recursive: true, force: true })
  })

  await assert.rejects(
    printers.add({ host: mock.host, serial: mock.serial, accessCode: 'wrong123', ports: mock.ports }, 4000),
    /access code|did not answer/,
  )
  const added = await printers.add({ host: mock.host, serial: mock.serial, accessCode: mock.accessCode, ports: mock.ports })
  assert.equal(added.model, 'P1S')
  assert.equal(added.summary!.state, 'IDLE')
  assert.equal(added.summary!.ams![0].trays[1].type, 'PETG')

  // Saved without the plain access code, with pinned certificates.
  const saved = await fs.readFile(path.join(dir, 'printers.json'), 'utf8')
  assert.ok(!saved.includes(mock.accessCode))
  assert.ok(saved.includes('sealed:'))

  const live = await printers.printer()
  assert.deepEqual(await live.snapshot(), FAKE_JPEG)

  const gcode = path.join(dir, 'Bracket v2.gcode')
  await fs.writeFile(gcode, GCODE)
  const job = await printers.send(undefined, gcode, { useAms: true, amsMapping: [0] })
  assert.equal(job.stage, 'printing')
  assert.equal(job.remote, 'Bracket_v2.gcode.3mf')
  const uploaded = unzip(mock.files.get('Bracket_v2.gcode.3mf')!)
  assert.equal(uploaded.get('Metadata/plate_1.gcode')!.toString(), GCODE)
  const cmd = mock.requests.find((r) => r.print?.command === 'project_file').print
  assert.equal(cmd.use_ams, true)
  assert.equal(cmd.url, 'file:///sdcard/Bracket_v2.gcode.3mf')

  // Busy printers refuse a second print.
  await new Promise((r) => setTimeout(r, 300))
  assert.equal((await printers.status()).summary!.state, 'RUNNING')
  await assert.rejects(printers.send(undefined, gcode), /busy/)

  await printers.control(undefined, 'pause')
  await new Promise((r) => setTimeout(r, 200))
  assert.equal((await printers.status()).summary!.state, 'PAUSE')
  await printers.control(undefined, 'light', true)
  await printers.control(undefined, 'speed', 'sport')
  await new Promise((r) => setTimeout(r, 200))
  const s = (await printers.status()).summary!
  assert.equal(s.light, true)
  assert.equal(s.speed, 'sport')
  await printers.control(undefined, 'stop')
  await new Promise((r) => setTimeout(r, 200))
  assert.equal((await printers.status()).summary!.state, 'FAILED')
  assert.deepEqual(
    (await live.files()).map((f) => f.name),
    ['Bracket_v2.gcode.3mf'],
  )

  // A fresh Printers reads the saved file and unseals the code.
  printers.close()
  const again = new Printers(path.join(dir, 'printers.json'), sealer)
  t.after(() => again.close())
  const p2 = await again.printer()
  assert.equal(p2.config.accessCode, mock.accessCode)
})

test('a printer that ignores commands gets a Developer Mode hint', async (t) => {
  const mock = await startMockPrinter({ ignoreCommands: true })
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vector-printer-'))
  const printers = new Printers(path.join(dir, 'printers.json'), sealer, 1500)
  t.after(async () => {
    printers.close()
    await mock.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  await printers.add({ host: mock.host, serial: mock.serial, accessCode: mock.accessCode, ports: mock.ports })
  const gcode = path.join(dir, 'part.gcode')
  await fs.writeFile(gcode, GCODE)
  await assert.rejects(printers.send(undefined, gcode), /Developer Mode/)
  assert.ok(mock.files.has('part.gcode.3mf'))
  assert.equal((await printers.status()).job!.stage, 'failed')
})

test('a changed certificate stops Vector from sending the access code', async (t) => {
  const first = await startMockPrinter()
  const { mqtt, ftp, camera } = first.ports
  const printer = new BambuPrinter({
    serial: first.serial,
    name: 'P1S',
    host: first.host,
    accessCode: first.accessCode,
    ports: first.ports,
  })
  await printer.connect()
  printer.close()
  await first.close()
  // Same address and ports, new certificate.
  const second = await startMockPrinter({ ports: { mqtt, ftp, camera } })
  t.after(() => second.close())
  const again = new BambuPrinter({ ...printer.config })
  await assert.rejects(again.connect(), /different certificate/)
  again.close()
})
