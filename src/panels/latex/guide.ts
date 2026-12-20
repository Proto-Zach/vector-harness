// Text the LaTeX panel gives agents.
import type { CompileResult } from '../../services/latex.js'
import { issueText } from '../../services/latex-log.js'

export const GUIDE = `LaTeX panel (Overleaf-style editor in Vector)

Workflow
1. Find or make a document: \`panel list\` shows open panels. Open one with
   \`panel open {kind: "latex", state: {main: "paper/main.tex"}}\`, or use the
   create command (templates: article, report, beamer).
2. Edit the .tex/.bib files with your normal write tool. The editor reloads
   files you change (if the user has unsaved edits there, they choose).
3. Run the compile command. It returns errors and warnings as file:line with
   the source TeX stopped at. Fix the first error first; later ones often
   follow from it. Compile again until status is success.
4. Check the result with the text command (the PDF's text per page) and
   point the user at a place with goto {file, line}.
5. export copies the PDF into the project when the user wants the file.

Engines
- TeX Live or MiKTeX (if installed): pdflatex by default, or xelatex/lualatex
  through settings or a first-line comment "% !TEX program = xelatex".
  latexmk runs bibtex/biber and reruns as needed.
- Tectonic: downloaded on request from the panel; fetches packages on first
  use (needs internet once per package), always XeTeX. Use fontspec freely.
- Shell escape is off: minted and \\write18 won't work; use listings instead
  of minted. Build files stay out of the project.

Tips
- Undefined references after one pass are normal; compile resolves them.
- "File x.sty not found": the package is missing from TeX Live/MiKTeX. Tectonic
  downloads it; on MiKTeX the user may need to allow on-the-fly installs.
- Keep one document per folder; \\input paths are relative to the main file.
- Overfull box warnings are layout-only; mention them only if asked.`

export function resultText(r: CompileResult) {
  const head =
    r.status === 'success'
      ? `Compiled ${r.main} with ${r.engine} in ${(r.ms / 1000).toFixed(1)} s. No errors.`
      : r.status === 'errors'
        ? `Compiled ${r.main} with ${r.engine} in ${(r.ms / 1000).toFixed(1)} s, with errors (a PDF was still produced; fix them).`
        : `Compile of ${r.main} failed with ${r.engine}: no new PDF (the preview still shows the last one).`
  const rows = issueText(r.issues)
  const tail =
    r.status === 'failed' && !r.issues.some((i) => i.file)
      ? '\n\nEnd of output:\n' + r.output.split('\n').slice(-25).join('\n')
      : ''
  return head + (rows ? '\n' + rows : '') + tail
}

export function problemsText(r: CompileResult, all: boolean) {
  const shown = all ? r.issues : r.issues.filter((i) => i.level === 'error' || i.level === 'warning')
  if (!shown.length) return `No ${all ? '' : 'errors or warnings '}in the last compile (${r.status}).`
  return shown
    .slice(0, all ? 300 : 60)
    .map(
      (i) =>
        `- ${i.level} ${i.file ?? '?'}${i.line ? ':' + i.line : ''}: ${i.message}${i.context ? `  [at: ${i.context}]` : ''}`,
    )
    .join('\n')
}
