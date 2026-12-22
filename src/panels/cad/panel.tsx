// The CAD panel view, loaded on first use so three.js stays out of the main
// bundle. The kind and its commands are in index.tsx. The live part comes from
// the shared session (model.ts), so edits by people and agents look the same
// here; this file ties it to the viewport, the forms and the side column.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Box as BoxIcon,
  Check,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  Layers3,
  Maximize,
  PencilRuler,
  MessageSquarePlus,
  Redo2,
  RefreshCw,
  Scissors,
  Undo2,
  X,
} from 'lucide-react'
import type { PanelProps } from '../contract.js'
import { extension, type Expr, type Note, type Part } from '../../cad/doc.js'
import type { CadOp } from '../../cad/ops.js'
import type { Picked, Proposal } from '../../cad/session.js'
import type { Vec } from '../../cad/selectors.js'
import type { Frame } from '../../cad/place.js'
import { IconBtn } from '../../ui-base.js'
import { EmptyState, ErrorNote } from '../../ui-kit.js'
import { ExprInput, FeatureForm, type Draft, type Editing } from './FeatureForm.js'
import {
  freshId,
  getAt,
  handlesFor,
  ownerOf,
  setAt,
  toolbar,
  tools,
  type Bound,
  type Path,
} from './features.js'
import { toPick, toTarget, useCadModel, type PreviewResult } from './model.js'
import { stateForFile } from '../registry.js'
import { shareSelection } from './selection.js'
import type { Drawn } from './drawn.js'
import { Sketcher, type Backdrop } from './Sketcher.js'
import { Assembly } from './Assembly.js'
import { History, Notes, Parameters, Rules, Timeline } from './Side.js'
import {
  edgePaths,
  Viewer,
  type Filter,
  type Pick,
  type Pin,
  type Section,
  type ViewPreset,
} from './viewer.js'
import './cad.css'

export type State = { file: string | null }
const views: ViewPreset[] = ['iso', 'top', 'front', 'right']
const filters: [Filter, string][] = [
  ['auto', 'Select anything'],
  ['face', 'Faces'],
  ['edge', 'Edges'],
  ['vertex', 'Corners'],
  ['body', 'Bodies'],
]
const fmt = (x: number) => (Math.round(x * 100) / 100).toString()
const units: Record<string, string> = {
  angle: '°',
  area: ' mm²',
  volume: ' mm³',
}
const labels: Record<string, string> = { centers: 'center spacing' }
const describe = (p: Picked) =>
  p.kind === 'body' ? `Body ${p.body}` : p.kind === 'vertex' ? 'Corner' : p.name || p.kind
const same = (a: Picked, b: Picked) =>
  a.body === b.body &&
  a.kind === b.kind &&
  a.name === b.name &&
  (a.kind !== 'vertex' || String(a.point) === String(b.point))

// 'sections.1.plane' as the path ['sections', 1, 'plane'].
const pathOf = (key: string): Path => key.split('.').map((k) => (/^\d+$/.test(k) ? Number(k) : k))
// What a click may hit while the form waits for a pick.
const pickFilter = (key: string): Filter =>
  key === 'edges' ? 'edge' : key === 'a' || key === 'b' ? 'auto' : 'face'
// Operations that turn the open form into an edit.
function editingOps(e: Editing, part: Part): CadOp[] {
  const params: CadOp[] = Object.entries(e.params).map(([name, value]) => ({
    op: 'set_parameter',
    name,
    value,
  }))
  if (e.isNew) return [...params, { op: 'add_feature', feature: e.draft }]
  // Only what changed, so an agent editing another field is not overwritten.
  const before = part.features[e.index] as Record<string, any> | undefined
  if (!before) return params
  const changes: Record<string, unknown> = {}
  for (const key of new Set([...Object.keys(before), ...Object.keys(e.draft)]))
    if (JSON.stringify(before[key]) !== JSON.stringify(e.draft[key])) changes[key] = e.draft[key] ?? null
  return Object.keys(changes).length ? [...params, { op: 'update_feature', id: before.id, changes }] : params
}
// What the form still needs, in place of the file format's own complaint.
function waiting(d: Draft, picking?: string) {
  if (d.type === 'hole')
    return !d.face ? 'Click the face to drill.' : !d.points?.length ? 'Click where the hole goes.' : undefined
  if (d.type === 'joint')
    return !d.a
      ? 'Click a face or round edge on the part that moves.'
      : !d.b
        ? 'Now click where it attaches on the other part.'
        : undefined
  if (d.type === 'component' && !d.file) return 'Choose a file to insert.'
  if (picking && d[picking] === '') return `Click the ${picking} to use.`
}
// The sketches a feature is made from, for its edit buttons.
function sketchesOf(d: Draft): [string, Path][] {
  if (d.type === 'sweep')
    return [
      ['Edit path', ['path']],
      ['Edit profile', ['sketch']],
    ]
  if (d.type === 'loft')
    return d.sections.map((_: unknown, k: number) => [`Edit section ${k + 1}`, ['sections', k]])
  return d.sketch ? [['Edit sketch', ['sketch']]] : []
}
// Lengths a person can adjust in an agent's proposal before accepting it.
function adjustable(ops: CadOp[]) {
  const out: { path: (string | number)[]; label: string; value: Expr }[] = []
  ops.forEach((o, k) => {
    if (o.op === 'set_parameter') out.push({ path: [k, 'value'], label: o.name, value: o.value })
    const fields = o.op === 'add_feature' ? o.feature : o.op === 'update_feature' ? o.changes : undefined
    for (const [key, value] of Object.entries(fields ?? {}))
      if (typeof value === 'number')
        out.push({ path: [k, o.op === 'add_feature' ? 'feature' : 'changes', key], label: key, value })
  })
  return out.slice(0, 6)
}

