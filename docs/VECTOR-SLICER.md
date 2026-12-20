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

Nothing needs to be installed. The first time you slice (or press **Download now**), Vector downloads
OrcaSlicer's portable build for your platform from the official GitHub release (about 200 MB), checks it
against a pinned SHA-256 and unpacks it into `%APPDATA%\Vector\slicer\engines\orca-<version>`
(`src/slicer/install.ts`). Vector only runs it in command-line mode; Orca's own window never opens.
Windows and Linux are supported; elsewhere, or to use a different build, **Use another…** picks an
`orca-slicer` executable. `VECTOR_ORCA` overrides the engine for development.

To move to a newer Orca release, update `ENGINE_VERSION`, the URLs, sizes and SHA-256 values in
`src/slicer/install.ts`; profiles follow the engine version automatically.

## Profiles

Orca release builds pack their profiles into binary `.opc` files, so Vector downloads the JSON
profiles it needs from the OrcaSlicer repository at the engine's exact version tag
(`raw.githubusercontent.com/OrcaSlicer/OrcaSlicer/v<version>/resources/profiles/...`) and caches them
in `%APPDATA%\Vector\slicer\profiles`. The first time a printer brand is opened this takes a few
seconds; after that it is instant and works offline.

## Agents

Agents reach the panel through the `panel` tool. Commands: `load {file}`, `printers {vendor?}`,
`set_printer {vendor, machine}`, `set_profile {process?, filament?}`,
`set {layer_height?, infill?, walls?, supports?, brim?}`, `capture {layer?}` (a picture of the view for vision models), `slice` (writes `<model>.gcode` next to
the model; an edit, so it follows the chat's permission mode) and `status`.

## Send to printer

When the Printer panel (PR 18) has a printer set up and the slice used a Bambu Lab profile, a **Send to printer** button uploads the G-code and starts the print, then opens the Printer panel. Agents cannot start prints from the slicer.

## License

OrcaSlicer and its profiles are AGPL-3.0. Vector runs Orca as a separate program and does not copy
its code; the panel credits Orca and links to its source.

## Tests

`node --test out/slicer.test.js` covers the parsers, profile flattening and engine plumbing. Set
`VECTOR_ORCA=/path/to/orca-slicer` and `VECTOR_ORCA_PROFILES=<Orca source>/resources/profiles` to also
run a real slice.
