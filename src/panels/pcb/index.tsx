// The PCB panel: shows a tscircuit design's board, schematic, BOM and
// problems, rebuilds when the file changes, and exports fabrication files.
// The work happens in the main-process service (src/services/pcb.ts).

import { useCallback, useEffect, useRef, useState, type PointerEvent, type WheelEvent } from 'react'
import { CircuitBoard, Download, ExternalLink, FilePlus, RefreshCw, ShieldCheck } from 'lucide-react'
import { z } from 'zod'
import type { PanelKind, PanelProps } from '../contract.js'
import type { BuildResult } from '../../services/pcb.js'
import { GUIDE, importantIssues, layoutText, summarize } from './summary.js'
import './pcb.css'

type Tab = 'pcb' | 'schematic' | 'bom' | 'issues'
export type PcbState = { file: string | null; tab: Tab; live: boolean }
type Status = { installed: boolean; installing: boolean; kicad: string | null }

const TABS: [Tab, string][] = [
  ['pcb', 'Board'],
  ['schematic', 'Schematic'],
  ['bom', 'BOM'],
  ['issues', 'Issues'],
]
const FORMATS = ['gerber', 'kicad', 'bom', 'pnp', 'svg', 'json'] as const
const message = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    '',
  )

function PcbPanel({ state, setState, setTitle, host, visible }: PanelProps<PcbState>) {
  const [status, setStatus] = useState<Status>()
  const [files, setFiles] = useState<string[]>([])
  const [result, setResult] = useState<BuildResult | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState('')
  const [naming, setNaming] = useState<string | null>(null)
  const stamp = useRef(0)
  const latest = useRef(state)
  latest.current = state

  const refresh = useCallback(async () => {
    const s: Status = await host.service('status')
    setStatus(s)
    setFiles((await host.service('list')).files)
    return s
  }, [host])

  const build = useCallback(
    async (file = latest.current.file) => {
      if (!file) throw Error('Choose a circuit file first.')
      setBusy('Building')
      setError('')
      try {
        const r: BuildResult = await host.service('build', { file })
        if (file === latest.current.file) setResult(r)
        return r
      } catch (e) {
        if (file === latest.current.file) setError(message(e))
        throw e
      } finally {
        setBusy('')
      }
    },
    [host],
  )

  const exportAs = useCallback(
    async (format: string) => {
      const file = latest.current.file
      if (!file) throw Error('Choose a circuit file first.')
      setBusy('Exporting ' + format)
      try {
        const r = await host.service('export', { file, format })
        setNote(`Exported ${r.files.length} file(s) to ${r.folder}`)
        return r
      } finally {
        setBusy('')
      }
    },
    [host],
  )

  const drc = useCallback(async () => {
    const file = latest.current.file
    if (!file) throw Error('Choose a circuit file first.')
    setBusy('Running KiCad DRC')
    try {
      const r = await host.service('drc', { file })
      setNote(`KiCad DRC: ${r.violations.length} violation(s), ${r.unconnected.length} unconnected item(s).`)
      return r
    } finally {
      setBusy('')
    }
  }, [host])

  const choose = (file: string | null) => {
    setResult(null)
    setError('')
    setNote('')
    stamp.current = 0
    setState({ ...latest.current, file })
  }

  useEffect(() => {
    refresh().catch((e) => setError(message(e)))
  }, [refresh])

  useEffect(
    () => setTitle(state.file ? 'PCB: ' + state.file.split('/').pop() : 'PCB'),
    [state.file, setTitle],
  )

  // Show the last build at once, then keep rebuilding while the file changes.
  useEffect(() => {
    const file = state.file
    if (!file || !status?.installed || !visible) return
    let stop = false
    host.service('last', { file }).then(
      (r) => !stop && r && setResult(r),
      () => {},
    )
    const tick = async () => {
      if (stop || !latest.current.live) return
      try {
        const { stamp: next } = await host.service('stamp', { file })
        if (!stop && next !== stamp.current) {
          stamp.current = next
          await build(file).catch(() => {})
        }
      } catch (e) {
        if (!stop) setError(message(e))
      }
    }
    void tick()
    const timer = setInterval(tick, 2000)
    return () => {
      stop = true
      clearInterval(timer)
    }
  }, [state.file, state.live, status?.installed, visible, host, build])

  // Agent commands. Results are short text the model reads.
  useEffect(
    () =>
      host.onCommand(async (name, args) => {
        switch (name) {
          case 'guide':
            return GUIDE
          case 'open':
            choose(args.file)
            if (args.tab) setState({ ...latest.current, file: args.file, tab: args.tab })
            return `Showing ${args.file}. Call build to compile it.`
          case 'show':
            setState({ ...latest.current, tab: args.tab })
            return 'Showing the ' + args.tab + ' tab.'
          case 'create':
            await host.service('create', { file: args.file })
            choose(args.file)
            await refresh()
            return `Created ${args.file} from the starter design and opened it. Edit it with the write tool, then build.`
          case 'build': {
            if (args.file && args.file !== latest.current.file) choose(args.file)
            return summarize(await build(args.file ?? latest.current.file))
          }
          case 'inspect': {
            const file = latest.current.file
            const r: BuildResult | null =
              result?.file === file ? result : file ? await host.service('last', { file }) : null
            if (!r) return 'Nothing built yet. Call build first.'
            const all = args.all ? r.issues : importantIssues(r.issues)
            return [
              summarize(r, args.all ? 500 : 25),
              '',
              'BOM:',
              ...r.bom.slice(0, 100).map((row) => '- ' + Object.values(row).filter(Boolean).join(', ')),
              ...(args.all
                ? ['', 'All issues:', ...all.map((i) => `- ${i.level} ${i.type}: ${i.message}`)]
                : []),
            ].join('\n')
          }
          case 'layout': {
            const file = latest.current.file
            const r: BuildResult | null =
              result?.file === file ? result : file ? await host.service('last', { file }) : null
            return r ? layoutText(r) : 'Nothing built yet. Call build first.'
          }
          case 'look': {
            const file = latest.current.file
            if (!file) throw Error('Open a circuit first.')
            const view = args.view ?? (latest.current.tab === 'schematic' ? 'schematic' : 'pcb')
            const { image } = await host.service('image', { file, view })
            const r: BuildResult | null = await host.service('last', { file })
            return {
              text:
                `${view === 'pcb' ? 'Board' : 'Schematic'} of ${file} from the last build.` +
                (r ? '\n' + layoutText(r) : ''),
              image,
            }
          }
          case 'export': {
            const r = await exportAs(args.format)
            return (
              `Wrote ${r.files.length} file(s) to ${r.folder}:\n` +
              r.files.map((f: string) => '- ' + f).join('\n')
            )
          }
          case 'drc': {
            const r = await drc()
            const rows = [...r.violations, ...r.unconnected].slice(0, 40)
            return [
              `KiCad DRC on ${r.pcb}: ${r.violations.length} violation(s), ${r.unconnected.length} unconnected item(s).`,
              ...rows.map((v: any) => `- ${v.severity} ${v.type}: ${v.message}`),
            ].join('\n')
          }
          default:
            throw Error('Unknown PCB command: ' + name)
        }
      }),
    [host, build, exportAs, drc, refresh, result, setState],
  )

  if (!host.desktop)
    return <div className="pcb-empty">The PCB panel runs on the desktop. Open it in Vector's window.</div>

  if (status && !status.installed)
    return (
      <div className="pcb-empty">
        <CircuitBoard size={28} />
        <p>
          The PCB engine (tscircuit) is installed on first use. It is about 800 MB and takes a minute or two.
        </p>
        <button
          disabled={!!busy || status.installing}
          onClick={async () => {
            setBusy('Installing')
            setError('')
            try {
              await host.service('install')
              await refresh()
            } catch (e) {
              setError(message(e))
            } finally {
              setBusy('')
            }
          }}
        >
          {busy || status.installing ? 'Installing...' : 'Install engine'}
        </button>
        {error && <pre className="pcb-error">{error}</pre>}
      </div>
    )

  const svg =
    state.tab === 'pcb' ? result?.pcbSvg : state.tab === 'schematic' ? result?.schematicSvg : undefined
  const shownIssues = result ? importantIssues(result.issues) : []
  const errors = shownIssues.filter((i) => i.level === 'error').length

  return (
    <div className="pcb">
      <div className="pcb-bar">
        <select
          value={state.file ?? ''}
          onChange={(e) => choose(e.target.value || null)}
          title="Circuit file"
        >
          <option value="">Choose a circuit...</option>
          {[...new Set([...(state.file ? [state.file] : []), ...files])].map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
        {naming === null ? (
          <button title="New circuit" onClick={() => setNaming('pcb/board.circuit.tsx')}>
            <FilePlus size={15} />
          </button>
        ) : (
          <form
            className="pcb-new"
            onSubmit={async (e) => {
              e.preventDefault()
              try {
                await host.service('create', { file: naming })
                await refresh()
                choose(naming)
                setNaming(null)
              } catch (x) {
                setError(message(x))
              }
            }}
          >
            <input
              autoFocus
              value={naming}
              onChange={(e) => setNaming(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setNaming(null)}
            />
            <button type="submit">Create</button>
          </form>
        )}
        <button title="Build now" disabled={!state.file || !!busy} onClick={() => build().catch(() => {})}>
          <RefreshCw size={15} className={busy === 'Building' ? 'pcb-spin' : ''} />
        </button>
        <label title="Rebuild when the file changes">
          <input
            type="checkbox"
            checked={state.live}
            onChange={(e) => setState({ ...state, live: e.target.checked })}
          />{' '}
          Live
        </label>
        <span className="pcb-gap" />
        <select
          value=""
          disabled={!state.file || !!busy}
          title="Export"
          onChange={(e) => e.target.value && exportAs(e.target.value).catch((x) => setError(message(x)))}
        >
          <option value="">Export...</option>
          {FORMATS.map((f) => (
            <option key={f} value={f}>
              {f === 'pnp' ? 'pick and place' : f === 'json' ? 'circuit json' : f}
            </option>
          ))}
        </select>
        {status?.kicad && (
          <>
            <button
              title="KiCad design rule check"
              disabled={!state.file || !!busy}
              onClick={() => drc().catch((e) => setError(message(e)))}
            >
              <ShieldCheck size={15} />
            </button>
            <button
              title="Open in KiCad"
              disabled={!state.file || !!busy}
              onClick={async () => {
                try {
                  const r = await exportAs('kicad')
                  await host.service('openKicad', {
                    pcb: r.files.find((f: string) => f.endsWith('.kicad_pcb')),
                  })
                } catch (e) {
                  setError(message(e))
                }
              }}
            >
              <ExternalLink size={15} />
            </button>
          </>
        )}
      </div>
      <div className="pcb-tabs">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            className={state.tab === id ? 'on' : ''}
            onClick={() => setState({ ...state, tab: id })}
          >
            {label}
            {id === 'issues' && result ? ` (${shownIssues.length})` : ''}
          </button>
        ))}
        <span className="pcb-gap" />
        {result && (
          <span className="pcb-stats">
            {result.stats.components} parts ·{' '}
            {result.stats.unrouted || result.stats.routingErrors
              ? `${result.stats.unrouted} unrouted`
              : result.stats.connections
                ? 'routed'
                : 'no connections'}
            {errors ? ` · ${errors} error${errors > 1 ? 's' : ''}` : ''}
          </span>
        )}
      </div>
      {busy && <div className="pcb-note">{busy}...</div>}
      {note && !busy && (
        <div className="pcb-note" onClick={() => setNote('')}>
          {note}
        </div>
      )}
      {error && <pre className="pcb-error">{error}</pre>}
      <div className="pcb-body">
        {!state.file ? (
          <div className="pcb-empty">
            <CircuitBoard size={28} />
            <p>
              Choose a circuit file or create one. Designs are tscircuit files named like board.circuit.tsx.
            </p>
          </div>
        ) : !result ? (
          <div className="pcb-empty">{busy ? 'Building...' : 'Not built yet.'}</div>
        ) : svg ? (
          <Drawing key={state.tab + result.file} svg={svg} />
        ) : state.tab === 'bom' ? (
          <Bom rows={result.bom} />
        ) : (
          <ul className="pcb-issues">
            {!result.issues.length && <li>No issues.</li>}
            {[...result.issues]
              .sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1))
              .map((i, n) => (
                <li key={n} className={i.level}>
                  <b>{i.level}</b> {i.message}
                </li>
              ))}
          </ul>
        )}
      </div>
    </div>
  )
}

