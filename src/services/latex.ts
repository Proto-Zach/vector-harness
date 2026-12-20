// Main-process service for the LaTeX panel: compiles documents, reads the
// log into problems with file and line numbers, and answers SyncTeX searches
// between the source and the PDF.
//
// Two engines:
// - TeX Live or MiKTeX, when installed (pdflatex, xelatex or lualatex, run by
//   latexmk when it works, otherwise by a small built-in rerun loop with
//   bibtex/biber/makeindex). This is what Overleaf runs, so documents behave
//   the same.
// - Tectonic (MIT), a single program Vector downloads on request. It fetches
//   only the LaTeX packages a document uses, on first use, and caches them.
//   It always typesets with XeTeX.
//
// Build output (aux files, log, PDF, synctex) goes to Vector's data folder,
// not the project, so the project stays clean. `export` copies the PDF into
// the project. Shell escape stays off, and latexmk runs with -norc so a
// latexmkrc file in the project (Perl code) does not run.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerService, type Service, type ServiceContext } from '../services.js'
import { parseLog, type Issue } from './latex-log.js'
import { forward, inverse, loadSynctex } from './synctex.js'

export type Engine = 'auto' | 'texlive' | 'tectonic'
export type Compiler = 'pdflatex' | 'xelatex' | 'lualatex'
export type CompileResult = {
  main: string
  // success: new PDF and no errors. errors: TeX reported errors but wrote a
  // PDF. failed: no new PDF (the previous one, if any, is still there).
  status: 'success' | 'errors' | 'failed'
  engine: string
  // Whether this compile wrote a new PDF.
  pdf: boolean
  ms: number
  at: number
  issues: Issue[]
  // The end of the engine's console output, for when the log says nothing.
  output: string
}
export type Status = {
  texlive: { pdflatex: string | null; xelatex: string | null; lualatex: string | null; latexmk: boolean }
  tectonic: string | null
  installing: boolean
  chosen: 'texlive' | 'tectonic' | null
}

const LIMIT = 5 * 60_000
const TEXT = /\.(tex|ltx|sty|cls|bib|bst|bbx|cbx|def|cfg|clo|dtx|ins|txt|md|csv|dat|tikz|pgf|asy)$/i
const ASSET = /\.(pdf|png|jpe?g|eps|svg|gif)$/i
const SKIP = /^(\.|node_modules$|__pycache__$)/

let dataRoot = process.env.VECTOR_LATEX_DIR || path.join(os.tmpdir(), 'vector-latex')
export function setLatexDataDir(dir: string) {
  if (!process.env.VECTOR_LATEX_DIR) dataRoot = path.join(dir, 'latex')
}
export const buildRoot = () => path.join(dataRoot, 'builds')
const tectonicDir = () => path.join(dataRoot, 'tectonic')

export const TEMPLATES: Record<string, string> = {
  article: `\\documentclass[11pt]{article}
\\usepackage[utf8]{inputenc}
\\usepackage[T1]{fontenc}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage[margin=1in]{geometry}
\\usepackage{hyperref}

\\title{Untitled}
\\author{}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Introduction}
Write here. Compile with Ctrl+Enter or the Recompile button.

\\end{document}
`,
  beamer: `\\documentclass{beamer}
\\usetheme{default}

\\title{Untitled talk}
\\author{}
\\date{\\today}

\\begin{document}
\\frame{\\titlepage}

\\begin{frame}{First slide}
  \\begin{itemize}
    \\item A point
    \\item Another point
  \\end{itemize}
\\end{frame}

\\end{document}
`,
  report: `\\documentclass[11pt]{report}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage{hyperref}

\\title{Untitled report}
\\author{}

\\begin{document}
\\maketitle
\\tableofcontents

\\chapter{Introduction}
Write here.

\\end{document}
`,
}

// ---------- finding programs ----------

const exe = (name: string) => (process.platform === 'win32' ? name + '.exe' : name)

