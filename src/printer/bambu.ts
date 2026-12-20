// A Bambu Lab printer on the local network (P1S, P1P, X1, A1), reached the way
// Bambu Studio's LAN mode reaches it:
//
//   MQTT over TLS, port 8883   status reports and commands
//                              topics device/<serial>/report and device/<serial>/request
//   FTPS (implicit TLS), 990   uploads to the printer's SD card
//   TLS, port 6000             the P1/A1 chamber camera as a stream of JPEG frames
//
// Every channel signs in as user "bblp" with the printer's LAN access code
// (printer screen: Settings > WLAN/Network). Since the June 2025 firmware, P1
// and A1 printers accept commands from software other than Bambu's own only in
// LAN Only mode with Developer Mode on; without it MQTT reports still arrive
// but commands are ignored.
//
// The printers present a certificate signed by Bambu's private CA, so Vector
// can't check it against a public authority. Instead it pins each port's
// certificate the first time it connects (trust on first use) and refuses to
// send the access code to a printer whose certificate has changed.
//
// Written from the protocol as documented by the community (OpenBambuAPI,
// ha-bambulab and bambulabs_api, all MIT). No code is copied from OrcaSlicer
// or Bambu Studio (AGPL).

import { EventEmitter } from 'node:events'
import tls from 'node:tls'
import { randomBytes } from 'node:crypto'
import mqtt, { type MqttClient } from 'mqtt'
import { Client as FtpClient } from 'basic-ftp'

export type PrinterConfig = {
  // The printer's serial number. Also the id Vector uses for it.
  serial: string
  name: string
  host: string
  accessCode: string
  // SHA-256 fingerprints of the certificate seen on each port, pinned on first use.
  pins?: Record<string, string>
  // Other ports than the standard ones; only the test printer uses this.
  ports?: Partial<typeof PORTS>
}

export const PORTS = { mqtt: 8883, ftp: 990, camera: 6000 }
const portOf = (c: { ports?: Partial<typeof PORTS> }, k: keyof typeof PORTS) => c.ports?.[k] ?? PORTS[k]
const USER = 'bblp'

export class PinError extends Error {}

// Connects with TLS, returns the certificate's fingerprint and subject, then hangs up.
export function probe(host: string, port: number, timeout = 8000) {
  return new Promise<{ fingerprint: string; subject: string }>((resolve, reject) => {
    const socket = tls.connect({ host, port, rejectUnauthorized: false, servername: undefined })
    socket.setTimeout(timeout, () => socket.destroy(Error(`No answer from ${host}:${port}.`)))
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate()
      socket.destroy()
      if (!cert?.fingerprint256) return reject(Error(`${host}:${port} sent no certificate.`))
      resolve({ fingerprint: cert.fingerprint256, subject: String(cert.subject?.CN ?? '') })
    })
    socket.once('error', (e) => reject(friendly(e, host, port)))
  })
}

function friendly(e: any, host: string, port: number) {
  const code = e?.code
  if (code === 'ECONNREFUSED') return Error(`${host} refused port ${port}. Is LAN mode on?`)
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ETIMEDOUT')
    return Error(`Can't reach ${host}. Check the printer's IP address and that it is on this network.`)
  if (code === 'ENOTFOUND') return Error(`Unknown host ${host}.`)
  return e instanceof Error ? e : Error(String(e))
}

// The subset of the printer's report Vector shows. P1 printers send only what
// changed, so reports are merged into one state.
export type Report = Record<string, any>
export function merge(into: Report, patch: Report) {
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && into[k] && typeof into[k] === 'object' && !Array.isArray(into[k]))
      merge(into[k], v)
    else into[k] = v
  }
  return into
}

export type Summary = {
  state: string
  stage?: string
  file?: string
  percent?: number
  remainingMinutes?: number
  layer?: number
  layers?: number
  nozzle?: { now: number; target: number }
  bed?: { now: number; target: number }
  chamber?: number
  speed?: string
  light?: boolean
  wifi?: string
  errors: string[]
  ams?: { id: string; trays: { slot: number; type: string; color: string; remain?: number }[] }[]
  firmware?: string
}

const SPEEDS: Record<number, string> = { 1: 'silent', 2: 'standard', 3: 'sport', 4: 'ludicrous' }
export const SPEED_LEVEL: Record<string, number> = { silent: 1, standard: 2, sport: 3, ludicrous: 4 }

