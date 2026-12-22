# Vector CAD

A parametric 3D part editor built into Vector as a workspace panel, made so
agents and people edit the same model.

## Why this stack

| Option                                                  | License            | Fit for Vector                                                                                                                             |
| ------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| FreeCAD                                                 | LGPL               | Closest to SolidWorks/Fusion, but a Qt desktop app. Can run beside Vector, not inside its window. Good later as a STEP round-trip partner. |
| OpenCascade (OCCT)                                      | LGPL               | The B-rep kernel under FreeCAD, CadQuery and most open CAD. Real solids: fillets, shells, STEP.                                            |
| **replicad** + replicad-opencascadejs                   | MIT + LGPL         | OCCT compiled to WebAssembly with a TypeScript API. No Python or native build. **Chosen.**                                                 |
| CadQuery / build123d                                    | Apache-2.0         | Excellent CAD-as-code that models know, but needs a Python/conda runtime on the PC. Its selector syntax is borrowed here.                  |
| Chili3D                                                 | AGPL-3.0           | Browser CAD on OCCT with a Fusion-like UI. Reference only: copying code would put Vector under AGPL.                                       |
| OpenSCAD / JSCAD / Manifold                             | GPL / MIT / Apache | Mesh or CSG only: no true fillets or STEP.                                                                                                 |
| planegcs (FreeCAD's sketcher solver, WASM) / SolveSpace | LGPL / GPL         | Candidates for constrained 2D sketches (next milestone).                                                                                   |

## How it fits together

```
src/cad/doc.ts          .vcad.json schema, expression evaluator, agent guide (pure)
src/cad/selectors.ts    CadQuery-style ">Z", "|Z and >X", "%CIRCLE" selectors (pure)
src/cad/kernel.ts       builds the timeline with replicad; meshes, stats, STEP/STL
src/cad/threemf.ts      3MF writer (stored zip, no dependencies)
src/cad/analysis.ts     printability: watertight, bed fit, plate contact, overhangs
src/cad/node-worker.ts  worker thread that owns OpenCascade
src/services/cad.ts     main-process service: files (project-confined) + worker
src/panels/cad/         the panel: three.js viewport, timeline, parameters, commands
```

The part file is the source of truth, and `src/cad/session.ts` in the main
process is the only thing that writes it. People and agents send operations
(`src/cad/ops.ts`), which the session merges, records in a history with their
author, and saves. An edit written straight to the file with another tool is
picked up as an operation by its author too. OpenCascade runs only in the main
process worker, so the renderer stays sandboxed and the paired web client works
the same way.

More files:

```
src/cad/session.ts   one open part: merging, history, undo per author, proposals, highlight
src/cad/ops.ts       operations, diffs between parts, replay and conflicts
src/cad/names.ts     lasting face names ("plate.top"), carried through booleans
src/cad/sketch.ts    constrained sketches, solved with planegcs
src/cad/screws.ts    clearance, thread, insert and head sizes
src/cad/place.ts     frames, for faces, joints and placed files
src/cad/files.ts     loads parts, STEP files and boards placed in a part
src/cad/rules.ts     design rules checked after every change
src/services/cad-commands.ts  agent commands that work with no panel open
fonts/               Liberation Sans, for text features (SIL Open Font License)
```

## Working together

- **Clicking and chat.** What a person selects in the panel goes along with
  their next message as "Selected in CAD", with the face and edge names.
- **Edits by several authors** merge by feature and field. If two people change
  the same field, the second gets an error that says so.
- **Undo** (Ctrl+Z) takes back the person's own last change, not an agent's.
- **Proposals.** An agent uses `propose` to show a change on the model without
  making it. The person sees it, adjusts its numbers, accepts or declines.
- **Highlights and notes.** `highlight` points at geometry. Notes stay pinned to
  the model and are saved in the part.
- **Design rules** are saved in the part and checked after every change.

## Face names

A face is named after the feature that made it and its role there. An edge is
named after the two faces it joins (`plate.front|plate.top`). Names go through
booleans with OpenCascade's own history, so `@plate.front|plate.top` still means
that edge after a boss is added, where `>Z` would pick another one.

## The part format

See `guide` in `src/cad/doc.ts` (agents get it from the `guide` command).
In short: `params` (ordered, expressions allowed) and `features`, a timeline of
`extrude`, `revolve`, `box`, `cylinder`, `sphere` (each `new`/`join`/`cut`/
`intersect`), `loft`, `sweep`, `text`, `hole`, and `fillet`, `chamfer`, `shell`,
`draft`, `pattern`, `mirror`, `move`, `combine`. `component` places another file
(a part, STEP file or circuit board) and `joint` puts it against another one.
A failing feature is reported and skipped; the rest still build.

## Agent commands

Through the workspace `panel` tool: `guide`, `open`, `new`, `get`, `replace`,
`set_parameter`, `add_feature`, `update_feature`, `remove_feature`, `check`,
`inspect` (faces/edges with selector-ready data), `analyze` (printability),
`flex` (rebuild across parameter values), `interference` (body overlap),
`snapshot` (viewport PNG),
`view` (camera preset), `rollback`, `export`
(`stl`, `3mf`, `step`), `propose`, `highlight`, notes and rules. Every edit answers with the build summary.

The agent guide includes a modeling workflow adapted from
mattward5500/fusion-modeling-agent (MIT): build in checkpoints, flex
parameters, check interference and printability, then export.

## Limits to know about

- Undo keeps the changes made while Vector is open.
- Joints place parts one after another in the timeline. They do not solve closed
  loops, such as a four-bar linkage.
- Threads are holes at tapping size. No thread is modelled.
- A placed STEP file has no history, so its faces are named by number.
