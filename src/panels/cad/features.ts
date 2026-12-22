// What a person can add and edit by hand: the starting values, the form fields
// and the drag arrows of each feature type. The form (FeatureForm.tsx) and the
// toolbar are generated from this table.

import { evaluate, type Expr, type Feature, type Part } from '../../cad/doc.js'
import { screwSizes } from '../../cad/screws.js'
import type { Frame } from '../../cad/place.js'
import type { Picked } from '../../cad/session.js'
import type { Vec } from '../../cad/selectors.js'
import { constraintLabels } from './drawn.js'
import type { Handle, WireMesh } from './viewer.js'

// A path into the feature, such as ['size', 0] or ['sketch', 'offset'].
export type Path = (string | number)[]
export type Field = {
  path: Path
  label: string
  kind:
    | 'expr'
    | 'toggle'
    | 'choice'
    | 'edges'
    | 'faces'
    | 'feature'
    | 'body'
    | 'text'
    | 'plane'
    | 'until'
    // One face, or one face or edge, by name.
    | 'face'
    | 'ref'
    | 'points'
    | 'bodies'
    | 'component'
    | 'file'
  options?: [value: string, label: string][]
  optional?: boolean
}
type Draft = Record<string, any>

export function getAt(o: any, path: Path): any {
  return path.reduce((v, k) => v?.[k], o)
}
export function setAt<T>(o: T, path: Path, value: unknown): T {
  const next: any = structuredClone(o)
  let at = next
  path.slice(0, -1).forEach((k, i) => (at = at[k] ??= typeof path[i + 1] === 'number' ? [] : {}))
  const last = path.at(-1)!
  if (value === undefined) delete at[last]
  else at[last] = value
  return next
}

const e = (label: string, ...path: Path): Field => ({ path, label, kind: 'expr' })
const maybe = (label: string, ...path: Path): Field => ({ path, label, kind: 'expr', optional: true })
const choice = (label: string, options: [string, string][], ...path: Path): Field => ({
  path,
  label,
  kind: 'choice',
  options,
})
const axes: [string, string][] = ['X', 'Y', 'Z'].map((a) => [a, a])
export const planes: [string, string][] = [
  ['XY', 'XY (top)'],
  ['XZ', 'XZ (front)'],
  ['YZ', 'YZ (side)'],
]
const result: Field[] = [
  choice(
    'Result',
    [
      ['new', 'New body'],
      ['join', 'Join'],
      ['cut', 'Cut'],
      ['intersect', 'Keep overlap'],
    ],
    'operation',
  ),
]
const target: Field = { path: ['body'], label: 'Body', kind: 'body', optional: true }
const place = (what: string): Field[] =>
  ['X', 'Y', 'Z'].map((a, k) => ({ ...e(`${what} ${a}`, 'at', k), optional: true }))

function profileFields(d: Draft): Field[] {
  return (d.sketch?.profiles ?? []).flatMap((p: any, k: number): Field[] => {
    const at = (label: string, ...path: Path) => e(label, 'sketch', 'profiles', k, ...path)
    const pre = d.sketch.profiles.length > 1 ? `${k + 1}: ` : ''
    const center = [
      { ...at(pre + 'Center X', 'center', 0), optional: true },
      { ...at(pre + 'Center Y', 'center', 1), optional: true },
    ]
    switch (p.type) {
      case 'rect':
        return [
          at(pre + 'Width', 'width'),
          at(pre + 'Height', 'height'),
          { ...at(pre + 'Corner radius', 'radius'), optional: true },
          ...center,
        ]
      case 'circle':
        return [at(pre + 'Diameter', 'diameter'), ...center]
      case 'slot':
        return [at(pre + 'Length', 'length'), at(pre + 'Width', 'width'), ...center]
      case 'regular':
        return [at(pre + 'Sides', 'sides'), at(pre + 'Diameter', 'diameter'), ...center]
    }
    return []
  })
}
// Dimensions drawn in the sketch editor, so a size can change without it.
const dimensionFields = (d: Draft): Field[] =>
  (d.sketch?.constraints ?? []).flatMap((c: any, k: number): Field[] =>
    c.value === undefined
      ? []
      : [e(`${constraintLabels[c.type as 'distance']} ${c.id}`, 'sketch', 'constraints', k, 'value')],
  )
