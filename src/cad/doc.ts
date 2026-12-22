// The Vector part format (.vcad.json): a parameter table and an ordered
// timeline of features, like the history tree in Fusion 360 or SolidWorks.
// People edit it in the CAD panel and agents edit the same file, so the format
// is plain JSON with lengths that are numbers or expressions over parameters.
//
// This module is pure (no kernel): schema, expression evaluation and the guide
// agents read. kernel.ts turns a document into solids.

import { z } from 'zod'
import { screwSizes } from './screws.js'

// A length or angle: a number, or an expression such as "width/2 + wall".
export const Expr = z.union([z.number(), z.string().min(1).max(400)])
export type Expr = z.infer<typeof Expr>

const Point = z.tuple([Expr, Expr])
export const Plane = z.enum(['XY', 'XZ', 'YZ'])

// A closed 2D profile on a sketch plane. Profiles in one sketch are added
// together; a profile with cut: true is subtracted (a hole in the face).
export const Profile = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('rect'),
    width: Expr,
    height: Expr,
    center: Point.optional(),
    radius: Expr.optional(),
    cut: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('circle'),
    diameter: Expr,
    center: Point.optional(),
    cut: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('polygon'),
    points: z.array(Point).min(3).max(500),
    cut: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('slot'),
    length: Expr,
    width: Expr,
    center: Point.optional(),
    angle: Expr.optional(),
    cut: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('regular'),
    sides: Expr,
    diameter: Expr,
    center: Point.optional(),
    cut: z.boolean().optional(),
  }),
])
export type Profile = z.infer<typeof Profile>

// A drawn sketch: points, the lines, circles and arcs between them, and the
// rules that hold them in place. Point positions are the last solution, used
// as the start for the next one; constraints and dimensions decide.
const sketchId = z
  .string()
  .regex(/^[A-Za-z][\w-]{0,31}$/, 'sketch ids are a letter then letters, digits, - or _')
// aux: construction geometry that guides the sketch but is not cut or extruded.
const drawn = { id: sketchId, aux: z.boolean().optional() }
export const SketchEntity = z.discriminatedUnion('type', [
  z.object({ ...drawn, type: z.literal('line'), a: sketchId, b: sketchId }),
  z.object({ ...drawn, type: z.literal('circle'), c: sketchId, r: z.number().positive() }),
  // Counterclockwise around c from a to b.
  z.object({ ...drawn, type: z.literal('arc'), c: sketchId, a: sketchId, b: sketchId }),
])
export type SketchEntity = z.infer<typeof SketchEntity>
export const constraintTypes = [
  'coincident',
  'on',
  'midpoint',
  'horizontal',
  'vertical',
  'parallel',
  'perpendicular',
  'tangent',
  'equal',
  'concentric',
  'symmetric',
  'fix',
  'distance',
  'distance_x',
  'distance_y',
  'radius',
  'diameter',
  'angle',
] as const
export const SketchConstraint = z.object({
  id: sketchId,
  type: z.enum(constraintTypes),
  // Points and entities by id; origin, x_axis and y_axis always exist.
  a: sketchId,
  b: sketchId.optional(),
  c: sketchId.optional(),
  // For dimensions.
  value: Expr.optional(),
})
export type SketchConstraint = z.infer<typeof SketchConstraint>

// A flat face by its lasting name, so the sketch follows it when it moves.
export const SketchPlane = z.union([
  Plane,
  z.object({ face: z.string().min(1).max(400), body: z.string().max(200).optional() }),
])
export const Sketch = z.object({
  plane: SketchPlane.default('XY'),
  // Distance of the sketch plane from the origin (or face) along its normal.
  offset: Expr.optional(),
  profiles: z.array(Profile).max(200).default([]),
  points: z.record(sketchId, z.tuple([z.number(), z.number()])).optional(),
  entities: z.array(SketchEntity).max(500).optional(),
  constraints: z.array(SketchConstraint).max(1000).optional(),
})
export type Sketch = z.infer<typeof Sketch>

// How a feature's solid combines with the target body.
export const Operation = z.enum(['new', 'join', 'cut', 'intersect'])

