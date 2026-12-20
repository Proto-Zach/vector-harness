# Modules

Vector's optional tools are **modules**. A user picks them in the setup wizard
on first start and can turn them on or off, or download and delete their
engines, at any time in **Settings > Modules**.

| Module | Panel kinds | Engine (downloaded on demand) |
| --- | --- | --- |
| Plots | `plot` | none |
| Web browser | `browser` | none |
| 3D CAD | `cad` | none (OpenCascade WASM ships with Vector) |
| PCB design | `pcb` | tscircuit toolchain, ~800 MB, `npm ci` into `%APPDATA%\Vector\engines\pcb` |
| Vector Slicer | `slicer` | OrcaSlicer portable, 200 MB download / ~540 MB, `%APPDATA%\Vector\slicer\engines` |
| Printer control | `printer` | none |
| LaTeX documents | `latex` | Tectonic, `%APPDATA%\Vector\latex\tectonic` (skipped when TeX Live or MiKTeX is installed) |

Chat, threads, project context and custom views are core and always on.

## Why the code ships and the engines download

Panel code is small (it is bundled into `dist/` by Vite), so every module's
code is in the installer. What is large is a module's engine. Engines are
downloaded only when the user asks (wizard, Settings > Modules, or the
panel's own install button) and live in the user's data folder, never in
Program Files, so they survive Vector updates and can be deleted to free
space. Turning a module off hides its panels from the menu and from agents
and refuses its service calls, but keeps its engine and the user's files.

A module that is turned off and still has a panel in a saved layout shows a
short notice with a **Manage modules** button instead of the panel.

## Where it lives in the code

- `src/modules/catalog.ts` lists the modules (shared by main and renderer).
- `src/modules.ts` (main) keeps `%APPDATA%\Vector\modules.json`
  (`setupDone`, `enabled`), answers the `modules` request and runs engine
  installs in the background.
- `src/services.ts`: a service can declare `engine: { status, install, remove }`.
  The PCB, slicer and LaTeX services do.
- `src/modules/npm.ts` runs the bundled npm with Vector's own Node
  (`Vector.exe` with `ELECTRON_RUN_AS_NODE=1`), so the PCB engine installs on
  a PC without Node.js.
- `src/modules/client.ts` (renderer) holds the state and hides the panel
  kinds of disabled modules (`setDisabledKinds` in `src/panels/registry.ts`).
- `src/ModulesUI.tsx` is the setup wizard and the Settings > Modules list.

## Adding a module

1. Build the panel (`src/panels/<kind>/`) and add it to `src/panels/registry.ts`.
2. Add an entry to `MODULES` in `src/modules/catalog.ts` with its panel kinds.
3. If it needs a large download, give its service `engine` hooks and set
   `engine.service` in the catalog entry. Keep downloads in the user's data
   folder (`app.getPath('userData')` or `engineHome()` in `src/app-paths.ts`).
4. If the panel uses big renderer-only packages, exclude them from the
   installer in `package.json` `build.files` (Vite already bundles them).

Existing users upgrading from a build without modules get every module turned
on and see the wizard once, preselected with what they had.
