// Printer panel kind. The view lives in Panel.tsx; the main-process side is
// src/services/printer.ts. Agents drive it with `panel command`.
import { lazy } from 'react'
import { z } from 'zod'
import { Printer } from 'lucide-react'
import type { PanelKind } from '../contract.js'

export type PrinterState = { serial?: string; camera?: boolean }

const options = {
  serial: z.string().optional().describe('Printer serial; omit for the panel\'s printer.'),
}
const printArgs = {
  ...options,
  plate: z.number().int().min(1).optional().describe('Plate in a multi-plate .gcode.3mf.'),
  use_ams: z.boolean().optional().describe('Feed filament from the AMS (default: external spool).'),
  ams_mapping: z.array(z.number().int().min(0).max(15)).optional().describe('AMS slot for each filament, from 0.'),
  timelapse: z.boolean().optional(),
  bed_leveling: z.boolean().optional().describe('Default true.'),
}

export const printer: PanelKind<PrinterState> = {
  kind: 'printer',
  title: 'Printer',
  icon: Printer,
  description:
    'A 3D printer on the local network (Bambu Lab P1S and other Bambu printers in LAN mode): live status, camera, send and start prints, pause, resume, stop. state: {serial?}.',
  singleton: true,
  desktopOnly: true,
  initial: () => ({ camera: true }),
  component: lazy(() => import('./Panel.js')),
  commands: {
    status: {
      description:
        'Current printer status: state, progress, layer, time left, temperatures, AMS filaments, errors, and the last send.',
      args: z.object(options),
      effect: 'view',
    },
    files: {
      description: 'Printable .gcode and .gcode.3mf files in the project, newest first.',
      args: z.object({}),
      effect: 'view',
    },
    print: {
      description:
        'Upload a project .gcode (sliced with a Bambu Lab profile) or .gcode.3mf to the printer and start printing it. Returns once the printer confirms. Check status first: the bed must be clear.',
      args: z.object({ file: z.string().min(1).describe('Project-relative path.'), ...printArgs }),
      effect: 'edit',
    },
    upload: {
      description: 'Copy a project .gcode or .gcode.3mf to the printer\'s SD card without starting it.',
      args: z.object({ file: z.string().min(1), ...options }),
      effect: 'edit',
    },
    pause: { description: 'Pause the running print.', args: z.object(options), effect: 'edit' },
    resume: { description: 'Resume a paused print.', args: z.object(options), effect: 'edit' },
    stop: {
      description: 'Cancel the running print. It cannot be resumed.',
      args: z.object(options),
      effect: 'edit',
    },
    light: {
      description: 'Turn the chamber light on or off.',
      args: z.object({ on: z.boolean(), ...options }),
      effect: 'edit',
    },
    speed: {
      description: 'Set the print speed profile.',
      args: z.object({ level: z.enum(['silent', 'standard', 'sport', 'ludicrous']), ...options }),
      effect: 'edit',
    },
    snapshot: {
      description: 'A picture from the printer\'s chamber camera, to check the print by eye.',
      args: z.object(options),
      effect: 'share',
    },
  },
}