const base = {
  id: z.string().regex(/^[A-Za-z][\w-]{0,63}$/, 'ids are a letter then letters, digits, - or _'),
  name: z.string().max(120).optional(),
  // Skipped when building, like a suppressed feature in SolidWorks.
  suppressed: z.boolean().optional(),
}
// Join, cut and intersect act on body (a feature id that made a body); the
// default is the most recent body.
const target = { body: z.string().max(200).optional() }

export const Feature = z.discriminatedUnion('type', [
  z.object({
    ...base,
    ...target,
    type: z.literal('extrude'),
    sketch: Sketch,
    distance: Expr.default(10),
    // Instead of distance: 'all' goes through everything, a face name stops
    // there. The sign of distance still gives the direction for 'all'.
    until: z.string().min(1).max(400).optional(),
    // Turns the drawn lines into walls this thick: ribs and thin frames.
    wall: Expr.optional(),
    // Extrude half each way from the sketch plane.
    symmetric: z.boolean().optional(),
    // Draft angle in degrees.
    draft: Expr.optional(),
    operation: Operation.default('new'),
  }),
  z.object({
    ...base,
    ...target,
    type: z.literal('revolve'),
    sketch: Sketch,
    // Axis in the sketch plane through the origin: 'x' or 'y' of the sketch.
    axis: z.enum(['x', 'y']).default('y'),
    angle: Expr.default(360),
    operation: Operation.default('new'),
  }),
  z.object({
    ...base,
    ...target,
    type: z.literal('box'),
    size: z.tuple([Expr, Expr, Expr]),
    // Center of the box; omit for a box centered on X and Y, sitting on Z=0.
    at: z.tuple([Expr, Expr, Expr]).optional(),
    operation: Operation.default('new'),
  }),
  z.object({
    ...base,
    ...target,
    type: z.literal('cylinder'),
    diameter: Expr,
    height: Expr,
    // Center of the base circle.
    at: z.tuple([Expr, Expr, Expr]).optional(),
    direction: z.enum(['X', 'Y', 'Z']).default('Z'),
    operation: Operation.default('new'),
  }),
  z.object({
    ...base,
    ...target,
    type: z.literal('sphere'),
    diameter: Expr,
    at: z.tuple([Expr, Expr, Expr]).optional(),
    operation: Operation.default('new'),
  }),
  z.object({
    ...base,
    ...target,
    type: z.literal('fillet'),
    radius: Expr,
    edges: z.string().max(4000).default('all'),
  }),
  z.object({
    ...base,
    ...target,
    type: z.literal('chamfer'),
    distance: Expr,
    edges: z.string().max(4000).default('all'),
  }),
  z.object({
    ...base,
    ...target,
    type: z.literal('shell'),
    thickness: Expr,
    // Faces removed to open the shell, e.g. ">Z" for the top.
    faces: z.string().max(4000),
  }),
  z.object({
    ...base,
    ...target,
    type: z.literal('pattern'),
    // Repeat the solid of an earlier feature (its tool body before combining).
    feature: z.string().max(64),
    kind: z.enum(['linear', 'circular']),
    count: Expr,
    // linear: spacing between copies along direction.
    spacing: Expr.optional(),
    direction: z.enum(['X', 'Y', 'Z']).optional(),
    // circular: total angle (default 360) around axis through the origin.
    angle: Expr.optional(),
    axis: z.enum(['X', 'Y', 'Z']).optional(),
  }),
  z.object({
    ...base,
    ...target,
    type: z.literal('mirror'),
    plane: Plane,
    // Keep the original and add its mirror image.
    keep: z.boolean().default(true),
  }),
  z.object({
    ...base,
    ...target,
    type: z.literal('move'),
    translate: z.tuple([Expr, Expr, Expr]).optional(),
    // Rotation in degrees about an axis through the origin.
    rotate: z.object({ axis: z.enum(['X', 'Y', 'Z']), angle: Expr }).optional(),
  }),
  // Holes in a flat face, sized for a screw.
  z.object({
    ...base,
    ...target,
    type: z.literal('hole'),
    face: z.string().min(1).max(400),
    // Centres on the face, in the same coordinates as a sketch on it.
    points: z.array(Point).min(1).max(200),
    use: z.enum(['clearance', 'tapped', 'insert', 'plain']).default('clearance'),
    size: z.enum(screwSizes).optional(),
    fit: z.enum(['close', 'normal', 'loose']).default('normal'),
    head: z.enum(['none', 'socket', 'countersunk', 'hex']).default('none'),
    // Set by hand instead of from the screw table. Without depth it goes through.
    diameter: Expr.optional(),
    depth: Expr.optional(),
    headDepth: Expr.optional(),
  }),
  // A smooth body through two or more outlines.
  z.object({
    ...base,
    ...target,
    type: z.literal('loft'),
    sections: z.array(Sketch).min(2).max(20),
    // Straight sides between sections instead of a smooth skin.
    ruled: z.boolean().optional(),
    operation: Operation.default('new'),
  }),
  // A profile carried along a drawn path. The profile's origin rides the path.
  z.object({
    ...base,
    ...target,
    type: z.literal('sweep'),
    sketch: Sketch,
    path: Sketch,
    operation: Operation.default('new'),
  }),
  // Tilts faces so a part leaves its mould or prints without supports.
  z.object({
    ...base,
    ...target,
    type: z.literal('draft'),
    faces: z.string().max(4000),
    angle: Expr,
    // The faces keep their size where they cross this plane or face.
    plane: SketchPlane.default('XY'),
  }),
  z.object({
    ...base,
    ...target,
    type: z.literal('text'),
    text: z.string().min(1).max(200),
    size: Expr.default(8),
    plane: SketchPlane.default('XY'),
    at: Point.optional(),
    angle: Expr.optional(),
    bold: z.boolean().optional(),
    // Raised by this much, or engraved this deep with operation cut.
    depth: Expr.default(1),
    operation: Operation.default('join'),
  }),
  // Uses other bodies as tools on one body.
  z.object({
    ...base,
    ...target,
    type: z.literal('combine'),
    with: z.array(z.string().max(200)).min(1).max(50),
    operation: z.enum(['join', 'cut', 'intersect']).default('join'),
    // Leave the tool bodies in the part.
    keep: z.boolean().optional(),
  }),
  // Another file placed in this one: a Vector part, a STEP file, or a circuit
  // board (.circuit.tsx, its outline and holes).
  z.object({
    ...base,
    type: z.literal('component'),
    file: z.string().min(1).max(500),
    // Values for the placed part's own parameters.
    params: z.record(z.string(), Expr).optional(),
    at: z.tuple([Expr, Expr, Expr]).optional(),
    // Degrees about X, then Y, then Z.
    rotate: z.tuple([Expr, Expr, Expr]).optional(),
  }),
  // Puts one component against another. Faces meet; edges and round faces
  // line up by their centre and axis.
  z.object({
    ...base,
    type: z.literal('joint'),
    kind: z.enum(['rigid', 'revolute', 'slider']).default('rigid'),
    // The component that moves, with a face or edge on it, and the face or
    // edge it goes to.
    move: z.string().min(1).max(64),
    a: z.string().min(1).max(400),
    b: z.string().min(1).max(400),
    // Turn the moving side over.
    flip: z.boolean().optional(),
    // The gap along the axis and the turn about it. A slider moves by offset,
    // a revolute by angle, between min and max.
    offset: Expr.default(0),
    angle: Expr.default(0),
    min: Expr.optional(),
    max: Expr.optional(),
  }),
])
export type Feature = z.infer<typeof Feature>
export type FeatureType = Feature['type']