const sketchFields = (d: Draft): Field[] => [
  { path: ['sketch', 'plane'], label: 'Sketch on', kind: 'plane' },
  maybe('Plane offset', 'sketch', 'offset'),
  ...profileFields(d),
  ...dimensionFields(d),
]

export function fieldsFor(d: Draft): Field[] {
  switch (d.type as Feature['type']) {
    case 'extrude':
      return [
        { path: ['until'], label: 'Extent', kind: 'until' },
        ...(d.until && d.until !== 'all' ? [] : [e(d.until ? 'Direction' : 'Distance', 'distance')]),
        ...(d.until && d.until !== 'all'
          ? []
          : [{ path: ['symmetric'], label: 'Both ways', kind: 'toggle' } as Field]),
        maybe('Draft angle', 'draft'),
        maybe('Wall thickness', 'wall'),
        ...result,
        ...(d.operation === 'new' ? [] : [target]),
        ...sketchFields(d),
      ]
    case 'revolve':
      return [
        e('Angle', 'angle'),
        choice(
          'Around',
          [
            ['x', 'Sketch X'],
            ['y', 'Sketch Y'],
          ],
          'axis',
        ),
        ...result,
        ...(d.operation === 'new' ? [] : [target]),
        ...sketchFields(d),
      ]
    case 'box':
      return [
        e('Width (X)', 'size', 0),
        e('Depth (Y)', 'size', 1),
        e('Height (Z)', 'size', 2),
        ...place('Center'),
        ...result,
        ...(d.operation === 'new' ? [] : [target]),
      ]
    case 'cylinder':
      return [
        e('Diameter', 'diameter'),
        e('Height', 'height'),
        choice('Direction', axes, 'direction'),
        ...place('Base'),
        ...result,
        ...(d.operation === 'new' ? [] : [target]),
      ]
    case 'sphere':
      return [
        e('Diameter', 'diameter'),
        ...place('Center'),
        ...result,
        ...(d.operation === 'new' ? [] : [target]),
      ]
    case 'fillet':
      return [e('Radius', 'radius'), { path: ['edges'], label: 'Edges', kind: 'edges' }, target]
    case 'chamfer':
      return [e('Distance', 'distance'), { path: ['edges'], label: 'Edges', kind: 'edges' }, target]
    case 'shell':
      return [e('Wall', 'thickness'), { path: ['faces'], label: 'Open faces', kind: 'faces' }, target]
    case 'pattern':
      return [
        { path: ['feature'], label: 'Repeat', kind: 'feature' },
        choice(
          'Pattern',
          [
            ['linear', 'In a line'],
            ['circular', 'Around an axis'],
          ],
          'kind',
        ),
        e('Count', 'count'),
        ...(d.kind === 'linear'
          ? [e('Spacing', 'spacing'), choice('Direction', axes, 'direction')]
          : [maybe('Total angle', 'angle'), choice('Axis', axes, 'axis')]),
      ]
    case 'hole': {
      const plain = d.use === 'plain'
      return [
        { path: ['face'], label: 'Face', kind: 'face' },
        { path: ['points'], label: 'Places', kind: 'points' },
        choice(
          'For',
          [
            ['clearance', 'A screw to pass'],
            ['tapped', 'A thread'],
            ['insert', 'A heat-set insert'],
            ['plain', 'Any size'],
          ],
          'use',
        ),
        ...(plain
          ? []
          : [
              choice(
                'Screw',
                screwSizes.map((x) => [x, x]),
                'size',
              ),
            ]),
        ...(d.use === 'clearance'
          ? [
              choice(
                'Fit',
                [
                  ['close', 'Close'],
                  ['normal', 'Normal'],
                  ['loose', 'Loose'],
                ],
                'fit',
              ),
              choice(
                'Head',
                [
                  ['none', 'On the surface'],
                  ['socket', 'Sunk socket head'],
                  ['countersunk', 'Countersunk'],
                  ['hex', 'Hex head or nut'],
                ],
                'head',
              ),
            ]
          : []),
        plain ? e('Diameter', 'diameter') : maybe('Diameter', 'diameter'),
        maybe('Depth', 'depth'),
        ...(d.head === 'socket' || d.head === 'hex' ? [maybe('Head depth', 'headDepth')] : []),
      ]
    }
    case 'loft':
      return [
        { path: ['ruled'], label: 'Straight sides', kind: 'toggle' },
        ...result,
        ...(d.operation === 'new' ? [] : [target]),
        ...d.sections.flatMap((_: unknown, k: number): Field[] => [
          { path: ['sections', k, 'plane'], label: `Section ${k + 1} on`, kind: 'plane' },
          maybe(`Section ${k + 1} offset`, 'sections', k, 'offset'),
        ]),
      ]
    case 'sweep':
      return [
        { path: ['path', 'plane'], label: 'Path on', kind: 'plane' },
        maybe('Path offset', 'path', 'offset'),
        ...result,
        ...(d.operation === 'new' ? [] : [target]),
        ...profileFields(d),
        ...dimensionFields(d),
      ]
    case 'draft':
      return [
        e('Angle', 'angle'),
        { path: ['faces'], label: 'Faces', kind: 'faces' },
        { path: ['plane'], label: 'Tilt from', kind: 'plane' },
        target,
      ]
    case 'text':
      return [
        { path: ['text'], label: 'Text', kind: 'text' },
        e('Size', 'size'),
        e(d.operation === 'cut' ? 'Engrave by' : 'Raise by', 'depth'),
        { path: ['plane'], label: 'Place on', kind: 'plane' },
        { ...e('Across', 'at', 0), optional: true },
        { ...e('Up', 'at', 1), optional: true },
        maybe('Turn', 'angle'),
        { path: ['bold'], label: 'Bold', kind: 'toggle' },
        choice(
          'Result',
          [
            ['join', 'Raised'],
            ['cut', 'Engraved'],
            ['new', 'New body'],
          ],
          'operation',
        ),
        ...(d.operation === 'new' ? [] : [target]),
      ]
    case 'combine':
      return [
        choice(
          'Do',
          [
            ['join', 'Join'],
            ['cut', 'Cut away'],
            ['intersect', 'Keep overlap'],
          ],
          'operation',
        ),
        target,
        { path: ['with'], label: 'With', kind: 'bodies' },
        { path: ['keep'], label: 'Keep tools', kind: 'toggle' },
      ]
    case 'component':
      return [
        { path: ['file'], label: 'File', kind: 'file' },
        ...['X', 'Y', 'Z'].map((a, k): Field => ({ ...e('Place ' + a, 'at', k), optional: true })),
        ...['X', 'Y', 'Z'].map((a, k): Field => ({ ...e('Turn ' + a, 'rotate', k), optional: true })),
      ]
    case 'joint':
      return [
        choice(
          'Joint',
          [
            ['rigid', 'Fixed'],
            ['revolute', 'Turns'],
            ['slider', 'Slides'],
          ],
          'kind',
        ),
        { path: ['move'], label: 'Move', kind: 'component' },
        { path: ['a'], label: 'Its face', kind: 'ref' },
        { path: ['b'], label: 'Goes to', kind: 'ref' },
        { path: ['flip'], label: 'Turn over', kind: 'toggle' },
        e(d.kind === 'slider' ? 'Position' : 'Gap', 'offset'),
        e('Angle', 'angle'),
        ...(d.kind === 'rigid' ? [] : [maybe('From', 'min'), maybe('To', 'max')]),
      ]
    case 'mirror':
      return [
        choice('Across', planes, 'plane'),
        { path: ['keep'], label: 'Keep original', kind: 'toggle' },
        target,
      ]
    case 'move':
      return [
        e('Move X', 'translate', 0),
        e('Move Y', 'translate', 1),
        e('Move Z', 'translate', 2),
        choice('Turn around', axes, 'rotate', 'axis'),
        e('Turn by', 'rotate', 'angle'),
        target,
      ]
  }
}