// Bambu's print stages (stg_cur) worth naming.
const STAGES: Record<number, string> = {
  1: 'Auto bed leveling',
  2: 'Heatbed preheating',
  3: 'Sweeping XY mech mode',
  4: 'Changing filament',
  6: 'Checking extruder temperature',
  7: 'Heating hotend',
  8: 'Calibrating extrusion',
  9: 'Scanning bed surface',
  13: 'Homing toolhead',
  14: 'Cleaning nozzle tip',
  16: 'Paused by user',
  17: 'Paused: front cover fell off',
  19: 'Calibrating extrusion flow',
  20: 'Paused: nozzle temperature malfunction',
  21: 'Paused: heat bed temperature malfunction',
  22: 'Filament unloading',
  24: 'Filament loading',
  29: 'Cooling chamber',
  35: 'Paused: filament runout',
}

export function summarize(r: Report): Summary {
  const p = r.print ?? {}
  const num = (x: any) => (x === undefined || x === null || x === '' ? undefined : Number(x))
  const temp = (now: any, target: any) =>
    now === undefined ? undefined : { now: Math.round(Number(now)), target: Math.round(Number(target ?? 0)) }
  const errors: string[] = []
  if (p.print_error && Number(p.print_error) !== 0)
    errors.push('Print error ' + Number(p.print_error).toString(16).toUpperCase().padStart(8, '0'))
  for (const h of Array.isArray(p.hms) ? p.hms : [])
    errors.push(
      'HMS ' +
        [h.attr >>> 16, h.attr & 0xffff, h.code >>> 16, h.code & 0xffff]
          .map((n: number) => n.toString(16).toUpperCase().padStart(4, '0'))
          .join('_'),
    )
  const light = Array.isArray(p.lights_report)
    ? p.lights_report.find((l: any) => l.node === 'chamber_light')?.mode
    : undefined
  const ams = Array.isArray(p.ams?.ams)
    ? p.ams.ams.map((unit: any) => ({
        id: String(unit.id),
        trays: (unit.tray ?? []).map((t: any) => ({
          slot: Number(unit.id) * 4 + Number(t.id),
          type: String(t.tray_type ?? ''),
          color: t.tray_color ? '#' + String(t.tray_color).slice(0, 6) : '',
          remain: num(t.remain) !== undefined && Number(t.remain) >= 0 ? Number(t.remain) : undefined,
        })),
      }))
    : undefined
  const stage = num(p.stg_cur)
  return {
    state: String(p.gcode_state ?? 'UNKNOWN'),
    stage: stage !== undefined && stage > 0 ? (STAGES[stage] ?? undefined) : undefined,
    file: p.subtask_name || p.gcode_file || undefined,
    percent: num(p.mc_percent),
    remainingMinutes: num(p.mc_remaining_time),
    layer: num(p.layer_num),
    layers: num(p.total_layer_num),
    nozzle: temp(p.nozzle_temper, p.nozzle_target_temper),
    bed: temp(p.bed_temper, p.bed_target_temper),
    chamber: num(p.chamber_temper) !== undefined ? Math.round(Number(p.chamber_temper)) : undefined,
    speed: SPEEDS[Number(p.spd_lvl)],
    light: light === undefined ? undefined : light === 'on',
    wifi: p.wifi_signal || undefined,
    errors,
    ams,
    firmware: r.info?.module?.find?.((m: any) => m.name === 'ota')?.sw_ver,
  }
}

export type PrintOptions = {
  // The plate inside the 3MF, from 1.
  plate?: number
  useAms?: boolean
  // AMS slots (0-3 for the first unit) for each filament the file uses.
  amsMapping?: number[]
  timelapse?: boolean
  bedLeveling?: boolean
  flowCalibration?: boolean
  vibrationCalibration?: boolean
}

// The MQTT command that prints a .gcode.3mf already on the SD card.
export function printCommand(remote: string, sequence: string, o: PrintOptions = {}) {
  const plate = o.plate ?? 1
  return {
    print: {
      sequence_id: sequence,
      command: 'project_file',
      param: `Metadata/plate_${plate}.gcode`,
      project_id: '0',
      profile_id: '0',
      task_id: '0',
      subtask_id: '0',
      subtask_name: remote.replace(/\.gcode\.3mf$|\.3mf$/i, ''),
      url: 'file:///sdcard/' + remote,
      md5: '',
      timelapse: !!o.timelapse,
      bed_type: 'auto',
      bed_levelling: o.bedLeveling ?? true,
      bed_leveling: o.bedLeveling ?? true,
      flow_cali: !!o.flowCalibration,
      vibration_cali: !!o.vibrationCalibration,
      layer_inspect: false,
      use_ams: !!o.useAms,
      ams_mapping: o.useAms ? (o.amsMapping ?? [0]) : [0],
    },
  }
}

