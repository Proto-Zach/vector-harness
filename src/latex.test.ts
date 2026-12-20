import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inside, type ServiceContext } from './services.js'
import { parseLog, issueText } from './services/latex-log.js'
import { parseSynctex, forward, inverse } from './services/synctex.js'
import { findProgram, latexService, magicCompiler, parseTectonicOutput, TEMPLATES } from './services/latex.js'

process.env.VECTOR_LATEX_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), 'vector-latex-data-'))

function context() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vector-latex-'))
  return {
    project: { id: 'p' + path.basename(root), root } as any,
    remote: false,
    resolve: (rel: string) => inside(root, rel),
  } satisfies ServiceContext
}
const call = (op: string, data: Record<string, unknown>, ctx: ServiceContext) =>
  latexService.handle(op, data, ctx) as Promise<any>

const LOG = `This is pdfTeX, Version 3.141592653-2.6-1.40.25 (TeX Live 2023/Debian) (preloaded format=pdflatex)
(./main.tex
LaTeX2e <2023-11-01> patch level 1
(/usr/share/texlive/texmf-dist/tex/latex/base/article.cls
Document Class: article 2023/05/17 v1.4n Standard LaTeX document class
(/usr/share/texlive/texmf-dist/tex/latex/base/size10.clo))
(./sec/two.tex
./sec/two.tex:3: Undefined control sequence.
l.3 \\badcommand

The control sequence at the end of the top line
)
Overfull \\hbox (12.3pt too wide) in paragraph at lines 20--22
[]\\OT1/cmr/m/n/10 Something long|
 []


Package natbib Warning: Citation \`x' on page 1 undefined on input line 14.


LaTeX Warning: Reference \`eq:none' on page 1 undefined on input line 15.

! LaTeX Error: File \`missing.sty' not found.

Type X to quit or <RETURN> to proceed,
or enter new name. (Default extension: sty)

Enter file name:
! Emergency stop.
<read *>

l.5 \\usepackage
                {missing}^^M
)`

test('latex: log parser finds errors and warnings with files and lines', () => {
  const issues = parseLog(LOG)
  const errors = issues.filter((i) => i.level === 'error')
  assert.deepEqual(
    errors.map((e) => [e.file, e.line, e.message]),
    [
      ['sec/two.tex', 3, 'Undefined control sequence.'],
      ['main.tex', 5, "LaTeX Error: File `missing.sty' not found."],
    ],
  )
  assert.equal(errors[0].context, '\\badcommand')
  const warn = issues.filter((i) => i.level === 'warning')
  assert.deepEqual(
    warn.map((w) => [w.file, w.line]),
    [
      ['main.tex', 14],
      ['main.tex', 15],
    ],
  )
  assert.match(warn[0].message, /^Package natbib: Citation/)
  const box = issues.find((i) => i.level === 'box')!
  assert.equal(box.line, 20)
  assert.match(issueText(issues), /error sec\/two.tex:3: Undefined control sequence/)
})

test('latex: Tectonic console errors and magic compiler comments', () => {
  const issues = parseTectonicOutput(
    'note: Running TeX ...\nerror: main.tex:7: Undefined control sequence\nerror: halted on potentially-recoverable error as specified\nwarning: main.tex:9: Overfull \\hbox\n',
  )
  assert.deepEqual(issues, [
    { level: 'error', file: 'main.tex', line: 7, message: 'Undefined control sequence' },
    { level: 'warning', file: 'main.tex', line: 9, message: 'Overfull \\hbox' },
  ])
  assert.equal(magicCompiler('% !TEX program = xelatex\n\\documentclass{article}'), 'xelatex')
  assert.equal(magicCompiler('% !TeX TS-program = LuaLaTeX\n'), 'lualatex')
  assert.equal(magicCompiler('\\documentclass{article}'), null)
})

