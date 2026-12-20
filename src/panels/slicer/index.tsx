// Vector Slicer: a 3D printing slicer panel built on OrcaSlicer's engine and
// profiles. The view runs in the renderer; slicing runs in the main process
// (src/services/slicer.ts), which drives OrcaSlicer's command line.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Layers3, Download, FolderOpen, RefreshCw, Square, Play, Printer } from 'lucide-react'
import { z } from 'zod'
import type { PanelKind, PanelProps } from '../contract.js'
import { decodeToolpath, floats, type WireMesh, type WireToolpath } from '../../slicer/wire.js'
import { formatDuration, type Toolpath } from '../../slicer/gcode.js'
import { Viewer, featureColor, type Bed, type ModelMesh } from './Viewer.js'
import './slicer.css'

export type SlicerState = {
  file: string
  vendor: string
  machine: string
  process: string
  filament: string
  layerHeight: number | null
  infill: number | null
  walls: number | null
  supports: boolean | null
  brim: boolean | null
  gcode: string
}
const blank: SlicerState = {
  file: '',
  vendor: '',
  machine: '',
  process: '',
  filament: '',
  layerHeight: null,
  infill: null,
  walls: null,
  supports: null,
  brim: null,
  gcode: '',
}
type Status = {
  engine: { path: string; version?: string } | null
  vendors: string[]
  tag: string
  platform: string
  downloadable: boolean
  size?: number
  download: { progress?: { phase: string; received: number; total: number }; error?: string } | null
}
type Options = {
  processes: string[]
  filaments: string[]
  defaultProcess?: string
  defaultFilament?: string
  bed: Bed
}
const DEFAULT_BED: Bed = { width: 220, depth: 220, height: 250, origin: [0, 0] }
const LICENSE_URL = 'https://github.com/OrcaSlicer/OrcaSlicer'

function errorText(e: unknown) {
  return e instanceof Error
    ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : String(e)
}