export type Uploading = { bytes: number; total: number }

export class BambuPrinter extends EventEmitter {
  report: Report = {}
  connected = false
  error = ''
  updated = 0
  private client?: MqttClient
  private sequence = 0
  private closed = false
  private cameraSocket?: tls.TLSSocket
  private frame?: { jpeg: Buffer; at: number }
  private cameraUntil = 0
  private cameraError = ''

  constructor(
    public config: PrinterConfig,
    // Called when a port's certificate is seen for the first time, to save the pin.
    private onPin: (port: number, fingerprint: string) => void = () => {},
  ) {
    super()
  }

  private async checkPin(port: number) {
    const { fingerprint } = await probe(this.config.host, port)
    const pinned = this.config.pins?.[port]
    if (pinned && pinned !== fingerprint)
      throw new PinError(
        `The printer at ${this.config.host} presented a different certificate on port ${port} than before. ` +
          'Vector did not send the access code. If the printer was reset or replaced, remove it in Vector and add it again.',
      )
    if (!pinned) {
      this.config.pins = { ...this.config.pins, [port]: fingerprint }
      this.onPin(port, fingerprint)
    }
  }

  async connect() {
    this.closed = false
    this.error = ''
    try {
      await this.checkPin(portOf(this.config, 'mqtt'))
    } catch (e: any) {
      this.error = e.message
      this.emit('change')
      throw e
    }
    if (this.closed) return
    const { host, serial, accessCode } = this.config
    const client = mqtt.connect({
      protocol: 'mqtts',
      host,
      port: portOf(this.config, 'mqtt'),
      username: USER,
      password: accessCode,
      clientId: 'vector-' + randomBytes(4).toString('hex'),
      rejectUnauthorized: false,
      reconnectPeriod: 5000,
      connectTimeout: 10000,
      keepalive: 30,
    })
    this.client = client
    client.on('connect', () => {
      this.connected = true
      this.error = ''
      client.subscribe(`device/${serial}/report`, (err) => {
        if (err) this.error = 'Subscribe failed: ' + err.message
        this.pushAll()
        this.request({ info: { sequence_id: this.next(), command: 'get_version' } })
      })
      this.emit('change')
    })
    client.on('message', (_topic, payload) => {
      try {
        const data = JSON.parse(payload.toString('utf8'))
        merge(this.report, data)
        this.updated = Date.now()
        this.emit('report', data)
        this.emit('change')
      } catch {}
    })
    client.on('close', () => {
      if (this.connected) (this.connected = false), this.emit('change')
    })
    client.on('error', (e: any) => {
      this.error = /not authorized|bad user/i.test(e.message)
        ? 'The printer rejected the access code. Check it on the printer screen (it changes when LAN mode is toggled).'
        : friendly(e, host, portOf(this.config, 'mqtt')).message
      this.emit('change')
    })
  }

  close() {
    this.closed = true
    this.connected = false
    this.client?.end(true)
    this.client = undefined
    this.cameraSocket?.destroy()
  }

  private next() {
    return String(++this.sequence)
  }

  request(payload: Record<string, any>) {
    if (!this.client || !this.connected) throw Error(`${this.config.name} is not connected.`)
    this.client.publish(`device/${this.config.serial}/request`, JSON.stringify(payload))
  }

  pushAll() {
    this.request({ pushing: { sequence_id: this.next(), command: 'pushall' } })
  }

  summary() {
    return summarize(this.report)
  }

  pause() {
    this.request({ print: { sequence_id: this.next(), command: 'pause' } })
  }
  resume() {
    this.request({ print: { sequence_id: this.next(), command: 'resume' } })
  }
  stop() {
    this.request({ print: { sequence_id: this.next(), command: 'stop' } })
  }
  speed(level: number) {
    this.request({ print: { sequence_id: this.next(), command: 'print_speed', param: String(level) } })
  }
  light(on: boolean) {
    this.request({
      system: {
        sequence_id: this.next(),
        command: 'ledctrl',
        led_node: 'chamber_light',
        led_mode: on ? 'on' : 'off',
        led_on_time: 500,
        led_off_time: 500,
        loop_times: 0,
        interval_time: 0,
      },
    })
  }
  print(remote: string, options?: PrintOptions) {
    this.request(printCommand(remote, this.next(), options))
  }