test('latex: synctex forward and inverse search', () => {
  // Two lines of text on page 1, the second line of the source on the second box.
  const unit = 65536 * (72.27 / 72) // 1 bp in sp
  const r = (n: number) => Math.round(n * unit)
  const text = [
    'SyncTeX Version:1',
    'Input:1:./main.tex',
    'Output:pdf',
    'Magnification:1000',
    'Unit:1',
    'X Offset:0',
    'Y Offset:0',
    'Content:',
    '{1',
    `[1,3:${r(72)},${r(72)}:${r(400)},${r(600)},0`,
    `(1,5:${r(72)},${r(100)}:${r(300)},${r(8)},${r(2)}`,
    `x1,5:${r(80)},${r(100)}`,
    ')',
    `(1,6:${r(72)},${r(112)}:${r(300)},${r(8)},${r(2)}`,
    `g1,6:${r(150)},${r(112)}`,
    ')',
    ']',
    '}1',
  ].join('\n')
  const data = parseSynctex(text)
  assert.equal(data.pages, 1)
  const f = forward(data, '/doc', '/doc/main.tex', 6)!
  assert.equal(f.page, 1)
  assert.ok(Math.abs(f.rects[0].y - 104) < 0.01 && Math.abs(f.rects[0].h - 10) < 0.01, JSON.stringify(f))
  // A comment line with no output maps to the next line that has some.
  assert.equal(forward(data, '/doc', '/doc/main.tex', 4)!.line, 5)
  assert.deepEqual(inverse(data, '/doc', 1, 160, 110), { file: path.resolve('/doc', './main.tex'), line: 6 })
  assert.deepEqual(inverse(data, '/doc', 1, 90, 99), { file: path.resolve('/doc', './main.tex'), line: 5 })
})

test('latex: create, list documents and refuse bad paths', async () => {
  const ctx = context()
  await assert.rejects(call('create', { file: 'notes.md' }, ctx), /\.tex/)
  await assert.rejects(call('create', { file: '../x.tex' }, ctx), /outside/)
  assert.deepEqual(await call('create', { file: 'paper/main.tex' }, ctx), { file: 'paper/main.tex' })
  assert.equal(fs.readFileSync(path.join(ctx.project.root, 'paper/main.tex'), 'utf8'), TEMPLATES.article)
  await assert.rejects(call('create', { file: 'paper/main.tex' }, ctx), /already exists/)
  fs.writeFileSync(path.join(ctx.project.root, 'paper/intro.tex'), '\\section{Intro}\n\\label{sec:intro}\n')
  fs.writeFileSync(path.join(ctx.project.root, 'paper/refs.bib'), '@article{knuth84,\n title={x}}\n')
  assert.deepEqual((await call('mains', {}, ctx)).files, ['paper/main.tex'])
  const listed = (await call('files', { main: 'paper/main.tex' }, ctx)).files.map((f: any) => f.path)
  assert.deepEqual(listed, ['paper/intro.tex', 'paper/main.tex', 'paper/refs.bib'])
  assert.deepEqual(await call('references', { main: 'paper/main.tex' }, ctx), {
    labels: ['sec:intro'],
    cites: ['knuth84'],
  })
  await assert.rejects(call('compile', { main: 'paper/main.tex' }, { ...ctx, remote: true }), /desktop/)
  await assert.rejects(call('compile', { main: 'paper/refs.bib' }, ctx), /\.tex/)
})

