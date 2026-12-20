# Vector Slicer

Vector Slicer is the 3D printing panel in Vector's workspace (New panel → Vector Slicer).
It is built on [OrcaSlicer](https://github.com/OrcaSlicer/OrcaSlicer): Orca does the slicing
and supplies the printer, process and filament profiles; Vector supplies the panel, the
preview and agent control.

## How it fits together

- `src/panels/slicer/` is the panel (React + three.js). It runs in the renderer and has no Node access.
- `src/services/slicer.ts` is the main-process service the panel calls with `host.service(op, data)`.
- `src/slicer/engine.ts` finds `orca-slicer` and runs it in command-line mode as a separate program.
- `src/slicer/profiles.ts` reads Orca's profiles, follows each preset's `inherits` chain, applies the
  panel's overrides and writes three standalone presets for the CLI.
- `src/slicer/gcode.ts` turns the resulting G-code into the coloured, per-layer toolpath preview.
- `src/slicer/mesh.ts` reads STL and 3MF models for the pre-slice view.

## The engine

Vector looks for OrcaSlicer in `%ProgramFiles%\OrcaSlicer`, `%LOCALAPPDATA%\Programs\OrcaSlicer`,
`/Applications/OrcaSlicer.app` and common Linux paths, or at `VECTOR_ORCA`. If none is found the panel
offers **Install OrcaSlicer** (`winget install SoftFever.OrcaSlicer`) or **Choose…** to pick the exe.

## Profiles

Orca release builds pack their profiles into binary `.opc` files, so Vector downloads the JSON
profiles it needs from the OrcaSlicer repository at the engine's exact version tag
(`raw.githubusercontent.com/OrcaSlicer/OrcaSlicer/v<version>/resources/profiles/...`) and caches them
in `%APPDATA%\Vector\slicer\profiles`. The first time a printer brand is opened this takes a few
seconds; after that it is instant and works offline.

## Agents

Agents reach the panel through the `panel` tool. Commands: `load {file}`, `printers {vendor?}`,
`set_printer {vendor, machine}`, `set_profile {process?, filament?}`,
`set {layer_height?, infill?, walls?, supports?, brim?}`, `slice` (writes `<model>.gcode` next to
the model; an edit, so it follows the chat's permission mode) and `status`.

## License

OrcaSlicer and its profiles are AGPL-3.0. Vector runs Orca as a separate program and does not copy
its code; the panel credits Orca and links to its source.

## Tests

`node --test out/slicer.test.js` covers the parsers, profile flattening and engine plumbing. Set
`VECTOR_ORCA=/path/to/orca-slicer` and `VECTOR_ORCA_PROFILES=<Orca source>/resources/profiles` to also
run a real slice.
