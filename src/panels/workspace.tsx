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
  type IDockviewHeaderActionsProps,
  type IDockviewPanel,
} from 'dockview-react'
import { AppWindow, PanelTopClose } from 'lucide-react'
import { z } from 'zod'
import type { Project, View } from '../shared.js'
import { call, errorText } from '../ui-base.js'
import { PanelBoundary } from '../ui-kit.js'
import type { Json, PanelHost, PanelReply, PanelRequest } from './contract.js'
import { describeCommands } from './contract.js'
import { kindEnabled, panelKind, panelKinds } from './registry.js'
import { moduleForPanel } from '../modules/catalog.js'
import { showModules, useModules } from '../modules/client.js'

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
  if (!kindEnabled(kind)) {
    const m = moduleForPanel(kind)
    throw Error(`The ${m?.title ?? kind} module is turned off. The user can turn it on in Settings > Modules.`)
  }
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

// Workspace windows. dockview opens popout.html (same origin, no scripts) and
// moves the group's DOM into it, so panels keep running in this renderer.
const popoutUrl = 'popout.html'
function popOut(api: DockviewApi, item: IDockviewPanel | IDockviewHeaderActionsProps['group'], at?: { x: number; y: number }) {
  const el = 'view' in item ? item.view.content.element : item.element
  const width = Math.max(480, Math.round(el.clientWidth || 720))
  const height = Math.max(360, Math.round((el.clientHeight || 520) + 40))
  const position = at
    ? { left: Math.round(at.x - 60), top: Math.round(at.y - 20), width, height }
    : { left: window.screenX + 80, top: window.screenY + 80, width, height }
  void api.addPopoutGroup(item, { popoutUrl, position })
}

function GroupActions(props: IDockviewHeaderActionsProps) {
  const popout = props.location?.type === 'popout' ? props.location : undefined
  return (
    <div className="dock-actions">
      {popout ? (
        <button title="Back to the main window" aria-label="Back to the main window" onClick={() => popout.getWindow().close()}>
          <PanelTopClose size={15} />
        </button>
      ) : (
        <button
          title="Open in a new window"
          aria-label="Open in a new window"
          onClick={() => popOut(props.containerApi, props.activePanel ?? props.group)}
        >
          <AppWindow size={15} />
        </button>
      )}
    </div>
  )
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
      service: (op, data = {}) => call('service', { project: project.p.id, kind, op, data }).catch((e) => {
          throw Error(errorText(e))
        }),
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
  useModules()
  if (!k) return <div className="panel-note">This panel ({kind}) is not available in this version of Vector.</div>
  if (!kindEnabled(kind))
    return (
      <div className="panel-note">
        <p>{k.title} is part of the {moduleForPanel(kind)?.title ?? kind} module, which is turned off.</p>
        <button onClick={showModules}>Manage modules</button>
      </div>
    )
  if (k.desktopOnly && !desktop)
    return <div className="panel-note">{k.title} panels open in the Vector desktop window.</div>
  const Component = k.component
  return (
    <div className="panel-frame" data-panel-kind={kind}>
      <PanelBoundary kind={kind} title={k.title}>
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
      </PanelBoundary>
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
  const cleanup = useRef<() => void>(undefined)
  const ready = (e: DockviewReadyEvent) => {
    api.current = e.api
    // Native browser views sit above the page and would hide drop targets.
    // Dropping a tab outside every Vector window opens it in a new window.
    let dragged: IDockviewPanel | undefined
    const dragEnd = (ev: DragEvent) => {
      suspendViews('drag', false)
      const panel = dragged
      dragged = undefined
      if (!panel || ev.dataTransfer?.dropEffect !== 'none') return
      const outside = (w: Window) =>
        ev.screenX < w.screenX ||
        ev.screenY < w.screenY ||
        ev.screenX > w.screenX + w.outerWidth ||
        ev.screenY > w.screenY + w.outerHeight
      const windows = [window, ...e.api.getPopouts().map((p) => p.window)]
      if (windows.every(outside) && e.api.getPanel(panel.id)) popOut(e.api, panel, { x: ev.screenX, y: ev.screenY })
    }
    // Tabs can be dragged from the main window or from a workspace window.
    window.addEventListener('dragend', dragEnd, true)
    cleanup.current = () => window.removeEventListener('dragend', dragEnd, true)
    e.api.onWillDragPanel((d) => {
      dragged = d.panel
      suspendViews('drag', true)
    })
    e.api.onWillDragGroup(() => suspendViews('drag', true))
    e.api.onDidDrop(() => {
      dragged = undefined
      suspendViews('drag', false)
    })
    e.api.onDidAddPopoutGroup((p) => {
      p.window.addEventListener('dragend', dragEnd, true)
      save()
    })
    e.api.onDidRemovePopoutGroup(save)
    const saved = localStorage.getItem(key(project.id))
    try {
      if (!saved) throw Error()
      e.api.fromJSON(JSON.parse(saved))
      if (!e.api.panels.length) throw Error()
    } catch {
      defaultLayout(e.api)
    }
    e.api.onDidLayoutChange(save)
    handle({
      open: (kind, state) => openPanel(e.api, kind, state),
      reset: () => {
        localStorage.removeItem(key(project.id))
        defaultLayout(e.api)
      },
    })
  }
  useEffect(
    () => () => {
      cleanup.current?.()
      handle(null)
    },
    [],
  )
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
          popoutUrl={popoutUrl}
          rightHeaderActionsComponent={GroupActions}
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
    ...(k.commands && { commands: describeCommands(k.commands) }),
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
    if (k && !kindEnabled(k.kind))
      throw Error(`Panel ${panel.id} belongs to the ${moduleForPanel(k.kind)?.title} module, which is turned off.`)
    const command = k?.commands?.[request.name]
    if (!k || !command)
      throw Error(
        'Panel ' + request.panel + ' has no command ' + request.name + '. Commands: ' +
          (Object.keys(k?.commands ?? {}).join(', ') || 'none'),
      )
    const parsed = command.args.safeParse(request.args ?? {})
    if (!parsed.success) throw Error('Invalid arguments: ' + z.prettifyError(parsed.error))
    if (request.check)
      return reply({
        effect: command.effect,
        title: k.title,
        ...(command.main && {
          main: {
            kind: k.kind,
            args: { ...k.mainArgs?.((panel.params as Params).state), ...(parsed.data as object) },
          },
        }),
      })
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

