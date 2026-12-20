// Updates from GitHub Releases (electron-updater).
//
// The installed app checks https://github.com/Proto-Zach/vector-harness
// releases shortly after start and every few hours, downloads a newer
// Vector-Setup in the background and installs it when Vector quits, or right
// away when the user picks Restart. The release workflow
// (.github/workflows/release.yml) publishes the installer with the latest.yml
// and .blockmap files that the updater reads. Development checkouts and
// isolated test windows never check.

import { dialog, type BrowserWindow } from 'electron'
import electronUpdater from 'electron-updater'

const { autoUpdater } = electronUpdater

export type UpdateState = {
  enabled: boolean
  status: 'idle' | 'checking' | 'downloading' | 'ready' | 'current' | 'error'
  version?: string
  progress?: number
  error?: string
  checkedAt?: number
}

const EVERY = 4 * 3600_000

export class Updater {
  state: UpdateState
  private asked = false
  private timer?: ReturnType<typeof setInterval>

  constructor(
    private window: () => BrowserWindow | undefined,
    // Quits the way the app normally does (asks about running work), then installs.
    private restart: () => void,
    enabled: boolean,
  ) {
    this.state = { enabled, status: 'idle' }
    if (!enabled) return
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.on('checking-for-update', () => this.set({ status: 'checking', error: undefined }))
    autoUpdater.on('update-not-available', () => this.set({ status: 'current', checkedAt: Date.now() }))
    autoUpdater.on('update-available', (info) =>
      this.set({ status: 'downloading', version: info.version, progress: 0, checkedAt: Date.now() }),
    )
    autoUpdater.on('download-progress', (p) => this.set({ status: 'downloading', progress: p.percent / 100 }))
    autoUpdater.on('update-downloaded', (info) => {
      this.set({ status: 'ready', version: info.version, progress: undefined })
      void this.offer()
    })
    autoUpdater.on('error', (e) =>
      this.set({
        status: 'error',
        error: String(e?.message || e)
          .split('\n')[0]
          .slice(0, 300),
      }),
    )
    setTimeout(() => void this.check(), 15_000).unref()
    this.timer = setInterval(() => void this.check(), EVERY)
    this.timer.unref()
  }

  private set(patch: Partial<UpdateState>) {
    this.state = { ...this.state, ...patch }
  }

  async check() {
    if (!this.state.enabled) throw Error('Updates are checked only in the installed app.')
    if (this.state.status === 'ready' || this.state.status === 'downloading') return this.state
    await autoUpdater.checkForUpdates().catch(() => {})
    return this.state
  }

  // Asks once per downloaded version; Later installs it when Vector quits.
  private async offer() {
    if (this.asked) return
    this.asked = true
    const win = this.window()
    const options = {
      type: 'info' as const,
      message: `Vector ${this.state.version} is ready to install`,
      detail: 'Restart now to update, or keep working and it installs the next time Vector quits.',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
    }
    const { response } =
      win && !win.isDestroyed() && win.isVisible()
        ? await dialog.showMessageBox(win, options)
        : await dialog.showMessageBox(options)
    if (response === 0) this.restart()
  }

  install() {
    if (this.state.status !== 'ready') throw Error('No update is ready yet.')
    this.restart()
  }

  // Called by the app's quit path once its cleanup is done.
  quitAndInstall() {
    autoUpdater.quitAndInstall(true, true)
  }

  dispose() {
    clearInterval(this.timer)
  }
}