// ---- Tools ------------------------------------------------------------------

export type Tool = {
  label: string
  // Which selection the tool starts from, for the buttons next to a selection.
  on?: ('face' | 'edge' | 'body')[]
  make: (picks: Picked[], part: Part) => Draft
}
// Which bodies a component owns: its own, or component/body.
export const ownerOf = (body: string) => body.split('/')[0]
export const joined = (picks: Picked[], kind: Picked['kind']) =>
  picks
    .filter((p) => p.kind === kind && p.name)
    .map((p) => '@' + p.name)
    .join(' or ')
const bodyOf = (picks: Picked[], _: Part) => (picks[0]?.body ? { body: picks[0].body } : {})
export const tools: Record<string, Tool> = {
  sketch: {
    label: 'Sketch',
    on: ['face'],
    make: (p, part) => {
      const face = p.find((x) => x.kind === 'face' && x.name)
      return {
        type: 'extrude',
        sketch: {
          plane: face ? { face: face.name, body: face.body } : 'XY',
          profiles: [],
          points: {},
          entities: [],
          constraints: [],
        },
        distance: 10,
        operation: part.features.length ? 'join' : 'new',
        ...(face ? bodyOf(p, part) : {}),
      }
    },
  },
  extrude: {
    label: 'Extrude',
    make: () => ({
      type: 'extrude',
      sketch: { plane: 'XY', profiles: [{ type: 'rect', width: 30, height: 20 }] },
      distance: 10,
      operation: 'new',
    }),
  },
  revolve: {
    label: 'Revolve',
    make: () => ({
      type: 'revolve',
      sketch: { plane: 'XZ', profiles: [{ type: 'rect', width: 6, height: 20, center: [10, 10] }] },
      axis: 'y',
      angle: 360,
      operation: 'new',
    }),
  },
  box: {
    label: 'Box',
    make: (_, part) => ({
      type: 'box',
      size: [20, 20, 20],
      operation: part.features.length ? 'join' : 'new',
    }),
  },
  cylinder: {
    label: 'Cylinder',
    make: (_, part) => ({
      type: 'cylinder',
      diameter: 10,
      height: 20,
      direction: 'Z',
      operation: part.features.length ? 'join' : 'new',
    }),
  },
  fillet: {
    label: 'Fillet',
    on: ['edge'],
    make: (p, part) => ({ type: 'fillet', radius: 1, edges: joined(p, 'edge') || '|Z', ...bodyOf(p, part) }),
  },
  chamfer: {
    label: 'Chamfer',
    on: ['edge'],
    make: (p, part) => ({
      type: 'chamfer',
      distance: 1,
      edges: joined(p, 'edge') || '>Z',
      ...bodyOf(p, part),
    }),
  },
  shell: {
    label: 'Shell',
    on: ['face'],
    make: (p, part) => ({
      type: 'shell',
      thickness: 2,
      faces: joined(p, 'face') || '>Z',
      ...bodyOf(p, part),
    }),
  },
  hole: {
    label: 'Hole',
    on: ['face'],
    make: (p, part) => ({
      type: 'hole',
      face: p.find((x) => x.kind === 'face')?.name ?? '',
      points: [],
      use: 'clearance',
      size: 'M3',
      fit: 'normal',
      head: 'none',
      ...bodyOf(p, part),
    }),
  },
  text: {
    label: 'Text',
    on: ['face'],
    make: (p, part) => {
      const face = p.find((x) => x.kind === 'face' && x.name)
      return {
        type: 'text',
        text: 'Text',
        size: 8,
        depth: 1,
        plane: face ? { face: face.name, body: face.body } : 'XY',
        operation: part.features.length ? 'join' : 'new',
        ...bodyOf(p, part),
      }
    },
  },
  sweep: {
    label: 'Sweep',
    make: () => ({
      type: 'sweep',
      sketch: { profiles: [{ type: 'circle', diameter: 6 }] },
      path: {
        plane: 'XZ',
        profiles: [],
        points: { p1: [0, 0], p2: [0, 20], p3: [10, 20], p4: [10, 30], p5: [30, 30] },
        entities: [
          { id: 'e1', type: 'line', a: 'p1', b: 'p2' },
          { id: 'e2', type: 'arc', c: 'p3', a: 'p4', b: 'p2' },
          { id: 'e3', type: 'line', a: 'p4', b: 'p5' },
        ],
        constraints: [
          { id: 'c1', type: 'coincident', a: 'p1', b: 'origin' },
          { id: 'c2', type: 'vertical', a: 'e1' },
          { id: 'c3', type: 'horizontal', a: 'e3' },
          { id: 'c4', type: 'tangent', a: 'e1', b: 'e2' },
          { id: 'c5', type: 'tangent', a: 'e2', b: 'e3' },
        ],
      },
      operation: 'new',
    }),
  },
  loft: {
    label: 'Loft',
    make: () => ({
      type: 'loft',
      sections: [
        { plane: 'XY', profiles: [{ type: 'rect', width: 30, height: 30 }] },
        { plane: 'XY', offset: 20, profiles: [{ type: 'circle', diameter: 15 }] },
      ],
      operation: 'new',
    }),
  },
  draft: {
    label: 'Draft',
    on: ['face'],
    make: (p, part) => ({
      type: 'draft',
      faces: joined(p, 'face') || '|X',
      angle: 3,
      plane: 'XY',
      ...bodyOf(p, part),
    }),
  },
  combine: {
    label: 'Combine',
    on: ['body'],
    make: (p) => ({
      type: 'combine',
      operation: 'cut',
      ...(p[0] && { body: p[0].body }),
      with: p.slice(1).map((x) => x.body),
    }),
  },
  insert: {
    label: 'Insert file',
    make: () => ({ type: 'component', file: '' }),
  },
  joint: {
    label: 'Joint',
    make: (p) => ({
      type: 'joint',
      kind: 'rigid',
      move: p[0] ? ownerOf(p[0].body) : '',
      a: p[0]?.name ?? '',
      b: p[1]?.name ?? '',
      offset: 0,
      angle: 0,
    }),
  },
  pattern: {
    label: 'Pattern',
    make: (_, part) => ({
      type: 'pattern',
      feature: part.features.filter((f) => 'operation' in f).at(-1)?.id ?? '',
      kind: 'linear',
      count: 3,
      spacing: 10,
      direction: 'X',
    }),
  },
  mirror: {
    label: 'Mirror',
    on: ['body'],
    make: (p, part) => ({ type: 'mirror', plane: 'YZ', keep: true, ...bodyOf(p, part) }),
  },
  move: {
    label: 'Move',
    on: ['body'],
    make: (p, part) => ({
      type: 'move',
      translate: [0, 0, 0],
      rotate: { axis: 'Z', angle: 0 },
      ...bodyOf(p, part),
    }),
  },
}
// The order in the toolbar, in groups.
export const toolbar = [
  ['sketch', 'extrude', 'revolve', 'sweep', 'loft'],
  ['box', 'cylinder', 'hole', 'text'],
  ['fillet', 'chamfer', 'shell', 'draft'],
  ['pattern', 'mirror', 'move', 'combine'],
  ['insert', 'joint'],
]
export function freshId(part: Part, type: string) {
  const used = new Set(part.features.map((f) => f.id))
  for (let n = 1; ; n++) if (!used.has(type + n)) return type + n
}

