// The self-care site's own pages in the desktop window, signed in like any browser. They are the pages
// the phone shows, so to-dos, notes and everything else are the same data and need no syncing here.
//
// Like a browser panel (panel-host.ts) this is a WebContentsView over the window: the renderer
// (life/SitePages.tsx) reports where it goes. It has a profile of its own, which agents can't reach and
// which keeps this PC's theme apart from the phone's.
import { WebContentsView, session, shell, type BrowserWindow } from 'electron'
import type { Live } from './shared.js'
import { going, sitePath } from './site-link.js'

const partition = 'persist:vector-site'
// The window draws the same menu for every area, Work and Learn too.
const css = '.site-bar{display:none!important}.life-main{padding-bottom:40px!important}'

export type SiteStatus = {
  url: string
  loading: boolean
  back: boolean
  // Why the page could not be loaded.
  failed?: string
  // The page asked for one of Vector's own spaces.
  space?: 'work' | 'learn'
}

export class SiteView {
  private view?: WebContentsView
  private site = ''
  private homes = new Set<string>()
  private failed?: string
  private shown = false
  constructor(
    private win: BrowserWindow,
    private notify: (e: Live) => void,
    // The address Vector is connected to, or nothing.
    private connected: () => string,
  ) {}

  private report(space?: 'work' | 'learn') {
    const wc = this.view?.webContents
    if (!wc || wc.isDestroyed()) return
    const status: SiteStatus = {
      url: wc.getURL(),
      loading: wc.isLoading(),
      back: wc.navigationHistory.canGoBack(),
      ...(this.failed && { failed: this.failed }),
      ...(space && { space }),
    }
    this.notify({ thread: 'browser:site', text: JSON.stringify(status), replace: true })
  }

  private create() {
    const profile = session.fromPartition(partition)
    // Copy buttons. Nothing else is needed.
    const mayCopy = (permission: string, url: string) =>
      permission === 'clipboard-sanitized-write' && this.isHome(url)
    profile.setPermissionRequestHandler((_w, permission, done, details) =>
      done(mayCopy(permission, details.requestingUrl)),
    )
    profile.setPermissionCheckHandler((_w, permission, origin) => mayCopy(permission, origin))
    const view = new WebContentsView({
      webPreferences: { session: profile, sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    const wc = view.webContents
    view.setBackgroundColor('#191b1d')
    // Returns whether the page may go there by itself.
    const follow = (url: string) => {
      const way = going(url, wc.getURL(), this.homes)
      if (way === 'work' || way === 'learn') this.report(way)
      if (way === 'outside') void shell.openExternal(url)
      return way === 'here'
    }
    wc.setWindowOpenHandler(({ url }) => {
      if (follow(url)) void this.load(url)
      return { action: 'deny' }
    })
    wc.on('will-navigate', (e, url) => {
      if (!follow(url)) e.preventDefault()
    })
    wc.on('will-redirect', (e, url, _inPlace, isMainFrame) => {
      if (!isMainFrame) return
      // The site's older address leads to its present one. Its redirects to a service connect it.
      if (going(url, '', this.homes) === 'no') e.preventDefault()
    })
    wc.on('did-start-navigation', (e) => {
      if (e.isMainFrame && !e.isSameDocument) this.failed = undefined
    })
    wc.on('dom-ready', () => {
      if (this.isHome(wc.getURL())) void wc.insertCSS(css).catch(() => {})
    })
    wc.on('did-fail-load', (_e, code, _text, _url, isMainFrame) => {
      // -3: another page was opened meanwhile.
      if (!isMainFrame || code === -3) return
      this.failed = 'Your site can’t be reached. Check the internet connection.'
      this.report()
    })
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return
      this.failed = 'The page stopped working.'
      this.report()
    })
    wc.on('did-navigate', () => this.report())
    wc.on('did-navigate-in-page', () => this.report())
    wc.on('did-start-loading', () => this.report())
    wc.on('did-stop-loading', () => this.report())
    this.win.contentView.addChildView(view)
    view.setVisible(false)
    return view
  }
  private isHome(url: string) {
    try {
      return this.homes.has(new URL(url).origin)
    } catch {
      return false
    }
  }

  private async load(url: string) {
    await this.view?.webContents.loadURL(url).catch(() => {
      // did-fail-load reports it.
    })
  }

  // The renderer's requests (route op 'siteView').
  async handle(d: any) {
    const site = this.connected()
    if (site !== this.site) {
      this.close()
      this.site = site
      this.homes = new Set(site ? [site] : [])
    }
    if (!site) return
    const wc = (this.view ??= this.create()).webContents
    switch (d.action) {
      case 'open': {
        const path = sitePath(d.path)
        if (!path) throw Error('That is not a page of your site.')
        // The window asks for the first page when it starts, which must not replace one that is open.
        if (d.first && wc.getURL()) return this.report()
        if (!wc.getURL() || this.failed) {
          await this.load(site + path)
          // Where its address leads, such as from an older one to the present one, is the site too.
          const landed = wc.getURL()
          if (!this.failed && landed.startsWith('https:')) this.homes.add(new URL(landed).origin)
          return
        }
        // Its own menu moves between pages without loading everything again.
        const clicked =
          this.isHome(wc.getURL()) &&
          (await wc
            .executeJavaScript(
              `(() => { const a = document.querySelector('.site-bar a[href=${JSON.stringify(path)}]'); a?.click(); return !!a })()`,
            )
            .catch(() => false))
        if (!clicked) await this.load((this.isHome(wc.getURL()) ? new URL(wc.getURL()).origin : site) + path)
        return
      }
      case 'bounds': {
        const { x, y, width, height } = d.rect
        this.view.setBounds({
          x: Math.round(x),
          y: Math.round(y),
          width: Math.round(width),
          height: Math.round(height),
        })
        const show = !!d.visible && width > 4 && height > 4
        if (show === this.shown) return
        this.shown = show
        this.view.setVisible(show)
        if (show) wc.focus()
        else this.win.webContents.focus()
        return
      }
      case 'back':
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
        return
      case 'reload':
        if (!this.failed) wc.reload()
        else await this.load(wc.getURL() || site)
        return
      case 'status':
        this.report()
        return
      case 'look':
        // The colors chosen on the site's Themes page in this window.
        if (!this.isHome(wc.getURL())) return null
        return wc.executeJavaScript(`localStorage.getItem('vector.look.vars')`).catch(() => null)
      default:
        throw Error('Unknown site action.')
    }
  }

  /** Signs out of the site here, when Vector is disconnected from it. */
  async forget() {
    this.close()
    this.site = ''
    await session.fromPartition(partition).clearStorageData()
  }

  close() {
    const view = this.view
    this.view = undefined
    this.shown = false
    this.failed = undefined
    if (!view) return
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }
}
