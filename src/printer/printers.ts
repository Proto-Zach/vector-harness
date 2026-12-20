// Vector's saved printers and the work on them (connections, uploads, starting
// prints). Free of Electron so tests can run it; src/services/printer.ts wires
// it to the panel and seals access codes with the OS keychain.

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { BambuPrinter, SPEED_LEVEL, type PrinterConfig, type PrintOptions, type Summary } from './bambu.js'
import { packageGcode, platesIn } from './package.js'

// Encrypts access codes at rest. `secure` is false when the OS offers no keychain.
export type Sealer = { seal: (s: string) => string; open: (s: string) => string; secure: boolean }
export const plainSealer: Sealer = {
  seal: (s) => Buffer.from(s).toString('base64'),
  open: (s) => Buffer.from(s, 'base64').toString(),
  secure: false,
}

type Saved = Omit<PrinterConfig, 'accessCode'> & { sealed: string }

export type Job = {
  file: string
  remote: string
  stage: 'packaging' | 'uploading' | 'starting' | 'printing' | 'uploaded' | 'failed'
  bytes: number
  total: number
  error?: string
  note?: string
  started: number
}

export type PrinterStatus = {
  serial: string
  name: string
  host: string
  model: string
  connected: boolean
  error: string
  updated: number
  summary?: Summary
  job?: Job
}

// A model name from the serial's prefix, as Bambu assigns them.
export function modelOf(serial: string) {
  const s = serial.toUpperCase()
  if (s.startsWith('01P')) return 'P1S'
  if (s.startsWith('01S')) return 'P1P'
  if (s.startsWith('00M')) return 'X1 Carbon'
  if (s.startsWith('00W')) return 'X1'
  if (s.startsWith('03W')) return 'X1E'
  if (s.startsWith('030')) return 'A1 mini'
  if (s.startsWith('039')) return 'A1'
  if (s.startsWith('22E')) return 'P2S'
  if (s.startsWith('094')) return 'H2D'
  return 'Bambu Lab'
}

// Printer file names: plain ASCII, no folders, ending .gcode.3mf or .3mf.
export function remoteName(file: string) {
  let base = path.basename(file).replace(/\.gcode$/i, '.gcode.3mf')
  base = base.normalize('NFKD').replace(/[^\w.\-]+/g, '_').replace(/_+/g, '_')
  if (!/\.3mf$/i.test(base)) base += '.gcode.3mf'
  return base.slice(-120)
}

export class Printers {
  private saved: Saved[] | undefined
  private live = new Map<string, BambuPrinter>()
  private jobs = new Map<string, Job>()
  constructor(
    private file: string,
    private sealer: Sealer = plainSealer,
    // How long to wait for the printer to confirm a started print.
    private confirmMs = 20000,
  ) {}