// A remark pinned to the model, by a person or an agent.
export const Note = z.object({
  id: z.string().min(1).max(64),
  text: z.string().min(1).max(1000),
  author: z.string().max(120).optional(),
  // Where it sits, and the face or edge it is about.
  at: z.tuple([z.number(), z.number(), z.number()]).optional(),
  body: z.string().max(200).optional(),
  ref: z.string().max(400).optional(),
})
export type Note = z.infer<typeof Note>
// A requirement checked after every change, whoever made it.
const ruleBase = { id: z.string().min(1).max(64), label: z.string().max(200).optional() }
export const Rule = z.discriminatedUnion('type', [
  z.object({ ...ruleBase, type: z.literal('min_wall'), value: Expr }),
  // Outer size limits in mm; leave out an axis that does not matter.
  z.object({
    ...ruleBase,
    type: z.literal('max_size'),
    x: Expr.optional(),
    y: Expr.optional(),
    z: Expr.optional(),
  }),
  z.object({ ...ruleBase, type: z.literal('max_volume'), value: Expr }),
  z.object({ ...ruleBase, type: z.literal('no_interference') }),
  // Two expressions over parameters, such as gap >= 0.2.
  z.object({
    ...ruleBase,
    type: z.literal('compare'),
    left: Expr,
    is: z.enum(['<', '<=', '=', '>=', '>']),
    right: Expr,
  }),
])
export type Rule = z.infer<typeof Rule>

