import { createRoot } from 'react-dom/client'
import { connectBrowser } from './web-client.js'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import {
  BookOpen,
  Boxes,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock3,
  Ellipsis,
  FolderOpen,
  Globe,
  Library,
  List,
  ListFilter,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  PanelLeft,
  PanelRight,
  Plug,
  Plus,
  Search,
  Server,
  Settings,
  ShieldCheck,
  SquareStack,
  Terminal,
  Users,
  X,
} from 'lucide-react'
import { APP_NAME } from './brand.js'
import { ToolsPanel } from './ToolsPanel.js'
import type { View } from './shared.js'
import { Ctx, call, errorText, Group, IconBtn, ProjectIcon, type Tab, type Modal } from './ui-base.js'
import { Chat, Threads } from './ui-chat.js'
import { ContextView, Dialogs, browser, showGuide } from './ui-dialogs.js'
import { LogOut, Smartphone } from 'lucide-react'
import { CustomView } from './ui-views.js'
import { createElement } from 'react'
import './style.css'
import { UsageSummary } from './UsagePanel.js'

const extra = [
  ['Browser', Globe],
  ['Terminal', Terminal],
  ['Servers', Server],
  ['Desktop', Monitor],
  ['Environments', SquareStack],
  ['Scheduled', Clock3],
  ['Custom view', ListFilter],
] as const
const compactLayout = matchMedia('(max-width: 839px)')
const drawerLayout = matchMedia('(max-width: 959px)')
function Logo({ size = 19 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path fill="currentColor" d="M2 8.5 30 2 18 30l-4-12L2 8.5Z" />
      <path stroke="#202020" strokeWidth="2" d="m13 19 16-16" />
    </svg>
  )
}
function App() {
  const [v, setView] = useState<View>(),
    [stream, setStream] = useState<Record<string, string>>({}),
    [toast, notice] = useState('')
  const [mod, setModal] = useState<{ name: Modal; id: string }>({ name: '', id: '' })
  const [tab, setTab] = useState<Tab>('Threads'),
    [tid, setThread] = useState(''),
    [menu, setMenu] = useState(false)
  const [tool, setTool] = useState<Tab>(),
    [side, sidebar] = useState(!drawerLayout.matches),
    [right, panel] = useState(true),
    [expanded, expand] = useState(false)
  const [compact, setCompact] = useState(compactLayout.matches),
    [drawer, setDrawer] = useState(drawerLayout.matches),
    [workspace, showWorkspace] = useState(false)
  const [sw, sideWidth] = useState<number>(
    () => Number(localStorage.getItem('sidebar')) || Math.min(292, Math.max(222, window.innerWidth * 0.164)),
  )
  const [ratio, fraction] = useState<number>(() => Number(localStorage.getItem('split')) || 0.37)
  const deck = useRef<HTMLDivElement>(null),
    plus = useRef<HTMLDivElement>(null)
  const p = v?.project,
    t = p?.threads.find((x) => x.id === tid && x !== p.threads[0])
  const dialog = (name: Modal, id = '') => {
    if (drawer) sidebar(false)
    setMenu(false)
    setModal({ name, id })
  }
  const go = (next: Tab, id?: string) => {
    if (drawer) sidebar(false)
    showWorkspace(next !== 'Threads' || id !== p?.threads[0]?.id)
    if (next === 'Threads') {
      setThread(id || '')
      if (id === p?.threads[0]?.id) expand(false)
    } else if (next !== 'Context') setTool(next)
    panel(true)
    setTab(next)
    setMenu(false)
  }
  const select = async (id: string) => {
    await call('select', { project: id })
    setThread('')
    expand(false)
    go('Threads')
    showWorkspace(false)
    setTool(undefined)
  }
  useEffect(() => {
    const resizeDrawer = () => {
      setDrawer(drawerLayout.matches)
      sidebar(!drawerLayout.matches)
    }
    const resizePanes = () => {
      setCompact(compactLayout.matches)
      panel(true)
      expand(false)
      setMenu(false)
    }
    drawerLayout.addEventListener('change', resizeDrawer)
    compactLayout.addEventListener('change', resizePanes)
    return () => {
      drawerLayout.removeEventListener('change', resizeDrawer)
      compactLayout.removeEventListener('change', resizePanes)
    }
  }, [])
  useEffect(() => {
    if (!browser || !window.visualViewport) return
    const viewport = window.visualViewport
    const update = () => {
      if (viewport.scale !== 1) return
      document.documentElement.style.setProperty('--visible-height', viewport.height + 'px')
      document.documentElement.style.setProperty('--visible-top', viewport.offsetTop + 'px')
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])
  useEffect(() => {
    document.title = APP_NAME
    let seq = 0
    const refresh = async () => {
      const s = ++seq
      const data = await call('view')
      if (s === seq) setView(data)
    }
    const unsubscribe = window.room.subscribe((evt) => {
      if (!evt) {
        void refresh()
        return
      }
      if (!evt.thread.startsWith('tool:'))
        setStream((prev) => ({
          ...prev,
          [evt.thread]: (evt.replace ? '' : prev[evt.thread] || '') + evt.text,
        }))
    })
    const failure = (e: PromiseRejectionEvent) => {
      notice(errorText(e.reason))
      e.preventDefault()
    }
    const pointer = (e: MouseEvent) => {
      if (!plus.current?.contains(e.target as Node)) setMenu(false)
    }
    window.addEventListener('unhandledrejection', failure)
    const reportFault = () => {
      void call('rendererFault').catch(() => {})
    }
    window.addEventListener('error', reportFault)
    window.addEventListener('mousedown', pointer)
    void refresh()
    return () => {
      unsubscribe()
      window.removeEventListener('unhandledrejection', failure)
      window.removeEventListener('error', reportFault)
      window.removeEventListener('mousedown', pointer)
    }
  }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (mod.name) return
      if (e.key === 'Escape') {
        setMenu(false)
        if (drawer) sidebar(false)
      }
      if (!e.ctrlKey) return
      const k = e.key.toLowerCase()
      if (k === 'k' || k === 'n' || k === 'b') {
        e.preventDefault()
        if (k === 'b') sidebar((a) => !a)
        else dialog(k === 'k' ? 'search' : 'create')
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [mod, drawer])
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => notice(''), 6500)
      return () => clearTimeout(timer)
    }
  }, [toast])
  const resize = (left: boolean) => (e: PointerEvent) => {
    e.preventDefault()
    const rect = deck.current!.getBoundingClientRect()
    const move = (e: globalThis.PointerEvent) => {
      if (left) {
        const size = Math.max(190, Math.min(340, e.clientX))
        sideWidth(size)
        localStorage.setItem('sidebar', String(size))
      } else {
        const next = Math.min(0.68, Math.max(0.28, (e.clientX - rect.x) / rect.width))
        fraction(next)
        localStorage.setItem('split', String(next))
      }
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      document.body.style.cursor = ''
    }
    document.body.style.cursor = 'ew-resize'
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up, { once: true })
  }
  if (!v)
    return (
      <div className="blank">
        <Logo size={34} />
        {toast || 'Opening ' + APP_NAME + '…'}
      </div>
    )
  const unread = v.approvals.length
  const projects = (pinned: boolean) =>
    v.projects
      .filter((s) => s.pinned === pinned)
      .map((s) => (
        <button
          key={s.id}
          title={s.root}
          className={'navrow' + (s.id === p?.id ? ' selected' : '')}
          onClick={() => select(s.id)}
        >
          <ProjectIcon id={s.id} />
          <span className="cut">{s.name}</span>
          {s.waiting > 0 && <span className="badge">{s.waiting}</span>}
        </button>
      ))
  const sideToggle = (
    <IconBtn title="Toggle sidebar (Ctrl+B)" onClick={() => sidebar(!side)}>
      <PanelLeft size={17} />
    </IconBtn>
  )
  const rightToggle = (
    <IconBtn
      title="Toggle side panel"
      onClick={() => {
        panel(!right)
        expand(false)
      }}
    >
      <PanelRight size={17} />
    </IconBtn>
  )
  const current = extra.find((a) => a[0] === tool)
  return (
    <Ctx.Provider value={{ v, p: p!, dialog, go, select, notice, stream }}>
      <div
        className={'board' + (browser ? ' web' : '') + (workspace ? ' workspace-active' : '')}
        inert={!!mod.name}
      >
        {drawer && side && (
          <button className="drawer-shade" aria-label="Close navigation" onClick={() => sidebar(false)} />
        )}
        {side && (
          <>
            <aside className="stack sidebar" style={{ width: sw }}>
              <div className="chrome">
                <div className="flex wordmark grow">
                  <Logo />
                  {APP_NAME}
                </div>
                {sideToggle}
              </div>
              <nav>
                <button className="navrow" onClick={() => dialog('create')}>
                  <Plus size={18} />
                  New project<span className="hint">Ctrl N</span>
                </button>
                <button className="navrow" onClick={() => dialog('search')}>
                  <Search size={17} />
                  Search<span className="hint">Ctrl K</span>
                </button>
                <button className="navrow" onClick={() => dialog('projects')}>
                  <Boxes size={17} />
                  Projects
                </button>
                <button className="navrow" onClick={() => dialog('library')}>
                  <Library size={17} />
                  Your library
                </button>
                <button className="navrow" onClick={() => (p ? go('Scheduled') : dialog('create'))}>
                  <Clock3 size={17} />
                  Scheduled
                </button>
                <button className="navrow" onClick={() => dialog('connections')}>
                  <Plug size={17} />
                  Connections
                </button>
                {!browser && (
                  <button className="navrow" onClick={() => call('pair')}>
                    <Smartphone size={17} />
                    Pair browser
                  </button>
                )}
              </nav>
              <div className="y-scroll sidenav">
                {projects(true).length > 0 && <Group title="Pinned">{projects(true)}</Group>}
                {projects(false).length > 0 && <Group title="Recent projects">{projects(false)}</Group>}
                {!!p && p.threads.length > 1 && (
                  <Group title="Recent threads">
                    {p.threads
                      .slice(1)
                      .reverse()
                      .slice(0, 35)
                      .map((th) => (
                        <button
                          key={th.id}
                          className={'navrow' + (t?.id === th.id && tab === 'Threads' ? ' selected' : '')}
                          onClick={() => go('Threads', th.id)}
                          title={th.title}
                        >
                          <span className="cut grow">{th.title}</span>
                          {th.state === 'Waiting on you' || th.state === 'Needs reply' ? (
                            <span className="badge">!</span>
                          ) : (
                            <MessageSquare size={14} color="#909090" />
                          )}
                        </button>
                      ))}
                  </Group>
                )}
              </div>
              <UsageSummary />
              <div className="sidefoot flex">
                <button className="grow" onClick={showGuide}>
                  <CircleHelp size={16} />
                  Guide
                </button>
                {p && (
                  <IconBtn title="Project settings" onClick={() => dialog('settings')}>
                    <Settings size={16} />
                  </IconBtn>
                )}
                {browser && (
                  <button onClick={() => call('logout')}>
                    <LogOut size={15} />
                    Sign out
                  </button>
                )}
              </div>
            </aside>
            {!drawer && <div className="sash" onPointerDown={resize(true)} />}
          </>
        )}
        <main className="grow stack" inert={drawer && side}>
          <div className="chrome" id="mainbar">
            {(!side || drawer) && sideToggle}
            {compact && p ? (
              <div role="group" aria-label="Project panes" className="pane-switch">
                <button
                  aria-pressed={!workspace}
                  onClick={() => {
                    showWorkspace(false)
                    setMenu(false)
                  }}
                >
                  Coordinator
                </button>
                <button aria-pressed={workspace} onClick={() => showWorkspace(true)}>
                  Workspace
                </button>
              </div>
            ) : (
              <>
                {!side && (
                  <>
                    {!browser && (
                      <IconBtn title="New project" onClick={() => dialog('create')}>
                        <Plus size={17} />
                      </IconBtn>
                    )}
                    <IconBtn title="Search" onClick={() => dialog('search')}>
                      <Search size={16} />
                    </IconBtn>
                    <span className="identity">{APP_NAME}</span>
                  </>
                )}
                <span className="grow" />
              </>
            )}
            {(!side || drawer) && (
              <IconBtn title="Connections" onClick={() => dialog('connections')}>
                <Plug size={16} />
              </IconBtn>
            )}
          </div>
          {unread > 0 && (
            <button className="review" onClick={() => dialog('approval')}>
              <ShieldCheck size={16} />
              <span className="grow cut">
                Waiting on you · {unread} {unread === 1 ? 'request' : 'requests'} · {v.approvals[0].title}
              </span>
              Review
              <ChevronRight size={15} />
            </button>
          )}
          {!p ? (
            <div className="blank" style={{ minHeight: 0, flex: 1 }}>
              <div className="brand">
                <Logo size={50} />
              </div>
              <h1>Welcome to {APP_NAME}</h1>
              <div className="tagline">
                <b>V</b>irtual <b>E</b>ngineering <b>C</b>ompanion for <b>T</b>ask <b>O</b>ptimization and{' '}
                <b>R</b>esearch
              </div>
              <p>
                {browser
                  ? 'Choose a project from the sidebar or create one in Vector on your PC.'
                  : 'Open a project folder to start a conversation, bring agents together, and follow their work.'}
              </p>
              <div className="options">
                {browser ? (
                  <button className="primary" onClick={() => dialog('projects')}>
                    <Boxes size={17} />
                    Projects
                  </button>
                ) : (
                  <button className="primary" onClick={() => dialog('create')}>
                    <FolderOpen size={17} />
                    New project
                  </button>
                )}
                <button className="secondary" onClick={showGuide}>
                  Read the guide
                </button>
              </div>
            </div>
          ) : (
            <div key={p.id} className="deck" ref={deck}>
              {!expanded && (
                <section
                  className="pane coordinator"
                  style={
                    right
                      ? {
                          width: ratio * 100 + '%',
                          minWidth: 'min(355px,48%)',
                          maxWidth: 'calc(100% - 345px)',
                        }
                      : { flex: 1 }
                  }
                >
                  <div className="head">
                    <ProjectIcon id={p.id} box />
                    <button className="name" onClick={() => dialog('settings')} title="Project settings">
                      <span className="cut">{p.name}</span>
                      <Ellipsis size={15} />
                    </button>
                    <span className="grow" />
                    <IconBtn title="Project team" onClick={() => dialog('team')}>
                      <Users size={17} />
                    </IconBtn>
                    <IconBtn title="Project settings" onClick={() => dialog('settings')}>
                      <Settings size={18} />
                    </IconBtn>
                    {!right && rightToggle}
                  </div>
                  <Chat key={p.threads[0].id} t={p.threads[0]} lead />
                </section>
              )}
              {right && (
                <>
                  {!expanded && !compact && <div className="sash" onPointerDown={resize(false)} />}
                  <section className="pane grow workpane">
                    <div className="head">
                      <div className="flex tabs">
                        <button
                          className={'tab' + (tab === 'Threads' ? ' chosen' : '')}
                          aria-label="Threads"
                          title="Threads"
                          onClick={() => go('Threads')}
                        >
                          <List size={17} />
                          <span>Threads</span>
                          {p.threads.some((a) => a.state === 'Working') && (
                            <span className="badge">
                              {p.threads.filter((a) => a.state === 'Working').length}
                            </span>
                          )}
                        </button>
                        <button
                          className={'tab' + (tab === 'Context' ? ' chosen' : '')}
                          aria-label="Context"
                          title="Context"
                          onClick={() => go('Context')}
                        >
                          <BookOpen size={17} />
                          <span>Context</span>
                        </button>
                        {current && (
                          <button
                            className={'tab' + (tab === tool ? ' chosen' : '')}
                            aria-label={current[0]}
                            title={current[0]}
                            onClick={() => go(current[0])}
                          >
                            {createElement(current[1], { size: 17 })}
                            <span>{current[0]}</span>
                          </button>
                        )}
                      </div>
                      <div ref={plus} className="popwrap">
                        <IconBtn title="New tab" selected={menu} onClick={() => setMenu(!menu)}>
                          <Plus size={19} />
                        </IconBtn>
                        {menu && (
                          <div className="popover">
                            {extra.map(([n, Icon]) => (
                              <button key={n} onClick={() => go(n)}>
                                <Icon size={16} />
                                {n === 'Scheduled' ? 'Scheduled tasks' : n}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <span className="grow" />
                      {!compact && (
                        <>
                          <IconBtn title={expanded ? 'Restore' : 'Expand'} onClick={() => expand(!expanded)}>
                            {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                          </IconBtn>
                          {rightToggle}
                        </>
                      )}
                    </div>
                    {tab === 'Threads' ? (
                      t ? (
                        <>
                          <div className="subhead">
                            <IconBtn title="Back to threads" onClick={() => go('Threads')}>
                              <ChevronLeft size={18} />
                            </IconBtn>
                            <span className="cut grow">{t.title}</span>
                            <IconBtn title="New thread" onClick={() => dialog('newThread')}>
                              <Plus size={16} />
                            </IconBtn>
                          </div>
                          <Chat key={t.id} t={t} />
                        </>
                      ) : (
                        <Threads />
                      )
                    ) : tab === 'Context' ? (
                      <ContextView />
                    ) : tab === 'Custom view' ? (
                      <CustomView key={p.id} />
                    ) : (
                      <ToolsPanel tab={tab} project={p} view={v} />
                    )}
                  </section>
                </>
              )}
            </div>
          )}
        </main>
      </div>
      <Dialogs key={mod.name + mod.id} modal={mod.name} id={mod.id} />
      {toast && (
        <div className="toast flex" role="alert">
          <span>{toast}</span>
          <IconBtn title="Dismiss" onClick={() => notice('')}>
            <X size={15} />
          </IconBtn>
        </div>
      )}
    </Ctx.Provider>
  )
}
if (browser) await connectBrowser()
createRoot(document.getElementById('root')!).render(<App />)