test(
  'latex: compiles with TeX Live, maps errors to project files and syncs',
  { skip: !findProgram('pdflatex') && 'TeX Live not installed' },
  async () => {
    const ctx = context()
    const root = ctx.project.root
    fs.mkdirSync(path.join(root, 'doc/sec'), { recursive: true })
    fs.writeFileSync(
      path.join(root, 'doc/main.tex'),
      [
        '\\documentclass{article}',
        '\\begin{document}',
        '\\section{One}\\label{one}',
        'Some text that refers to section~\\ref{one} and to \\ref{nowhere}.',
        '',
        '\\input{sec/two}',
        '\\end{document}',
        '',
      ].join('\n'),
    )
    fs.writeFileSync(path.join(root, 'doc/sec/two.tex'), 'Second file.\n\\notacommand\n')
    const r = await call('compile', { main: 'doc/main.tex', engine: 'texlive' }, ctx)
    assert.equal(r.status, 'errors', JSON.stringify(r.issues))
    assert.ok(r.pdf)
    const err = r.issues.find((i: any) => i.level === 'error')
    assert.deepEqual([err.file, err.line], ['doc/sec/two.tex', 2])
    assert.ok(
      r.issues.some(
        (i: any) =>
          i.level === 'warning' && /nowhere/.test(i.message) && i.file === 'doc/main.tex' && i.line === 4,
      ),
    )
    // Nothing was written into the project besides the sources.
    assert.deepEqual(fs.readdirSync(path.join(root, 'doc')).sort(), ['main.tex', 'sec'])

    const pdf = await call('pdf', { main: 'doc/main.tex' }, ctx)
    assert.ok(Buffer.from(pdf.data, 'base64').subarray(0, 5).toString() === '%PDF-')
    const f = await call('forward', { main: 'doc/main.tex', file: 'doc/main.tex', line: 4 }, ctx)
    assert.equal(f.page, 1)
    const rect = f.rects[0]
    const back = await call(
      'inverse',
      { main: 'doc/main.tex', page: 1, x: rect.x + 20, y: rect.y + rect.h / 2 },
      ctx,
    )
    assert.deepEqual(back, { file: 'doc/main.tex', line: 4 })
    const two = await call('forward', { main: 'doc/main.tex', file: 'doc/sec/two.tex', line: 1 }, ctx)
    assert.equal(two.page, 1)

    // Fix the error: success, and export puts the PDF in the project.
    fs.writeFileSync(path.join(root, 'doc/sec/two.tex'), 'Second file.\n')
    fs.writeFileSync(
      path.join(root, 'doc/main.tex'),
      fs.readFileSync(path.join(root, 'doc/main.tex'), 'utf8').replace(' and to \\ref{nowhere}', ''),
    )
    const ok = await call('compile', { main: 'doc/main.tex', engine: 'texlive' }, ctx)
    assert.equal(ok.status, 'success', JSON.stringify(ok.issues))
    assert.deepEqual(await call('export', { main: 'doc/main.tex' }, ctx), { file: 'doc/main.pdf' })
    assert.ok(fs.existsSync(path.join(root, 'doc/main.pdf')))
    assert.equal((await call('last', { main: 'doc/main.tex' }, ctx)).status, 'success')

    // A fatal error (missing package): failed, no new PDF, the old one is kept.
    fs.writeFileSync(
      path.join(root, 'doc/main.tex'),
      fs
        .readFileSync(path.join(root, 'doc/main.tex'), 'utf8')
        .replace('\\begin{document}', '\\usepackage{nosuchpackage}\n\\begin{document}'),
    )
    const bad = await call('compile', { main: 'doc/main.tex', engine: 'texlive' }, ctx)
    assert.equal(bad.status, 'failed')
    assert.equal(bad.pdf, false)
    assert.ok(
      bad.issues.some(
        (i: any) =>
          /nosuchpackage\.sty' not found/.test(i.message) && i.file === 'doc/main.tex' && i.line === 3,
      ),
      JSON.stringify(bad.issues),
    )
    assert.equal(bad.issues.filter((i: any) => i.level === 'error').length, 1)
    assert.ok(await call('pdf', { main: 'doc/main.tex' }, ctx))
  },
)

test(
  'latex: the built-in rerun loop runs bibtex and settles references without latexmk',
  { skip: !findProgram('bibtex') && 'TeX Live not installed' },
  async () => {
    const before = process.env.VECTOR_LATEXMK
    process.env.VECTOR_LATEXMK = 'off'
    const { spawnSync } = await import('node:child_process')
    // A fresh process so the latexmk check is not cached from other tests.
    const script = `
    process.env.VECTOR_LATEX_DIR = ${JSON.stringify(process.env.VECTOR_LATEX_DIR)}
    const fs = await import('node:fs'); const path = await import('node:path'); const os = await import('node:os')
    const { latexService } = await import(${JSON.stringify(new URL('./services/latex.js', import.meta.url).href)})
    const { inside } = await import(${JSON.stringify(new URL('./services.js', import.meta.url).href)})
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vector-latex-bib-'))
    fs.writeFileSync(path.join(root, 'refs.bib'), '@book{knuth84, author={Donald Knuth}, title={The TeXbook}, year={1984}, publisher={AW}}\\n')
    fs.writeFileSync(path.join(root, 'main.tex'), '\\\\documentclass{article}\\n\\\\begin{document}\\nAs shown by \\\\cite{knuth84}, see Section~\\\\ref{s}.\\n\\\\section{S}\\\\label{s}\\n\\\\bibliographystyle{plain}\\n\\\\bibliography{refs}\\n\\\\end{document}\\n')
    const ctx = { project: { id: 'bib', root }, remote: false, resolve: (r) => inside(root, r) }
    const r = await latexService.handle('compile', { main: 'main.tex', engine: 'texlive' }, ctx)
    console.log(JSON.stringify({ status: r.status, engine: r.engine, issues: r.issues }))
  `
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      env: process.env,
    })
    process.env.VECTOR_LATEXMK = before
    const r = JSON.parse(out.stdout.trim().split('\n').pop() || '{}')
    assert.equal(r.engine, 'pdflatex', out.stderr)
    assert.equal(r.status, 'success', JSON.stringify(r.issues))
    assert.deepEqual(
      r.issues.filter((i: any) => i.level === 'warning'),
      [],
    )
  },
)