export default function CadPanel({ project, state, setState, setTitle, host, visible }: PanelProps<State>) {
  const file = state.file
  const model = useCadModel(host, file)
  const { session, part, result, busy, error, setError, upTo, setUpTo, edit, run } = model
  const [files, setFiles] = useState<string[]>([])
  const [picks, setPicks] = useState<Picked[]>([])
  const [measured, setMeasured] = useState<Record<string, number>>()
  const [filter, setFilter] = useState<Filter>('auto')
  const [hidden, setHidden] = useState<string[]>([])
  const [edges, setEdges] = useState(true)
  const [section, setSection] = useState<Section>()
  const [notice, setNotice] = useState('')
  const [naming, setNaming] = useState<string>()
  const [noting, setNoting] = useState<string>()
  const [editing, setEditing] = useState<Editing>()
  const [picking, setPicking] = useState<string>()
  // The plane being drawn on, while the sketch editor is open.
  const [drawing, setDrawing] = useState<{ frame: Frame; path: Path }>()
  const [placeable, setPlaceable] = useState<string[]>([])
  const [explode, setExplode] = useState(0)
  // The proposal shown as a preview, with lengths the person changed.
  const [look, setLook] = useState<{ id: string; ops?: CadOp[] }>()
  const [preview, setPreview] = useState<PreviewResult>()
  const [previewError, setPreviewError] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const viewer = useRef<Viewer>(undefined)
  const meshes = useMemo(() => result?.meshes ?? [], [result])
  const params = useMemo(() => {
    const p = { ...result?.params }
    // Parameters being dragged count at once in the form.
    for (const [k, v] of Object.entries(editing?.params ?? {})) if (typeof v === 'number') p[k] = v
    return p
  }, [result, editing?.params])

  // ---- Viewport
  useEffect(() => {
    const v = new Viewer(box.current!)
    viewer.current = v
    return () => v.dispose()
  }, [])
  // The viewer renders only on change, so a hidden tab costs nothing; redraw
  // when it comes back.
  useEffect(() => {
    if (visible) viewer.current?.render()
  }, [visible])
  useEffect(() => {
    viewer.current?.setMeshes(meshes)
  }, [meshes])
  useEffect(() => {
    if (viewer.current) viewer.current.filter = picking ? pickFilter(picking) : filter
  }, [filter, picking])
  useEffect(() => viewer.current?.setHidden(hidden), [hidden, meshes])
  useEffect(() => viewer.current?.setEdges(edges), [edges])
  useEffect(() => viewer.current?.setSection(section), [section])
  // Editing needs parts where they really are.
  useEffect(() => viewer.current?.setExplode(editing ? 0 : explode), [explode, meshes, editing])

  const shownPicks = useMemo<Picked[]>(() => {
    if (!editing || !picking) return picks
    if (picking !== 'edges' && picking !== 'faces') return []
    const text = String(getAt(editing.draft, [picking]) ?? '')
    const kind = picking === 'faces' ? 'face' : 'edge'
    const body = editing.draft.body ?? ''
    return [...text.matchAll(/@([^\s()]+)/g)].map((m) => ({ body, kind, name: m[1] }))
  }, [picks, editing, picking])
  useEffect(() => {
    viewer.current?.select(shownPicks.map((p) => toPick(p, meshes)).filter((p) => p !== undefined))
  }, [shownPicks, meshes])
  useEffect(() => {
    const h = session?.highlight
    viewer.current?.point((h?.items ?? []).map((p) => toPick(p, meshes)).filter((p) => p !== undefined))
  }, [session?.highlight, meshes])

  // Adds a clicked point to a hole, as a place on the hole's face.
  const place = async (draft: Draft, index: number, point: number[]) => {
    if (!draft.face) return setError('Choose the face first.')
    try {
      const { origin, x, y }: Frame = await host.service('plane', {
        text: model.text,
        upTo: index - 1,
        plane: { face: draft.face, ...(draft.body && { body: draft.body }) },
      })
      const at = [x, y].map(
        (d) => Math.round(2 * d.reduce((n, v, k) => n + v * (point[k] - origin[k]), 0)) / 2,
      )
      setEditing(
        (now) =>
          now && {
            ...now,
            draft: setAt(now.draft, ['points'], [...(getAt(now.draft, ['points']) ?? []), at]),
          },
      )
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const pick = useRef<(p: Pick | undefined, add: boolean) => void>(() => {})
  pick.current = (p, add) => {
    root.current?.focus({ preventScroll: true })
    if (editing && picking) {
      if (!p) return
      const t = toTarget(p, meshes)
      if (picking !== 'edges' && picking !== 'faces') {
        let draft = editing.draft
        if (picking.endsWith('plane')) draft = setAt(draft, pathOf(picking), { face: t.name, body: t.body })
        else if (picking === 'points') {
          // Stays on, so several places can be clicked one after another.
          if (p.point) void place(draft, editing.index, p.point)
          return
        } else {
          if (p.kind !== 'face' && p.kind !== 'edge') return
          draft = setAt(draft, [picking], t.name)
          if (picking === 'face') draft.body = t.body
          if (picking === 'a') draft.move = ownerOf(t.body)
        }
        setPicking(
          // Straight on to what is still missing.
          picking === 'face' && !draft.points?.length
            ? 'points'
            : picking === 'a' && !draft.b
              ? 'b'
              : undefined,
        )
        return setEditing({ ...editing, draft })
      }
      const text = String(getAt(editing.draft, [picking]) ?? '')
      // Picking replaces a rule such as ">Z" with the edges themselves.
      const names = [...text.matchAll(/@[^\s()]+/g)].map((m) => m[0])
      const one = '@' + t.name
      const next = names.includes(one) ? names.filter((n) => n !== one) : [...names, one]
      const draft = setAt(editing.draft, [picking], next.join(' or ') || text)
      const latest = meshes.at(-1)?.id
      if (t.body !== latest || draft.body) draft.body = t.body
      return setEditing({ ...editing, draft })
    }
    const t = p && toTarget(p, meshes)
    setNoting(undefined)
    setPicks((now) => {
      if (!t) return add ? now : []
      const had = now.find((x) => same(x, t))
      if (add) return had ? now.filter((x) => x !== had) : [...now, t]
      return had && now.length === 1 ? [] : [t]
    })
  }
  useEffect(() => {
    if (viewer.current) viewer.current.onPick = (p, add) => pick.current(p, add)
  }, [])
  // Selected geometry that an edit removed is no longer selected.
  useEffect(() => {
    if (!meshes.length) return
    setPicks((now) => {
      const left = now.filter((p) => toPick(p, meshes))
      return left.length === now.length ? now : left
    })
  }, [meshes])

  // Agents read the selection, and the chat box shows it.
  useEffect(() => {
    if (!file) return
    host.service('select', { file, items: picks }).catch(() => {
      // The file may have just been removed; the watch loop reports that.
    })
    shareSelection(picks.length ? { project: project.id, file, items: picks } : undefined)
    return () => shareSelection(undefined)
  }, [picks, file, project.id])
  useEffect(() => {
    setMeasured(undefined)
    if (!file || !picks.length || picks.length > 2 || upTo !== undefined) return
    let stop = false
    host.service('measure', { file, targets: picks }).then(
      (m) => !stop && setMeasured(m),
      () => {},
    )
    return () => {
      stop = true
    }
  }, [picks, result])

  // ---- Files
  const refreshFiles = () => host.service('list').then(setFiles, () => {})
  useEffect(() => {
    void refreshFiles()
  }, [])
  useEffect(() => {
    setTitle(file ? file.split('/').pop()!.replace(extension, '') : 'CAD')
    setPicks([])
    setHidden([])
    setEditing(undefined)
    setLook(undefined)
    setSection(undefined)
  }, [file])
  const createPart = async (name: string, template?: string) => {
    const rel = name.toLowerCase().endsWith(extension) ? name : name + extension
    await host.service('create', { file: rel, text: template })
    await refreshFiles()
    setState({ file: rel })
    return rel
  }
  const exportAs = (format: string) =>
    run('export', { format }).then(
      (r) => setNotice(`Exported ${r.file} (${Math.round(r.bytes / 1024)} KB)`),
      () => {},
    )

  // Hands the printable model to Vector Slicer.
  const slice = () =>
    run('export', { format: '3mf' }).then(
      (r) => {
        const next = stateForFile(r.file)
        if (next) host.open(next.kind, next.state)
        else setNotice(`Exported ${r.file}. Turn on the Slicer module in Settings to slice it here.`)
      },
      () => {},
    )

  // ---- Editing a feature
  const close = useCallback(() => {
    setEditing(undefined)
    setDrawing(undefined)
    setPicking(undefined)
    setPreview(undefined)
    setPreviewError('')
    setUpTo(undefined)
  }, [setUpTo])
  const openFeature = (k: number) => {
    const f = part?.features[k]
    if (!f) return
    if (editing && !editing.isNew && editing.index === k) return close()
    setLook(undefined)
    setPicks([])
    setPicking(undefined)
    setEditing({ index: k, isNew: false, draft: structuredClone(f), params: {} })
    // Show the part as this feature found it; the preview adds its effect.
    setUpTo(k - 1)
  }
  const openSketch = async (draft: Draft, index: number, path: Path = ['sketch']) => {
    const sketch = getAt(draft, path)
    try {
      const frame: Frame = await host.service('plane', {
        text: model.text,
        upTo: index - 1,
        plane: sketch.plane ?? 'XY',
        offset: sketch.offset,
      })
      setDrawing({ frame, path })
      setPicking(undefined)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const finishSketch = (s: Drawn) => {
    if (editing && drawing) setEditing({ ...editing, draft: setAt(editing.draft, drawing.path, s) })
    setDrawing(undefined)
  }
  // The part's edges as seen straight at the sketch plane.
  const backdrop = useMemo<Backdrop[]>(() => {
    // A sweep's profile stands at the start of its path, not on the part.
    if (!drawing || (editing?.draft.type === 'sweep' && drawing.path[0] === 'sketch')) return []
    const { origin, x, y, z } = drawing.frame
    const dot = (p: number[], d: Vec) =>
      (p[0] - origin[0]) * d[0] + (p[1] - origin[1]) * d[1] + (p[2] - origin[2]) * d[2]
    return meshes.flatMap((m) =>
      edgePaths(m).map((path) => ({
        path: path.map((p): [number, number] => [dot(p, x), dot(p, y)]),
        near: path.every((p) => Math.abs(dot(p, z)) < 1e-3),
      })),
    )
  }, [drawing, meshes])
  const addSection = () => {
    if (!editing) return
    const last = editing.draft.sections.at(-1)
    const offset = typeof last.offset === 'number' ? last.offset + 20 : 20
    const next = { ...structuredClone(last), offset }
    setEditing({ ...editing, draft: { ...editing.draft, sections: [...editing.draft.sections, next] } })
  }
  const startTool = (name: string) => {
    if (!part) return
    const draft = tools[name].make(picks, part)
    if (name === 'insert')
      host.service('placeable').then(
        (l) => setPlaceable(l.filter((x: string) => x !== file)),
        () => {},
      )
    draft.id = freshId(part, name === 'sketch' ? 'sketch' : draft.type === 'component' ? 'part' : draft.type)
    if (name === 'sketch') void openSketch(draft, part.features.length)
    setLook(undefined)
    setUpTo(undefined)
    setEditing({ index: part.features.length, isNew: true, draft, params: {} })
    setPicking(
      'edges' in draft && !draft.edges.includes('@')
        ? 'edges'
        : 'faces' in draft && !draft.faces.includes('@')
          ? 'faces'
          : draft.type === 'hole'
            ? draft.face
              ? 'points'
              : 'face'
            : draft.type === 'joint' && !draft.b
              ? draft.a
                ? 'b'
                : 'a'
              : undefined,
    )
    // A hole starts where the face was clicked.
    const start = draft.type === 'hole' && picks.length === 1 && picks[0].point
    if (start) void place(draft, part.features.length, start)
    setPicks([])
  }
  const apply = async () => {
    if (!editing || !part) return
    const ops = editingOps(editing, part)
    if (!ops.length || (await edit(ops))) close()
  }

  // ---- Previews: the open form, or an agent's proposal
  const proposals = session?.proposals ?? []
  const shownProposal = proposals.find((p) => p.id === look?.id)
  // A new proposal shows itself unless the person is busy with something.
  const newest = proposals.at(-1)?.id
  useEffect(() => {
    if (newest && !editing) setLook({ id: newest })
  }, [newest])
  const wanted = useRef<{ key: string; data: Record<string, unknown> }>(undefined)
  const working = useRef(false)
  const pump = useCallback(async () => {
    if (working.current) return
    working.current = true
    let done = ''
    // One preview at a time; while dragging, only the latest counts.
    while (wanted.current && wanted.current.key !== done) {
      const { key, data } = wanted.current
      done = key
      try {
        const r: PreviewResult = await host.service('preview', data)
        if (wanted.current?.key === key) (setPreview(r), setPreviewError(r.error ?? ''))
      } catch (e) {
        if (wanted.current?.key === key) (setPreview(undefined), setPreviewError((e as Error).message))
      }
    }
    working.current = false
  }, [host])
  useEffect(() => {
    let data: Record<string, unknown> | undefined
    if (file && editing && part)
      data = {
        file,
        ops: editingOps(editing, part),
        ...(editing.isNew ? {} : { upTo: editing.index - 1, nextUpTo: editing.index }),
      }
    else if (file && shownProposal) data = { file, proposal: shownProposal.id, ops: look?.ops }
    if (!data) {
      wanted.current = undefined
      setPreview(undefined)
      setPreviewError('')
      return
    }
    wanted.current = { key: JSON.stringify(data) + session?.rev, data }
    void pump()
  }, [file, editing, shownProposal, look, session?.rev, pump])
  useEffect(() => {
    viewer.current?.setGhosts(preview?.added ?? [], preview?.removed ?? [])
  }, [preview])
  const mine = editing && preview?.status.find((s) => s.id === editing.draft.id)

  // ---- Drag arrows
  const bounds = useMemo<Bound[]>(
    () => (editing ? handlesFor(editing.draft, params, meshes, mine?.frame) : []),
    [editing, params, meshes, mine?.frame],
  )
  const dragging = useRef<{ id: string; from: number; name?: string }>(undefined)
  useEffect(() => {
    viewer.current?.setHandles(bounds.map((b) => b.handle))
  }, [bounds])
  const drag = useRef<(id: string, moved: number, done: boolean) => void>(() => {})
  drag.current = (id, moved, done) => {
    const b = bounds.find((x) => x.handle.id === id)
    if (!b || !editing) return
    if (dragging.current?.id !== id) {
      const value: Expr = getAt(editing.draft, b.path) ?? 0
      // A bare parameter moves the parameter; other expressions become numbers.
      const name = typeof value === 'string' && value in params ? value : undefined
      const from = typeof value === 'number' ? value : name ? params[name] : undefined
      if (from === undefined) return setNotice('This length is an expression. Change it in the form.')
      dragging.current = { id, from, name }
    }
    const { from, name } = dragging.current!
    const next = Math.max(b.min ?? -Infinity, Math.round((from + moved * b.per) * 2) / 2)
    if (name) setEditing({ ...editing, params: { ...editing.params, [name]: next } })
    else setEditing({ ...editing, draft: setAt(editing.draft, b.path, next) })
    if (done) dragging.current = undefined
  }
  useEffect(() => {
    if (viewer.current) viewer.current.onHandle = (id, moved, done) => drag.current(id, moved, done)
  }, [])

  // ---- Notes and an agent's pointer
  const notes = part?.notes ?? []
  const highlight = session?.highlight
  useEffect(() => {
    const pins: Pin[] = notes
      .map((n, k) => ({
        id: n.id,
        at: n.at as Vec,
        label: String(k + 1),
        title: n.text,
        kind: 'note' as const,
      }))
      .filter((p) => p.at)
    if (highlight?.note) {
      const first = highlight.items[0]
      const p = first && toPick(first, meshes)
      const m = p && meshes.find((x) => x.id === p.body)
      const at =
        first?.point ??
        (p?.kind === 'edge' ? m?.edgeInfo[p.index]?.center : m?.faceInfo[p?.index ?? 0]?.center)
      if (at) pins.push({ id: 'agent', at, label: highlight.note, title: highlight.note, kind: 'agent' })
    }
    viewer.current?.setPins(pins)
  }, [part?.notes, highlight, meshes])
  const addNote = async (text: string) => {
    const p = picks[0]
    const hit = p && toPick(p, meshes)
    const m = hit && meshes.find((x) => x.id === hit.body)
    const at = p?.point ?? (hit?.kind === 'edge' ? m?.edgeInfo[hit.index]?.center : undefined)
    let n = notes.length + 1
    while (notes.some((x) => x.id === 'note' + n)) n++
    const note: Note = { id: 'note' + n, text, author: 'You', at, body: p?.body, ref: p?.name }
    if (await edit([{ op: 'set_note', note }])) setNoting(undefined)
  }

  // ---- Proposals
  const accept = async (p: Proposal) => {
    if (p.approval)
      await host.call('approve', { id: p.approval, decision: 'allow' }).catch((e) => setError(e.message))
    else
      await run('accept', { proposal: p.id, ops: look?.id === p.id ? look.ops : undefined }).catch(() => {})
    setLook(undefined)
  }
  const reject = async (p: Proposal) => {
    if (p.approval)
      await host.call('approve', { id: p.approval, decision: 'deny' }).catch((e) => setError(e.message))
    else await run('reject', { proposal: p.id }).catch(() => {})
    setLook(undefined)
  }

  // ---- Agent commands that change what is on screen. The rest run in the
  // main process (src/services/cad-commands.ts).
  const handlers = useRef<Record<string, (a: any) => Promise<unknown>>>({})
  handlers.current = {
    open: async (a) => {
      await host.service('read', { file: a.file })
      setState({ file: a.file })
      return `Opened ${a.file}.`
    },
    new: async (a) =>
      `Created and opened ${await createPart(a.file, a.part ? JSON.stringify(a.part) : undefined)}.`,
    view: async (a) => {
      viewer.current?.view(a.preset)
      if (a.edges !== undefined) setEdges(a.edges)
      return `Showing the ${a.preset} view.`
    },
    snapshot: async (a) => {
      const r = await model.fresh()
      // React applies the new build on its own schedule; the picture needs it now.
      if (r.meshes !== meshes) await new Promise((done) => setTimeout(done, 60))
      const names: ViewPreset[] | undefined = a.preset ? [a.preset] : a.views
      const image = names || a.sheet ? viewer.current?.sheet(names) : viewer.current?.snapshot()
      if (!image) throw Error('The viewport is not ready.')
      const size = r.stats.bounds
      const text =
        `Views: ${names?.join(', ') ?? (a.sheet ? 'front, top, right, angled' : 'as the person sees it')}. ` +
        (size ? `Size ${[0, 1, 2].map((k) => fmt(size[1][k] - size[0][k])).join(' × ')} mm. ` : '') +
        (r.status.some((s) => !s.ok) ? 'Some features fail; call check.' : 'All features built.')
      return { text, image }
    },
    rollback: async (a) => {
      if (!part) throw Error('Open a valid part first.')
      if (!a.feature) return (setUpTo(undefined), 'Showing the whole timeline.')
      const k = part.features.findIndex((f) => f.id === a.feature)
      if (k < 0) throw Error('No feature ' + a.feature)
      setUpTo(k)
      return `Showing the part up to ${a.feature}.`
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

  const undo = () => void run('undo').catch(() => {})
  const redo = () => void run('redo').catch(() => {})
  const failing = result?.status.filter((s) => !s.ok) ?? []
  const size = result?.stats.bounds
  const kinds = new Set(picks.map((p) => p.kind))
  const only = kinds.size === 1 ? [...kinds][0] : undefined
  const span = section && size ? 'XYZ'.indexOf(section.axis) : 0

  return (
    <div
      className="cad"
      ref={root}
      tabIndex={-1}
      onKeyDown={(e) => {
        const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName)
        const key = e.key.toLowerCase()
        if (key === 'escape') {
          if (picking) setPicking(undefined)
          else if (editing) close()
          else setPicks([])
        } else if (typing) return
        else if ((e.ctrlKey || e.metaKey) && key === 'z') (e.preventDefault(), e.shiftKey ? redo() : undo())
        else if ((e.ctrlKey || e.metaKey) && key === 'y') (e.preventDefault(), redo())
        else if (key === 'enter' && editing && e.target === root.current) void apply()
      }}
    >
      <div className="cad-bar">
        <select
          value={file ?? ''}
          onChange={(e) => setState({ file: e.target.value || null })}
          onFocus={refreshFiles}
          aria-label="Part file"
        >
          <option value="">Choose a part…</option>
          {[...new Set([...(file ? [file] : []), ...files])].map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
        <IconBtn title="New part" onClick={() => setNaming('parts/part' + extension)}>
          <FilePlus2 size={15} />
        </IconBtn>
        <span className="cad-sep" />
        <IconBtn
          title={session?.undo ? 'Undo: ' + session.undo : 'Undo'}
          disabled={!session?.undo}
          onClick={undo}
        >
          <Undo2 size={15} />
        </IconBtn>
        <IconBtn
          title={session?.redo ? 'Redo: ' + session.redo : 'Redo'}
          disabled={!session?.redo}
          onClick={redo}
        >
          <Redo2 size={15} />
        </IconBtn>
        <span className="cad-sep" />
        <select
          aria-label="What clicks select"
          value={filter}
          onChange={(e) => setFilter(e.target.value as Filter)}
        >
          {filters.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        {views.map((v) => (
          <button key={v} onClick={() => viewer.current?.view(v)} title={`${v} view`}>
            {v[0].toUpperCase() + v.slice(1)}
          </button>
        ))}
        <IconBtn title="Fit" onClick={() => viewer.current?.view('iso')}>
          <Maximize size={15} />
        </IconBtn>
        <IconBtn title={edges ? 'Hide edges' : 'Show edges'} onClick={() => setEdges(!edges)}>
          {edges ? <Eye size={15} /> : <EyeOff size={15} />}
        </IconBtn>
        <IconBtn
          title="Section view"
          selected={!!section}
          disabled={!size}
          onClick={() =>
            setSection(
              section ? undefined : { axis: 'Y', at: size ? (size[0][1] + size[1][1]) / 2 : 0, flip: true },
            )
          }
        >
          <Scissors size={15} />
        </IconBtn>
        <span className="grow" />
        {busy && <RefreshCw size={14} className="cad-spin" />}
        {['stl', '3mf', 'step'].map((f) => (
          <button
            key={f}
            disabled={!file || !part || failing.length > 0}
            title={`Export ${f.toUpperCase()}`}
            onClick={() => exportAs(f)}
          >
            <Download size={14} /> {f.toUpperCase()}
          </button>
        ))}
        <button
          disabled={!file || !part || failing.length > 0}
          title="Export and open in Vector Slicer"
          onClick={slice}
        >
          <Layers3 size={14} /> Slice
        </button>
      </div>
      {part && (
        <div className="cad-bar cad-tools" role="toolbar" aria-label="Add a feature">
          {toolbar.map((group, k) => (
            <span key={k} className="cad-group">
              {group.map((name) => (
                <button key={name} onClick={() => startTool(name)}>
                  {tools[name].label}
                </button>
              ))}
            </span>
          ))}
        </div>
      )}
      {naming !== undefined && (
        <form
          className="cad-ask"
          onSubmit={(e) => {
            e.preventDefault()
            const name = naming.trim()
            setNaming(undefined)
            if (name) createPart(name).catch((err) => setError(err.message))
          }}
        >
          <span>New part file</span>
          <input
            autoFocus
            aria-label="New part file"
            value={naming}
            onChange={(e) => setNaming(e.target.value)}
          />
          <button type="submit" className="primary">
            Create part
          </button>
          <button type="button" onClick={() => setNaming(undefined)}>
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
            <p className="cad-empty">
              {session?.problem ? 'This file has a problem: ' + session.problem : 'Loading…'}
            </p>
          ) : (
            <>
              {editing && (
                <FeatureForm
                  key={editing.draft.id + editing.index}
                  editing={editing}
                  part={part}
                  params={params}
                  error={
                    waiting(editing.draft, picking) ||
                    previewError ||
                    (mine && !mine.ok ? mine.error : undefined)
                  }
                  warning={mine?.warn}
                  changes={preview?.changes ?? []}
                  picking={picking}
                  setPicking={setPicking}
                  onChange={(draft: Draft) => setEditing({ ...editing, draft })}
                  onApply={() => void apply()}
                  onCancel={close}
                  files={placeable}
                  bodies={meshes.map((m) => m.id)}
                  extra={
                    sketchesOf(editing.draft).length > 0 && (
                      <div className="cad-pick-actions">
                        {sketchesOf(editing.draft).map(([label, path]) => (
                          <button
                            key={label}
                            type="button"
                            className="secondary"
                            onClick={() => void openSketch(editing.draft, editing.index, path)}
                          >
                            <PencilRuler size={14} /> {label}
                          </button>
                        ))}
                        {editing.draft.type === 'loft' && (
                          <button type="button" className="secondary" onClick={addSection}>
                            Add section
                          </button>
                        )}
                      </div>
                    )
                  }
                />
              )}
              <Parameters model={model} />
              <Timeline model={model} onEdit={openFeature} active={editing?.index} />
              {(meshes.length > 1 || part.features.some((f) => f.type === 'component')) && (
                <Assembly
                  model={model}
                  explode={explode}
                  setExplode={setExplode}
                  onClash={(a, b) => setPicks([a, b].map((body): Picked => ({ body, kind: 'body' })))}
                />
              )}
              <Rules model={model} onLook={(at) => viewer.current?.lookAt(at)} />
              <Notes model={model} onLook={(at) => viewer.current?.lookAt(at)} />
              <History model={model} />
            </>
          )}
        </aside>
        <div className="cad-view">
          <div className="cad-canvas" ref={box} />
          {drawing && editing && (
            <Sketcher
              sketch={getAt(editing.draft, drawing.path)}
              params={params}
              backdrop={backdrop}
              open={drawing.path[0] === 'path' || editing.draft.wall !== undefined}
              solve={(sketch, drag) => host.service('sketch', { text: model.text, sketch, drag, params })}
              onDone={finishSketch}
              onCancel={() => {
                // Leaving a sketch that was never drawn leaves the feature too.
                if (
                  editing.isNew &&
                  !getAt(editing.draft, drawing.path).entities?.length &&
                  !getAt(editing.draft, drawing.path).profiles?.length
                )
                  close()
                else setDrawing(undefined)
              }}
            />
          )}
          {!meshes.length && file && part && !busy && !editing && (
            <div className="cad-overlay">
              <EmptyState icon={BoxIcon} title="No bodies yet. Add a feature from the bar above." />
            </div>
          )}
          {section && size && (
            <div className="cad-section">
              {(['X', 'Y', 'Z'] as const).map((a) => (
                <button
                  key={a}
                  className={section.axis === a ? 'chosen' : ''}
                  aria-pressed={section.axis === a}
                  onClick={() => {
                    const k = 'XYZ'.indexOf(a)
                    setSection({ ...section, axis: a, at: (size[0][k] + size[1][k]) / 2 })
                  }}
                >
                  {a}
                </button>
              ))}
              <input
                type="range"
                aria-label="Section position"
                min={size[0][span]}
                max={size[1][span]}
                step={(size[1][span] - size[0][span]) / 200 || 0.1}
                value={section.at}
                onChange={(e) => setSection({ ...section, at: Number(e.target.value) })}
              />
              <span>{fmt(section.at)} mm</span>
              <button onClick={() => setSection({ ...section, flip: !section.flip })}>Flip</button>
            </div>
          )}
          {!editing && proposals.length > 0 && (
            <div className="cad-proposals" role="region" aria-label="Proposed changes">
              {proposals.map((p) => {
                const on = shownProposal?.id === p.id
                const ops = (on && look?.ops) || p.ops
                return (
                  <div key={p.id} className={'cad-proposal' + (on ? ' on' : '')}>
                    <button className="cad-feature" onClick={() => setLook(on ? undefined : { id: p.id })}>
                      <span>
                        <b>{p.title}</b>
                        <small className="dim">
                          {p.author.name} {p.approval ? 'asks to make this change' : 'suggests this change'}
                        </small>
                      </span>
                    </button>
                    {on && (
                      <>
                        {!p.approval &&
                          adjustable(ops).map((a) => (
                            <label key={a.path.join('.')}>
                              <span>{a.label}</span>
                              <ExprInput
                                label={a.label}
                                value={a.value}
                                params={params}
                                onChange={(v) => setLook({ id: p.id, ops: setAt(ops, a.path, v) })}
                              />
                            </label>
                          ))}
                        {previewError ? (
                          <ErrorNote>{previewError}</ErrorNote>
                        ) : (
                          <ul className="cad-changes">
                            {(preview?.changes ?? ['Building the preview…']).map((c) => (
                              <li key={c}>{c}</li>
                            ))}
                          </ul>
                        )}
                        <div className="cad-form-actions">
                          <button className="secondary" onClick={() => void reject(p)}>
                            <X size={14} /> Reject
                          </button>
                          <button
                            className="primary"
                            disabled={!!previewError}
                            onClick={() => void accept(p)}
                          >
                            <Check size={14} /> Accept
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {highlight && (
            <button className="cad-clear" onClick={() => void run('clearHighlight').catch(() => {})}>
              <X size={13} /> Clear {highlight.author.name}’s pointer
            </button>
          )}
          {picks.length > 0 && !editing && (
            <div className="cad-pick">
              <div>
                <b>{picks.length === 1 ? describe(picks[0]) : `${picks.length} selected`}</b>
                {measured &&
                  Object.entries(measured).map(([k, v]) => (
                    <span key={k}>
                      {' '}
                      · {labels[k] ?? k} {fmt(v)}
                      {units[k] ?? ' mm'}
                    </span>
                  ))}
              </div>
              <div className="cad-pick-actions">
                {Object.entries(tools)
                  .filter(([, t]) => only && t.on?.includes(only as 'face'))
                  .map(([name, t]) => (
                    <button key={name} onClick={() => startTool(name)}>
                      {t.label}
                    </button>
                  ))}
                {only === 'body' && (
                  <>
                    <button
                      onClick={() => {
                        setHidden([...hidden, ...picks.map((p) => p.body)])
                        setPicks([])
                      }}
                    >
                      Hide
                    </button>
                    <button
                      onClick={() =>
                        setHidden(meshes.map((m) => m.id).filter((id) => !picks.some((p) => p.body === id)))
                      }
                    >
                      Isolate
                    </button>
                  </>
                )}
                <button onClick={() => setNoting(noting === undefined ? '' : undefined)}>
                  <MessageSquarePlus size={13} /> Note
                </button>
              </div>
              {noting !== undefined && (
                <form
                  className="cad-inline"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (noting.trim()) void addNote(noting.trim())
                  }}
                >
                  <input
                    autoFocus
                    aria-label="Note"
                    placeholder="Pin a note here for you and your agents"
                    maxLength={1000}
                    value={noting}
                    onChange={(e) => setNoting(e.target.value)}
                  />
                </form>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="cad-status">
        {error ? (
          <ErrorNote>{error}</ErrorNote>
        ) : notice ? (
          <span>{notice}</span>
        ) : size ? (
          <span>
            {result!.stats.bodies.length} {result!.stats.bodies.length === 1 ? 'body' : 'bodies'} · size{' '}
            {[0, 1, 2].map((k) => fmt(size[1][k] - size[0][k])).join(' × ')} mm · volume{' '}
            {fmt(result!.stats.bodies.reduce((n, b) => n + b.volume, 0) / 1000)} cm³
            {failing.length > 0 && ` · ${failing.length} failing`}
            {upTo !== undefined && ' · rolled back'}
          </span>
        ) : (
          <span>{file ? '' : 'No part open.'}</span>
        )}
        <span className="grow" />
        {hidden.length > 0 && (
          <button className="cad-link" onClick={() => setHidden([])}>
            Show {hidden.length} hidden
          </button>
        )}
        {upTo !== undefined && !editing && (
          <button className="cad-link" onClick={() => setUpTo(undefined)}>
            Show the whole part
          </button>
        )}
      </div>
    </div>
  )
}