// An SVG drawing with wheel zoom and drag to pan. It is shown as an image so
// nothing inside it can run.
function Drawing({ svg }: { svg: string }) {
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  const drag = useRef<{ x: number; y: number } | null>(null)
  const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  const wheel = (e: WheelEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - box.left - box.width / 2
    const py = e.clientY - box.top - box.height / 2
    const k = Math.min(40, Math.max(0.2, view.k * Math.exp(-e.deltaY / 500)))
    setView({ k, x: px - ((px - view.x) * k) / view.k, y: py - ((py - view.y) * k) / view.k })
  }
  const down = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX - view.x, y: e.clientY - view.y }
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current) setView({ ...view, x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })
  }
  return (
    <div
      className="pcb-drawing"
      onWheel={wheel}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={() => (drag.current = null)}
      onDoubleClick={() => setView({ x: 0, y: 0, k: 1 })}
      title="Scroll to zoom, drag to pan, double-click to reset"
    >
      <img
        src={src}
        alt=""
        draggable={false}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}
      />
    </div>
  )
}

function Bom({ rows }: { rows: Record<string, unknown>[] }) {
  if (!rows.length) return <div className="pcb-empty">No parts.</div>
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) =>
    rows.some((r) => r[c] !== undefined && r[c] !== ''),
  )
  return (
    <table className="pcb-bom">
      <thead>
        <tr>
          {cols.map((c) => (
            <th key={c}>{c}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, n) => (
          <tr key={n}>
            {cols.map((c) => (
              <td key={c}>{typeof r[c] === 'object' ? JSON.stringify(r[c]) : String(r[c] ?? '')}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const circuitFile = z.string().describe('Circuit file relative to the project, e.g. pcb/board.circuit.tsx')
const tab = z.enum(['pcb', 'schematic', 'bom', 'issues'])

export const pcbPanel: PanelKind<PcbState> = {
  kind: 'pcb',
  title: 'PCB',
  icon: CircuitBoard,
  description:
    'Design circuit boards as tscircuit code: board and schematic views, BOM, checks, Gerber and KiCad export.',
  component: PcbPanel,
  initial: () => ({ file: null, tab: 'pcb', live: true }),
  desktopOnly: true,
  files: ['.circuit.tsx'],
  fileState: (file) => ({ file, tab: 'pcb', live: true }),
  commands: {
    guide: {
      description:
        'How to write tscircuit designs in Vector, the build and export workflow, and an electrical review checklist. Read this before your first design.',
      args: z.object({}),
      effect: 'view',
    },
    open: {
      description: 'Show a circuit file in this panel, optionally on a tab.',
      args: z.object({ file: circuitFile, tab: tab.optional() }),
      effect: 'view',
    },
    show: {
      description:
        'Switch tab: pcb (board layout), schematic, bom or issues. The user sees it; call look for a picture or layout for positions.',
      args: z.object({ tab }),
      effect: 'view',
    },
    create: {
      description:
        'Create a new circuit file from a small starter design and open it. The name must end in .circuit.tsx.',
      args: z.object({ file: circuitFile }),
      effect: 'edit',
    },
    build: {
      description:
        'Compile the circuit (runs the design code), place, autoroute and check it. Returns board size, part and routing counts, and errors and warnings.',
      args: z.object({ file: circuitFile.optional() }),
      effect: 'edit',
    },
    inspect: {
      description:
        'The last build: summary, BOM, and with all=true every issue including routine notices. Does not rebuild.',
      args: z.object({ all: z.boolean().optional() }),
      effect: 'view',
    },
    look: {
      description:
        'A picture of the last build (board layout or schematic) plus the part positions. Use it to check placement, routing and the schematic by eye.',
      args: z.object({ view: z.enum(['pcb', 'schematic']).optional() }),
      effect: 'view',
    },
    layout: {
      description:
        'Where each part sits after the last build: centre, size, rotation and layer, plus parts that overlap or sit off the board. Use it to fix placement.',
      args: z.object({}),
      effect: 'view',
    },
    export: {
      description:
        'Write files next to the design in <name>-export/<format>/: gerber (copper, mask, silk, paste, outline, drill), kicad (.kicad_pcb, .kicad_sch, .kicad_pro), bom (CSV), pnp (pick and place CSV), svg, json (circuit JSON).',
      args: z.object({ format: z.enum(FORMATS) }),
      effect: 'edit',
    },
    drc: {
      description: "Export to KiCad and run KiCad's design rule check. Needs KiCad installed.",
      args: z.object({}),
      effect: 'edit',
    },
  },
}
