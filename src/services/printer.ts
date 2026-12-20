// Main-process service for the Printer panel. The panel calls
// host.service(op, data); other panels (Vector Slicer) reach it with
// host.call('service', {project, kind: 'printer', op, data}). See src/services.ts.
//
//   list                         saved printers with live status, and whether access codes are sealed
//   add {name?, host, serial, accessCode}
//                                checks the details by connecting, then saves the printer (desktop only)
//   remove {serial}              forgets a printer (desktop only)
//   status {serial?}             one printer's status (the first saved one without serial)
//   send {serial?, file, start?, plate?, useAms?, amsMapping?, timelapse?, bedLeveling?}
//                                uploads a project .gcode or .gcode.3mf and, unless start is false,
//                                prints it; resolves once the printer confirms the start
//   start {serial?, name, ...}   prints a file already on the printer's SD card
//   files {serial?}              printable files on the SD card
//   control {serial?, action, value?}
//                                pause, resume, stop, light (value true/false), speed
//                                (silent/standard/sport/ludicrous), refresh
//   frame {serial?}              the newest camera picture as a JPEG data URL
//   printable                    .gcode and sliced .3mf files in the project, newest first
//
// Printer details live in <userData>/printer/printers.json, outside every
// project and never in the repo. Access codes are sealed with Electron's
// safeStorage (DPAPI on Windows) when it is available.

import { app, safeStorage } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { registerService } from '../services.js'
import { Printers, plainSealer, type Sealer } from '../printer/printers.js'
import type { PrintOptions } from '../printer/bambu.js'

const sealer = (): Sealer =>
  safeStorage.isEncryptionAvailable()
    ? {
        seal: (s) => 'v1:' + safeStorage.encryptString(s).toString('base64'),
        open: (s) => (s.startsWith('v1:') ? safeStorage.decryptString(Buffer.from(s.slice(3), 'base64')) : plainSealer.open(s)),
        secure: true,
      }
    : plainSealer

let printers: Printers | undefined
const get = () => (printers ??= new Printers(path.join(app.getPath('userData'), 'printer', 'printers.json'), sealer()))

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
function printOptions(d: Record<string, unknown>): PrintOptions {
  return {
    plate: typeof d.plate === 'number' ? d.plate : undefined,
    useAms: d.useAms === undefined ? undefined : !!d.useAms,
    amsMapping: Array.isArray(d.amsMapping) ? d.amsMapping.map(Number) : undefined,
    timelapse: d.timelapse === undefined ? undefined : !!d.timelapse,
    bedLeveling: d.bedLeveling === undefined ? undefined : !!d.bedLeveling,
  }
}

// Printable files under the project root, newest first. Skips dependency and
// version-control folders.
async function printable(root: string) {
  const found: { file: string; size: number; modified: number }[] = []
  const walk = async (dir: string, depth: number) => {
    if (depth > 6 || found.length > 500) return
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) await walk(full, depth + 1)
      else if (/\.(gcode|gcode\.3mf)$/i.test(e.name)) {
        const st = await fs.stat(full)
        found.push({ file: path.relative(root, full).split(path.sep).join('/'), size: st.size, modified: st.mtimeMs })
      }
    }
  }
  await walk(root, 0)
  return found.sort((a, b) => b.modified - a.modified).slice(0, 200)
}

registerService('printer', {
  async handle(op, d, ctx) {
    const p = get()
    const serial = str(d.serial)
    switch (op) {
      case 'list':
        return { printers: await p.all(), secure: sealer().secure }
      case 'add':
        if (ctx.remote) throw Error('Add printers from the Vector desktop window.')
        return p.add({
          name: str(d.name),
          host: String(d.host ?? ''),
          serial: String(d.serial ?? ''),
          accessCode: String(d.accessCode ?? ''),
        })
      case 'remove':
        if (ctx.remote) throw Error('Remove printers from the Vector desktop window.')
        return p.remove(String(d.serial))
      case 'status':
        return p.status(serial)
      case 'send': {
        const file = str(d.file)
        if (!file) throw Error('Give the project file to print.')
        return p.send(serial, ctx.resolve(file), { ...printOptions(d), start: d.start === undefined ? true : !!d.start })
      }
      case 'start': {
        const name = str(d.name)
        if (!name || /[\/\\]/.test(name)) throw Error('Give the name of a file on the printer.')
        await p.start(await p.printer(serial), name, printOptions(d))
        return p.status(serial)
      }
      case 'files':
        return (await p.printer(serial)).files()
      case 'control':
        await p.control(serial, String(d.action), d.value)
        return p.status(serial)
      case 'printable':
        return printable(ctx.project.root)
      case 'frame': {
        const jpeg = await (await p.printer(serial)).snapshot()
        return { image: 'data:image/jpeg;base64,' + jpeg.toString('base64'), at: Date.now() }
      }
    }
    throw Error('Unknown printer op ' + op)
  },
  dispose() {
    printers?.close()
  },
})
