// The main-process side of the workspace: live browser panels and the bridge
// that lets agents reach panels in the window.
//
// Browser panels are WebContentsViews layered over the window. The renderer
// keeps a placeholder element in the panel and reports its rectangle; this
// file moves the view to match. Views always sit above the page, so the
// renderer hides them while a dialog or menu is open.

import { WebContentsView, session, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Live } from './shared.js'
import type { PanelAsk, PanelReply, PanelRequest } from './panels/contract.js'
import { isWeb, mayNavigate, mayShareText, normalize, resolveLoad } from './browser-address.js'

type Rect = { x: number; y: number; width: number; height: number }
type Entry = { view: WebContentsView; project: string; rect?: Rect; visible: boolean; host: BrowserWindow }

export class PanelHost {
  private views = new Map<string, Entry>()
  private suspended = false
  private pending = new Map<string, { done: (r: PanelReply) => void; timer: NodeJS.Timeout }>()
  // Workspace windows by the name dockview gave them (window.name in the page).
  private popouts = new Map<string, BrowserWindow>()
  constructor(
    private win: BrowserWindow,
    private notify: (e: Live) => void,
    // The project shown in the window. Agents can only reach its panels.
    private selected: () => string,
    // Vector's own guide (a file: URL), opened with the address vector:guide.
    private guide = '',
  ) {}

  // One persistent profile per project, separate from Vector's own session
  // and from the agent's automation browser.
  private session(project: string) {
    const s = session.fromPartition('persist:vector-panel-' + project.replace(/[^\w-]/g, ''))
    s.setPermissionRequestHandler((_w, _p, done) => done(false))
    s.setPermissionCheckHandler(() => false)
    s.on('will-download', (e) => e.preventDefault())
    return s
  }

  addWindow(name: string, child: BrowserWindow) {
    this.popouts.set(name, child)
    child.on('closed', () => {
      if (this.popouts.get(name) === child) this.popouts.delete(name)
      // Views shown in it go back to the main window until the panel reports in.
      for (const entry of this.views.values()) if (entry.host === child) this.move(entry, this.win)
    })
  }
  windows() {
    return [...this.popouts.values()].filter((w) => !w.isDestroyed())
  }
  private move(entry: Entry, host: BrowserWindow) {
    if (entry.host === host) return
    if (!entry.host.isDestroyed()) entry.host.contentView.removeChildView(entry.view)
    entry.host = host
    entry.visible = false
    host.contentView.addChildView(entry.view)
    entry.view.setVisible(false)
  }

  private create(id: string, project: string) {
    const view = new WebContentsView({
      // plugins: Chromium's built-in PDF viewer, for PDFs on the web and on disk.
      webPreferences: {
        session: this.session(project),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        plugins: true,
      },
    })
    const wc = view.webContents
    const report = () => {
      if (wc.isDestroyed()) return
      this.notify({
        thread: 'browser:' + id,
        text: JSON.stringify({
          url: wc.getURL(),
          title: wc.getTitle(),
          loading: wc.isLoading(),
          back: wc.navigationHistory.canGoBack(),
          forward: wc.navigationHistory.canGoForward(),
        }),
        replace: true,
      })
    }
    // Pop-ups open in the same panel, web pages only: the opener may be a web
    // frame inside a local page. Links may go from a local page to a local file.
    wc.setWindowOpenHandler(({ url }) => {
      if (isWeb(url)) void wc.loadURL(url)
      return { action: 'deny' }
    })
    wc.on('will-navigate', (e, url) => {
      if (!mayNavigate(wc.getURL(), url)) e.preventDefault()
    })
    wc.on('will-redirect', (e, url) => {
      if (!isWeb(url)) e.preventDefault()
    })
    for (const event of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading'] as const)
      wc.on(event as any, report)
    const entry: Entry = { view, project, visible: false, host: this.win }
    this.views.set(id, entry)
    this.win.contentView.addChildView(view)
    view.setVisible(false)
    return entry
  }

  private place(entry: Entry) {
    const show = entry.visible && !this.suspended && !!entry.rect && entry.rect.width > 4 && entry.rect.height > 4
    if (entry.rect) {
      const r = entry.rect
      entry.view.setBounds({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) })
    }
    entry.view.setVisible(show)
  }