  // Uploads a local file to the root of the SD card.
  async upload(local: string, remote: string, progress?: (p: Uploading) => void, total = 0) {
    await this.checkPin(portOf(this.config, 'ftp'))
    const ftp = new FtpClient(60000)
    try {
      await ftp.access({
        host: this.config.host,
        port: portOf(this.config, 'ftp'),
        user: USER,
        password: this.config.accessCode,
        secure: 'implicit',
        secureOptions: { rejectUnauthorized: false },
      })
      ftp.trackProgress((info) => progress?.({ bytes: info.bytes, total }))
      await ftp.uploadFrom(local, '/' + remote)
    } catch (e: any) {
      if (e?.code === 530) throw Error('The printer rejected the access code for file upload.')
      if (e?.code === 552 || /space/i.test(e?.message)) throw Error('The SD card is full or missing.')
      throw friendly(e, this.config.host, portOf(this.config, 'ftp'))
    } finally {
      ftp.close()
    }
  }

  async files() {
    await this.checkPin(portOf(this.config, 'ftp'))
    const ftp = new FtpClient(30000)
    try {
      await ftp.access({
        host: this.config.host,
        port: portOf(this.config, 'ftp'),
        user: USER,
        password: this.config.accessCode,
        secure: 'implicit',
        secureOptions: { rejectUnauthorized: false },
      })
      return (await ftp.list('/'))
        .filter((f) => f.isFile && /\.(3mf|gcode)$/i.test(f.name))
        .map((f) => ({ name: f.name, size: f.size, modified: f.modifiedAt?.toISOString() ?? f.rawModifiedAt }))
    } finally {
      ftp.close()
    }
  }

  // The newest camera frame. Starts the stream and keeps it open while frames
  // keep being asked for.
  async snapshot(wait = 8000): Promise<Buffer> {
    this.cameraUntil = Date.now() + 15000
    if (!this.cameraSocket) await this.startCamera()
    const since = Date.now()
    while (!this.frame || Date.now() - this.frame.at > 10000) {
      if (this.cameraError) throw Error(this.cameraError)
      if (Date.now() - since > wait) throw Error('The camera sent no picture. Is it turned on in the printer settings?')
      await new Promise((r) => setTimeout(r, 100))
    }
    return this.frame.jpeg
  }

  private async startCamera() {
    this.cameraError = ''
    await this.checkPin(portOf(this.config, 'camera'))
    const socket = tls.connect({ host: this.config.host, port: portOf(this.config, 'camera'), rejectUnauthorized: false })
    this.cameraSocket = socket
    let buffer = Buffer.alloc(0)
    socket.once('secureConnect', () => socket.write(cameraAuth(this.config.accessCode)))
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        const r = readFrame(buffer)
        if (!r) break
        buffer = buffer.subarray(r.used)
        if (r.jpeg) this.frame = { jpeg: r.jpeg, at: Date.now() }
      }
      if (buffer.length > 8 * 1024 * 1024) buffer = Buffer.alloc(0)
      if (Date.now() > this.cameraUntil) socket.destroy()
    })
    const idle = setInterval(() => {
      if (Date.now() > this.cameraUntil) socket.destroy()
    }, 2000)
    socket.on('error', (e) => (this.cameraError = friendly(e, this.config.host, portOf(this.config, 'camera')).message))
    socket.on('close', () => {
      clearInterval(idle)
      if (this.cameraSocket === socket) this.cameraSocket = undefined
      if (!this.frame && !this.cameraError)
        this.cameraError = 'The camera closed the connection. Check the access code and that LAN liveview is on.'
    })
  }
}

// The 80-byte sign-in packet of the P1/A1 camera stream: four little-endian
// words (0x40, 0x3000, 0, 0), then user and access code, each padded to 32 bytes.
export function cameraAuth(accessCode: string) {
  const b = Buffer.alloc(80)
  b.writeUInt32LE(0x40, 0)
  b.writeUInt32LE(0x3000, 4)
  b.write(USER, 16, 32, 'ascii')
  b.write(accessCode, 48, 32, 'ascii')
  return b
}

// Each frame is a 16-byte header (payload length, little-endian, then three
// words Vector ignores) followed by a JPEG image.
export function readFrame(b: Buffer): { used: number; jpeg?: Buffer } | undefined {
  if (b.length < 16) return
  const size = b.readUInt32LE(0)
  if (size > 16 * 1024 * 1024) return { used: b.length }
  if (b.length < 16 + size) return
  const jpeg = b.subarray(16, 16 + size)
  const ok = jpeg[0] === 0xff && jpeg[1] === 0xd8 && jpeg[size - 2] === 0xff && jpeg[size - 1] === 0xd9
  return { used: 16 + size, jpeg: ok ? Buffer.from(jpeg) : undefined }
}
