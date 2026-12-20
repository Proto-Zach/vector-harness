// The LaTeX panel: an Overleaf-style editor. Project files on the left, the
// source in the middle, the compiled PDF (or the list of problems) on the
// right. Compiles run in the main-process service (src/services/latex.ts);
// files are read and saved through Vector's normal file API, so every save
// keeps a version in the project history and agents can edit the same files
// with their write tool.

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import {
  AlertTriangle,
  ArrowLeftToLine,
  ArrowRightToLine,
  CircleX,
  Download,
  FileText,
  FilePlus,
  Folder,
  Image,
  PanelLeft,
  Play,
  RefreshCw,
  Settings2,
  Sigma,
} from 'lucide-react'
import { z } from 'zod'
import type { PanelKind, PanelProps } from '../contract.js'
import type { CompileResult, Compiler, Engine, Status } from '../../services/latex.js'
import type { Issue } from '../../services/latex-log.js'
import type { EditorHandle } from './editor.js'
import type { PdfHandle, Rect } from './pdf.js'
import { GUIDE, resultText, problemsText } from './guide.js'
import './latex.css'

const Editor = lazy(() => import('./editor.js'))
const Pdf = lazy(() => import('./pdf.js'))

export type LatexState = {
  main: string | null
  file: string | null
  engine: Engine
  compiler: Compiler
  auto: boolean
  scale: string
  tree: boolean
  view: 'pdf' | 'problems'
  split: number
}
type Doc = { file: string; text: string; hash: string }
type FileEntry = { path: string; dir: boolean; kind: 'text' | 'asset' | 'other' }

const message = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    '',
  )
const base64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const editable = (file: string) =>
  /\.(tex|ltx|sty|cls|bib|bst|bbx|cbx|def|cfg|clo|txt|md|csv|dat|tikz)$/i.test(file)