  // The renderer's requests for browser panels (route op 'browserView').
  async browser(d: any, project: string) {
    const id = String(d.id || '')
    if (d.action === 'suspend') {
      this.suspended = !!d.hidden
      for (const entry of this.views.values()) this.place(entry)
      return
    }
    if (!/^[\w-]{1,80}$/.test(id)) throw Error('Invalid panel id.')
    let entry = this.views.get(id)
    if (d.action === 'close') {
      if (entry) this.destroy(id, entry)
      return
    }
    if (entry && entry.project !== project) {
      this.destroy(id, entry)
      entry = undefined
    }
    entry ??= this.create(id, project)
    const wc = entry.view.webContents
    switch (d.action) {
      case 'bounds': {
        // The panel's window: '' is the main window, otherwise a popout's name.
        const host = (d.window && this.popouts.get(String(d.window))) || this.win
        if (!host.isDestroyed()) this.move(entry, host)
        entry.rect = d.rect
        entry.visible = !!d.visible
        this.place(entry)
        return
      }
      case 'load': {
        // Only the address bar and Vector itself may open local files.
        const raw = String(d.url || '').trim()
        // The guide is Vector's own page, so anyone may open it (a restored
        // panel reloads it by its file: URL).
        const guide = this.guide && (raw === 'vector:guide' || normalize(raw) === this.guide)
        const target = guide ? { url: this.guide } : resolveLoad(raw, d.source === 'user' ? 'user' : 'agent')
        if ('error' in target) throw Error(target.error)
        await wc.loadURL(target.url).catch((e) => {
          // An aborted load (the user navigated again) is not an error.
          if (!String(e?.message).includes('ERR_ABORTED')) throw e
        })
        return
      }
      case 'back':
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
        return
      case 'forward':
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
        return
      case 'reload':
        wc.reload()
        return
      case 'stop':
        wc.stop()
        return
      case 'text':
        // Readable page text, for the browser panel's agent commands.
        // The page reports its own address with its text, so a local file that
        // finished loading after the first check is still refused.
        const local = 'This panel shows a local file. Use the read tool for project files.'
        if (!mayShareText(wc.getURL())) throw Error(local)
        const page = await wc.executeJavaScript(
          '({ href: location.href, text: document.body ? document.body.innerText.slice(0, 20000) : "" })',
          false,
        )
        if (!mayShareText(String(page?.href || '')) || !mayShareText(wc.getURL())) throw Error(local)
        return String(page?.text ?? '')
      default:
        throw Error('Unknown browser panel action.')
    }
  }

  private destroy(id: string, entry: Entry) {
    this.views.delete(id)
    if (!entry.host.isDestroyed()) entry.host.contentView.removeChildView(entry.view)
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close()
  }

  // Agents: send a request to the window and wait for its reply.
  ask: (project: string, request: PanelAsk) => Promise<unknown> = (project, request) => {
    if (this.win.isDestroyed() || !this.win.isVisible())
      return Promise.reject(Error('Open the Vector window to use panels.'))
    if (project !== this.selected())
      return Promise.reject(Error('This project is not open in the Vector window. Ask the user to select it.'))
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      // Commands can run real work (a build, a slice, a compile); checks, lists
      // and opens only touch the screen.
      const long = request.op === 'command' && !request.check
      const timer = setTimeout(
        () => {
          this.pending.delete(id)
          reject(Error(long ? 'The panel command did not finish within 10 minutes.' : 'The workspace did not answer.'))
        },
        long ? 10 * 60_000 : 20_000,
      )
      this.pending.set(id, {
        timer,
        done: (r) => (r.ok ? resolve(r.value) : reject(Error(r.error || 'Panel request failed.'))),
      })
      this.win.webContents.send('panel', { ...request, id, project } satisfies PanelRequest)
    })
  }

  reply(r: PanelReply) {
    const waiting = this.pending.get(String(r?.id))
    if (!waiting) return
    clearTimeout(waiting.timer)
    this.pending.delete(r.id)
    waiting.done(r)
  }

  dispose() {
    for (const [id, entry] of this.views) this.destroy(id, entry)
    for (const w of this.windows()) w.destroy()
    for (const { timer, done } of this.pending.values()) {
      clearTimeout(timer)
      done({ id: '', ok: false, error: 'Vector is closing.' })
    }
    this.pending.clear()
  }
}
