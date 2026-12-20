// The CAD panel: a parametric part editor in Vector's workspace. The part
// lives in a project file (.vcad.json) that people edit here and agents edit
// through this panel's commands or the write tool; the panel notices outside
// changes and rebuilds. Geometry is built by the main-process CAD service
// (OpenCascade in a worker thread), so this view stays light and also works in
// the paired web client.

import { lazy } from 'react'
import { z } from 'zod'
import { Box as BoxIcon } from 'lucide-react'
import type { PanelKind } from '../contract.js'
import { extension } from '../../cad/doc.js'
import type { State } from './panel.js'

const CadPanel = lazy(() => import('./panel.js'))

const featureArg = z.record(z.string(), z.unknown()).describe('A feature object; call guide for the format.')
export const cadPanel: PanelKind<State> = {
  kind: 'cad',
  title: 'CAD',
  icon: BoxIcon,
  description:
    'Parametric 3D part editor (OpenCascade). Parts are .vcad.json files with parameters and a feature timeline; exports STL, 3MF and STEP.',
  component: CadPanel,
  initial: () => ({ file: null }),
  files: [extension],
  fileState: (file) => ({ file }),
  desktopOnly: false,
  commands: {
    guide: {
      description:
        'Return the part format, feature types and selector syntax. Read it before writing a part.',
      args: z.object({}),
      effect: 'view',
    },
    open: {
      description: 'Open a part file (project-relative path ending in .vcad.json).',
      args: z.object({ file: z.string() }),
      effect: 'view',
    },
    new: {
      description:
        'Create a part file and open it. part is an optional whole part document; omit it for a starter box.',
      args: z.object({ file: z.string(), part: z.record(z.string(), z.unknown()).optional() }),
      effect: 'edit',
    },
    get: {
      description: 'Return the open part document and its build summary.',
      args: z.object({}),
      effect: 'view',
    },
    replace: {
      description: 'Replace the whole part document, save and rebuild. Returns the build summary.',
      args: z.object({ part: z.record(z.string(), z.unknown()) }),
      effect: 'edit',
    },
    set_parameter: {
      description: 'Set a parameter to a number or expression, save and rebuild. Returns the build summary.',
      args: z.object({ name: z.string(), value: z.union([z.number(), z.string()]) }),
      effect: 'edit',
    },
    add_feature: {
      description:
        'Add a feature at the end of the timeline or after the feature id given in after. Returns the build summary.',
      args: z.object({ feature: featureArg, after: z.string().optional() }),
      effect: 'edit',
    },
    update_feature: {
      description:
        'Change fields of a feature by id (shallow merge), save and rebuild. Returns the build summary.',
      args: z.object({ id: z.string(), changes: z.record(z.string(), z.unknown()) }),
      effect: 'edit',
    },
    remove_feature: {
      description: 'Delete a feature by id, save and rebuild.',
      args: z.object({ id: z.string() }),
      effect: 'edit',
    },
    check: {
      description: 'Rebuild and report failing features, body volumes and bounding boxes.',
      args: z.object({}),
      effect: 'view',
    },
    inspect: {
      description:
        'List faces or edges of a body (default the latest) with geometry type, center and direction, optionally filtered by a selector. Use it to confirm a selector picks what you mean before fillet, chamfer or shell.',
      args: z.object({
        kind: z.enum(['faces', 'edges']),
        selector: z.string().optional(),
        body: z.string().optional(),
      }),
      effect: 'view',
    },
    flex: {
      description:
        'Robustness check: rebuild with parameter name set to each of values (e.g. its min and max) without saving, and report failing features, bounds and volume for each.',
      args: z.object({
        name: z.string(),
        values: z
          .array(z.union([z.number(), z.string()]))
          .min(1)
          .max(10),
      }),
      effect: 'view',
    },
    interference: {
      description:
        'Report overlapping volume between every pair of bodies. Parts meant to fit together should have none.',
      args: z.object({}),
      effect: 'view',
    },
    analyze: {
      description:
        'Check 3D-printability: watertight mesh, size against the build volume (bed [x,y,z] mm, default 256³), area on the plate and overhang area steeper than overhang degrees (default 45).',
      args: z.object({
        bed: z.tuple([z.number(), z.number(), z.number()]).optional(),
        overhang: z.number().optional(),
      }),
      effect: 'view',
    },
    view: {
      description:
        'Point the camera: iso, top, bottom, front, back, right or left, optionally toggling edge lines. Follow with panel capture to look at the part.',
      args: z.object({
        preset: z.enum(['iso', 'top', 'bottom', 'front', 'back', 'right', 'left']),
        edges: z.boolean().optional(),
      }),
      effect: 'view',
    },
    snapshot: {
      description:
        'Return a PNG of the 3D viewport, optionally after pointing the camera with preset, so you can look at the part.',
      args: z.object({
        preset: z.enum(['iso', 'top', 'bottom', 'front', 'back', 'right', 'left']).optional(),
      }),
      effect: 'view',
    },
    rollback: {
      description:
        'Show the part as of a feature id (like dragging the timeline marker); omit feature for the whole timeline.',
      args: z.object({ feature: z.string().optional() }),
      effect: 'view',
    },
    export: {
      description:
        'Export the open part to stl, 3mf (for slicers) or step (for other CAD). out is an optional project path; default is next to the part.',
      args: z.object({ format: z.enum(['stl', '3mf', 'step']), out: z.string().optional() }),
      effect: 'edit',
    },
  },
}
export default cadPanel