function LatexPanel({ project, state, setState, setTitle, host, visible }: PanelProps<LatexState>) {
  const [status, setStatus] = useState<Status>()
  const [mains, setMains] = useState<string[]>([])
  const [files, setFiles] = useState<FileEntry[]>([])
  const [refs, setRefs] = useState<{ labels: string[]; cites: string[] }>({ labels: [], cites: [] })
  const [doc, setDoc] = useState<Doc | null>(null)
  const [dirty, setDirty] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [result, setResult] = useState<CompileResult | null>(null)
  const [pdf, setPdf] = useState<Uint8Array | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [naming, setNaming] = useState<{ kind: 'doc' | 'file'; name: string; template: string } | null>(null)
  const [settings, setSettings] = useState(false)
  const [showBoxes, setShowBoxes] = useState(false)
  const [rawLog, setRawLog] = useState<string | null>(null)

  const editor = useRef<EditorHandle>(null)
  const viewer = useRef<PdfHandle>(null)
  const latest = useRef({ state, doc, dirty, result })
  latest.current = { state, doc, dirty, result }
  const text = useRef('')
  const compiled = useRef(0)
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined)
  const busyRef = useRef(false)
  busyRef.current = !!busy

  const patch = useCallback(
    (p: Partial<LatexState>) => setState({ ...latest.current.state, ...p }),
    [setState],
  )

  useEffect(
    () => setTitle(state.main ? 'LaTeX: ' + state.main.split('/').pop() : 'LaTeX'),
    [state.main, setTitle],
  )

  const refresh = useCallback(async () => {
    setStatus(await host.service('status'))
    setMains((await host.service('mains')).files)
    const main = latest.current.state.main
    if (main) {
      setFiles((await host.service('files', { main })).files)
      setRefs(await host.service('references', { main }))
    }
  }, [host])

  const open = useCallback(
    async (file: string, line?: number) => {
      const current = latest.current
      if (current.doc?.file !== file) {
        if (current.dirty) await save()
        const r = await host.call('read', { project: project.id, file })
        text.current = r.text
        setDoc({ file, text: r.text, hash: r.hash })
        setDirty(false)
        setConflict(false)
        if (current.state.file !== file) patch({ file })
      }
      if (line) setTimeout(() => editor.current?.goto(line), 60)
    },
    [host, project.id, patch],
  )

  async function save(): Promise<boolean> {
    const { doc: d, dirty: changed } = latest.current
    if (!d || !changed) return true
    try {
      const hash = await host.call('write', {
        project: project.id,
        file: d.file,
        text: text.current,
        hash: d.hash,
      })
      const next = { ...d, text: text.current, hash }
      latest.current.doc = next
      latest.current.dirty = false
      setDoc(next)
      setDirty(false)
      return true
    } catch (e) {
      if (/changed since it was read|Concurrent/.test(message(e))) setConflict(true)
      setError(message(e))
      return false
    }
  }

  const loadPdf = useCallback(async () => {
    const main = latest.current.state.main
    if (!main) return
    const r = await host.service('pdf', { main })
    setPdf(r ? base64(r.data) : null)
  }, [host])

  const compile = useCallback(async (): Promise<CompileResult> => {
    const { main, engine, compiler } = latest.current.state
    if (!main) throw Error('Choose a main document first.')
    await save()
    setBusy('Compiling')
    setError('')
    try {
      compiled.current = (await host.service('stamp', { main })).sources
      const r: CompileResult = await host.service('compile', { main, engine, compiler })
      setResult(r)
      setRawLog(null)
      if (r.pdf) await loadPdf()
      if (r.status !== 'success' && !r.pdf) patch({ view: 'problems' })
      host.service('references', { main }).then(setRefs, () => {})
      return r
    } catch (e) {
      setError(message(e))
      throw e
    } finally {
      setBusy('')
    }
  }, [host, loadPdf, patch])

  const syncToPdf = useCallback(
    async (line?: number, file = latest.current.doc?.file) => {
      const main = latest.current.state.main
      if (!main || !file) return null
      const r: { page: number; rects: Rect[]; line: number } | null = await host.service('forward', {
        main,
        file,
        line: line ?? editor.current?.cursorLine() ?? 1,
      })
      if (r) {
        if (latest.current.state.view !== 'pdf') patch({ view: 'pdf' })
        setTimeout(() => viewer.current?.show(r.page, r.rects), 30)
      }
      return r
    },
    [host, patch],
  )

  const syncToSource = useCallback(
    async (page: number, x: number, y: number) => {
      const main = latest.current.state.main
      if (!main) return
      const r = await host.service('inverse', { main, page, x, y })
      if (r) await open(r.file, r.line)
    },
    [host, open],
  )

  // First load, and whenever the main document changes.
  useEffect(() => {
    refresh().catch((e) => setError(message(e)))
  }, [refresh, state.main])

  useEffect(() => {
    const main = state.main
    if (!main) return
    setResult(null)
    setPdf(null)
    host.service('last', { main }).then(
      (r) => {
        if (r) setResult(r)
        // First open with auto compile on: build it once so there is a preview.
        else if (latest.current.state.auto)
          setTimeout(() => !busyRef.current && compile().catch(() => {}), 300)
      },
      () => {},
    )
    loadPdf().catch(() => {})
    open(state.file && editable(state.file) ? state.file : main).catch((e) => setError(message(e)))
  }, [state.main])

  // Watch the files: reload the open file when something else changed it,
  // and recompile after outside changes when auto compile is on.
  useEffect(() => {
    const main = state.main
    if (!main || !visible) return
    let stop = false
    let lastSources = 0
    let lastFile = { name: '', stamp: 0 }
    const tick = async () => {
      const { doc: d, dirty: changed, state: s } = latest.current
      try {
        const st = await host.service('stamp', { main, file: d?.file })
        if (stop) return
        const fileChanged = !!d && (lastFile.name !== d.file || st.file !== lastFile.stamp)
        lastFile = { name: d?.file ?? '', stamp: st.file }
        if (d && fileChanged) {
          const r = await host.call('read', { project: project.id, file: d.file })
          if (!stop && r.hash !== latest.current.doc?.hash && latest.current.doc?.file === d.file) {
            if (changed) setConflict(true)
            else {
              text.current = r.text
              editor.current?.reload(r.text)
              setDoc({ file: d.file, text: r.text, hash: r.hash })
              setDirty(false)
            }
          }
        }
        if (lastSources && st.sources !== lastSources)
          host.service('files', { main }).then(
            (f) => !stop && setFiles(f.files),
            () => {},
          )
        lastSources = st.sources
        if (s.auto && !changed && compiled.current && st.sources !== compiled.current && !busyRef.current)
          await compile().catch(() => {})
      } catch {}
    }
    const timer = setInterval(tick, 2000)
    return () => {
      stop = true
      clearInterval(timer)
    }
  }, [state.main, visible, host, project.id, compile])

  const onChange = (value: string) => {
    text.current = value
    if (!latest.current.dirty) setDirty(true)
    latest.current.dirty = true
    clearTimeout(typing.current)
    if (latest.current.state.auto)
      typing.current = setTimeout(() => {
        if (!busyRef.current) compile().catch(() => {})
      }, 2500)
  }

  // Agent commands. Results are short text the model reads.
  useEffect(
    () =>
      host.onCommand(async (name, args) => {
        const s = latest.current.state
        switch (name) {
          case 'guide':
            return GUIDE
          case 'open': {
            if (args.main && args.main !== s.main) {
              setState({ ...latest.current.state, main: args.main, file: args.file ?? args.main })
              return `Opened ${args.main} as the main document.${args.file ? ' Showing ' + args.file + '.' : ''} Call compile to build it.`
            }
            const file = args.file ?? s.main
            if (!file) throw Error('Give main (the .tex file with \\documentclass).')
            await open(file, args.line)
            return `Showing ${file}${args.line ? ' at line ' + args.line : ''}.`
          }
          case 'create': {
            const r = await host.service('create', { file: args.file, template: args.template })
            setState({ ...latest.current.state, main: r.file, file: r.file })
            return `Created ${r.file} from the ${args.template ?? 'article'} template and opened it as the main document. Edit it with the write tool, then compile.`
          }
          case 'compile': {
            if (args.main && args.main !== s.main)
              throw Error(`Open ${args.main} first with the open command.`)
            const r = await compile()
            return resultText(r)
          }
          case 'problems': {
            const r = latest.current.result
            return r ? problemsText(r, !!args.all) : 'Nothing compiled yet. Call compile first.'
          }
          case 'log': {
            if (!s.main) throw Error('No main document.')
            const { log, output } = await host.service('log', { main: s.main })
            const body = log || output
            const lines = body.split('\n')
            const n = Math.min(Number(args.lines) || 80, 400)
            return lines.slice(-n).join('\n') || 'No log yet.'
          }
          case 'text': {
            const r = await viewer.current?.text(args.first, args.last)
            if (!r || !r.pages) return 'No PDF yet. Compile first.'
            return `${r.pages} page(s).\n${r.text.slice(0, 40_000)}`
          }
          case 'goto': {
            const file = args.file ?? latest.current.doc?.file ?? s.main
            await open(file, args.line)
            const r = await syncToPdf(args.line, file)
            return r
              ? `Showing ${file}:${args.line} and page ${r.page} of the PDF.`
              : `Showing ${file}:${args.line}. No PDF position (compile first).`
          }
          case 'settings': {
            const next: Partial<LatexState> = {}
            if (args.engine) next.engine = args.engine
            if (args.compiler) next.compiler = args.compiler
            if (typeof args.auto === 'boolean') next.auto = args.auto
            patch(next)
            const n = { ...s, ...next }
            return `Engine ${n.engine}, compiler ${n.compiler}, auto compile ${n.auto ? 'on' : 'off'}.`
          }
          case 'export': {
            if (!s.main) throw Error('No main document.')
            const r = await host.service('export', { main: s.main, to: args.to })
            return `Copied the PDF to ${r.file}.`
          }
          default:
            throw Error('Unknown LaTeX command: ' + name)
        }
      }),
    [host, open, compile, syncToPdf, patch, setState],
  )

  const refSource = useMemo(
    () => ({ ...refs, files: files.filter((f) => !f.dir).map((f) => relativeTo(state.main, f.path)) }),
    [refs, files, state.main],
  )

  if (!host.desktop)
    return <div className="latex-empty">The LaTeX panel runs on the desktop. Open it in Vector's window.</div>

  const noEngine = status && !status.chosen && !status.tectonic
  const engineMissing =
    status &&
    (state.engine === 'tectonic'
      ? !status.tectonic
      : state.engine === 'texlive'
        ? !status.texlive.pdflatex && !status.texlive.xelatex && !status.texlive.lualatex
        : !status.chosen)

  const installBox = engineMissing && (
    <div className="latex-install">
      <Sigma size={18} />
      <div className="grow">
        {noEngine ? 'No LaTeX engine found on this computer. ' : 'The chosen engine is not installed. '}
        Vector can download <b>Tectonic</b> (about 30 MB, MIT license). It fetches the LaTeX packages a
        document needs on first compile. Or install TeX Live or MiKTeX and restart Vector.
      </div>
      <button
        disabled={!!busy || status?.installing}
        onClick={async () => {
          setBusy('Installing Tectonic')
          setError('')
          try {
            await host.service('install')
            if (latest.current.state.engine === 'texlive') patch({ engine: 'tectonic' })
            await refresh()
          } catch (e) {
            setError(message(e))
          } finally {
            setBusy('')
          }
        }}
      >
        {busy === 'Installing Tectonic' || status?.installing ? 'Installing...' : 'Install Tectonic'}
      </button>
    </div>
  )

  // No main document yet: pick one or start one.
  if (!state.main)
    return (
      <div className="latex latex-start">
        {installBox}
        <h3>LaTeX documents</h3>
        {mains.length ? (
          <div className="latex-mains">
            {mains.map((m) => (
              <button key={m} onClick={() => setState({ ...state, main: m, file: m })}>
                <FileText size={14} /> {m}
              </button>
            ))}
          </div>
        ) : (
          <p className="latex-muted">No .tex documents in this project yet.</p>
        )}
        <NewDoc
          onCreate={async (file, template) => {
            try {
              const r = await host.service('create', { file, template })
              setState({ ...state, main: r.file, file: r.file })
            } catch (e) {
              setError(message(e))
            }
          }}
        />
        {error && <pre className="latex-error">{error}</pre>}
      </div>
    )

  const issues = result?.issues ?? []
  const errors = issues.filter((i) => i.level === 'error')
  const warnings = issues.filter((i) => i.level === 'warning')
  const boxes = issues.filter((i) => i.level === 'box')

  const dragSplit = (e: PointerEvent<HTMLDivElement>) => {
    const body = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect()
    const left = state.tree ? 190 : 0
    const move = (ev: globalThis.PointerEvent) => {
      const ratio = (ev.clientX - body.left - left) / (body.width - left)
      patch({ split: Math.max(0.2, Math.min(0.8, ratio)) })
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div className="latex">
      <div className="latex-bar">
        <button className={state.tree ? 'on' : ''} title="Files" onClick={() => patch({ tree: !state.tree })}>
          <PanelLeft size={14} />
        </button>
        <select
          value={state.main}
          title="Main document"
          onChange={(e) => setState({ ...state, main: e.target.value, file: e.target.value })}
        >
          {[...new Set([state.main, ...mains])].map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <button
          className="latex-compile"
          disabled={!!busy}
          onClick={() => compile().catch(() => {})}
          title="Compile (Ctrl+Enter)"
        >
          {busy === 'Compiling' ? <RefreshCw size={14} className="spin" /> : <Play size={14} />}
          {busy === 'Compiling' ? 'Compiling' : 'Recompile'}
        </button>
        <label title="Compile shortly after you stop typing, and when files change on disk">
          <input type="checkbox" checked={state.auto} onChange={(e) => patch({ auto: e.target.checked })} />{' '}
          Auto
        </label>
        <button
          title="Jump from the cursor to the PDF (Ctrl+Alt+Right)"
          onClick={() => syncToPdf().catch(() => {})}
          disabled={!pdf}
        >
          <ArrowRightToLine size={14} />
        </button>
        <span className="latex-gap" />
        <button
          className={'latex-status ' + (errors.length ? 'bad' : warnings.length ? 'warn' : '')}
          onClick={() => patch({ view: state.view === 'problems' ? 'pdf' : 'problems' })}
          title="Show problems and the log"
        >
          {errors.length ? <CircleX size={14} /> : <AlertTriangle size={14} />}
          {result
            ? `${errors.length} error${errors.length === 1 ? '' : 's'}, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}`
            : 'Log'}
        </button>
        <button
          title="Copy the PDF into the project next to the main file"
          disabled={!pdf || !!busy}
          onClick={async () => {
            try {
              const r = await host.service('export', { main: state.main })
              setNote('Saved ' + r.file)
            } catch (e) {
              setError(message(e))
            }
          }}
        >
          <Download size={14} />
        </button>
        <button
          className={settings ? 'on' : ''}
          title="Engine settings"
          onClick={() => setSettings(!settings)}
        >
          <Settings2 size={14} />
        </button>
      </div>
      {settings && (
        <div className="latex-settings">
          <label>
            Engine
            <select value={state.engine} onChange={(e) => patch({ engine: e.target.value as Engine })}>
              <option value="auto">
                Automatic (
                {status?.chosen === 'texlive'
                  ? 'TeX Live'
                  : status?.chosen === 'tectonic'
                    ? 'Tectonic'
                    : 'none found'}
                )
              </option>
              <option value="texlive">
                TeX Live / MiKTeX{status?.texlive.pdflatex ? '' : ' (not found)'}
              </option>
              <option value="tectonic">Tectonic{status?.tectonic ? '' : ' (not installed)'}</option>
            </select>
          </label>
          <label title="Tectonic always uses XeTeX. A '% !TEX program = xelatex' line in the document wins.">
            Compiler
            <select
              value={state.compiler}
              disabled={
                state.engine === 'tectonic' || (state.engine === 'auto' && status?.chosen === 'tectonic')
              }
              onChange={(e) => patch({ compiler: e.target.value as Compiler })}
            >
              <option value="pdflatex">pdfLaTeX</option>
              <option value="xelatex">XeLaTeX</option>
              <option value="lualatex">LuaLaTeX</option>
            </select>
          </label>
          <span className="latex-muted">
            {status?.texlive.pdflatex
              ? status.texlive.latexmk
                ? 'latexmk found. '
                : 'latexmk not usable; Vector reruns LaTeX itself. '
              : ''}
            {result ? `Last compile: ${result.engine}, ${(result.ms / 1000).toFixed(1)} s.` : ''}
          </span>
        </div>
      )}
      {installBox}
      {conflict && (
        <div className="latex-banner">
          {doc?.file} changed on disk while you were editing.
          <button
            onClick={async () => {
              const d = latest.current.doc
              if (!d) return
              const r = await host.call('read', { project: project.id, file: d.file })
              text.current = r.text
              editor.current?.reload(r.text)
              setDoc({ file: d.file, text: r.text, hash: r.hash })
              setDirty(false)
              setConflict(false)
              setError('')
            }}
          >
            Load theirs
          </button>
          <button
            onClick={async () => {
              const d = latest.current.doc
              if (!d) return
              const r = await host.call('read', { project: project.id, file: d.file })
              latest.current.doc = { ...d, hash: r.hash }
              setDoc({ ...d, hash: r.hash })
              setConflict(false)
              setError('')
              await save()
            }}
          >
            Keep mine
          </button>
        </div>
      )}
      {(error || note) && (
        <div className={error ? 'latex-error-bar' : 'latex-note'} onClick={() => (setError(''), setNote(''))}>
          {error || note}
        </div>
      )}
      <div className="latex-body">
        {state.tree && (
          <div className="latex-tree">
            <div className="latex-tree-head">
              <span>Files</span>
              <button title="New file" onClick={() => setNaming({ kind: 'file', name: '', template: '' })}>
                <FilePlus size={13} />
              </button>
            </div>
            {naming?.kind === 'file' && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault()
                  const folder = state.main!.includes('/') ? state.main!.replace(/\/[^/]*$/, '/') : ''
                  const file = folder + naming.name.replace(/^\/+/, '')
                  setNaming(null)
                  try {
                    await host.call('write', { project: project.id, file, text: '', hash: 'new' })
                    await refresh()
                    await open(file)
                  } catch (err) {
                    setError(message(err))
                  }
                }}
              >
                <input
                  autoFocus
                  placeholder="chapter.tex"
                  value={naming.name}
                  onChange={(e) => setNaming({ ...naming, name: e.target.value })}
                  onBlur={() => !naming.name && setNaming(null)}
                />
              </form>
            )}
            {files.map((f) => {
              const depth = relativeTo(state.main, f.path).split('/').length - 1
              const name = f.path.split('/').pop()
              return (
                <button
                  key={f.path}
                  className={(f.path === doc?.file ? 'on ' : '') + (f.dir ? 'dir' : f.kind)}
                  style={{ paddingLeft: 8 + depth * 12 }}
                  disabled={f.dir || !editable(f.path)}
                  title={f.path}
                  onClick={() => open(f.path).catch((e) => setError(message(e)))}
                >
                  {f.dir ? (
                    <Folder size={13} />
                  ) : f.kind === 'asset' ? (
                    <Image size={13} />
                  ) : (
                    <FileText size={13} />
                  )}
                  <span className="cut">{name}</span>
                  {f.path === state.main && <span className="latex-main-tag">main</span>}
                </button>
              )
            })}
          </div>
        )}
        <div className="latex-source" style={{ flex: `${state.split} 1 0` }}>
          <div className="latex-file-bar">
            <span className="cut">{doc?.file}</span>
            {dirty && <span className="latex-dot" title="Unsaved changes (Ctrl+S)" />}
          </div>
          <Suspense fallback={<div className="latex-empty">Loading editor...</div>}>
            {doc && (
              <Editor
                ref={editor}
                file={doc.file}
                text={doc.text}
                issues={issues}
                refs={refSource}
                onChange={onChange}
                onSave={() => void save()}
                onCompile={() => void compile().catch(() => {})}
                onSyncToPdf={(line) => void syncToPdf(line)}
              />
            )}
          </Suspense>
        </div>
        <div className="latex-split" onPointerDown={dragSplit} />
        <div className="latex-output" style={{ flex: `${1 - state.split} 1 0` }}>
          <div className={state.view === 'pdf' ? 'latex-layer' : 'latex-layer hidden'}>
            <Suspense fallback={<div className="latex-empty">Loading viewer...</div>}>
              <Pdf
                ref={viewer}
                data={pdf}
                scale={state.scale}
                onScale={(scale) => patch({ scale })}
                onInverse={(page, x, y) => void syncToSource(page, x, y)}
              />
            </Suspense>
          </div>
          {state.view === 'problems' && (
            <div className="latex-layer latex-problems">
              <div className="latex-problems-head">
                <button onClick={() => patch({ view: 'pdf' })} title="Back to the PDF">
                  <ArrowLeftToLine size={14} /> PDF
                </button>
                <span className="latex-muted">
                  {result
                    ? `${result.engine} · ${(result.ms / 1000).toFixed(1)} s · ${new Date(result.at).toLocaleTimeString()}`
                    : 'Not compiled yet'}
                </span>
                <span className="latex-gap" />
                <button
                  onClick={async () => {
                    if (rawLog !== null) return setRawLog(null)
                    const r = await host.service('log', { main: state.main })
                    setRawLog(r.log || r.output || 'No log.')
                  }}
                >
                  {rawLog === null ? 'Raw log' : 'Problems'}
                </button>
              </div>
              {rawLog !== null ? (
                <pre className="latex-raw">{rawLog}</pre>
              ) : (
                <div className="latex-issues">
                  {!issues.length && result && <p className="latex-muted">No problems.</p>}
                  {[...errors, ...warnings, ...(showBoxes ? boxes : [])].map((i, n) => (
                    <IssueRow
                      key={n}
                      issue={i}
                      onOpen={(file, line) => open(file, line).catch((e) => setError(message(e)))}
                    />
                  ))}
                  {boxes.length > 0 && (
                    <button className="latex-boxes" onClick={() => setShowBoxes(!showBoxes)}>
                      {showBoxes ? 'Hide' : 'Show'} {boxes.length} overfull/underfull box warning
                      {boxes.length === 1 ? '' : 's'}
                    </button>
                  )}
                  {result?.status === 'failed' && result.output && (
                    <pre className="latex-raw">{result.output.slice(-4000)}</pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function IssueRow({ issue, onOpen }: { issue: Issue; onOpen: (file: string, line?: number) => void }) {
  const where = issue.file ? `${issue.file}${issue.line ? ':' + issue.line : ''}` : ''
  return (
    <div
      className={'latex-issue ' + issue.level}
      onClick={() => issue.file && editable(issue.file) && onOpen(issue.file, issue.line)}
    >
      <div className="latex-issue-head">
        <span className="latex-level">{issue.level === 'box' ? 'layout' : issue.level}</span>
        <span className="grow">{issue.message}</span>
      </div>
      {where && <div className="latex-where">{where}</div>}
      {issue.context && <code>{issue.context}</code>}
    </div>
  )
}

function NewDoc({ onCreate }: { onCreate: (file: string, template: string) => void }) {
  const [file, setFile] = useState('paper/main.tex')
  const [template, setTemplate] = useState('article')
  return (
    <form
      className="latex-new"
      onSubmit={(e) => {
        e.preventDefault()
        onCreate(file.endsWith('.tex') ? file : file + '.tex', template)
      }}
    >
      <h3>New document</h3>
      <input value={file} onChange={(e) => setFile(e.target.value)} aria-label="File" />
      <select value={template} onChange={(e) => setTemplate(e.target.value)} aria-label="Template">
        <option value="article">Article</option>
        <option value="report">Report</option>
        <option value="beamer">Slides (Beamer)</option>
      </select>
      <button type="submit">
        <FilePlus size={14} /> Create
      </button>
    </form>
  )
}

// A project path relative to the main document's folder.
function relativeTo(main: string | null, file: string) {
  const folder = main && main.includes('/') ? main.replace(/\/[^/]*$/, '/') : ''
  return folder && file.startsWith(folder) ? file.slice(folder.length) : file
}

const texFile = z.string().describe('A .tex file relative to the project, e.g. paper/main.tex')

export const latexPanel: PanelKind<LatexState> = {
  kind: 'latex',
  title: 'LaTeX',
  icon: Sigma,
  description:
    'Write LaTeX documents Overleaf-style: source editor, live PDF preview, compile errors, SyncTeX jumps.',
  component: LatexPanel,
  initial: () => ({
    main: null,
    file: null,
    engine: 'auto',
    compiler: 'pdflatex',
    auto: true,
    scale: 'page-width',
    tree: true,
    view: 'pdf',
    split: 0.5,
  }),
  desktopOnly: true,
  files: ['.tex'],
  fileState: (file) => ({
    main: file,
    file,
    engine: 'auto',
    compiler: 'pdflatex',
    auto: true,
    scale: 'page-width',
    tree: true,
    view: 'pdf',
    split: 0.5,
  }),
  commands: {
    guide: {
      description:
        'How the LaTeX panel works for agents: workflow, engines, reading problems and checking output. Read before your first document.',
      args: z.object({}),
      effect: 'view',
    },
    open: {
      description:
        'Open a document. main = the .tex file with \\documentclass (sets what compile builds); file and line = show a file (an included chapter, the .bib) in the editor.',
      args: z.object({
        main: texFile.optional(),
        file: z.string().optional(),
        line: z.number().int().positive().optional(),
      }),
      effect: 'view',
    },
    create: {
      description:
        'Create a new document from a template (article, report or beamer) and open it as the main document.',
      args: z.object({ file: texFile, template: z.enum(['article', 'report', 'beamer']).optional() }),
      effect: 'edit',
    },
    compile: {
      description:
        'Save the editor and compile the main document. Returns status and errors and warnings with file:line. Edit files with the write tool, then compile again.',
      args: z.object({ main: texFile.optional() }),
      effect: 'edit',
    },
    problems: {
      description:
        'Errors and warnings from the last compile, with all=true also layout (overfull box) warnings. Does not compile.',
      args: z.object({ all: z.boolean().optional() }),
      effect: 'view',
    },
    log: {
      description:
        'The last lines of the raw TeX log (default 80, up to 400), for problems the summary does not explain.',
      args: z.object({ lines: z.number().int().positive().optional() }),
      effect: 'view',
    },
    text: {
      description:
        'The text of the compiled PDF, page by page (first/last pages optional). Use it to check what the output says.',
      args: z.object({
        first: z.number().int().positive().optional(),
        last: z.number().int().positive().optional(),
      }),
      effect: 'view',
    },
    goto: {
      description:
        'Show a source line in the editor and scroll the PDF to where it appears (SyncTeX). Use it to point the user at something.',
      args: z.object({ file: z.string().optional(), line: z.number().int().positive() }),
      effect: 'view',
    },
    settings: {
      description:
        "Engine (auto, texlive, tectonic), compiler for TeX Live (pdflatex, xelatex, lualatex) and auto compile on/off. A '% !TEX program = xelatex' line in the document overrides the compiler.",
      args: z.object({
        engine: z.enum(['auto', 'texlive', 'tectonic']).optional(),
        compiler: z.enum(['pdflatex', 'xelatex', 'lualatex']).optional(),
        auto: z.boolean().optional(),
      }),
      effect: 'view',
    },
    export: {
      description: 'Copy the compiled PDF into the project (default: next to the main file, same name).',
      args: z.object({ to: z.string().optional() }),
      effect: 'edit',
    },
  },
}