function texDirs() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || ''
    const pf = process.env.ProgramFiles || 'C:\\Program Files'
    dirs.push(
      path.join(local, 'Programs', 'MiKTeX', 'miktex', 'bin', 'x64'),
      path.join(pf, 'MiKTeX', 'miktex', 'bin', 'x64'),
    )
    for (const root of ['C:\\texlive', path.join(local, 'texlive')]) {
      try {
        for (const year of fs.readdirSync(root).sort().reverse())
          dirs.push(
            path.join(root, year, 'bin', 'windows'),
            path.join(root, year, 'bin', 'win64'),
            path.join(root, year, 'bin', 'win32'),
          )
      } catch {}
    }
  } else {
    dirs.push(
      '/Library/TeX/texbin',
      '/usr/local/texlive/bin',
      '/usr/bin',
      '/usr/local/bin',
      '/opt/homebrew/bin',
    )
  }
  return dirs
}
export function findProgram(name: string) {
  for (const dir of texDirs()) {
    const full = path.join(dir, exe(name))
    if (fs.existsSync(full)) return full
  }
  return null
}

let latexmkWorks: Promise<boolean> | undefined
function checkLatexmk() {
  const prog = process.env.VECTOR_LATEXMK === 'off' ? null : findProgram('latexmk')
  if (!prog) return Promise.resolve(false)
  // MiKTeX ships latexmk.exe, which fails without Perl. Try it once.
  return (latexmkWorks ??= run(prog, ['-v'], { cwd: os.tmpdir(), limit: 20_000 }).then(
    (r) => r.code === 0,
    () => false,
  ))
}

let installing: Promise<string> | null = null
export function tectonicPath() {
  const own = path.join(tectonicDir(), exe('tectonic'))
  if (fs.existsSync(own)) return own
  return findProgram('tectonic')
}

export async function status(): Promise<Status> {
  const texlive = {
    pdflatex: findProgram('pdflatex'),
    xelatex: findProgram('xelatex'),
    lualatex: findProgram('lualatex'),
    latexmk: await checkLatexmk(),
  }
  const tectonic = tectonicPath()
  return {
    texlive,
    tectonic,
    installing: !!installing,
    chosen:
      texlive.pdflatex || texlive.xelatex || texlive.lualatex ? 'texlive' : tectonic ? 'tectonic' : null,
  }
}

// ---------- installing Tectonic ----------

const PINNED = '0.15.0'
function target() {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  if (process.platform === 'win32') return { triple: 'x86_64-pc-windows-msvc', ext: '.zip' }
  if (process.platform === 'darwin') return { triple: arch + '-apple-darwin', ext: '.tar.gz' }
  return { triple: arch + '-unknown-linux-musl', ext: '.tar.gz' }
}

// The newest Tectonic release that has a build for this computer. Falls back
// to a known release when GitHub's API can't be reached.
async function releaseUrl() {
  const { triple, ext } = target()
  try {
    const res = await fetch(
      'https://api.github.com/repos/tectonic-typesetting/tectonic/releases?per_page=40',
      {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'vector-latex' },
      },
    )
    if (res.ok) {
      const releases = (await res.json()) as any[]
      for (const r of releases) {
        if (r.draft || r.prerelease || !String(r.tag_name).startsWith('tectonic@')) continue
        const asset = (r.assets || []).find((a: any) => a.name.includes(triple) && a.name.endsWith(ext))
        if (asset) return { url: asset.browser_download_url as string, version: String(r.tag_name).slice(9) }
      }
    }
  } catch {}
  return {
    url: `https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${PINNED}/tectonic-${PINNED}-${triple}${ext}`,
    version: PINNED,
  }
}

export function installTectonic(): Promise<string> {
  installing ??= (async () => {
    const { url, version } = await releaseUrl()
    const res = await fetch(url, { headers: { 'user-agent': 'vector-latex' } })
    if (!res.ok) throw Error(`Downloading Tectonic ${version} failed (HTTP ${res.status}).`)
    const archive = Buffer.from(await res.arrayBuffer())
    const dir = tectonicDir()
    const tmp = dir + '.part'
    fs.rmSync(tmp, { recursive: true, force: true })
    fs.mkdirSync(tmp, { recursive: true })
    if (url.endsWith('.zip')) await unzipOne(archive, exe('tectonic'), path.join(tmp, exe('tectonic')))
    else {
      const file = path.join(tmp, 'tectonic.tar.gz')
      fs.writeFileSync(file, archive)
      const r = await run('tar', ['-xzf', file, '-C', tmp], { cwd: tmp, limit: 60_000 })
      fs.rmSync(file)
      if (r.code !== 0) throw Error('Unpacking Tectonic failed: ' + r.output.slice(-500))
      fs.chmodSync(path.join(tmp, 'tectonic'), 0o755)
    }
    if (!fs.existsSync(path.join(tmp, exe('tectonic'))))
      throw Error('The Tectonic download had no tectonic program.')
    fs.rmSync(dir, { recursive: true, force: true })
    fs.renameSync(tmp, dir)
    return path.join(dir, exe('tectonic'))
  })().finally(() => (installing = null))
  return installing
}

