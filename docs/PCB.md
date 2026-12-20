# PCB design in Vector

Vector's PCB panel lets you and your agents design circuit boards as code, see the board and schematic update live, and export files a fab house or KiCad can use.

## Why tscircuit, and where KiCad fits

We looked at the open source options for something Vector can embed and an agent can drive:

| Tool | License | Embed in Vector? | Agent control | Verdict |
| --- | --- | --- | --- | --- |
| [tscircuit](https://github.com/tscircuit/tscircuit) | MIT | Yes. TypeScript and React, runs in Node and the browser | Designs are `.tsx` files, so agents write them like any code. Built-in autorouter, design checks, Gerber/BOM/pick-and-place and KiCad export | **Engine for the panel** |
| [KiCad](https://www.kicad.org) 10 | GPL | No. A desktop app (wxWidgets) can't live inside an Electron window | `kicad-cli` (DRC, exports, renders) and the IPC API (Python, while KiCad runs). Many community MCP servers build on these | **Optional pro tool**: DRC and "Open in KiCad" for hand finishing |
| Horizon EDA | GPL | No (GTK desktop app) | Python module, limited | Skip |
| LibrePCB | GPL | No (Qt desktop app) | CLI for checks and exports only | Skip |
| Fritzing | GPL | No | None to speak of | Skip (breadboard diagrams only) |

Two facts decided it. First, the GPL tools are separate desktop programs, so "built in" would mean a second window, not a panel. Second, agents are best at writing code. tscircuit turns a design into reviewable text with diffs, which also makes it easy to check into git. KiCad stays one click away for the parts of a board where a human with a mouse is faster.

## How it works

- **Designs** are tscircuit files named `name.circuit.tsx` anywhere in the project. Sibling files can be imported, so a design can be split into parts.
- **The panel** (`src/panels/pcb/`) shows the Board, Schematic, BOM and Issues tabs. With Live on, it rebuilds within two seconds of the file changing, so you can watch an agent work. Scroll to zoom, drag to pan.
- **The service** (`src/services/pcb.ts`) runs in the main process. It runs each build in a separate process (`engines/pcb/worker.mjs`) with a two-minute limit, so a bad design can't hang or crash Vector.
- **The engine** lives in `engines/pcb` with its own `package.json`. It is about 800 MB and pins TypeScript 5 and zod 3, which conflict with Vector's own packages, so the panel offers an **Install engine** button the first time (it runs `npm ci` in that folder).
- **Exports** go next to the design in `<name>-export/<format>/`: `gerber` (all copper, mask, silk, paste, outline and drill files), `kicad` (`.kicad_pcb`, `.kicad_sch`, `.kicad_pro`), `bom` and `pnp` (CSV for assembly), `svg` and `json`.
- **KiCad** is detected automatically (`C:\Program Files\KiCad\<version>\bin\kicad-cli.exe`, `PATH`, or `VECTOR_KICAD_CLI`). When it is found, the panel adds DRC and Open in KiCad buttons.

## Agent tools

Agents reach the panel through the workspace's `panel` tool (`panel command {panel, name, args}`):

| Command | Effect | What it does |
| --- | --- | --- |
| `guide` | view | The tscircuit cheat sheet, the workflow and an electrical review checklist. Agents should read it first. |
| `open {file, tab?}` | view | Show a design. |
| `show {tab}` | view | Switch to pcb, schematic, bom or issues.  |
| `create {file}` | edit | Start a new design from the starter board. |
| `build {file?}` | edit | Compile, place, autoroute and check. Returns board size, counts and the problems that matter, errors first. |
| `inspect {all?}` | view | The last build's summary and BOM without rebuilding. |
| `look {view?}` | view | A PNG of the board or schematic from the last build, with part positions, for vision models. |
| `layout` | view | Part positions, sizes and rotations from the last build, with overlaps and parts off the board called out. Lets a model fix placement without seeing the picture. |
| `export {format}` | edit | Write fabrication or KiCad files. |
| `drc` | edit | Run KiCad's design rule check on the exported board. |

`build` is marked as an edit because it runs the design's code. That keeps it behind the same permission rules as running a command.

The summary ends with an honest status line ("built, not checked against datasheets, not fabricated"). That idea, and the review checklist in the guide, follow the [arduino-prototyping-agent](https://github.com/mattward5500/arduino-prototyping-agent) repository's workflow (ideas only; that repository has no license, so no text was copied).

## What's next

- Firmware next to the board: an `arduino-cli` service (board list, compile, upload with approval) so one agent can do board and code.
- Part search with stock and prices (JLCPCB parts through tscircuit's parts engine).
- A 3D board view, shared with the CAD panel (tscircuit exports GLB).
- KiCad IPC: push changes into a running KiCad session instead of re-exporting.