// ---- Drag arrows -------------------------------------------------------------

// An arrow bound to one length: dragging by d adds d × per to the value.
export type Bound = { handle: Handle; path: Path; per: number; min?: number }

const add = (a: Vec, b: Vec, k = 1): Vec => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
export function handlesFor(
  d: Draft,
  params: Record<string, number>,
  meshes: WireMesh[],
  frame: Frame | undefined,
): Bound[] {
  const n = (x: Expr | undefined, fallback = 0) => {
    try {
      return x === undefined ? fallback : evaluate(x, params)
    } catch {
      return fallback
    }
  }
  const bound = (path: Path, at: Vec, dir: Vec, per = 1, min?: number): Bound => ({
    handle: { id: path.join('.'), at, dir },
    path,
    per,
    min,
  })
  const at = (fallback: Vec): Vec => (d.at ? [n(d.at[0]), n(d.at[1]), n(d.at[2])] : fallback)
  switch (d.type as Feature['type']) {
    case 'extrude': {
      if (!frame || d.until) return []
      const c = d.sketch.profiles?.[0]?.center
      const drawn: Vec[] = Object.values(d.sketch.points ?? {}).map((p: any) => [p[0], p[1], 0])
      if (!c && drawn.length) {
        const m = [0, 1].map((k) => drawn.reduce((sum, p) => sum + p[k], 0) / drawn.length)
        const tip = add(add(add(frame.origin, frame.x, m[0]), frame.y, m[1]), frame.z, n(d.distance))
        const down = n(d.distance) < 0
        return [bound(['distance'], tip, down ? (frame.z.map((x) => -x) as Vec) : frame.z, down ? -1 : 1)]
      }
      const base = c ? add(add(frame.origin, frame.x, n(c[0])), frame.y, n(c[1])) : frame.origin
      const dist = n(d.distance)
      // A symmetric extrusion's frame starts at the back, so its middle is the plane.
      const tip = add(base, frame.z, dist)
      return [
        bound(['distance'], tip, dist < 0 ? (frame.z.map((x) => -x) as Vec) : frame.z, dist < 0 ? -1 : 1),
      ]
    }
    case 'box': {
      const [x, y, z] = [n(d.size[0]), n(d.size[1]), n(d.size[2])]
      const c = at([0, 0, z / 2])
      // Sizes grow both ways from the centre, except the height of a box that
      // stands on the plate.
      const up = d.at ? 2 : 1
      return [
        bound(['size', 0], add(c, [x / 2, 0, 0]), [1, 0, 0], 2, 0.1),
        bound(['size', 1], add(c, [0, y / 2, 0]), [0, 1, 0], 2, 0.1),
        bound(['size', 2], add(c, [0, 0, z / 2]), [0, 0, 1], up, 0.1),
      ]
    }
    case 'cylinder': {
      const k = 'XYZ'.indexOf(d.direction)
      const dir = [0, 1, 2].map((i) => (i === k ? 1 : 0)) as Vec
      const side = [0, 1, 2].map((i) => (i === (k + 1) % 3 ? 1 : 0)) as Vec
      const base = at([0, 0, 0])
      const h = n(d.height)
      return [
        bound(['height'], add(base, dir, h), dir, 1, 0.1),
        bound(['diameter'], add(add(base, dir, h / 2), side, n(d.diameter) / 2), side, 2, 0.1),
      ]
    }
    case 'sphere':
      return [bound(['diameter'], add(at([0, 0, 0]), [1, 0, 0], n(d.diameter) / 2), [1, 0, 0], 2, 0.1)]
    case 'fillet':
    case 'chamfer':
    case 'shell': {
      const m = d.body ? meshes.find((x) => x.id === d.body) : meshes.at(-1)
      const key = d.type === 'fillet' ? 'radius' : d.type === 'chamfer' ? 'distance' : 'thickness'
      const name = /@([^\s()]+)/.exec(d.type === 'shell' ? d.faces : d.edges)?.[1]
      if (!m || !name) return []
      const list = d.type === 'shell' ? m.faceInfo : m.edgeInfo
      const item = list.find((i) => i.name === name.split('#')[0])
      if (!item) return []
      const middle = bodyCenter(m)
      const out = item.center.map((x, k) => x - middle[k]) as Vec
      const l = Math.hypot(...out) || 1
      const dir = (d.type === 'shell' && item.dir ? item.dir : out.map((x) => x / l)) as Vec
      return [bound([key], item.center, dir, 1, 0.1)]
    }
    case 'component': {
      const t = at([0, 0, 0])
      return [0, 1, 2].map((k) => bound(['at', k], t, [0, 1, 2].map((i) => (i === k ? 1 : 0)) as Vec))
    }
    case 'text':
      return frame
        ? [bound(['at', 0], textAt(d, frame, n), frame.x), bound(['at', 1], textAt(d, frame, n), frame.y)]
        : []
    case 'joint': {
      if (!frame || d.kind === 'rigid') return []
      if (d.kind === 'slider') return [bound(['offset'], frame.origin, frame.z)]
      // Pulling sideways on an arm of this length turns the joint.
      const arm = 20
      return [bound(['angle'], add(frame.origin, frame.x, arm), frame.y, 180 / (Math.PI * arm))]
    }
    case 'move': {
      const m = d.body ? meshes.find((x) => x.id === d.body) : meshes.at(-1)
      if (!m) return []
      const t: Vec = [n(d.translate?.[0]), n(d.translate?.[1]), n(d.translate?.[2])]
      const c = add(bodyCenter(m), t)
      return [
        bound(['translate', 0], c, [1, 0, 0]),
        bound(['translate', 1], c, [0, 1, 0]),
        bound(['translate', 2], c, [0, 0, 1]),
      ]
    }
  }
  return []
}
const textAt = (d: Draft, f: Frame, n: (x: Expr | undefined) => number): Vec =>
  add(add(f.origin, f.x, n(d.at?.[0])), f.y, n(d.at?.[1]))
function bodyCenter(m: WireMesh): Vec {
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const edge of m.edgeInfo)
    for (const p of edge.ends)
      for (let k = 0; k < 3; k++) ((lo[k] = Math.min(lo[k], p[k])), (hi[k] = Math.max(hi[k], p[k])))
  return lo.map((x, k) => (Number.isFinite(x) ? (x + hi[k]) / 2 : 0)) as Vec
}
