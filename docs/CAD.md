# Vector CAD

A parametric 3D part editor built into Vector as a workspace panel, made so
agents and people edit the same model.

## Why this stack

| Option | License | Fit for Vector |
| --- | --- | --- |
| FreeCAD | LGPL | Closest to SolidWorks/Fusion, but a Qt desktop app. Can run beside Vector, not inside its window. Good later as a STEP round-trip partner. |
| OpenCascade (OCCT) | LGPL | The B-rep kernel under FreeCAD, CadQuery and most open CAD. Real solids: fillets, shells, STEP. |
| **replicad** + replicad-opencascadejs | MIT + LGPL | OCCT compiled to WebAssembly with a TypeScript API. No Python or native build. **Chosen.** |
| CadQuery / build123d | Apache-2.0 | Excellent CAD-as-code that models know, but needs a Python/conda runtime on the PC. Its selector syntax is borrowed here. |
| Chili3D | AGPL-3.0 | Browser CAD on OCCT with a Fusion-like UI. Reference only: copying code would put Vector under AGPL. |
| OpenSCAD / JSCAD / Manifold | GPL / MIT / Apache | Mesh or CSG only: no true fillets or STEP. |
| planegcs (FreeCAD's sketcher solver, WASM) / SolveSpace | LGPL / GPL | Candidates for constrained 2D sketches (next milestone). |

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

The part file is the source of truth. The panel polls it, so an agent writing
it with the `write` tool shows up live; panel commands save through it too.
OpenCascade runs only in the main process worker, so the renderer stays
sandboxed and the paired web client works the same way.

## The part format

See `guide` in `src/cad/doc.ts` (agents get it from the `guide` command).
In short: `params` (ordered, expressions allowed) and `features`, a timeline of
`extrude`, `revolve`, `box`, `cylinder`, `sphere` (each `new`/`join`/`cut`/
`intersect`), and `fillet`, `chamfer`, `shell`, `pattern`, `mirror`, `move`.
A failing feature is reported and skipped; the rest still build.

## Agent commands

Through the workspace `panel` tool: `guide`, `open`, `new`, `get`, `replace`,
`set_parameter`, `add_feature`, `update_feature`, `remove_feature`, `check`,
`inspect` (faces/edges with selector-ready data), `analyze` (printability),
`flex` (rebuild across parameter values), `interference` (body overlap),
`snapshot` (viewport PNG),
`view` (camera preset, then `panel capture` to look), `rollback`, `export`
(`stl`, `3mf`, `step`). Every edit answers with the build summary.

The agent guide includes a modeling workflow adapted from
mattward5500/fusion-modeling-agent (MIT): build in checkpoints, flex
parameters, check interference and printability, then export.

## Next milestones

1. Constrained sketches (planegcs) with a sketch editor on a plane or face.
2. Sketch on a picked face, extrude-to-face, holes with thread presets.
3. Assemblies of several parts with mates; per-body colors.
4. STEP/STL import as reference bodies.
5. Send-to-slicer button once the Vector Slicer panel lands (it reads the 3MF).
