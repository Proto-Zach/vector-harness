// The dockable workspace. Panels can be dragged into tabs and splits, the
// layout is saved per project, and agents reach panels through the requests
// handled at the bottom of this file.

import 'dockview-react/dist/styles/dockview.css'
import './workspace.css'
import { createContext, Suspense, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  DockviewReact,
  themeDark,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
} from 'dockview-react'
import { z } from 'zod'
import type { Project, View } from '../shared.js'
import { call } from '../ui-base.js'
import type { Json, PanelHost, PanelReply, PanelRequest } from './contract.js'
import { panelKind, panelKinds } from './registry.js'

import { desktop } from './context.js'
export { WorkspaceCtx, desktop } from './context.js'
type Params = { kind: string; state: Json }

export type WorkspaceHandle = {
  // Opens a panel, or focuses it if it is a singleton or already has this id.
  open: (kind: string, state?: Json) => string
  reset: () => void
}

const commands = new Map<string, (name: string, args: any) => unknown>()
const key = (project: string) => 'vector.layout.' + project
let counter = 0
const newId = (kind: string) => kind + '-' + Date.now().toString(36) + (counter++).toString(36)

function openPanel(api: DockviewApi, kind: string, state?: Json): string {
  const k = panelKind(kind)
  if (!k) throw Error('Unknown panel kind ' + kind + '. Call panel list for the kinds.')
  if (k.singleton) {
    const existing = api.getPanel(kind)
    if (existing) {
      if (state !== undefined) existing.api.updateParameters({ kind, state })
      existing.api.setActive()
      return kind
    }
  }
  const id = k.singleton ? kind : newId(kind)
  const at = api.activePanel
  api.addPanel({
    id,
    component: 'panel',
    title: k.title,
    params: { kind, state: state ?? k.initial() } satisfies Params,
    ...(at ? { position: { referencePanel: at.id, direction: 'within' as const } } : {}),
  })
  return id
}

function defaultLayout(api: DockviewApi) {
  api.clear()
  openPanel(api, 'threads')
  openPanel(api, 'context')
  api.getPanel('threads')?.api.setActive()
}

const Saver = createContext<() => void>(() => {})

function Frame(props: IDockviewPanelProps<Params>) {
  const { kind, state } = props.params
  const k = panelKind(kind)
  const save = useContext(Saver)
  const project = useContext(ProjectCtx)
  const [visible, setVisible] = useState(props.api.isVisible)
  useEffect(() => {
    const d = props.api.onDidVisibilityChange((e) => setVisible(e.isVisible))
    return () => d.dispose()
  }, [props.api])
  useEffect(() => () => void commands.delete(props.api.id), [props.api.id])
  const host = useMemo<PanelHost>(
    () => ({
      call: (op, data) => call(op, data),
      service: (op, data = {}) => call('service', { project: project.p.id, kind, op, data }),
      open: (next, s) => openPanel(props.containerApi, next, s),
      onCommand: (handler) => {
        commands.set(props.api.id, handler)
        return () => {
          if (commands.get(props.api.id) === handler) commands.delete(props.api.id)
        }
      },
      desktop,
    }),
    [props.api.id, project.p.id, kind],
  )
  if (!k) return <div className="panel-note">This panel ({kind}) is not available in this version of Vector.</div>
  if (k.desktopOnly && !desktop)
    return <div className="panel-note">{k.title} panels open in the Vector desktop window.</div>
  const Component = k.component
  return (
    <div className="panel-frame">
      <Suspense fallback={<div className="panel-note">Loading…</div>}>
        <Component
          id={props.api.id}
          project={project.p}
          view={project.v}
          state={state}
          visible={visible}
          setState={(next) => {
            props.api.updateParameters({ kind, state: next })
            save()
          }}
          setTitle={(title) => {
            props.api.setTitle(title || k.title)
            save()
          }}
          host={host}
        />
      </Suspense>
    </div>
  )
}

const ProjectCtx = createContext<{ p: Project; v: View }>(null!)
const components = { panel: Frame }