export const Part = z.object({
  format: z.literal('vector-part').default('vector-part'),
  version: z.literal(1).default(1),
  units: z.literal('mm').default('mm'),
  // name -> value or expression over earlier names.
  params: z.record(z.string().regex(/^[A-Za-z_]\w{0,63}$/), Expr).default({}),
  features: z.array(Feature).max(500).default([]),
  notes: z.array(Note).max(200).optional(),
  rules: z.array(Rule).max(100).optional(),
})
export type Part = z.infer<typeof Part>
export const extension = '.vcad.json'

export function parsePart(text: string): Part {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    throw Error('Not valid JSON: ' + (e as Error).message)
  }
  const r = Part.safeParse(raw)
  if (!r.success) throw Error('Not a valid Vector part: ' + describeIssues(r.error))
  const ids = new Set<string>()
  for (const f of r.data.features) {
    if (ids.has(f.id)) throw Error('Two features share the id ' + f.id)
    ids.add(f.id)
  }
  return r.data
}
function describeIssues(e: z.ZodError) {
  return e.issues
    .slice(0, 5)
    .map((i) => (i.path.length ? i.path.join('.') + ': ' : '') + i.message)
    .join('; ')
}
export function stringify(part: Part) {
  return JSON.stringify(part, null, 2) + '\n'
}

// ---- Expressions -------------------------------------------------------
// Numbers, parameter names, + - * / ^ %, parentheses and a few functions.
// Hand-parsed: documents come from agents and files, so no eval.

const functions: Record<string, (...a: number[]) => number> = {
  sin: (d) => Math.sin((d * Math.PI) / 180),
  cos: (d) => Math.cos((d * Math.PI) / 180),
  tan: (d) => Math.tan((d * Math.PI) / 180),
  asin: (x) => (Math.asin(x) * 180) / Math.PI,
  acos: (x) => (Math.acos(x) * 180) / Math.PI,
  atan: (x) => (Math.atan(x) * 180) / Math.PI,
  atan2: (y, x) => (Math.atan2(y, x) * 180) / Math.PI,
  sqrt: Math.sqrt,
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
}
const constants: Record<string, number> = { pi: Math.PI, PI: Math.PI }

export function evaluate(expr: Expr, scope: Record<string, number>): number {
  if (typeof expr === 'number') {
    if (!Number.isFinite(expr)) throw Error('Not a finite number: ' + expr)
    return expr
  }
  const src = expr
  let i = 0
  const fail = (msg: string): never => {
    throw Error(`${msg} in "${src}"`)
  }
  const space = () => {
    while (src[i] === ' ' || src[i] === '\t') i++
  }
  const peek = () => (space(), src[i])
  const primary = (): number => {
    const c = peek()
    if (c === '(') {
      i++
      const v = sum()
      if (peek() !== ')') fail('Missing )')
      i++
      return v
    }
    if (c === '-') return (i++, -power())
    if (c === '+') return (i++, power())
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i))
    if (num) {
      i += num[0].length
      // Allow a trailing unit for readability: "3mm", "45deg".
      const unit = /^(mm|deg)\b/.exec(src.slice(i))
      if (unit) i += unit[0].length
      return Number(num[0])
    }
    const name = /^[A-Za-z_]\w*/.exec(src.slice(i))
    if (name) {
      i += name[0].length
      const n = name[0]
      if (peek() === '(') {
        const f = functions[n]
        if (!f) fail('Unknown function ' + n)
        i++
        const args: number[] = []
        if (peek() !== ')') {
          args.push(sum())
          while (peek() === ',') (i++, args.push(sum()))
        }
        if (peek() !== ')') fail('Missing )')
        i++
        return f(...args)
      }
      if (n in scope) return scope[n]
      if (n in constants) return constants[n]
      return fail('Unknown parameter ' + n)
    }
    return fail(c === undefined ? 'Unexpected end' : 'Unexpected "' + c + '"')
  }
  const power = (): number => {
    const b = primary()
    if (peek() === '^') {
      i++
      return Math.pow(b, power())
    }
    return b
  }
  const product = (): number => {
    let v = power()
    for (;;) {
      const c = peek()
      if (c === '*') (i++, (v *= power()))
      else if (c === '/') {
        i++
        const d = power()
        if (d === 0) fail('Division by zero')
        v /= d
      } else if (c === '%') (i++, (v %= power()))
      else return v
    }
  }
  const sum = (): number => {
    let v = product()
    for (;;) {
      const c = peek()
      if (c === '+') (i++, (v += product()))
      else if (c === '-') (i++, (v -= product()))
      else return v
    }
  }
  const v = sum()
  if (peek() !== undefined) fail('Unexpected "' + src[i] + '"')
  if (!Number.isFinite(v)) fail('Result is not a finite number')
  return v
}

