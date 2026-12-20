# Printer panel

The Printer panel (kind `printer`) connects Vector to a Bambu Lab printer on the
local network. It was built for a P1S and should work with the other Bambu
printers (P1P, X1, A1) that speak the same LAN protocol.

## Set up the printer

1. On the printer: Settings > General, turn on **LAN Only** and **Developer Mode**.
   Since the June 2025 firmware, P1 and A1 printers only take commands from
   software other than Bambu's own in Developer Mode. Without it Vector still
   shows status, but prints won't start.
2. Note the **IP address** and **access code** (Settings > WLAN) and the
   **serial number** (Settings > Device).
3. In Vector: New panel > Printer, fill in the form, Connect.

The details are saved in `%APPDATA%\Vector\printer\printers.json`, outside every
project. The access code is encrypted with Electron's `safeStorage` (Windows
DPAPI). Nothing about the printer is ever written to the repo or a project.

## How it talks to the printer

| Channel | Port | Used for |
| --- | --- | --- |
| MQTT over TLS | 8883 | status reports (`device/<serial>/report`) and commands (`device/<serial>/request`) |
| FTPS, implicit TLS | 990 | uploading files to the SD card |
| TLS JPEG stream | 6000 | the chamber camera (P1/A1) |

All three sign in as `bblp` with the access code. The printer's certificate is
signed by Bambu's private CA, so Vector pins each port's certificate the first
time it connects and refuses to send the access code if it later changes.

Plain G-code from Vector Slicer is wrapped into a minimal `.gcode.3mf`
(`Metadata/plate_1.gcode` and its MD5) because Bambu firmware prints 3MF
packages. Sliced `.gcode.3mf` files are uploaded as they are. G-code sliced for
another brand is refused.

Code: `src/printer/bambu.ts` (protocol), `src/printer/package.ts` (3MF),
`src/printer/printers.ts` (saved printers, send flow), `src/services/printer.ts`
(service), `src/panels/printer/` (view). The protocol was written from the
community documentation (OpenBambuAPI, ha-bambulab, bambulabs_api; all MIT);
no code was copied from OrcaSlicer or Bambu Studio (AGPL). Libraries: `mqtt`
and `basic-ftp` (both MIT).

## Sending from another panel (Vector Slicer)

Any panel can send to the printer through the printer service:

```ts
// Is a printer set up? -> { printers: PrinterStatus[], secure }
const { printers } = await host.call('service', { project: project.id, kind: 'printer', op: 'list' })

// Upload and start. Resolves once the printer confirms the start; throws with a
// readable message otherwise (busy, wrong profile, Developer Mode off, ...).
await host.call('service', {
  project: project.id,
  kind: 'printer',
  op: 'send',
  data: { file: 'models/part.gcode', start: true, useAms: false },
})
host.open('printer') // show progress and the camera
```

`send` data: `file` (project-relative `.gcode` or `.gcode.3mf`), `serial?`
(defaults to the first saved printer), `start?` (default true; false only
uploads), `plate?`, `useAms?`, `amsMapping?` (AMS slot per filament, from 0),
`timelapse?`, `bedLeveling?`.

## Agent commands

`panel command {panel: 'printer-…', name, args}` with `status`, `files`,
`print {file, use_ams?, ams_mapping?, plate?, timelapse?, bed_leveling?}`,
`upload {file}`, `pause`, `resume`, `stop`, `light {on}`, `speed {level}` and
`snapshot` (returns a camera picture to vision models). `print`, `upload` and the
controls are `edit` commands, so they follow the chat's permission mode;
`snapshot` is `share`.

## Testing without a printer

`src/printer/mock.ts` is a pretend P1S (TLS MQTT broker, implicit FTPS server,
camera stream). `src/printer.test.ts` drives the real client against it. Run it
by hand with `node out/printer/mock.js`.