export function Workspace({
  project,
  view,
  handle,
  children,
}: {
  project: Project
  view: View
  handle: (h: WorkspaceHandle | null) => void
  children?: ReactNode
}) {
  const api = useRef<DockviewApi>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const save = useMemo(
    () => () => {
      clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        if (api.current) localStorage.setItem(key(project.id), JSON.stringify(api.current.toJSON()))
      }, 300)
    },
    [project.id],
  )
  const ready = (e: DockviewReadyEvent) => {
    api.current = e.api
    const saved = localStorage.getItem(key(project.id))
    try {
      if (!saved) throw Error()
      e.api.fromJSON(JSON.parse(saved))
      if (!e.api.panels.length) throw Error()
    } catch {
      defaultLayout(e.api)
    }
    e.api.onDidLayoutChange(save)
    // Native browser views sit above the page and would hide drop targets.
    e.api.onWillDragPanel(() => suspendViews('drag', true))
    e.api.onWillDragGroup(() => suspendViews('drag', true))
    e.api.onDidDrop(() => suspendViews('drag', false))
    window.addEventListener('dragend', () => suspendViews('drag', false))
    handle({
      open: (kind, state) => openPanel(e.api, kind, state),
      reset: () => {
        localStorage.removeItem(key(project.id))
        defaultLayout(e.api)
      },
    })
  }
  useEffect(() => () => handle(null), [])
  // Agents' panel requests, from the desktop process.
  useEffect(() => {
    if (!window.room.onPanel) return
    return window.room.onPanel((request) => {
      if (request.project !== project.id) return
      void answer(request, api.current).then((reply) => call('panelReply', reply))
    })
  }, [project.id])
  return (
    <ProjectCtx.Provider value={{ p: project, v: view }}>
      <Saver.Provider value={save}>
        {children}
        <DockviewReact
          className="vector-dock"
          theme={themeDark}
          components={components}
          onReady={ready}
          defaultRenderer="always"
          disableFloatingGroups
        />
      </Saver.Provider>
    </ProjectCtx.Provider>
  )
}

// Hides every browser view while any reason (a dialog, a menu, a drag) asks.
const hiding = new Set<string>()
export function suspendViews(reason: string, hidden: boolean) {
  if (!desktop) return
  const before = hiding.size > 0
  if (hidden) hiding.add(reason)
  else hiding.delete(reason)
  if (before !== hiding.size > 0) void call('browserView', { action: 'suspend', hidden: hiding.size > 0 }).catch(() => {})
}

function describe() {
  return panelKinds().map((k) => ({
    kind: k.kind,
    title: k.title,
    description: k.description,
    ...(k.files ? { opens: k.files } : {}),
    ...(k.singleton ? { singleton: true } : {}),
    ...(k.commands && {
      commands: Object.fromEntries(
        Object.entries(k.commands).map(([name, c]) => {
          const { $schema: _, ...args } = z.toJSONSchema(c.args) as Record<string, unknown>
          return [name, { description: c.description, effect: c.effect, args }]
        }),
      ),
    }),
  }))
}

async function answer(request: PanelRequest, api: DockviewApi | null): Promise<PanelReply> {
  const reply = (value: unknown): PanelReply => ({ id: request.id, ok: true, value })
  try {
    if (!api) throw Error('The workspace is not open.')
    if (request.op === 'list')
      return reply({
        panels: api.panels.map((x) => ({
          id: x.id,
          kind: (x.params as Params).kind,
          title: x.title,
          ...(x.api.isActive ? { active: true } : {}),
        })),
        kinds: describe(),
      })
    if (request.op === 'open') {
      const state = request.state as Json | undefined
      return reply('Opened panel ' + openPanel(api, request.kind, state) + '.')
    }
    const panel = api.getPanel(request.panel)
    if (!panel) throw Error('No panel ' + request.panel + '. Call panel list for open panels.')
    const k = panelKind((panel.params as Params).kind)
    const command = k?.commands?.[request.name]
    if (!k || !command)
      throw Error(
        'Panel ' + request.panel + ' has no command ' + request.name + '. Commands: ' +
          (Object.keys(k?.commands ?? {}).join(', ') || 'none'),
      )
    const parsed = command.args.safeParse(request.args ?? {})
    if (!parsed.success) throw Error('Invalid arguments: ' + z.prettifyError(parsed.error))
    if (request.check) return reply({ effect: command.effect, title: k.title })
    let handler = commands.get(panel.id)
    if (!handler) {
      panel.api.setActive()
      await new Promise((r) => setTimeout(r, 250))
      handler = commands.get(panel.id)
    }
    if (!handler) throw Error('Panel ' + panel.id + ' is not ready for commands.')
    return reply((await handler(request.name, parsed.data)) ?? 'Done.')
  } catch (e) {
    return { id: request.id, ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

