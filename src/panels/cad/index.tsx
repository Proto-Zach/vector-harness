// The CAD panel: a parametric part editor in Vector's workspace. The part
// lives in a project file (.vcad.json) that people edit here and agents edit
// through this panel's commands or the write tool; the panel notices outside
// changes and rebuilds. Geometry is built by the main-process CAD service
// (OpenCascade in a worker thread), so this view stays light and also works in
// the paired web client.

import { useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import {
  AlertTriangle,
  Box as BoxIcon,
  CheckCircle2,
  CircleSlash,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  Maximize,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import type { PanelKind, PanelProps } from '../contract.js'
import { Feature, extension, guide, parsePart, stringify, type Part } from '../../cad/doc.js'
import { select, type Entity } from '../../cad/selectors.js'
import { Viewer, type Picked, type ViewPreset, type WireMesh } from './viewer.js'
import './cad.css'

type State = { file: string | null }
type Status = { id: string; type: string; ok: boolean; skipped?: boolean; error?: string; ms: number }
type Stats = { bodies: { id: string; volume: number; bounds: number[][] }[]; bounds?: number[][] }
type Result = {
  status: Status[]
  error?: string
  params?: Record<string, number>
  stats: Stats
  meshes: (WireMesh & { faceInfo?: Entity[] })[]
}

const views: ViewPreset[] = ['iso', 'top', 'front', 'right', 'bottom', 'back', 'left']
const templates: Record<string, () => Feature> = {
  Box: () => ({ id: '', type: 'box', size: [20, 20, 20], operation: 'new' }) as Feature,
  Cylinder: () =>
    ({ id: '', type: 'cylinder', diameter: 20, height: 20, direction: 'Z', operation: 'new' }) as Feature,
  'Extrude rectangle': () =>
    ({
      id: '',
      type: 'extrude',
      sketch: { plane: 'XY', profiles: [{ type: 'rect', width: 30, height: 20 }] },
      distance: 10,
      operation: 'new',
    }) as Feature,
  'Hole (cut cylinder)': () =>
    ({
      id: '',
      type: 'cylinder',
      diameter: 5,
      height: 100,
      at: [0, 0, -50],
      direction: 'Z',
      operation: 'cut',
    }) as Feature,
  Fillet: () => ({ id: '', type: 'fillet', radius: 1, edges: '|Z' }) as Feature,
  Chamfer: () => ({ id: '', type: 'chamfer', distance: 0.5, edges: '>Z' }) as Feature,
  Shell: () => ({ id: '', type: 'shell', thickness: 2, faces: '>Z' }) as Feature,
  Mirror: () => ({ id: '', type: 'mirror', plane: 'YZ', keep: true }) as Feature,
}
function freshId(part: Part, type: string) {
  const used = new Set(part.features.map((f) => f.id))
  for (let n = 1; ; n++) if (!used.has(type + n)) return type + n
}
const fmt = (x: number) => (Math.round(x * 100) / 100).toString()

// A selector that picks exactly this face, so a person can tell an agent
// "fillet the edges of >Z" after clicking it.
function selectorFor(faces: Entity[], k: number) {
  const f = faces[k]
  const geom = '%' + (f.geom === 'CYLINDRE' ? 'CYLINDER' : f.geom)
  const singles = [geom]
  for (const a of ['X', 'Y', 'Z']) singles.push('>' + a, '<' + a, '+' + a, '-' + a)
  // Single terms first, then pairs: the shortest selector that works.
  // Pairs on one axis ("+Z and <Z") read best, so they come first.
  const pairs: string[] = []
  for (const a of singles) for (const b of singles) if (a !== b) pairs.push(`${a} and ${b}`)
  const sameAxis = (p: string) => /([XYZ]).*\1/.test(p)
  const candidates = [...singles, ...pairs.filter(sameAxis), ...pairs.filter((p) => !sameAxis(p))]
  return candidates.find((c) => {
    try {
      const got = select(c, faces)
      return got.length === 1 && got[0] === k
    } catch {
      return false
    }
  })
}

function CadPanel({ state, setState, setTitle, host }: PanelProps<State>) {
  const file = state.file
  const [files, setFiles] = useState<string[]>([])
  const [text, setText] = useState('')
  const [result, setResult] = useState<Result>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [upTo, setUpTo] = useState<number>()
  const [picked, setPicked] = useState<Picked>()
  const [editing, setEditing] = useState<{ id: string; text: string; error?: string }>()
  const [edges, setEdges] = useState(true)
  const [notice, setNotice] = useState('')
  // Inline name entry for a new part or parameter (Electron has no prompt()).
  const [asking, setAsking] = useState<{ what: 'part' | 'param'; value: string }>()
  const box = useRef<HTMLDivElement>(null)
  const viewer = useRef<Viewer>(undefined)
  const textRef = useRef(text)
  textRef.current = text
  const buildSeq = useRef(0)

  const part = useMemo(() => {
    try {
      return text ? parsePart(text) : undefined
    } catch {
      return undefined
    }
  }, [text])

  useEffect(() => {
    const v = new Viewer(box.current!)
    v.onPick = setPicked
    viewer.current = v
    return () => v.dispose()
  }, [])
  useEffect(() => {
    viewer.current?.select(picked)
  }, [picked, result])

  const refreshFiles = () => host.service('list').then(setFiles, () => {})
  useEffect(() => {
    void refreshFiles()
  }, [])
  useEffect(() => {
    setTitle(file ? file.split('/').pop()!.replace(extension, '') : 'CAD')
  }, [file])

  // Load the file, and poll it so edits from agents or other editors show up.
  useEffect(() => {
    setText('')
    setResult(undefined)
    setError('')
    setUpTo(undefined)
    setPicked(undefined)
    if (!file) return
    let stop = false
    const load = async () => {
      try {
        const t: string = await host.service('read', { file })
        if (!stop && t !== textRef.current) setText(t)
      } catch (e) {
        if (!stop) setError((e as Error).message)
      }
    }
    void load()
    const timer = setInterval(load, 1500)
    return () => {
      stop = true
      clearInterval(timer)
    }
  }, [file])

  const rebuild = async (source: string, until?: number) => {
    const seq = ++buildSeq.current
    setBusy(true)
    try {
      const r: Result = await host.service('build', { text: source, upTo: until })
      if (seq !== buildSeq.current) return r
      setResult(r)
      setNotice('')
      setError(r.error || '')
      viewer.current?.setMeshes(r.meshes)
      return r
    } catch (e) {
      if (seq === buildSeq.current) setError((e as Error).message)
      throw e
    } finally {
      if (seq === buildSeq.current) setBusy(false)
    }
  }
  useEffect(() => {
    if (!text) return
    if (!part) {
      try {
        parsePart(text)
      } catch (e) {
        setError((e as Error).message)
      }
      return
    }
    setPicked(undefined)
    rebuild(text, upTo).catch(() => {})
  }, [text, upTo])

  // Writes a changed part to the file. The file is the source of truth.
  const save = async (next: Part) => {
    if (!file) throw Error('Open or create a part first.')
    const saved: string = await host.service('write', { file, text: stringify(next) })
    setText(saved)
    return saved
  }
  const edit = (change: (p: Part) => Part) => {
    if (!part) return
    save(change(structuredClone(part))).catch((e) => setError((e as Error).message))
  }
  const summary = (r: Result | undefined) => {
    if (!r) return 'Not built.'
    const bad = r.status.filter((s) => !s.ok)
    const lines = [
      r.error ? 'Error: ' + r.error : '',
      bad.length
        ? 'Failing features: ' + bad.map((s) => `${s.id}: ${s.error}`).join('; ')
        : 'All features built.',
      ...r.stats.bodies.map(
        (b) =>
          `Body ${b.id}: volume ${fmt(b.volume)} mm³, bounds [${b.bounds[0].map(fmt)}] to [${b.bounds[1].map(fmt)}]`,
      ),
    ]
    return lines.filter(Boolean).join('\n')
  }
  const createPart = async (name: string, template?: string) => {
    const rel = name.toLowerCase().endsWith(extension) ? name : name + extension
    await host.service('create', { file: rel, text: template })
    await refreshFiles()
    setState({ file: rel })
    return rel
  }
  const exportAs = async (format: string, out?: string) => {
    if (!file) throw Error('Open a part first.')
    const r: { file: string; bytes: number } = await host.service('export', { file, format, out })
    setNotice(`Exported ${r.file} (${Math.round(r.bytes / 1024)} KB)`)
    return r
  }

  // Agent commands (declared in the kind below). Edits go through the file so
  // they show up for people and other agents, and every edit answers with the
  // build summary so the agent sees failing features at once.
  const handlers = useRef<Record<string, (a: any) => Promise<unknown>>>({})
  handlers.current = {
    guide: async () => guide,
    open: async (a) => {
      setState({ file: a.file })
      return `Opened ${a.file}.`
    },
    new: async (a) =>
      `Created ${await createPart(a.file, a.part ? JSON.stringify(a.part) : undefined)}. Build it with check.`,
    get: async () => {
      if (!file) return 'No part is open. Use open or new.'
      return { file, part: part ?? text, build: summary(result) }
    },
    replace: async (a) => {
      const p = parsePart(JSON.stringify(a.part))
      return summary(await rebuild(await save(p)))
    },
    set_parameter: async (a) => {
      if (!part) throw Error('Open a valid part first.')
      const next = structuredClone(part)
      next.params[a.name] = a.value
      return summary(await rebuild(await save(next)))
    },
    add_feature: async (a) => {
      if (!part) throw Error('Open a valid part first.')
      const next = structuredClone(part)
      const at = a.after ? next.features.findIndex((f) => f.id === a.after) + 1 : next.features.length
      if (a.after && at === 0) throw Error('No feature ' + a.after)
      next.features.splice(at, 0, a.feature)
      return summary(await rebuild(await save(parsePart(JSON.stringify(next)))))
    },
    update_feature: async (a) => {
      if (!part) throw Error('Open a valid part first.')
      const next = structuredClone(part)
      const k = next.features.findIndex((f) => f.id === a.id)
      if (k < 0) throw Error('No feature ' + a.id)
      next.features[k] = { ...next.features[k], ...a.changes } as Feature
      return summary(await rebuild(await save(parsePart(JSON.stringify(next)))))
    },
    remove_feature: async (a) => {
      if (!part) throw Error('Open a valid part first.')
      const next = structuredClone(part)
      const before = next.features.length
      next.features = next.features.filter((f) => f.id !== a.id)
      if (next.features.length === before) throw Error('No feature ' + a.id)
      return summary(await rebuild(await save(next)))
    },
    check: async () => {
      if (!file) throw Error('Open a part first.')
      return summary(await rebuild(textRef.current, upTo))
    },
    inspect: async (a) => host.service('inspect', { file, kind: a.kind, selector: a.selector, body: a.body }),
    analyze: async (a) => host.service('analyze', { file, bed: a.bed, overhang: a.overhang }),
    view: async (a) => {
      viewer.current?.view(a.preset)
      if (a.edges !== undefined) (setEdges(a.edges), viewer.current?.setEdges(a.edges))
      return `Showing the ${a.preset} view. Use panel capture to see it.`
    },
    rollback: async (a) => {
      if (!part) throw Error('Open a valid part first.')
      if (!a.feature) return (setUpTo(undefined), 'Showing the whole timeline.')
      const k = part.features.findIndex((f) => f.id === a.feature)
      if (k < 0) throw Error('No feature ' + a.feature)
      setUpTo(k)
      return `Showing the part up to ${a.feature}.`
    },
    export: async (a) => {
      const r = await exportAs(a.format, a.out)
      return `Wrote ${r.file} (${r.bytes} bytes).`
    },
  }
  useEffect(
    () =>
      host.onCommand((name, args) => {
        const h = handlers.current[name]
        if (!h) throw Error('Unknown CAD command ' + name)
        return h(args ?? {})
      }),
    [host],
  )

  const statusOf = (id: string) => result?.status.find((s) => s.id === id)
  const body = picked && result?.meshes.find((m) => m.id === picked.body)
  const faceInfo = body?.faceInfo
  const face = picked && faceInfo?.[picked.face]
  const faceSelector = picked && faceInfo ? selectorFor(faceInfo, picked.face) : undefined
  const failing = result?.status.filter((s) => !s.ok) ?? []

  return (
    <div className="cad">
      <div className="cad-bar">
        <select
          value={file ?? ''}
          onChange={(e) => setState({ file: e.target.value || null })}
          onFocus={refreshFiles}
          title="Part file"
        >
          <option value="">Choose a part…</option>
          {[...new Set([...(file ? [file] : []), ...files])].map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
        <button title="New part" onClick={() => setAsking({ what: 'part', value: 'parts/part' + extension })}>
          <FilePlus2 size={15} />
        </button>
        <span className="cad-sep" />
        {views.slice(0, 4).map((v) => (
          <button key={v} onClick={() => viewer.current?.view(v)} title={`${v} view`}>
            {v[0].toUpperCase() + v.slice(1)}
          </button>
        ))}
        <button title="Fit" onClick={() => viewer.current?.view('iso')}>
          <Maximize size={15} />
        </button>
        <button
          title={edges ? 'Hide edges' : 'Show edges'}
          onClick={() => {
            setEdges(!edges)
            viewer.current?.setEdges(!edges)
          }}
        >
          {edges ? <Eye size={15} /> : <EyeOff size={15} />}
        </button>
        <span className="grow" />
        {busy && <RefreshCw size={14} className="cad-spin" />}
        {['stl', '3mf', 'step'].map((f) => (
          <button
            key={f}
            disabled={!file || !part || failing.length > 0}
            title={`Export ${f.toUpperCase()}`}
            onClick={() => exportAs(f).catch((e) => setError(e.message))}
          >
            <Download size={14} /> {f.toUpperCase()}
          </button>
        ))}
      </div>
      {asking && (
        <form
          className="cad-ask"
          onSubmit={(e) => {
            e.preventDefault()
            const name = asking.value.trim()
            setAsking(undefined)
            if (!name) return
            if (asking.what === 'part') createPart(name).catch((err) => setError(err.message))
            else if (/^[A-Za-z_]\w*$/.test(name)) edit((p) => ((p.params[name] = 10), p))
            else setError('Parameter names are a letter or _ then letters, digits or _.')
          }}
        >
          <span>{asking.what === 'part' ? 'New part file' : 'New parameter name'}</span>
          <input
            autoFocus
            value={asking.value}
            onChange={(e) => setAsking({ ...asking, value: e.target.value })}
          />
          <button type="submit">Create</button>
          <button type="button" onClick={() => setAsking(undefined)}>
            Cancel
          </button>
        </form>
      )}
      <div className="cad-main">
        <aside className="cad-side">
          {!file ? (
            <p className="cad-empty">
              Choose a part file or create one. Agents can also open and edit parts with the panel tool.
            </p>
          ) : !part ? (
            <p className="cad-empty">{error ? 'This file has a problem: ' + error : 'Loading…'}</p>
          ) : (
            <>
              <h3>Parameters</h3>
              <table className="cad-params">
                <tbody>
                  {Object.entries(part.params).map(([name, value]) => (
                    <tr key={name}>
                      <td>{name}</td>
                      <td>
                        <input
                          key={name + String(value)}
                          defaultValue={String(value)}
                          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                          onBlur={(e) => {
                            const raw = e.target.value.trim()
                            if (!raw || raw === String(value)) return
                            const n = Number(raw)
                            edit((p) => ((p.params[name] = Number.isFinite(n) ? n : raw), p))
                          }}
                        />
                      </td>
                      <td className="cad-val">
                        {result?.params && name in result.params ? fmt(result.params[name]) : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button className="cad-link" onClick={() => setAsking({ what: 'param', value: '' })}>
                <Plus size={13} /> Parameter
              </button>
              <h3>Timeline</h3>
              <ol className="cad-timeline">
                {part.features.map((f, k) => {
                  const s = statusOf(f.id)
                  const rolled = upTo !== undefined && k > upTo
                  return (
                    <li
                      key={f.id}
                      className={
                        (rolled ? 'rolled ' : '') + (upTo === k ? 'marker ' : '') + (s && !s.ok ? 'bad' : '')
                      }
                    >
                      <button
                        className="cad-feature"
                        onClick={() => setUpTo(upTo === k ? undefined : k)}
                        title="Show the part up to here"
                      >
                        {f.suppressed ? (
                          <CircleSlash size={14} />
                        ) : s && !s.ok ? (
                          <AlertTriangle size={14} />
                        ) : (
                          <CheckCircle2 size={14} />
                        )}
                        <span className="cut">{f.name || f.id}</span>
                        <small>{f.type}</small>
                      </button>
                      <button
                        title="Edit"
                        onClick={() => setEditing({ id: f.id, text: JSON.stringify(f, null, 2) })}
                      >
                        Edit
                      </button>
                      <button
                        title={f.suppressed ? 'Unsuppress' : 'Suppress'}
                        onClick={() =>
                          edit((p) => ((p.features[k].suppressed = !f.suppressed || undefined), p))
                        }
                      >
                        {f.suppressed ? <Eye size={13} /> : <EyeOff size={13} />}
                      </button>
                      <button
                        title="Delete"
                        onClick={() =>
                          edit((p) => ((p.features = p.features.filter((x) => x.id !== f.id)), p))
                        }
                      >
                        <Trash2 size={13} />
                      </button>
                      {s && !s.ok && <p className="cad-error">{s.error}</p>}
                    </li>
                  )
                })}
              </ol>
              <select
                className="cad-add"
                value=""
                onChange={(e) => {
                  const make = templates[e.target.value]
                  if (!make) return
                  edit((p) => {
                    const f = make()
                    f.id = freshId(p, f.type)
                    p.features.push(f)
                    return p
                  })
                }}
              >
                <option value="">Add feature…</option>
                {Object.keys(templates).map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              {editing && (
                <div className="cad-editor">
                  <textarea
                    value={editing.text}
                    spellCheck={false}
                    onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                  />
                  {editing.error && <p className="cad-error">{editing.error}</p>}
                  <div className="flex">
                    <button
                      onClick={() => {
                        try {
                          const f = Feature.parse(JSON.parse(editing.text))
                          edit(
                            (p) => ((p.features = p.features.map((x) => (x.id === editing.id ? f : x))), p),
                          )
                          setEditing(undefined)
                        } catch (e) {
                          setEditing({
                            ...editing,
                            error:
                              e instanceof z.ZodError
                                ? e.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ')
                                : (e as Error).message,
                          })
                        }
                      }}
                    >
                      Apply
                    </button>
                    <button onClick={() => setEditing(undefined)}>Cancel</button>
                  </div>
                </div>
              )}
            </>
          )}
        </aside>
        <div className="cad-view">
          <div className="cad-canvas" ref={box} />
          {!result?.meshes.length && file && part && !busy && (
            <div className="cad-overlay">
              <BoxIcon size={28} />
              <span>No bodies yet. Add a feature.</span>
            </div>
          )}
          {face && (
            <div className="cad-pick">
              <b>Face {picked!.face}</b> · {face.geom === 'CYLINDRE' ? 'cylinder' : face.geom.toLowerCase()} ·
              center [{face.center.map(fmt).join(', ')}]
              {face.dir && <> · normal [{face.dir.map(fmt).join(', ')}]</>}
              {faceSelector && (
                <>
                  {' '}
                  · selector <code>{faceSelector}</code>
                </>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="cad-status">
        {error ? (
          <span className="cad-error">{error}</span>
        ) : notice ? (
          <span>{notice}</span>
        ) : result?.stats.bounds ? (
          <span>
            {result.stats.bodies.length} {result.stats.bodies.length === 1 ? 'body' : 'bodies'} · size{' '}
            {[0, 1, 2].map((k) => fmt(result.stats.bounds![1][k] - result.stats.bounds![0][k])).join(' × ')}{' '}
            mm · volume {fmt(result.stats.bodies.reduce((n, b) => n + b.volume, 0) / 1000)} cm³
            {failing.length > 0 && ` · ${failing.length} failing`}
            {upTo !== undefined && ' · rolled back'}
          </span>
        ) : (
          <span>{file ? '' : 'No part open.'}</span>
        )}
      </div>
    </div>
  )
}

const featureArg = z.record(z.string(), z.unknown()).describe('A feature object; call guide for the format.')
export const cadPanel: PanelKind<State> = {
  kind: 'cad',
  title: 'CAD',
  icon: BoxIcon,
  description:
    'Parametric 3D part editor (OpenCascade). Parts are .vcad.json files with parameters and a feature timeline; exports STL, 3MF and STEP.',
  component: CadPanel,
  initial: () => ({ file: null }),
  files: [extension],
  fileState: (file) => ({ file }),
  desktopOnly: false,
  commands: {
    guide: {
      description:
        'Return the part format, feature types and selector syntax. Read it before writing a part.',
      args: z.object({}),
      effect: 'view',
    },
    open: {
      description: 'Open a part file (project-relative path ending in .vcad.json).',
      args: z.object({ file: z.string() }),
      effect: 'view',
    },
    new: {
      description:
        'Create a part file and open it. part is an optional whole part document; omit it for a starter box.',
      args: z.object({ file: z.string(), part: z.record(z.string(), z.unknown()).optional() }),
      effect: 'edit',
    },
    get: {
      description: 'Return the open part document and its build summary.',
      args: z.object({}),
      effect: 'view',
    },
    replace: {
      description: 'Replace the whole part document, save and rebuild. Returns the build summary.',
      args: z.object({ part: z.record(z.string(), z.unknown()) }),
      effect: 'edit',
    },
    set_parameter: {
      description: 'Set a parameter to a number or expression, save and rebuild. Returns the build summary.',
      args: z.object({ name: z.string(), value: z.union([z.number(), z.string()]) }),
      effect: 'edit',
    },
    add_feature: {
      description:
        'Add a feature at the end of the timeline or after the feature id given in after. Returns the build summary.',
      args: z.object({ feature: featureArg, after: z.string().optional() }),
      effect: 'edit',
    },
    update_feature: {
      description:
        'Change fields of a feature by id (shallow merge), save and rebuild. Returns the build summary.',
      args: z.object({ id: z.string(), changes: z.record(z.string(), z.unknown()) }),
      effect: 'edit',
    },
    remove_feature: {
      description: 'Delete a feature by id, save and rebuild.',
      args: z.object({ id: z.string() }),
      effect: 'edit',
    },
    check: {
      description: 'Rebuild and report failing features, body volumes and bounding boxes.',
      args: z.object({}),
      effect: 'view',
    },
    inspect: {
      description:
        'List faces or edges of a body (default the latest) with geometry type, center and direction, optionally filtered by a selector. Use it to confirm a selector picks what you mean before fillet, chamfer or shell.',
      args: z.object({
        kind: z.enum(['faces', 'edges']),
        selector: z.string().optional(),
        body: z.string().optional(),
      }),
      effect: 'view',
    },
    analyze: {
      description:
        'Check 3D-printability: watertight mesh, size against the build volume (bed [x,y,z] mm, default 256³), area on the plate and overhang area steeper than overhang degrees (default 45).',
      args: z.object({
        bed: z.tuple([z.number(), z.number(), z.number()]).optional(),
        overhang: z.number().optional(),
      }),
      effect: 'view',
    },
    view: {
      description:
        'Point the camera: iso, top, bottom, front, back, right or left, optionally toggling edge lines. Follow with panel capture to look at the part.',
      args: z.object({
        preset: z.enum(['iso', 'top', 'bottom', 'front', 'back', 'right', 'left']),
        edges: z.boolean().optional(),
      }),
      effect: 'view',
    },
    rollback: {
      description:
        'Show the part as of a feature id (like dragging the timeline marker); omit feature for the whole timeline.',
      args: z.object({ feature: z.string().optional() }),
      effect: 'view',
    },
    export: {
      description:
        'Export the open part to stl, 3mf (for slicers) or step (for other CAD). out is an optional project path; default is next to the part.',
      args: z.object({ format: z.enum(['stl', '3mf', 'step']), out: z.string().optional() }),
      effect: 'edit',
    },
  },
}
export default cadPanel