async function unzipOne(buf: Buffer, name: string, dest: string) {
  const yauzl = (await import('yauzl')).default
  await new Promise<void>((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err)
      let found = false
      zip.on('entry', (entry) => {
        if (path.basename(entry.fileName).toLowerCase() !== name.toLowerCase()) return zip.readEntry()
        found = true
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e)
          stream.pipe(fs.createWriteStream(dest)).on('finish', () => {
            zip.close()
            resolve()
          })
        })
      })
      zip.on('end', () => !found && reject(Error('No ' + name + ' in the download.')))
      zip.readEntry()
    })
  })
}

// ---------- running programs ----------

type Run = { code: number | null; output: string; timedOut: boolean }
export function run(
  cmd: string,
  args: string[],
  opt: { cwd: string; env?: NodeJS.ProcessEnv; limit?: number },
): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opt.cwd,
      env: opt.env ?? process.env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    const take = (b: Buffer) => {
      output += b.toString('utf8')
      if (output.length > 400_000) output = output.slice(-200_000)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      kill(child.pid)
    }, opt.limit ?? LIMIT)
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, output, timedOut })
    })
  })
}
function kill(pid?: number) {
  if (!pid) return
  if (process.platform === 'win32')
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
  else
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {}
}

// ---------- compiling ----------

export function outDir(projectId: string, main: string) {
  const key = createHash('sha1').update(main.toLowerCase()).digest('hex').slice(0, 12)
  return path.join(buildRoot(), projectId.replace(/[^\w-]/g, ''), key)
}

// "% !TEX program = xelatex" in the first lines picks the compiler, as in
// TeXShop, TeXstudio and Overleaf.
export function magicCompiler(source: string): Compiler | null {
  const head = source.split('\n').slice(0, 30).join('\n')
  const m = /^\s*%\s*!\s*TeX\s+(?:TS-)?program\s*=\s*(\w+)/im.exec(head)
  const name = m?.[1].toLowerCase()
  return name === 'pdflatex' || name === 'xelatex' || name === 'lualatex' ? name : null
}

// Subfolders of the source folder, recreated under the output folder so that
// \include{chapters/one} can write chapters/one.aux.
function mirrorFolders(src: string, out: string, depth = 0) {
  if (depth > 4) return
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (!e.isDirectory() || SKIP.test(e.name)) continue
    fs.mkdirSync(path.join(out, e.name), { recursive: true })
    mirrorFolders(path.join(src, e.name), path.join(out, e.name), depth + 1)
  }
}

const texEnv = (extra: NodeJS.ProcessEnv = {}) => ({
  ...process.env,
  // Long log lines keep file names and messages on one line.
  max_print_line: '10000',
  error_line: '254',
  half_error_line: '238',
  ...extra,
})