function SlicerPanel({ project, state, setState, setTitle, host }: PanelProps<SlicerState>) {
  const capture = useRef<() => string>(undefined)
  const s = { ...blank, ...state }
  const latest = useRef(s)
  latest.current = s
  const update = (patch: Partial<SlicerState>) => setState({ ...latest.current, ...patch })

  const [status, setStatus] = useState<Status>()
  const latestStatus = useRef(status)
  latestStatus.current = status
  const [printers, setPrinters] = useState<string[]>([])
  const [options, setOptions] = useState<Options>()
  const [mesh, setMesh] = useState<ModelMesh>()
  const [toolpath, setToolpath] = useState<Toolpath>()
  const [layer, setLayer] = useState(0)
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [models, setModels] = useState<string[]>([])
  // Printers set up in the Printer panel (if that panel exists in this build).
  const [printerCount, setPrinterCount] = useState(0)
  const [sent, setSent] = useState('')
  useEffect(() => {
    void host
      .call('service', { project: project.id, kind: 'printer', op: 'list' })
      .then((r: { printers?: unknown[] }) => setPrinterCount(r?.printers?.length || 0))
      .catch(() => setPrinterCount(0))
  }, [project.id, s.gcode])
  // The Printer panel prints Bambu Lab G-code only.
  const canSend = printerCount > 0 && s.vendor === 'BBL' && !!s.gcode && !!toolpath
  const send = () =>
    run('Sending to the printer…', async () => {
      setSent('')
      await host.call('service', {
        project: project.id,
        kind: 'printer',
        op: 'send',
        data: { file: latest.current.gcode, start: true },
      })
      setSent('Printing ' + latest.current.gcode.split('/').pop())
      host.open('printer')
    })

  const run = async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(label)
    setError('')
    try {
      return await fn()
    } catch (e) {
      setError(errorText(e))
      return undefined
    } finally {
      setBusy('')
    }
  }

  const refreshStatus = (refresh = false) =>
    run('Looking for OrcaSlicer…', async () => setStatus(await host.service('status', { refresh })))
  useEffect(() => {
    void refreshStatus()
    void host
      .service('models')
      .then(setModels)
      .catch(() => {})
  }, [])
  // While the engine downloads (from the button or a first slice), show progress.
  const downloading =
    !!status &&
    !status.engine &&
    ((!!status.download && !status.download.error) || busy.startsWith('Slicing'))
  useEffect(() => {
    if (!downloading) return
    const timer = setInterval(() => {
      void host
        .service('status')
        .then(setStatus)
        .catch(() => {})
    }, 1000)
    return () => clearInterval(timer)
  }, [downloading])
  useEffect(() => setTitle(s.file ? 'Slicer · ' + s.file.split('/').pop() : 'Vector Slicer'), [s.file])

  // Printers for the chosen vendor.
  useEffect(() => {
    if (!s.vendor) return setPrinters([])
    let live = true
    void run(`Loading ${s.vendor} printers…`, async () => {
      const list: string[] = await host.service('printers', { vendor: s.vendor })
      if (live) setPrinters(list)
    })
    return () => {
      live = false
    }
  }, [s.vendor, status?.tag])

  // Processes and filaments for the chosen printer. The first load of a
  // vendor downloads its profiles, which can take a little while.
  useEffect(() => {
    if (!s.vendor || !s.machine) return setOptions(undefined)
    let live = true
    void run('Loading profiles for ' + s.machine + '…', async () => {
      const o: Options = await host.service('options', { vendor: s.vendor, machine: s.machine })
      if (!live) return
      setOptions(o)
      const cur = latest.current
      const patch: Partial<SlicerState> = {}
      if (!o.processes.includes(cur.process)) patch.process = o.defaultProcess || ''
      if (!o.filaments.includes(cur.filament)) patch.filament = o.defaultFilament || ''
      if (Object.keys(patch).length) update(patch)
    })
    return () => {
      live = false
    }
  }, [s.vendor, s.machine, status?.tag])

  // The model mesh, for the view before slicing.
  useEffect(() => {
    setMesh(undefined)
    if (!s.file) return
    let live = true
    void run('Reading model…', async () => {
      const m: WireMesh = await host.service('mesh', { file: s.file })
      if (live) setMesh({ positions: floats(m.positions), min: m.min, max: m.max })
    })
    return () => {
      live = false
    }
  }, [s.file])

  // A saved G-code preview reopens with the panel.
  useEffect(() => {
    if (!s.gcode || toolpath) return
    let live = true
    void host
      .service('preview', { file: s.gcode })
      .then((w: WireToolpath) => live && showToolpath(decodeToolpath(w)))
      .catch(() => live && update({ gcode: '' }))
    return () => {
      live = false
    }
  }, [s.gcode])

  const showToolpath = (t: Toolpath) => {
    setToolpath(t)
    setLayer(Math.max(0, t.layers.length - 1))
  }

  const overrides = () => {
    const c = latest.current
    const o: Record<string, number | boolean> = {}
    if (c.layerHeight !== null) o.layerHeight = c.layerHeight
    if (c.infill !== null) o.infill = c.infill
    if (c.walls !== null) o.walls = c.walls
    if (c.supports !== null) o.supports = c.supports
    if (c.brim !== null) o.brim = c.brim
    return o
  }

  const slice = async () => {
    const c = latest.current
    if (!c.file) throw Error('Load a model first.')
    if (!c.vendor || !c.machine || !c.process || !c.filament)
      throw Error('Choose a printer, process and filament first.')
    setBusy(status?.engine ? 'Slicing…' : 'Slicing (downloading the engine first)…')
    setError('')
    try {
      const r: { gcode: string; ms: number; toolpath: WireToolpath } = await host.service('slice', {
        file: c.file,
        vendor: c.vendor,
        machine: c.machine,
        process: c.process,
        filament: c.filament,
        overrides: overrides(),
      })
      const t = decodeToolpath(r.toolpath)
      showToolpath(t)
      if (!latestStatus.current?.engine) void refreshStatus()
      update({ gcode: r.gcode })
      return { gcode: r.gcode, ms: r.ms, stats: t.stats }
    } catch (e) {
      setError(errorText(e))
      throw e
    } finally {
      setBusy('')
    }
  }

  const load = (file: string) => {
    setToolpath(undefined)
    update({ file, gcode: '' })
  }

  // Agent commands (declared on the kind below).
  useEffect(
    () =>
      host.onCommand(async (name, args) => {
        const c = latest.current
        switch (name) {
          case 'load':
            load(args.file)
            return `Loaded ${args.file}.`
          case 'printers':
            if (!args.vendor) return { vendors: status?.vendors ?? [] }
            return { vendor: args.vendor, printers: await host.service('printers', { vendor: args.vendor }) }
          case 'set_printer': {
            const o: Options = await host.service('options', { vendor: args.vendor, machine: args.machine })
            setToolpath(undefined)
            update({
              vendor: args.vendor,
              machine: args.machine,
              process: o.defaultProcess || '',
              filament: o.defaultFilament || '',
              gcode: '',
            })
            return {
              processes: o.processes,
              filaments: o.filaments,
              process: o.defaultProcess,
              filament: o.defaultFilament,
            }
          }
          case 'set_profile':
            if (args.process && options && !options.processes.includes(args.process))
              throw Error('Unknown process for this printer. Use status to list them.')
            if (args.filament && options && !options.filaments.includes(args.filament))
              throw Error('Unknown filament for this printer. Use status to list them.')
            update({ process: args.process ?? c.process, filament: args.filament ?? c.filament })
            return 'Profile updated.'
          case 'set': {
            const patch: Partial<SlicerState> = {}
            if (args.layer_height !== undefined) patch.layerHeight = args.layer_height
            if (args.infill !== undefined) patch.infill = args.infill
            if (args.walls !== undefined) patch.walls = args.walls
            if (args.supports !== undefined) patch.supports = args.supports
            if (args.brim !== undefined) patch.brim = args.brim
            update(patch)
            return 'Settings updated.'
          }
          case 'slice': {
            const r = await slice()
            const text =
              `Sliced to ${r.gcode} in ${(r.ms / 1000).toFixed(1)} s: ${r.stats.layers} layers, ` +
              `estimated ${formatDuration(r.stats.time)}, ` +
              `${r.stats.filamentMeters?.toFixed(2) ?? '?'} m${r.stats.filamentGrams ? ` / ${r.stats.filamentGrams.toFixed(1)} g` : ''} filament.`
            return { text, image: await snapshot() }
          }
          case 'capture': {
            if (args.layer !== undefined && toolpath)
              setLayer(Math.max(0, Math.min(toolpath.layers.length - 1, args.layer - 1)))
            const image = await snapshot()
            if (!image) throw Error('The 3D view is not ready.')
            return {
              text: toolpath
                ? `Toolpath preview${args.layer ? ' up to layer ' + args.layer : ''}.`
                : 'Model view.',
              image,
            }
          }
          case 'status':
            return {
              engine: status?.engine ?? null,
              state: c,
              processes: options?.processes ?? [],
              filaments: options?.filaments ?? [],
              sliced: toolpath ? toolpath.stats : null,
            }
          default:
            throw Error('Unknown command ' + name)
        }
      }),
    [status, options, toolpath],
  )

  // A picture of the 3D view for vision models, after React has drawn the latest state.
  const snapshot = async () => {
    await new Promise((r) => setTimeout(r, 250))
    return capture.current?.()
  }

  const pick = () =>
    run('Opening…', async () => {
      const file: string | null = await host.service('pick')
      if (file) {
        load(file)
        setModels(await host.service('models'))
      }
    })

  const ready = !!((status?.engine || status?.downloadable) && s.file && s.machine && s.process && s.filament)
  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>()
    if (toolpath)
      for (let i = 0; i < toolpath.types.length; i++) {
        const n = toolpath.typeNames[toolpath.types[i]]
        counts.set(n, (counts.get(n) || 0) + 1)
      }
    return counts
  }, [toolpath])
  const stats = toolpath?.stats
  const bed = options?.bed || DEFAULT_BED

  return (
    <div className="vs">
      <aside className="vs-side">
        <header className="vs-head">
          <Layers3 size={18} />
          <strong>Vector Slicer</strong>
          <span className="grow" />
          <span className={'vs-chip' + (status?.engine ? ' ok' : '')} title={status?.engine?.path}>
            {status
              ? status.engine
                ? `Engine ${status.engine.version || ''}`
                : 'Engine not downloaded'
              : '…'}
          </span>
        </header>

        {status && !status.engine && (
          <div className="vs-card">
            {status.download && !status.download.error ? (
              <>
                <p>{engineProgress(status.download.progress)}</p>
                <progress
                  className="vs-progress"
                  max={1}
                  value={
                    status.download.progress
                      ? status.download.progress.received / status.download.progress.total
                      : undefined
                  }
                />
              </>
            ) : (
              <>
                <p>
                  {status.downloadable
                    ? `Vector Slicer downloads its slicing engine once (${Math.round((status.size || 0) / 1e6)} MB) the first time you slice. Nothing else to install.`
                    : 'Vector cannot download the slicing engine for this platform yet. Choose an OrcaSlicer executable.'}
                </p>
                {status.download?.error && <p className="vs-error">{status.download.error}</p>}
                <div className="vs-row">
                  {status.downloadable && (
                    <button
                      onClick={() =>
                        run('Starting download…', async () => {
                          await host.service('download')
                          await refreshStatus()
                        })
                      }
                    >
                      <Download size={14} /> Download now
                    </button>
                  )}
                  {host.desktop && (
                    <button
                      className="secondary"
                      title="Use an OrcaSlicer executable you already have"
                      onClick={() =>
                        run('Choosing…', async () => {
                          await host.service('locate')
                          await refreshStatus(true)
                        })
                      }
                    >
                      <FolderOpen size={14} /> Use another…
                    </button>
                  )}
                  <button className="secondary" title="Look again" onClick={() => refreshStatus(true)}>
                    <RefreshCw size={14} />
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        <label className="vs-field">
          <span>Model</span>
          <div className="vs-row">
            <select value={s.file} onChange={(e) => load(e.target.value)}>
              <option value="">Choose a model…</option>
              {[...new Set([s.file, ...models].filter(Boolean))].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            {host.desktop && (
              <button className="secondary icon" title="Open a model file" onClick={pick}>
                <FolderOpen size={14} />
              </button>
            )}
          </div>
        </label>

        <label className="vs-field">
          <span>Printer brand</span>
          <select
            value={s.vendor}
            onChange={(e) => {
              setToolpath(undefined)
              update({ vendor: e.target.value, machine: '', process: '', filament: '', gcode: '' })
            }}
          >
            <option value="">Choose…</option>
            {(status?.vendors || []).map((v) => (
              <option key={v} value={v}>
                {v === 'BBL' ? 'Bambu Lab' : v}
              </option>
            ))}
          </select>
        </label>
        <label className="vs-field">
          <span>Printer</span>
          <select
            value={s.machine}
            disabled={!printers.length}
            onChange={(e) => {
              setToolpath(undefined)
              update({ machine: e.target.value, gcode: '' })
            }}
          >
            <option value="">Choose…</option>
            {printers.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="vs-field">
          <span>Process</span>
          <select value={s.process} disabled={!options} onChange={(e) => update({ process: e.target.value })}>
            {(options?.processes || []).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="vs-field">
          <span>Filament</span>
          <select
            value={s.filament}
            disabled={!options}
            onChange={(e) => update({ filament: e.target.value })}
          >
            {(options?.filaments || []).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>

        <fieldset className="vs-quick">
          <legend>Quick settings</legend>
          <NumberField
            label="Layer height"
            unit="mm"
            step={0.02}
            min={0.04}
            max={1}
            value={s.layerHeight}
            onChange={(v) => update({ layerHeight: v })}
          />
          <NumberField
            label="Infill"
            unit="%"
            step={5}
            min={0}
            max={100}
            value={s.infill}
            onChange={(v) => update({ infill: v })}
          />
          <NumberField
            label="Walls"
            step={1}
            min={1}
            max={20}
            value={s.walls}
            onChange={(v) => update({ walls: v })}
          />
          <Tri label="Supports" value={s.supports} onChange={(v) => update({ supports: v })} />
          <Tri label="Brim" value={s.brim} onChange={(v) => update({ brim: v })} />
          <p className="vs-hint">Blank uses the process profile's value.</p>
        </fieldset>

        <div className="vs-row">
          {busy.startsWith('Slicing') ? (
            <button className="secondary grow" onClick={() => host.service('cancel')}>
              <Square size={14} /> Cancel
            </button>
          ) : (
            <button className="grow" disabled={!ready || !!busy} onClick={() => slice().catch(() => {})}>
              <Play size={14} /> Slice
            </button>
          )}
        </div>
        {busy && <p className="vs-busy">{busy}</p>}
        {error && (
          <p className="vs-error" role="alert">
            {error}
          </p>
        )}

        {stats && (
          <div className="vs-stats">
            <div>
              <span>Time</span>
              <b>{formatDuration(stats.time)}</b>
            </div>
            <div>
              <span>Filament</span>
              <b>
                {stats.filamentMeters ? stats.filamentMeters.toFixed(2) + ' m' : '—'}
                {stats.filamentGrams ? ` · ${stats.filamentGrams.toFixed(1)} g` : ''}
              </b>
            </div>
            <div>
              <span>Layers</span>
              <b>{stats.layers}</b>
            </div>
            {s.gcode && (
              <div>
                <span>G-code</span>
                <b className="vs-path" title={s.gcode}>
                  {s.gcode}
                </b>
              </div>
            )}
          </div>
        )}

        {canSend && (
          <button className="secondary" disabled={!!busy} onClick={send}>
            <Printer size={14} /> Send to printer
          </button>
        )}
        {sent && <p className="vs-busy">{sent}</p>}

        <footer className="vs-credit">
          Slicing engine and profiles from{' '}
          <a href={LICENSE_URL} target="_blank" rel="noreferrer">
            OrcaSlicer
          </a>{' '}
          (AGPL-3.0), run as a separate program.
        </footer>
      </aside>

      <section className="vs-stage">
        <Viewer bed={bed} mesh={mesh} toolpath={toolpath} layer={layer} hidden={hidden} capture={capture} />
        {toolpath && toolpath.layers.length > 0 && (
          <div className="vs-layers">
            <span>{layer + 1}</span>
            <input
              type="range"
              aria-label="Layer"
              min={0}
              max={toolpath.layers.length - 1}
              value={layer}
              onChange={(e) => setLayer(+e.target.value)}
            />
            <span>{toolpath.layers[layer]?.z.toFixed(2)} mm</span>
          </div>
        )}
        {toolpath && (
          <ul className="vs-legend">
            {toolpath.typeNames
              .filter((n) => typeCounts.get(n))
              .map((n) => (
                <li key={n}>
                  <label>
                    <input
                      type="checkbox"
                      checked={!hidden.has(n)}
                      onChange={(e) => {
                        const next = new Set(hidden)
                        if (e.target.checked) next.delete(n)
                        else next.add(n)
                        setHidden(next)
                      }}
                    />
                    <i style={{ background: featureColor(n) }} />
                    {n}
                  </label>
                </li>
              ))}
          </ul>
        )}
        {!s.file && !toolpath && (
          <p className="vs-empty">Choose a model to slice. STL and 3MF files in this project are listed.</p>
        )}
      </section>
    </div>
  )
}

function engineProgress(p?: { phase: string; received: number; total: number }) {
  if (!p) return 'Downloading the slicing engine…'
  const pct = Math.floor((p.received / Math.max(1, p.total)) * 100)
  if (p.phase === 'download')
    return `Downloading the slicing engine… ${pct}% of ${Math.round(p.total / 1e6)} MB`
  if (p.phase === 'verify') return 'Checking the download…'
  return `Unpacking the slicing engine… ${pct}%`
}

function NumberField(props: {
  label: string
  unit?: string
  step: number
  min: number
  max: number
  value: number | null
  onChange: (v: number | null) => void
}) {
  return (
    <label className="vs-num">
      <span>{props.label}</span>
      <input
        type="number"
        step={props.step}
        min={props.min}
        max={props.max}
        placeholder="profile"
        value={props.value ?? ''}
        onChange={(e) => {
          const t = e.target.value
          const v = Number(t)
          props.onChange(t === '' || !Number.isFinite(v) ? null : Math.min(props.max, Math.max(props.min, v)))
        }}
      />
      {props.unit && <em>{props.unit}</em>}
    </label>
  )
}
function Tri(props: { label: string; value: boolean | null; onChange: (v: boolean | null) => void }) {
  return (
    <label className="vs-num">
      <span>{props.label}</span>
      <select
        value={props.value === null ? '' : props.value ? 'on' : 'off'}
        onChange={(e) => props.onChange(e.target.value === '' ? null : e.target.value === 'on')}
      >
        <option value="">Profile</option>
        <option value="on">On</option>
        <option value="off">Off</option>
      </select>
    </label>
  )
}

const text = z.string().trim().min(1).max(400)

export const slicer: PanelKind<SlicerState> = {
  kind: 'slicer',
  title: 'Vector Slicer',
  icon: Layers3,
  description:
    'Slice STL/3MF models into 3D printer G-code (OrcaSlicer engine and profiles, built in), with a layer-by-layer toolpath preview.',
  component: SlicerPanel,
  initial: () => ({ ...blank }),
  files: ['.stl', '.3mf', '.gcode'],
  fileState: (file) =>
    file.toLowerCase().endsWith('.gcode') ? { ...blank, gcode: file } : { ...blank, file },
  commands: {
    load: {
      description: 'Load a project .stl or .3mf model by relative path.',
      args: z.object({ file: text }),
      effect: 'view',
    },
    printers: {
      description:
        'List printer brands (no vendor) or the printers of one brand (vendor, e.g. "BBL" for Bambu Lab, "Creality", "Prusa").',
      args: z.object({ vendor: text.optional() }),
      effect: 'view',
    },
    set_printer: {
      description:
        'Choose the printer: vendor and an exact printer name from printers. Returns its processes and filaments and picks the defaults.',
      args: z.object({ vendor: text, machine: text }),
      effect: 'view',
    },
    set_profile: {
      description: 'Choose the process (quality) and/or filament preset by exact name.',
      args: z.object({ process: text.optional(), filament: text.optional() }),
      effect: 'view',
    },
    set: {
      description: 'Override process settings. null returns a setting to the profile value.',
      args: z.object({
        layer_height: z.number().min(0.04).max(1).nullable().optional(),
        infill: z.number().min(0).max(100).nullable().optional(),
        walls: z.number().int().min(1).max(20).nullable().optional(),
        supports: z.boolean().nullable().optional(),
        brim: z.boolean().nullable().optional(),
      }),
      effect: 'view',
    },
    slice: {
      description:
        'Slice the loaded model with the chosen printer, process and filament. Writes <model>.gcode next to the model and reports time and filament.',
      args: z.object({}),
      effect: 'edit',
    },
    capture: {
      description:
        'A picture of the 3D view: the model, or the sliced toolpath up to layer (1-based, optional).',
      args: z.object({ layer: z.number().int().min(1).optional() }),
      effect: 'view',
    },
    status: {
      description:
        'Current model, printer, profiles, overrides, available presets and the last slice result.',
      args: z.object({}),
      effect: 'view',
    },
  },
}