// Parameters in order; each may use the ones before it.
export function resolveParams(params: Part['params']): Record<string, number> {
  const scope: Record<string, number> = {}
  for (const [name, value] of Object.entries(params)) {
    try {
      scope[name] = evaluate(value, scope)
    } catch (e) {
      throw Error(`Parameter ${name}: ${(e as Error).message}`)
    }
  }
  return scope
}

export function blankPart(): Part {
  return Part.parse({
    params: { width: 60, depth: 40, height: 20, wall: 2, corner: 4 },
    features: [
      {
        id: 'body',
        name: 'Body',
        type: 'extrude',
        sketch: {
          plane: 'XY',
          profiles: [{ type: 'rect', width: 'width', height: 'depth', radius: 'corner' }],
        },
        distance: 'height',
      },
      { id: 'hollow', name: 'Shell', type: 'shell', thickness: 'wall', faces: '>Z' },
    ],
  })
}

// What agents read to write parts. Kept next to the schema so they change
// together.
export const guide = `Vector part files (${extension}) are JSON: {"params":{...},"features":[...]}. Units are mm, angles degrees.
params: ordered map name -> number or expression; an expression may use earlier params, + - * / ^ %, () and sin cos tan sqrt abs min max round floor ceil (trig in degrees), pi.
Any length/angle field takes a number or an expression string, e.g. "width/2 - wall".
features run in order (a timeline). Every feature has a unique id; optional name, suppressed:true to skip.
Solid features (extrude, revolve, box, cylinder, sphere) take operation: new (default, starts a body) | join | cut | intersect, applied to body (a feature id that started a body; default the latest body).
- extrude {sketch, distance, symmetric?, draft?, until?: "all" or a face name to stop at, wall?: turns open or closed lines into a rib this thick}
- revolve {sketch, axis:"x"|"y" (sketch axis through origin, default y), angle? (default 360)}
- box {size:[x,y,z], at?:[cx,cy,cz] (default centered on XY, sitting on Z=0)}
- cylinder {diameter, height, at?:[x,y,z] base center, direction?:"X"|"Y"|"Z"}
- sphere {diameter, at?}
- loft {sections:[sketch, sketch, ...], ruled?} a body through two or more outlines | sweep {sketch, path: sketch whose lines form one open path; the profile's origin rides on it}
- text {text, size, depth, plane, at?:[x,y], angle?, bold?} raised with operation join (default), engraved with cut
- hole {face, points:[[x,y],...] on that face, use:"clearance"|"tapped"|"insert"|"plain", size:"M2".."M10", fit?, head?:"none"|"socket"|"countersunk"|"hex", diameter?, depth? (default through), headDepth?} always prefer it over cutting cylinders for screws; it uses standard sizes
sketch: {plane, offset?, profiles:[...]}. plane is "XY"|"XZ"|"YZ" or {face:"plate.top", body?}: the sketch lies on that face and follows it, with its origin at the point of the face plane nearest to the part origin. Profiles in a sketch are unioned; cut:true subtracts (holes).
  rect {width, height, center?:[x,y], radius? corner fillet} | circle {diameter, center?} | polygon {points:[[x,y],...]} | slot {length, width, center?, angle?} | regular {sides, diameter (circumscribed), center?}
  A sketch can also be drawn, which people do by hand: points {p1:[x,y]}, entities [{id,type:"line",a,b} | {id,type:"circle",c,r} | {id,type:"arc",c,a,b counterclockwise}] with aux:true for construction lines, and constraints [{id,type,a,b?,c?,value?}] of type ${constraintTypes.join(' ')}. a, b and c are point or entity ids; origin, x_axis and y_axis always exist. Dimensions take a value or expression; keep people's constraints and change values rather than replacing a drawn sketch.
Modifiers act on body (default latest):
- fillet {radius, edges} | chamfer {distance, edges}   edges is a selector, default "all"
- shell {thickness, faces}  faces removed to open it, e.g. ">Z"
- pattern {feature, kind:"linear"|"circular", count, spacing?+direction? (linear), angle?+axis? (circular, default 360 about Z)} repeats that feature's tool solid with its operation
- mirror {plane:"XY"|"XZ"|"YZ", keep?:true}
- move {translate?:[x,y,z], rotate?:{axis,angle}}
- draft {faces, angle, plane} tilts side faces (such as "#Z") for moulding | combine {with:[bodies], operation:"join"|"cut"|"intersect", keep?} uses other bodies as tools
Assemblies:
- component {file, params?, at?:[x,y,z], rotate?:[x,y,z]} places another .vcad.json (params override its parameters), .step or .circuit.tsx file. Its bodies are named id or id/body, its faces id.<name>, e.g. "arm.bar-top".
- joint {kind:"rigid"|"revolute"|"slider", move: component id, a: face or edge on it, b: face or edge it goes to, flip?, offset, angle, min?, max?} flat faces meet, round ones share an axis. Drive angle or offset from a parameter so people can move it.
Face names: every face has a lasting name such as "plate.top" (feature.role) and every edge is the two faces it joins, "plate.front|plate.top". A box has top bottom front back left right, a cylinder side start end, an extrude start end and its sides. Read the others with inspect. In a selector write them with @, e.g. edges "@plate.front|plate.left". Prefer names over position selectors when one particular face or edge is meant: names survive later changes.
notes: remarks people and agents pin to the model; answer or act on them. rules: requirements (min_wall, max_size, max_volume, no_interference, compare) checked after every change; never break or remove one without asking.
Working together: a person may edit the same part while you do. Use the edit commands, which merge, instead of replace or writing the file. Selected in CAD in a message says what the person clicked. For a design choice, or a change to what a person made, use propose so they see it on the model and accept, adjust or decline; use highlight to point at geometry you talk about.
Selectors (CadQuery style): ">Z" max along axis, "<X" min, "|Z" parallel to axis (edges: direction, faces: normal), "#Z" perpendicular, "+Z"/"-Z" face normal direction, "%LINE" "%CIRCLE" "%PLANE" "%CYLINDER" geometry type, combined with and/or/not and parentheses, "all". Example: "|Z and >X" vertical edges on the +X side.
Fillet and chamfer edges with a selector that excludes tangent edges; a radius larger than the wall fails.
Workflow: plan the part and its parameters first (lower_snake_case names, e.g. wall_thickness, clearance for fits). Build in checkpoints (main body, then interfaces such as holes and slots, then details like fillets and chamfers) and check after each; on a failure fix or remove that feature before adding more. Drive every dimension from params, never hard-code a number twice. Before finishing: flex key params to their min and max, check interference between bodies, analyze printability (orient so a flat face sits on the plate, fix overhangs over 45 degrees with chamfers), then export 3mf. Report what you verified and what you assumed.
Example: {"params":{"w":40,"h":10},"features":[{"id":"base","type":"box","size":["w","w","h"]},{"id":"hole","type":"cylinder","diameter":8,"height":"h","operation":"cut"},{"id":"round","type":"fillet","radius":2,"edges":"|Z"}]}`