async function runTexLive(compiler: Compiler, mainFile: string, cwd: string, out: string) {
  const prog = findProgram(compiler)
  if (!prog)
    throw Error(`${compiler} is not installed. Install TeX Live or MiKTeX, or switch the engine to Tectonic.`)
  const stem = path.basename(mainFile).replace(/\.[^.]+$/, '')
  const engineArgs = ['-interaction=nonstopmode', '-file-line-error', '-synctex=1']
  if (await checkLatexmk()) {
    const flag = compiler === 'xelatex' ? '-pdfxe' : compiler === 'lualatex' ? '-pdflua' : '-pdf'
    const r = await run(
      findProgram('latexmk')!,
      ['-norc', flag, '-f', '-g', ...engineArgs, '-outdir=' + out, path.basename(mainFile)],
      { cwd, env: texEnv() },
    )
    return { ...r, engine: `latexmk (${compiler})` }
  }
  // No working latexmk: rerun until references settle, running the
  // bibliography and index tools when the document uses them.
  let output = ''
  let last: Run = { code: 0, output: '', timedOut: false }
  const tex = () =>
    run(prog, [...engineArgs, '-output-directory=' + out, path.basename(mainFile)], { cwd, env: texEnv() })
  const log = () => fs.readFileSync(path.join(out, stem + '.log'), 'utf8')
  for (let pass = 0; pass < 5; pass++) {
    last = await tex()
    output += last.output
    if (last.timedOut || !fs.existsSync(path.join(out, stem + '.log'))) break
    if (pass === 0) {
      const aux = fs.readFileSync(path.join(out, stem + '.aux'), 'utf8')
      const helper = fs.existsSync(path.join(out, stem + '.bcf'))
        ? findProgram('biber') &&
          run(findProgram('biber')!, ['--input-directory', cwd, '--output-directory', out, stem], {
            cwd,
            env: texEnv(),
          })
        : /\\bibdata\{/.test(aux)
          ? findProgram('bibtex') &&
            run(findProgram('bibtex')!, [stem], {
              cwd: out,
              env: texEnv({ BIBINPUTS: cwd + path.delimiter, BSTINPUTS: cwd + path.delimiter }),
            })
          : null
      if (helper) output += (await helper).output
      if (fs.existsSync(path.join(out, stem + '.idx')) && findProgram('makeindex'))
        output += (await run(findProgram('makeindex')!, [stem + '.idx'], { cwd: out, env: texEnv() })).output
      if (helper || fs.existsSync(path.join(out, stem + '.idx'))) continue
    }
    if (pass >= 3 || !/Rerun to get|Please rerun|Label\(s\) may have changed/.test(log())) break
  }
  return { ...last, output, engine: compiler }
}

async function runTectonic(mainFile: string, cwd: string, out: string) {
  const prog = tectonicPath()
  if (!prog) throw Error('Tectonic is not installed. Use the Install button in the LaTeX panel.')
  const r = await run(
    prog,
    ['--synctex', '--keep-logs', '--keep-intermediates', '--outdir', out, path.basename(mainFile)],
    {
      cwd,
      env: texEnv(),
    },
  )
  return { ...r, engine: 'tectonic' }
}

// Tectonic prints problems to its console as "error: file:line: message".
export function parseTectonicOutput(output: string): Issue[] {
  const issues: Issue[] = []
  for (const line of output.split(/\r?\n/)) {
    const m = /^(error|warning): (?:((?:[A-Za-z]:)?[^:\n]+\.\w+):(\d+): )?(.*)$/.exec(line)
    if (!m) continue
    const message = m[4].trim()
    if (
      !message ||
      /^(something bad happened inside TeX|halted on potentially-recoverable error)/.test(message)
    )
      continue
    issues.push({
      level: m[1] as 'error' | 'warning',
      file: m[2]?.replace(/^\.\//, ''),
      line: m[3] ? Number(m[3]) : undefined,
      message,
    })
  }
  return issues
}

const results = new Map<string, CompileResult>()
const running = new Map<string, Promise<CompileResult>>()
const resultKey = (ctx: ServiceContext, main: string) => ctx.project.id + '\0' + main

export async function compile(
  ctx: ServiceContext,
  main: string,
  engine: Engine = 'auto',
  compiler: Compiler = 'pdflatex',
) {
  const key = resultKey(ctx, main)
  // One compile per document at a time; a request during a compile runs after it.
  const before = running.get(key) ?? Promise.resolve(null)
  const job = before.catch(() => null).then(() => compileNow(ctx, main, engine, compiler))
  running.set(key, job)
  try {
    return await job
  } finally {
    if (running.get(key) === job) running.delete(key)
  }
}

async function compileNow(
  ctx: ServiceContext,
  main: string,
  engine: Engine,
  compiler: Compiler,
): Promise<CompileResult> {
  const mainFile = texFile(ctx, main)
  const cwd = path.dirname(mainFile)
  const out = outDir(ctx.project.id, main)
  fs.mkdirSync(out, { recursive: true })
  mirrorFolders(cwd, out)
  const stem = path.basename(mainFile).replace(/\.[^.]+$/, '')
  const pdfFile = path.join(out, stem + '.pdf')
  const logFile = path.join(out, stem + '.log')
  // The last PDF stays (the preview keeps showing it if this compile fails);
  // a stale log would report old problems, so it goes.
  fs.rmSync(logFile, { force: true })
  const before = fs.statSync(pdfFile, { throwIfNoEntry: false })?.mtimeMs ?? 0

  const s = await status()
  const use = engine === 'auto' ? s.chosen : engine
  if (!use)
    throw Error('No LaTeX engine found. Install Tectonic from the panel, or install TeX Live or MiKTeX.')
  const chosen = magicCompiler(fs.readFileSync(mainFile, 'utf8')) ?? compiler
  const started = Date.now()
  const r =
    use === 'tectonic' ? await runTectonic(mainFile, cwd, out) : await runTexLive(chosen, mainFile, cwd, out)

  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : ''
  let issues = parseLog(log)
  if (use === 'tectonic' && !issues.some((i) => i.level === 'error'))
    issues = [...issues, ...parseTectonicOutput(r.output).filter((i) => i.level === 'error')]
  issues = issues.map((i) => projectIssue(ctx, cwd, i))
  if (r.timedOut)
    issues.unshift({
      level: 'error',
      message: `The compile took longer than ${LIMIT / 60000} minutes and was stopped.`,
    })
  const pdf = (fs.statSync(pdfFile, { throwIfNoEntry: false })?.mtimeMs ?? 0) > before
  if (!pdf && !issues.some((i) => i.level === 'error'))
    issues.unshift({ level: 'error', message: 'No PDF was produced. See the raw output.' })
  const result: CompileResult = {
    main,
    status: !pdf ? 'failed' : issues.some((i) => i.level === 'error') ? 'errors' : 'success',
    engine: r.engine,
    pdf,
    ms: Date.now() - started,
    at: Date.now(),
    issues,
    output: r.output.slice(-20_000),
  }
  results.set(resultKey(ctx, main), result)
  fs.writeFileSync(path.join(out, 'vector-result.json'), JSON.stringify(result))
  return result
}

// Log paths are relative to the main file's folder; make them project paths.
// Files outside the project (a class or package) are named in the message.
function projectIssue(ctx: ServiceContext, cwd: string, issue: Issue): Issue {
  if (!issue.file) return issue
  const full = path.resolve(cwd, issue.file)
  const rel = path.relative(ctx.project.root, full)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    const { file, ...rest } = issue
    return { ...rest, message: `${rest.message} (in ${path.basename(full)})` }
  }
  return { ...issue, file: rel.split(path.sep).join('/') }
}

export function lastResult(ctx: ServiceContext, main: string): CompileResult | null {
  const hit = results.get(resultKey(ctx, main))
  if (hit) return hit
  try {
    const saved = JSON.parse(
      fs.readFileSync(path.join(outDir(ctx.project.id, main), 'vector-result.json'), 'utf8'),
    )
    results.set(resultKey(ctx, main), saved)
    return saved
  } catch {
    return null
  }
}

function texFile(ctx: ServiceContext, file: unknown) {
  if (typeof file !== 'string' || !/\.(tex|ltx)$/i.test(file))
    throw Error('Give a .tex file, such as paper/main.tex.')
  const full = ctx.resolve(file)
  if (!fs.existsSync(full)) throw Error('No such file: ' + file)
  return full
}
const pdfPath = (ctx: ServiceContext, main: string) =>
  path.join(outDir(ctx.project.id, main), path.basename(main).replace(/\.[^.]+$/, '') + '.pdf')
const toProject = (ctx: ServiceContext, full: string) =>
  path.relative(ctx.project.root, full).split(path.sep).join('/')

// ---------- project files ----------

type Entry = { path: string; dir: boolean; kind: 'text' | 'asset' | 'other' }
function walk(root: string, folder: string, depth: number, out: Entry[], limit: number) {
  let entries: fs.Dirent[] = []
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
  for (const e of entries) {
    if (out.length >= limit || SKIP.test(e.name)) continue
    const full = path.join(folder, e.name)
    const rel = path.relative(root, full).split(path.sep).join('/')
    if (e.isDirectory()) {
      if (depth < 5) {
        out.push({ path: rel, dir: true, kind: 'other' })
        walk(root, full, depth + 1, out, limit)
      }
    } else if (e.isFile())
      out.push({
        path: rel,
        dir: false,
        kind: TEXT.test(e.name) ? 'text' : ASSET.test(e.name) ? 'asset' : 'other',
      })
  }
}

// .tex files that start a document (have \documentclass), for the main file picker.
export function findMains(root: string) {
  const all: Entry[] = []
  walk(root, root, 0, all, 3000)
  const found: string[] = []
  for (const e of all) {
    if (e.dir || !/\.tex$/i.test(e.path) || found.length >= 100) continue
    try {
      const fd = fs.openSync(path.join(root, e.path), 'r')
      const buf = Buffer.alloc(32_768)
      const n = fs.readSync(fd, buf, 0, buf.length, 0)
      fs.closeSync(fd)
      if (/^[^%\n]*\\documentclass/m.test(buf.subarray(0, n).toString('utf8'))) found.push(e.path)
    } catch {}
  }
  return found
}

// Files in the main file's folder, as project paths.
function files(ctx: ServiceContext, main: string) {
  const folder = path.dirname(texFile(ctx, main))
  const list: Entry[] = []
  walk(folder, folder, 0, list, 600)
  const prefix = toProject(ctx, folder)
  return list.map((e) => ({ ...e, path: prefix ? prefix + '/' + e.path : e.path }))
}

// Newest change among the document's source files, so the panel can compile
// again after an agent (or another editor) changes them.
function stamp(ctx: ServiceContext, main: string, file?: string) {
  const folder = path.dirname(texFile(ctx, main))
  const list: Entry[] = []
  walk(folder, folder, 0, list, 600)
  let newest = 0
  for (const e of list) {
    if (e.dir || e.kind === 'other') continue
    try {
      newest = Math.max(newest, fs.statSync(path.join(folder, e.path)).mtimeMs)
    } catch {}
  }
  let fileStamp = 0
  if (file)
    try {
      const st = fs.statSync(ctx.resolve(file))
      fileStamp = st.mtimeMs + st.size / 1e9
    } catch {}
  return { sources: newest + list.length / 1e6, file: fileStamp }
}

// Keys from .bib files and \label names, for completion in the editor.
function references(ctx: ServiceContext, main: string) {
  const folder = path.dirname(texFile(ctx, main))
  const list: Entry[] = []
  walk(folder, folder, 0, list, 600)
  const labels = new Set<string>()
  const cites = new Set<string>()
  for (const e of list) {
    if (e.dir || !/\.(tex|bib)$/i.test(e.path)) continue
    let text = ''
    try {
      const full = path.join(folder, e.path)
      if (fs.statSync(full).size > 2_000_000) continue
      text = fs.readFileSync(full, 'utf8')
    } catch {
      continue
    }
    if (e.path.toLowerCase().endsWith('.bib'))
      for (const m of text.matchAll(/@\w+\s*\{\s*([^,\s]+)\s*,/g)) cites.add(m[1])
    else for (const m of text.matchAll(/\\label\{([^}]+)\}/g)) labels.add(m[1])
  }
  return { labels: [...labels].slice(0, 2000), cites: [...cites].slice(0, 5000) }
}

// ---------- the service ----------

const str = (v: unknown, name: string) => {
  if (typeof v !== 'string' || !v) throw Error('Missing ' + name + '.')
  return v
}

export const latexService: Service = {
  async handle(op, data, ctx) {
    const desktopOnly = () => {
      if (ctx.remote) throw Error('LaTeX compiles run from the Vector desktop window.')
    }
    switch (op) {
      case 'status':
        return status()
      case 'install':
        desktopOnly()
        return { path: await installTectonic() }
      case 'mains':
        return { files: findMains(ctx.project.root) }
      case 'files':
        return { files: files(ctx, str(data.main, 'main')) }
      case 'stamp':
        return stamp(ctx, str(data.main, 'main'), typeof data.file === 'string' ? data.file : undefined)
      case 'references':
        return references(ctx, str(data.main, 'main'))
      case 'compile':
        desktopOnly()
        return compile(
          ctx,
          str(data.main, 'main'),
          (data.engine as Engine) || 'auto',
          (data.compiler as Compiler) || 'pdflatex',
        )
      case 'last':
        return lastResult(ctx, str(data.main, 'main'))
      case 'pdf': {
        const file = pdfPath(ctx, str(data.main, 'main'))
        if (!fs.existsSync(file)) return null
        return { data: fs.readFileSync(file).toString('base64'), at: fs.statSync(file).mtimeMs }
      }
      case 'log': {
        const main = str(data.main, 'main')
        const file = path.join(
          outDir(ctx.project.id, main),
          path.basename(main).replace(/\.[^.]+$/, '') + '.log',
        )
        const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
        return { log: text.slice(-300_000), output: lastResult(ctx, main)?.output ?? '' }
      }
      case 'forward': {
        const main = str(data.main, 'main')
        const sync = loadSynctex(pdfPath(ctx, main).replace(/\.pdf$/, '.synctex.gz'))
        if (!sync) return null
        const cwd = path.dirname(texFile(ctx, main))
        return forward(sync, cwd, ctx.resolve(str(data.file, 'file')), Number(data.line) || 1)
      }
      case 'inverse': {
        const main = str(data.main, 'main')
        const sync = loadSynctex(pdfPath(ctx, main).replace(/\.pdf$/, '.synctex.gz'))
        if (!sync) return null
        const hit = inverse(
          sync,
          path.dirname(texFile(ctx, main)),
          Number(data.page),
          Number(data.x),
          Number(data.y),
        )
        if (!hit) return null
        const rel = path.relative(ctx.project.root, hit.file)
        if (rel.startsWith('..') || path.isAbsolute(rel)) return null
        return { file: rel.split(path.sep).join('/'), line: hit.line }
      }
      case 'export': {
        desktopOnly()
        const main = str(data.main, 'main')
        const from = pdfPath(ctx, main)
        if (!fs.existsSync(from)) throw Error('Compile the document first.')
        const to = typeof data.to === 'string' && data.to ? data.to : main.replace(/\.[^.]+$/, '.pdf')
        if (!/\.pdf$/i.test(to)) throw Error('Export to a .pdf path.')
        const dest = ctx.resolve(to)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.copyFileSync(from, dest)
        return { file: toProject(ctx, dest) }
      }
      case 'create': {
        const file = str(data.file, 'file')
        if (!/\.tex$/i.test(file)) throw Error('New documents are .tex files.')
        const full = ctx.resolve(file)
        if (fs.existsSync(full)) throw Error(file + ' already exists.')
        const template = TEMPLATES[String(data.template || 'article')]
        if (!template) throw Error('Templates: ' + Object.keys(TEMPLATES).join(', '))
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, template, { flag: 'wx' })
        return { file: toProject(ctx, full) }
      }
      default:
        throw Error('Unknown LaTeX operation: ' + op)
    }
  },
}
// Settings > Modules and the setup wizard (src/modules.ts). Removing deletes
// only Vector's own Tectonic; TeX Live or MiKTeX are never touched.
latexService.engine = {
  async status() {
    const own = fs.existsSync(path.join(tectonicDir(), exe('tectonic')))
    if (installing) return { installed: false, busy: true, detail: 'Downloading Tectonic' }
    if (own) return { installed: true, busy: false, detail: 'Tectonic, downloaded by Vector' }
    const s = await status()
    if (s.texlive.pdflatex || s.texlive.xelatex || s.texlive.lualatex)
      return { installed: true, busy: false, external: true, detail: 'Using TeX Live or MiKTeX on this PC' }
    if (s.tectonic) return { installed: true, busy: false, external: true, detail: 'Using Tectonic on this PC' }
    return { installed: false, busy: false }
  },
  install: () => installTectonic(),
  async remove() {
    if (installing) throw Error('Tectonic is still downloading.')
    await fs.promises.rm(tectonicDir(), { recursive: true, force: true, maxRetries: 3 })
  },
}
registerService('latex', latexService)
