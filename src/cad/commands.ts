// What agents can do with CAD parts. Commands marked main run in the main
// process against the shared session (session.ts), so they work whether or not
// the panel is on screen; the rest change what the panel shows. Used by the
// panel kind (src/panels/cad) and the service (src/services/cad.ts).

import { z } from 'zod'
import type { PanelCommand } from '../panels/contract.js'
import { CadOps } from './ops.js'

const object = z.record(z.string(), z.unknown())
const id = z.string().min(1).max(64)
// The panel fills in the file it shows.
const file = z
  .string()
  .max(1000)
  .optional()
  .describe('Part file (.vcad.json). Omit it when calling an open CAD panel.')
const why = z
  .string()
  .max(200)
  .optional()
  .describe('A few words for the history, such as "Move holes closer".')
const point = z.tuple([z.number(), z.number(), z.number()])
export const TargetArg = z.object({
  body: z.string().max(200).default('').describe('Body id. Empty for the latest body.'),
  kind: z.enum(['face', 'edge', 'vertex', 'body']),
  name: z.string().max(400).optional().describe('Lasting name from inspect or selection, without the @.'),
  point: point.optional().describe('Needed for a vertex.'),
})

const main = (
  description: string,
  effect: 'view' | 'edit',
  args: Record<string, z.ZodType>,
): PanelCommand => ({
  description,
  effect,
  main: true,
  args: z.object({ file, ...args }),
})
const view = (description: string, args: Record<string, z.ZodType>): PanelCommand => ({
  description,
  effect: 'view',
  args: z.object(args),
})
const preset = z.enum(['iso', 'top', 'bottom', 'front', 'back', 'right', 'left'])

export const cadCommands: Record<string, PanelCommand> = {
  guide: main(
    'Return the part format, feature types, selectors and workflow. Read it before writing a part.',
    'view',
    {},
  ),
  list: main('List the part files in the project.', 'view', {}),
  open: view('Show a part file in the panel.', { file: z.string().max(1000) }),
  new: {
    description:
      'Create a part file (and show it when called on a panel). part is an optional whole part document; omit it for a starter box.',
    effect: 'edit',
    args: z.object({ file: z.string().max(1000), part: object.optional() }),
  },
  get: main(
    'Return the part document, its build summary, what the person has selected and what others changed since you last looked. Call it before editing.',
    'view',
    {},
  ),
  selection: main(
    'Return the faces, edges, corners or bodies the person has selected in the panel, with their lasting names and sizes. "This", "these holes" and the like mean this.',
    'view',
    {},
  ),
  set_parameter: main(
    'Set a parameter to a number or expression. Edits answer with what changed in the shape.',
    'edit',
    {
      name: id,
      value: z.union([z.number(), z.string().max(400)]),
      why,
    },
  ),
  add_feature: main(
    'Add a feature at the end of the timeline, or after the feature id given in after.',
    'edit',
    {
      feature: object.describe('A feature object; call guide for the format.'),
      after: id.optional(),
      why,
    },
  ),
  update_feature: main('Change fields of a feature by id (shallow merge; null removes a field).', 'edit', {
    id,
    changes: object,
    why,
  }),
  remove_feature: main('Delete a feature by id.', 'edit', { id, why }),
  move_feature: main(
    'Move a feature in the timeline to just after another one, or first when after is null.',
    'edit',
    {
      id,
      after: id.nullable(),
      why,
    },
  ),
  apply: main(
    'Apply several operations as one step in the history. Each is {op, ...}: set_parameter {name,value}, remove_parameter {name}, add_feature {feature,after?}, update_feature {id,changes}, remove_feature {id}, move_feature {id,after}, set_note {note}, remove_note {id}, set_rule {rule}, remove_rule {id}.',
    'edit',
    { ops: CadOps, why },
  ),
  replace: main(
    'Replace the whole part document. Prefer apply, which leaves other people’s work alone.',
    'edit',
    {
      part: object,
      why,
    },
  ),
  propose: main(
    'Suggest a change without making it: the person sees a see-through preview and accepts, adjusts or rejects it. ops as in apply. Use it for design choices that are theirs to make.',
    'view',
    { ops: CadOps, title: z.string().max(200) },
  ),
  undo: main('Undo your own latest edit, or the edit with version rev from history.', 'edit', {
    rev: z.number().int().optional(),
  }),
  redo: main('Redo your latest undone edit, or the one with version rev.', 'edit', {
    rev: z.number().int().optional(),
  }),
  history: main('List recent edits with their author and version, newest first.', 'view', {}),
  highlight: main(
    'Point at faces, edges or bodies in the panel, with an optional short note. Call it with no items to clear.',
    'view',
    { items: z.array(TargetArg).max(50).default([]), note: z.string().max(300).optional() },
  ),
  check: main('Rebuild and report failing features, body volumes and bounding boxes.', 'view', {}),
  inspect: main(
    'List faces or edges of a body (default the latest) with lasting name, geometry type, center, direction and size, optionally filtered by a selector.',
    'view',
    {
      kind: z.enum(['faces', 'edges']),
      selector: z.string().max(4000).optional(),
      body: z.string().max(200).optional(),
    },
  ),
  measure: main(
    'Measure one face, edge or body (area, length, diameter, volume), or the distance, angle and center spacing between two.',
    'view',
    { targets: z.array(TargetArg).min(1).max(2) },
  ),
  flex: main(
    'Robustness check: rebuild with parameter name set to each of values without saving, and report failures, bounds and volume.',
    'view',
    {
      name: id,
      values: z
        .array(z.union([z.number(), z.string().max(400)]))
        .min(1)
        .max(10),
    },
  ),
  interference: main('Report overlapping volume between every pair of bodies.', 'view', {}),
  analyze: main(
    'Check 3D-printability: watertight mesh, size against the build volume (bed [x,y,z] mm, default 256³), area on the plate and overhang area steeper than overhang degrees (default 45).',
    'view',
    { bed: point.optional(), overhang: z.number().optional() },
  ),
  view: view(
    'Point the camera: iso, top, bottom, front, back, right or left, optionally toggling edge lines.',
    {
      preset,
      edges: z.boolean().optional(),
    },
  ),
  snapshot: view(
    'Return a picture of the part. sheet:true gives labelled front, top, right and angled views in one image without moving the person’s camera (best for checking your work); preset or views picks other angles; nothing returns what the person sees.',
    { sheet: z.boolean().optional(), preset: preset.optional(), views: z.array(preset).max(6).optional() },
  ),
  rollback: view('Show the part as of a feature id; omit feature for the whole timeline.', {
    feature: z.string().max(64).optional(),
  }),
  export: main(
    'Export the part to stl, 3mf (for slicers) or step (for other CAD). out is an optional project path; default is next to the part.',
    'edit',
    { format: z.enum(['stl', '3mf', 'step']), out: z.string().max(1000).optional() },
  ),
}
