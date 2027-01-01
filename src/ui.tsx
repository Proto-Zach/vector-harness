import { createRoot } from 'react-dom/client'
import { connectBrowser } from './web-client.js'
import { goEvent, onSite, siteArea } from './site.js'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import {
  ALargeSmall,
  GraduationCap,
  Boxes,
  Puzzle,
  CircleHelp,
  Clock3,
  Ellipsis,
  FolderOpen,
  LayoutGrid,
  Library,
  Maximize2,
  MessageSquare,
  Minimize2,
  PanelLeft,
  PanelRight,
  Plug,
  Plus,
  Search,
  Settings,
  SquareKanban,
  Users,
  X,
} from 'lucide-react'
import { APP_NAME } from './brand.js'
import { Workspace, WorkspaceCtx, suspendViews, type WorkspaceHandle } from './panels/workspace.js'
import { panelKinds } from './panels/registry.js'
import { useModules } from './modules/client.js'
import { SetupWizard } from './ModulesUI.js'
import type { View } from './shared.js'
import {
  Ctx,
  call,
  errorText,
  Group,
  IconBtn,
  Logo,
  ProjectIcon,
  savedSpace,
  saveSpace,
  spaces,
  SpaceSwitch,
  type Space,
  type Tab,
  type Modal,
} from './ui-base.js'
import { teachEvent } from './learn/teach.js'
import { LearnMain, LearnSidebar, useLearn } from './learn/LearnUI.js'
import { LifeMain, LifeSidebar, useLife } from './life/LifeUI.js'
import { SiteButtons, useSite } from './life/SitePages.js'
import { AreaBar } from './SiteBar.js'
import { Chat } from './ui-chat.js'
import { Dialogs, browser, onGuide, showGuide } from './ui-dialogs.js'
import { LogOut, Smartphone } from 'lucide-react'
import { startFont } from './font.js'
import './fonts.css'
import './style.css'
import { UsageSummary } from './UsagePanel.js'
import { FeedbackLauncher } from './FeedbackUI.js'
import { recordView } from './feedback/capture.js'
import { TABS_KEY, closeTab, liveTabs, openTab, parseTabs } from './project-tabs.js'

