# LaTeX panel

An Overleaf-style LaTeX editor in Vector's workspace: project files on the left, the source in the middle,
the compiled PDF on the right. Open it from **New panel → LaTeX**, or let an agent open it.

## What it does

- **Editor**: CodeMirror 6 with LaTeX highlighting, line numbers, search (Ctrl+F), bracket matching, undo
  history per file, and completion for commands, environments, `\ref{}` labels, `\cite{}` keys from `.bib`
  files, and file names in `\input{}` / `\includegraphics{}`.
- **Compile**: Recompile button or Ctrl+Enter. With **Auto** on, it compiles 2.5 s after you stop typing and
  whenever a source file changes on disk (an agent edited it, say). Ctrl+S saves without compiling.
- **PDF preview**: pdf.js viewer with zoom and fit-to-width. Its scroll position survives recompiles. If a
  compile fails, the last good PDF stays on screen.
- **Problems**: the status button shows errors and warnings with file and line; click one to jump there.
  Errors are also marked in the editor gutter. Overfull/underfull boxes are hidden behind a toggle. The raw
  log is one click away.
- **SyncTeX**: double-click the PDF to jump to the source line; the arrow button (or Ctrl+Alt+Right) jumps
  from the cursor to the PDF and highlights the spot.
- **Export**: the download button copies the PDF next to the main file (`paper/main.tex` →
  `paper/main.pdf`). Build files (aux, log, synctex) stay in Vector's data folder, not the project.
- Saves go through Vector's file API, so every save keeps a version in the project history. If a file
  changes on disk while you have unsaved edits, a banner lets you load theirs or keep yours.

## Engines

| Engine            | When it is used                                                  | Notes                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| TeX Live / MiKTeX | Automatic choice when `pdflatex`, `xelatex` or `lualatex` exists | Same toolchain Overleaf runs. Uses latexmk when it works, else Vector's own rerun loop with bibtex/biber/makeindex (MiKTeX without Perl). |
| Tectonic (MIT)    | Automatic when no TeX is installed, after you click Install      | One ~30 MB program in `%APPDATA%\Vector\latex\tectonic`. Downloads only the packages a document uses, on first use. Always XeTeX.         |

Settings (gear button) pick the engine and, for TeX Live, the compiler. A line like
`% !TEX program = xelatex` near the top of the document overrides the compiler.

Safety: shell escape stays off (no `\write18`, so `minted` won't work; use `listings`), and latexmk runs with
`-norc`, so a `latexmkrc` in the project (Perl code) does not run. Compiles stop after 5 minutes.

## For agents

The panel kind is `latex`. Agents edit `.tex`/`.bib` files with the normal write tool and drive the panel
with `panel command`:

| Command    | Effect | What it does                                                           |
| ---------- | ------ | ---------------------------------------------------------------------- |
| `guide`    | view   | Workflow and tips                                                      |
| `open`     | view   | `{main}` picks the document; `{file, line}` shows a file in the editor |
| `create`   | edit   | New document from a template (article, report, beamer)                 |
| `compile`  | edit   | Save and compile; returns status and errors/warnings as `file:line`    |
| `problems` | view   | Problems from the last compile (`all` adds layout warnings)            |
| `log`      | view   | Tail of the raw TeX log                                                |
| `text`     | view   | Text of the compiled PDF, page by page, to check the output            |
| `goto`     | view   | Show a source line and scroll the PDF to it (SyncTeX)                  |
| `settings` | view   | Engine, compiler, auto compile                                         |
| `export`   | edit   | Copy the PDF into the project                                          |

## Code

- `src/panels/latex/` — the panel (`index.tsx`), editor (`editor.tsx`, `completions.ts`), PDF viewer
  (`pdf.tsx`), agent text (`guide.ts`).
- `src/services/latex.ts` — engines, compiling, project file listing, export, Tectonic install.
- `src/services/latex-log.ts` — TeX log → problems. `src/services/synctex.ts` — SyncTeX reader.
- Tests: `src/latex.test.ts` (the compile tests run when TeX Live is installed).

## Libraries and licenses

CodeMirror 6 packages and `@codemirror/legacy-modes` (MIT), pdf.js / `pdfjs-dist` (Apache-2.0), Tectonic
(MIT, downloaded at runtime, not bundled). The log parser and SyncTeX reader are written for Vector.

Considered and not used: `codemirror-lang-latex` (AGPL-3.0), SwiftLaTeX (AGPL-3.0, WASM engines that still
need a package server), Overleaf's own code (AGPL-3.0, server-based), busytex/texlyre WASM builds (large
downloads and slower than native engines on a desktop app).
