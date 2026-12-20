// A pretend Bambu printer for tests and UI work: an MQTT broker over TLS that
// answers like a P1S, an implicit-FTPS server that keeps uploads in memory,
// and the port-6000 camera stream. Not loaded by the app.
//
//   node out/printer/mock.js     runs one on 127.0.0.1 and prints its details

import tls from 'node:tls'
import net from 'node:net'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { Aedes } from 'aedes'

export function selfSigned(cn: string) {
  const forge = createRequire(import.meta.url)('node-forge')
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86400000)
  cert.validity.notAfter = new Date(Date.now() + 365 * 86400000)
  cert.setSubject([{ name: 'commonName', value: cn }])
  cert.setIssuer([{ name: 'commonName', value: 'BBL CA (test)' }])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  return { key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(cert) }
}

// A tiny JPEG-shaped payload (SOI ... EOI); enough for the frame reader.
export const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9])

export type MockOptions = {
  serial?: string
  accessCode?: string
  // Ignore print commands, like a P1S without Developer Mode.
  ignoreCommands?: boolean
  jpeg?: Buffer
  // Ports to listen on; 0 picks free ones.
  ports?: { mqtt?: number; ftp?: number; camera?: number }
}

export async function startMockPrinter(o: MockOptions = {}) {
  const serial = o.serial ?? '01P00A123456789'
  const accessCode = o.accessCode ?? 'a1b2c3d4'
  const creds = selfSigned(serial)
  const files = new Map<string, Buffer>()
  const requests: any[] = []
  const state: any = {
    gcode_state: 'IDLE',
    mc_percent: 0,
    mc_remaining_time: 0,
    layer_num: 0,
    total_layer_num: 0,
    nozzle_temper: 24.5,
    nozzle_target_temper: 0,
    bed_temper: 23.1,
    bed_target_temper: 0,
    chamber_temper: 5,
    spd_lvl: 2,
    stg_cur: -1,
    wifi_signal: '-48dBm',
    lights_report: [{ node: 'chamber_light', mode: 'off' }],
    hms: [],
    ams: {
      ams: [
        {
          id: '0',
          tray: [
            { id: '0', tray_type: 'PLA', tray_color: '161616FF', remain: 80 },
            { id: '1', tray_type: 'PETG', tray_color: 'F5F5F5FF', remain: 45 },
            { id: '2', tray_type: 'PLA', tray_color: 'D3302FFF', remain: 100 },
            { id: '3' },
          ],
        },
      ],
    },
  }

  // MQTT
  const broker = await Aedes.createBroker()
  broker.authenticate = (_client, user, pass, done) =>
    done(null, user === 'bblp' && pass?.toString() === accessCode)
  const report = (print: any) =>
    broker.publish(
      { topic: `device/${serial}/report`, payload: Buffer.from(JSON.stringify({ print })), qos: 0, retain: false, cmd: 'publish', dup: false } as any,
      () => {},
    )
  broker.on('publish', (packet, client) => {
    if (!client || packet.topic !== `device/${serial}/request`) return
    let msg: any
    try {
      msg = JSON.parse(packet.payload.toString())
    } catch {
      return
    }
    requests.push(msg)
    if (msg.pushing?.command === 'pushall') return report({ ...state, command: 'push_status' })
    if (msg.info?.command === 'get_version')
      return broker.publish(
        {
          topic: `device/${serial}/report`,
          payload: Buffer.from(JSON.stringify({ info: { command: 'get_version', module: [{ name: 'ota', sw_ver: '01.09.00.00' }] } })),
          qos: 0,
          retain: false,
          cmd: 'publish',
          dup: false,
        } as any,
        () => {},
      )
    if (o.ignoreCommands) return
    const p = msg.print
    const s = msg.system
    if (s?.command === 'ledctrl') {
      state.lights_report = [{ node: 'chamber_light', mode: s.led_mode }]
      return report({ lights_report: state.lights_report })
    }
    if (!p) return
    if (p.command === 'project_file') {
      const name = String(p.url).replace('file:///sdcard/', '')
      if (!files.has(name)) return report({ command: 'project_file', result: 'fail', reason: 'file not found', sequence_id: p.sequence_id })
      Object.assign(state, {
        gcode_state: 'PREPARE',
        subtask_name: p.subtask_name,
        gcode_file: name,
        stg_cur: 2,
        bed_target_temper: 55,
        nozzle_target_temper: 220,
        mc_percent: 0,
        total_layer_num: 120,
        mc_remaining_time: 95,
      })
      report({ command: 'project_file', result: 'success', sequence_id: p.sequence_id })
      report({ gcode_state: 'PREPARE', subtask_name: p.subtask_name, stg_cur: 2, bed_target_temper: 55, nozzle_target_temper: 220 })
      setTimeout(() => {
        Object.assign(state, { gcode_state: 'RUNNING', stg_cur: 0, mc_percent: 12, layer_num: 14, mc_remaining_time: 84, nozzle_temper: 219.6, bed_temper: 54.8 })
        report(state)
      }, 150)
    } else if (p.command === 'pause') {
      state.gcode_state = 'PAUSE'
      report({ gcode_state: 'PAUSE', stg_cur: 16 })
    } else if (p.command === 'resume') {
      state.gcode_state = 'RUNNING'
      report({ gcode_state: 'RUNNING', stg_cur: 0 })
    } else if (p.command === 'stop') {
      state.gcode_state = 'FAILED'
      report({ gcode_state: 'FAILED', print_error: 0x0300400c })
    } else if (p.command === 'print_speed') {
      state.spd_lvl = Number(p.param)
      report({ spd_lvl: state.spd_lvl })
    }
  })
  const mqttServer = tls.createServer(creds, (socket) => broker.handle(socket as any))

  // Implicit FTPS: TLS from the first byte, passive (EPSV) TLS data connections.
  const ftpServer = tls.createServer(creds, (control) => {
    let authed = false
    let user = ''
    let pending: Promise<tls.TLSSocket> | undefined
    let dataServer: tls.Server | undefined
    const say = (s: string) => control.write(s + '\r\n')
    say('220 Mock Bambu FTP')
    let line = ''
    control.on('data', async (chunk) => {
      line += chunk.toString('latin1')
      let i
      while ((i = line.indexOf('\r\n')) >= 0) {
        const cmdline = line.slice(0, i)
        line = line.slice(i + 2)
        const [cmd, ...rest] = cmdline.split(' ')
        const arg = rest.join(' ')
        switch (cmd.toUpperCase()) {
          case 'USER':
            user = arg
            say('331 Password required')
            break
          case 'PASS':
            authed = user === 'bblp' && arg === accessCode
            say(authed ? '230 Logged in' : '530 Login incorrect')
            break
          case 'FEAT':
            say('211-Features:\r\n EPSV\r\n PASV\r\n UTF8\r\n211 End')
            break
          case 'EPSV':
          case 'PASV': {
            dataServer?.close()
            const server = tls.createServer(creds)
            dataServer = server
            pending = new Promise((resolve) => server.once('secureConnection', resolve))
            server.listen(0, '127.0.0.1')
            await once(server, 'listening')
            const port = (server.address() as net.AddressInfo).port
            if (cmd.toUpperCase() === 'EPSV') say(`229 Entering Extended Passive Mode (|||${port}|)`)
            else say(`227 Entering Passive Mode (127,0,0,1,${port >> 8},${port & 255})`)
            break
          }
          case 'STOR': {
            if (!authed) return say('530 Not logged in')
            const name = arg.replace(/^\/+/, '')
            say('150 Opening data connection')
            const data = await pending!
            const parts: Buffer[] = []
            data.on('data', (b) => parts.push(b))
            data.on('end', () => {
              files.set(name, Buffer.concat(parts))
              say('226 Transfer complete')
              dataServer?.close()
            })
            break
          }
          case 'LIST':
          case 'MLSD': {
            if (!authed) return say('530 Not logged in')
            if (cmd.toUpperCase() === 'MLSD') return say('500 Not supported')
            say('150 Here comes the listing')
            const data = await pending!
            const lines = [...files].map(([n, b]) => `-rw-r--r-- 1 root root ${b.length} Dec 20 10:00 ${n}`)
            data.end(lines.join('\r\n') + '\r\n', () => {
              say('226 Done')
              dataServer?.close()
            })
            break
          }
          case 'QUIT':
            say('221 Bye')
            control.end()
            break
          default:
            say(authed || ['OPTS', 'PBSZ', 'PROT'].includes(cmd.toUpperCase()) ? '200 OK' : '530 Not logged in')
        }
      }
    })
    control.on('error', () => {})
    control.on('close', () => dataServer?.close())
  })

  // Camera: an 80-byte sign-in, then a frame every 200 ms.
  const jpeg = o.jpeg ?? FAKE_JPEG
  const cameraServer = tls.createServer(creds, (socket) => {
    let got = Buffer.alloc(0)
    let timer: NodeJS.Timeout | undefined
    socket.on('data', (b) => {
      got = Buffer.concat([got, b])
      if (timer || got.length < 80) return
      const code = got.toString('ascii', 48, 80).replace(/\0+$/, '')
      if (got.readUInt32LE(0) !== 0x40 || code !== accessCode) return socket.end()
      const send = () => {
        const head = Buffer.alloc(16)
        head.writeUInt32LE(jpeg.length, 0)
        socket.write(Buffer.concat([head, jpeg]))
      }
      send()
      timer = setInterval(send, 200)
    })
    socket.on('close', () => clearInterval(timer))
    socket.on('error', () => {})
  })

  const listen = async (server: tls.Server, port = 0) => {
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    return (server.address() as net.AddressInfo).port
  }
  const ports = {
    mqtt: await listen(mqttServer, o.ports?.mqtt),
    ftp: await listen(ftpServer, o.ports?.ftp),
    camera: await listen(cameraServer, o.ports?.camera),
  }
  return {
    host: '127.0.0.1',
    serial,
    accessCode,
    ports,
    files,
    requests,
    state,
    report,
    async close() {
      for (const s of [mqttServer, ftpServer, cameraServer]) s.close()
      await new Promise<void>((r) => broker.close(() => r()))
    },
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const m = await startMockPrinter({ ports: { mqtt: Number(process.env.MQTT_PORT || 0) } })
  console.log(JSON.stringify({ host: m.host, serial: m.serial, accessCode: m.accessCode, ports: m.ports }))
}