// The workspace panel each old tab name opens.
const tabKinds: Record<Tab, string> = {
  Threads: 'threads',
  Context: 'context',
  Browser: 'agent-browser',
  Terminal: 'terminal',
  Servers: 'servers',
  Desktop: 'desktop',
  Environments: 'environments',
  Scheduled: 'scheduled',
  Board: 'board',
  'Custom view': 'custom-view',
}
// Short touch screens (phones in landscape) get the one-pane layout too.
// Keep these queries identical to the matching @media rules in src/*.css.
const shortTouch = '(max-height: 500px) and (pointer: coarse)'
const compactLayout = matchMedia('(max-width: 839px), ' + shortTouch)
const drawerLayout = matchMedia('(max-width: 959px), ' + shortTouch)
function App() {
  const [v, setView] = useState<View>(),
    [stream, setStream] = useState<Record<string, string>>({}),
    [toast, notice] = useState('')
  const [mod, setModal] = useState<{ name: Modal; id: string }>({ name: '', id: '' })
  const [tab, setTab] = useState<Tab>('Threads'),
    [tid, setThread] = useState(''),
    [menu, setMenu] = useState(false)
  const [side, sidebar] = useState(!drawerLayout.matches),
    [right, panel] = useState(true),
    [expanded, expand] = useState(false)
  const [compact, setCompact] = useState(compactLayout.matches),
    [drawer, setDrawer] = useState(drawerLayout.matches),
    [workspace, showWorkspace] = useState(false),
    [feedback, showFeedback] = useState(false)
  const [sw, sideWidth] = useState<number>(
    () => Number(localStorage.getItem('sidebar')) || Math.min(292, Math.max(222, window.innerWidth * 0.164)),
  )
  const [ratio, fraction] = useState<number>(() => Number(localStorage.getItem('split')) || 0.37)
  const [openTabs, setTabs] = useState<string[]>(() => parseTabs(localStorage.getItem(TABS_KEY)))
  const deck = useRef<HTMLDivElement>(null),
    plus = useRef<HTMLDivElement>(null),
    dock = useRef<WorkspaceHandle | null>(null),
    queued = useRef<{ kind: string; state?: { url: string } } | null>(null)
  const [space, setSpace] = useState<Space>(savedSpace)
  const working = space === 'work'
  const learn = useLearn(space === 'learn')
  const life = useLife(space === 'life')
  const switchSpace = (next: Space) => {
    // Life is the site's own Today, which also works while this PC is off.
    if (onSite && next === 'life') return location.assign('/')
    saveSpace(next)
    setMenu(false)
    setSpace(next)
  }
  const mods = useModules(),
    [wizard, setWizard] = useState<boolean>()
  const site = useSite(life.state, space, switchSpace)
  // Room for the site's menu, which the desktop app has under every space.
  const bar = site.on && !!v && wizard === false
  useEffect(() => {
    if (!browser) document.documentElement.classList.toggle('with-site-bar', bar)
  }, [bar])
  // The site's menu under the page (SiteBar.tsx), and going back.
  useEffect(() => {
    if (!onSite) return
    const go = (event: Event) => {
      event.preventDefault()
      setModal({ name: '', id: '' })
      if (drawer) sidebar(false)
      switchSpace((event as CustomEvent<Space>).detail)
    }
    const back = () => setSpace(siteArea())
    window.addEventListener(goEvent, go)
    window.addEventListener('popstate', back)
    return () => {
      window.removeEventListener(goEvent, go)
      window.removeEventListener('popstate', back)
    }
  }, [drawer])
  // "Teach me this" on a Work reply. useLearn opens the start view itself.
  useEffect(() => {
    const teach = () => {
      setModal({ name: '', id: '' })
      switchSpace('learn')
    }
    window.addEventListener(teachEvent, teach)
    return () => window.removeEventListener(teachEvent, teach)
  }, [])
  useEffect(() => {
    if (mods && wizard === undefined) setWizard(!mods.setupDone && !browser)
  }, [mods, wizard])
  useEffect(() => {
    const open = () => dialog('modules')
    window.addEventListener('vector:modules', open)
    return () => window.removeEventListener('vector:modules', open)
  })
  const p = v?.project,
    t = p?.threads.find((x) => x.id === tid && x !== p.threads[0])
  const dialog = (name: Modal, id = '') => {
    if (drawer) sidebar(false)
    setMenu(false)
    setModal({ name, id })
  }
  const go = (next: Tab, id?: string) => {
    // Anything that opens Work content (search, an approval) leaves the other spaces.
    if (!working) switchSpace('work')
    if (drawer) sidebar(false)
    showWorkspace(next !== 'Threads' || id !== p?.threads[0]?.id)
    if (next === 'Threads') {
      setThread(id || '')
      if (id === p?.threads[0]?.id) expand(false)
    }
    // The workspace may not be mounted yet (pane hidden or just switching
    // projects); it opens the queued panel when it is ready.
    if (dock.current) dock.current.open(tabKinds[next])
    else queued.current = { kind: tabKinds[next] }
    panel(true)
    setTab(next)
    setMenu(false)
  }
  // The guide in a browser panel of the open project's workspace.
  const openGuide = () => {
    if (!working) switchSpace('work')
    if (drawer) sidebar(false)
    setMenu(false)
    setModal({ name: '', id: '' })
    showWorkspace(true)
    const state = { url: 'vector:guide' }
    if (dock.current) dock.current.open('browser', state)
    else queued.current = { kind: 'browser', state }
    panel(true)
  }
  useEffect(() => {
    onGuide(!browser && p ? openGuide : undefined)
    return () => onGuide(undefined)
  })
  const select = async (id: string) => {
    await call('select', { project: id })
    setThread('')
    expand(false)
    go('Threads')
    showWorkspace(false)
  }
  // Keep the open project in the tab strip and forget deleted projects.
  useEffect(() => {
    if (!v) return
    setTabs((prev) => {
      const next = openTab(
        liveTabs(
          prev,
          v.projects.map((s) => s.id),
        ),
        p?.id || '',
      )
      if (next !== prev) localStorage.setItem(TABS_KEY, JSON.stringify(next))
      return next
    })
  }, [v, p?.id])
  const dropTab = (id: string) => {
    const { tabs, next } = closeTab(openTabs, id, p?.id)
    localStorage.setItem(TABS_KEY, JSON.stringify(tabs))
    setTabs(tabs)
    if (next) void select(next)
  }
  const attach = (h: WorkspaceHandle | null) => {
    dock.current = h
    if (h && queued.current) h.open(queued.current.kind, queued.current.state)
    queued.current = null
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
    // One view request at a time. Refresh signals that arrive meanwhile fold
    // into a single follow-up, so a slow phone link never queues stale copies.
    let running = false
    let again = false
    let failures = 0
    let disposed = false
    let retry: number | undefined
    const refresh = async () => {
      if (disposed) return
      if (running) {
        again = true
        return
      }
      running = true
      clearTimeout(retry)
      try {
        do {
          again = false
          const data = await call('view')
          if (disposed) return
          setView(data)
          failures = 0
        } while (again)
      } catch (e) {
        failures++
        if (failures === 3) notice(errorText(e))
        if (!disposed) retry = window.setTimeout(() => void refresh(), Math.min(15000, 1000 * 2 ** failures))
      } finally {
        running = false
      }
    }
    const unsubscribe = window.room.subscribe((evt) => {
      if (!evt) {
        void refresh()
        return
      }
      if (
        !evt.thread.startsWith('tool:') &&
        !evt.thread.startsWith('browser:') &&
        !evt.thread.startsWith('learn:') &&
        evt.thread !== 'life'
      )
        setStream((prev) => {
          // A command's output streams under its own key so it never reads as the agent talking.
          const key = (evt.output ? 'out:' : '') + evt.thread
          const next = { ...prev, [key]: (evt.replace ? '' : prev[key] || '') + evt.text }
          if (evt.replace && !evt.output) next['out:' + evt.thread] = ''
          return next
        })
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
      disposed = true
      clearTimeout(retry)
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
        else if (k === 'k') dialog('search')
        else if (working) dialog('create')
        // Life has nothing to create by hand.
        else if (space === 'learn') learn.open('')
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [mod, drawer, space, learn.open])
  // Browser panels are native views drawn above the page; hide them while a
  // dialog or menu would sit underneath.
  useEffect(() => {
    suspendViews('dialog', !!mod.name || feedback)
  }, [mod.name, feedback])
  useEffect(() => {
    recordView({ tab, dialog: mod.name || undefined })
  }, [tab, mod.name])
  // Work stays mounted behind the other spaces, so its native views must hide too.
  useEffect(() => {
    suspendViews('space', !working)
  }, [working])
  useEffect(() => {
    suspendViews('menu', menu)
  }, [menu])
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
  if (!v || !mods)
    return (
      <div className="blank">
        <Logo size={34} />
        {toast || 'Opening ' + APP_NAME + '…'}
      </div>
    )
  if (wizard) return <SetupWizard onDone={() => setWizard(false)} />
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
  return (
    <Ctx.Provider value={{ v, p: p!, dialog, go, select, notice, stream }}>
      <div
        className={
          'board' +
          (browser ? ' web' : '') +
          (onSite ? ' on-site' : '') +
          (site.on ? ' desktop-site' : '') +
          (workspace ? ' workspace-active' : '')
        }
        inert={!!mod.name || feedback}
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
              {!onSite && !site.on && <SpaceSwitch space={space} onChange={switchSpace} />}
              {space === 'learn' ? (
                <LearnSidebar learn={learn} onNavigate={() => drawer && sidebar(false)} />
              ) : space === 'life' ? (
                <LifeSidebar life={life} site={site} onNavigate={() => drawer && sidebar(false)} />
              ) : (
                <>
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
                    <button className="navrow" onClick={() => (p ? go('Board') : dialog('create'))}>
                      <SquareKanban size={17} />
                      Board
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
                </>
              )}
              <UsageSummary />
              <div className="sidefoot flex">
                <button className="grow" onClick={showGuide}>
                  <CircleHelp size={16} />
                  Guide
                </button>
                {!onSite && (
                  <IconBtn title="Font" onClick={() => dialog('font')}>
                    <ALargeSmall size={16} />
                  </IconBtn>
                )}
                <IconBtn title="Modules" onClick={() => dialog('modules')}>
                  <Puzzle size={16} />
                </IconBtn>
                {p && working && (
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
        <main className="grow stack board-main" inert={drawer && side}>
          <div className="chrome" id="mainbar">
            {(!side || drawer) && sideToggle}
            {space === 'life' && site.on ? (
              <>
                {life.view === 'today' && <SiteButtons site={site} />}
                <span className="grow" />
              </>
            ) : !working ? (
              <span className="identity grow">
                {onSite && (
                  <span className="area-mark">
                    <GraduationCap size={18} aria-hidden="true" />
                  </span>
                )}
                {spaces.find((s) => s.id === space)!.title}
              </span>
            ) : compact && p ? (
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
                <div role="tablist" aria-label="Open projects" className="project-tabs">
                  {openTabs.map((id) => {
                    const s = v.projects.find((x) => x.id === id)
                    if (!s) return null
                    const active = id === p?.id
                    return (
                      <div
                        key={id}
                        role="tab"
                        aria-selected={active}
                        tabIndex={0}
                        title={s.root}
                        className={'project-tab' + (active ? ' active' : '')}
                        onClick={() => !active && select(id)}
                        onKeyDown={(e) => {
                          if ((e.key === 'Enter' || e.key === ' ') && !active) {
                            e.preventDefault()
                            void select(id)
                          }
                        }}
                        onAuxClick={(e) => {
                          if (e.button === 1 && openTabs.length > 1) dropTab(id)
                        }}
                      >
                        <ProjectIcon id={id} />
                        <span className="cut">{s.name}</span>
                        {s.waiting > 0 && <span className="badge">{s.waiting}</span>}
                        {openTabs.length > 1 && (
                          <button
                            className="tab-close"
                            title="Close tab"
                            aria-label={'Close ' + s.name}
                            onClick={(e) => {
                              e.stopPropagation()
                              dropTab(id)
                            }}
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>
                    )
                  })}
                  <IconBtn title="Open project in new tab" onClick={() => dialog('projects')}>
                    <Plus size={15} />
                  </IconBtn>
                </div>
                <span className="grow" />
              </>
            )}
            {(!side || drawer) && (
              <IconBtn title="Connections" onClick={() => dialog('connections')}>
                <Plug size={16} />
              </IconBtn>
            )}
          </div>
          {space === 'learn' && <LearnMain learn={learn} compact={compact} />}
          {space === 'life' && (
            <LifeMain
              life={life}
              site={site}
              compact={compact}
              covered={!!mod.name || feedback || menu || (drawer && side)}
            />
          )}
          <div className="work-space" hidden={!working}>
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
                        <div ref={plus} className="popwrap">
                          <IconBtn title="New panel" selected={menu} onClick={() => setMenu(!menu)}>
                            <Plus size={19} />
                          </IconBtn>
                          {menu && (
                            <div className="popover panel-menu">
                              {panelKinds()
                                .filter((k) => !k.desktopOnly || !browser)
                                .map((k) => (
                                  <button
                                    key={k.kind}
                                    title={k.description}
                                    onClick={() => {
                                      setMenu(false)
                                      dock.current?.open(k.kind)
                                    }}
                                  >
                                    <k.icon size={16} />
                                    {k.title}
                                  </button>
                                ))}
                              <hr />
                              <button onClick={() => dialog('modules')}>
                                <Puzzle size={16} />
                                Modules…
                              </button>
                              <button
                                onClick={() => {
                                  setMenu(false)
                                  dock.current?.reset()
                                }}
                              >
                                <LayoutGrid size={16} />
                                Reset layout
                              </button>
                            </div>
                          )}
                        </div>
                        <span className="identity-sub">Workspace</span>
                        {p.threads.some((a) => a.state === 'Working') && (
                          <span className="badge" title="Threads working">
                            {p.threads.filter((a) => a.state === 'Working').length}
                          </span>
                        )}
                        <span className="grow" />
                        {!compact && (
                          <>
                            <IconBtn
                              title={expanded ? 'Restore' : 'Expand'}
                              onClick={() => expand(!expanded)}
                            >
                              {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                            </IconBtn>
                            {rightToggle}
                          </>
                        )}
                      </div>
                      <WorkspaceCtx.Provider
                        value={{ thread: t, back: () => go('Threads'), newThread: () => dialog('newThread') }}
                      >
                        <Workspace project={p} view={v} handle={attach} />
                      </WorkspaceCtx.Provider>
                    </section>
                  </>
                )}
              </div>
            )}
          </div>
        </main>
      </div>
      {bar && (
        <div inert={!!mod.name || feedback}>
          <AreaBar
            here={site.area}
            onGo={(event, area, href) => {
              event.preventDefault()
              if (drawer) sidebar(false)
              if (area === 'work' || area === 'learn') return switchSpace(area)
              life.show('today')
              site.open(href)
              switchSpace('life')
            }}
          />
        </div>
      )}
      <Dialogs key={mod.name + mod.id} modal={mod.name} id={mod.id} />
      {p && !mod.name && <FeedbackLauncher onModal={showFeedback} />}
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
startFont()
if (browser) await connectBrowser()
createRoot(document.getElementById('root')!).render(<App />)