  private async load() {
    if (this.saved) return this.saved
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8'))
      this.saved = Array.isArray(raw.printers) ? raw.printers : []
    } catch {
      this.saved = []
    }
    return this.saved!
  }
  private async save() {
    await fs.mkdir(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    await fs.writeFile(tmp, JSON.stringify({ printers: this.saved }, null, 2), { mode: 0o600 })
    await fs.rename(tmp, this.file)
  }

  async list() {
    return (await this.load()).map(({ sealed: _, ...p }) => ({ ...p, model: modelOf(p.serial) }))
  }

  // Checks the details by connecting, then saves the printer. Waits for the
  // first status report so a wrong serial or access code shows up now.
  async add(
    input: { name?: string; host: string; serial: string; accessCode: string; ports?: PrinterConfig['ports'] },
    waitMs = 15000,
  ) {
    const host = input.host.trim()
    const serial = input.serial.trim().toUpperCase()
    const accessCode = input.accessCode.trim()
    if (!/^[\w.\-:]+$/.test(host)) throw Error('Enter the printer\'s IP address, like 192.168.1.50.')
    if (!/^[0-9A-Z]{8,20}$/.test(serial)) throw Error('The serial number is 15 letters and digits (printer screen: Settings > Device).')
    if (!/^\w{4,32}$/.test(accessCode)) throw Error('The access code is the 8 characters shown under Settings > WLAN on the printer.')
    const config: PrinterConfig = { serial, host, accessCode, name: input.name?.trim() || modelOf(serial) }
    if (input.ports) config.ports = input.ports
    const printer = new BambuPrinter(config)
    try {
      await printer.connect()
      const since = Date.now()
      while (!printer.updated) {
        if (printer.error && Date.now() - since > 3000) throw Error(printer.error)
        if (Date.now() - since > waitMs)
          throw Error(
            printer.connected
              ? 'Connected, but the printer sent no status. Check the serial number.'
              : printer.error || 'The printer did not answer.',
          )
        await new Promise((r) => setTimeout(r, 200))
      }
    } catch (e) {
      printer.close()
      throw e
    }
    const list = await this.load()
    this.live.get(serial)?.close()
    this.saved = [...list.filter((p) => p.serial !== serial), this.toSaved(config)]
    await this.save()
    this.attach(printer)
    return this.status(serial)
  }

  async remove(serial: string) {
    this.live.get(serial)?.close()
    this.live.delete(serial)
    this.jobs.delete(serial)
    this.saved = (await this.load()).filter((p) => p.serial !== serial)
    await this.save()
  }

  private toSaved({ accessCode, ...rest }: PrinterConfig): Saved {
    return { ...rest, sealed: this.sealer.seal(accessCode) }
  }

  private attach(printer: BambuPrinter) {
    this.live.set(printer.config.serial, printer)
  }

  // The live connection to a saved printer (the first one when serial is empty).
  async printer(serial?: string) {
    const list = await this.load()
    const saved = serial ? list.find((p) => p.serial === serial) : list[0]
    if (!saved)
      throw Error(serial ? `No saved printer ${serial}.` : 'No printer set up yet. Add one in the Printer panel.')
    let printer = this.live.get(saved.serial)
    if (!printer) {
      const { sealed, ...rest } = saved
      printer = new BambuPrinter({ ...rest, accessCode: this.sealer.open(sealed) }, (port, fingerprint) => {
        saved.pins = { ...saved.pins, [port]: fingerprint }
        void this.save()
      })
      this.attach(printer)
      printer.connect().catch(() => {})
    }
    return printer
  }

  async status(serial?: string): Promise<PrinterStatus> {
    const p = await this.printer(serial)
    const c = p.config
    return {
      serial: c.serial,
      name: c.name,
      host: c.host,
      model: modelOf(c.serial),
      connected: p.connected,
      error: p.error,
      updated: p.updated,
      summary: p.updated ? p.summary() : undefined,
      job: this.jobs.get(c.serial),
    }
  }

  async all() {
    const list = await this.load()
    return Promise.all(list.map((p) => this.status(p.serial)))
  }

  // Uploads a .gcode (wrapped into a .gcode.3mf) or a sliced .gcode.3mf and,
  // with start, prints it. Returns once the printer has confirmed the start,
  // or the upload is done when start is false.
  async send(serial: string | undefined, file: string, options: PrintOptions & { start?: boolean } = {}) {
    const printer = await this.printer(serial)
    const id = printer.config.serial
    const running = this.jobs.get(id)
    if (running && ['packaging', 'uploading', 'starting'].includes(running.stage))
      throw Error(`Already sending ${running.remote} to ${printer.config.name}.`)
    const start = options.start ?? true
    if (start) {
      const state = printer.summary().state
      if (['RUNNING', 'PREPARE', 'PAUSE'].includes(state))
        throw Error(`${printer.config.name} is busy (${state.toLowerCase()}). Wait for it to finish or stop it first.`)
    }
    const job: Job = { file, remote: remoteName(file), stage: 'packaging', bytes: 0, total: 0, started: Date.now() }
    this.jobs.set(id, job)
    let temp: string | undefined
    try {
      let upload = file
      let plate = options.plate ?? 1
      if (/\.gcode$/i.test(file)) {
        const pkg = packageGcode(await fs.readFile(file), plate)
        if (pkg.info.printerModel && !pkg.info.printerModel.toUpperCase().includes(modelOf(id).toUpperCase()))
          job.note = `Sliced for ${pkg.info.printerModel}; this printer is a ${modelOf(id)}.`
        temp = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'vector-print-')), job.remote)
        await fs.writeFile(temp, pkg.data)
        upload = temp
      } else if (/\.3mf$/i.test(file)) {
        const plates = await platesIn(file)
        if (!plates.length)
          throw Error('This 3MF has no sliced plate. Slice it first (Vector Slicer writes G-code Vector can send).')
        if (!options.plate) plate = plates[0]
        else if (!plates.includes(plate)) throw Error(`Plate ${plate} is not in this file. It has plates ${plates.join(', ')}.`)
      } else throw Error('Send a .gcode or a sliced .gcode.3mf file.')
      job.total = (await fs.stat(upload)).size
      job.stage = 'uploading'
      await printer.upload(upload, job.remote, (p) => (job.bytes = p.bytes), job.total)
      job.bytes = job.total
      if (!start) {
        job.stage = 'uploaded'
        return { ...job }
      }
      job.stage = 'starting'
      await this.start(printer, job.remote, { ...options, plate })
      job.stage = 'printing'
      return { ...job }
    } catch (e: any) {
      job.stage = 'failed'
      job.error = e.message
      throw e
    } finally {
      if (temp) await fs.rm(path.dirname(temp), { recursive: true, force: true }).catch(() => {})
    }
  }

  // Starts a file already on the SD card and waits for the printer to confirm.
  async start(printer: BambuPrinter, remote: string, options: PrintOptions = {}) {
    const confirmed = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        done()
        reject(
          Error(
            'The file is on the printer, but it did not start printing. On P1/A1 printers with current firmware, ' +
              'turn on LAN Only mode and Developer Mode (Settings > General) so Vector can start prints.',
          ),
        )
      }, this.confirmMs)
      const onReport = (data: any) => {
        const p = data?.print
        if (!p) return
        if (p.command === 'project_file' && p.result && String(p.result).toLowerCase() !== 'success') {
          done()
          reject(Error('The printer refused the print: ' + (p.reason || p.result)))
        } else if (
          (p.command === 'project_file' && String(p.result).toLowerCase() === 'success') ||
          ['PREPARE', 'RUNNING'].includes(printer.summary().state)
        ) {
          done()
          resolve()
        }
      }
      const done = () => {
        clearTimeout(timer)
        printer.off('report', onReport)
      }
      printer.on('report', onReport)
    })
    printer.print(remote, options)
    await confirmed
  }

  async control(serial: string | undefined, action: string, value?: unknown) {
    const p = await this.printer(serial)
    switch (action) {
      case 'pause':
        return p.pause()
      case 'resume':
        return p.resume()
      case 'stop':
        return p.stop()
      case 'light':
        return p.light(!!value)
      case 'speed': {
        const level = SPEED_LEVEL[String(value)]
        if (!level) throw Error('Speed is silent, standard, sport or ludicrous.')
        return p.speed(level)
      }
      case 'refresh':
        return p.pushAll()
    }
    throw Error('Unknown printer action ' + action)
  }

  close() {
    for (const p of this.live.values()) p.close()
    this.live.clear()
  }
}
