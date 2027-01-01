import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  session,
  powerMonitor,
  protocol,
  net,
  safeStorage,
} from 'electron'
import { createTray } from './tray.js'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs'
import { Engine, canRemember } from './engine.js'
import { claude, closeClaudeSessions, complete } from './providers.js'
import { resumeText } from './turn.js'
import { ProjectImporter } from './importer.js'
import { claudeProjects } from './import-claude.js'
import { codexProjects } from './import-codex.js'
import { exportProjects } from './import-export.js'
import { Store, project, thread, read, listFiles } from './store.js'
import { Tools } from './tools.js'
import './services/pcb.js'
import { Scheduler } from './schedule.js'
import { environment } from './environments.js'
import { APP_NAME } from './brand.js'
import { Web, endpoint } from './web.js'
import { Door, Funnel } from './door.js'
import { inbox } from './inbox.js'
import { execFile } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { maxActiveChats, resumePoint, type Project } from './shared.js'
import './services/cad.js'
import { PanelHost } from './panel-host.js'
import { SiteView } from './site-view.js'
import { callService, disposeServices } from './services.js'
import { Modules } from './modules.js'
import { Updater } from './updater.js'
import { appPaths, packaged, unpacked } from './app-paths.js'
import { setLatexDataDir } from './services/latex.js'
import './services/printer.js'
import './services/slicer.js'
import './services/dictation.js'
import { Learn } from './learn/service.js'
import { learnOps } from './learn/types.js'
import { Life } from './life/service.js'
import { handlers } from './life/jobs.js'
import { lifeDesktopOps, lifeOps } from './life/types.js'
import { allowMicrophone } from './media-permission.js'

const home = fileURLToPath(new URL('..', import.meta.url))
// The window loads the app from vector://app/ instead of file://. A real
// origin lets workspace windows (popout.html) be same-origin with the app,
// which dockview requires, and keeps the page away from the rest of the disk.
const appOrigin = 'vector://app'
const appPage = appOrigin + '/index.html'
protocol.registerSchemesAsPrivileged([
  { scheme: 'vector', privileges: { standard: true, secure: true, supportFetchAPI: true } },
])
function serveApp() {
  const dist = path.join(home, 'dist')
  protocol.handle('vector', (req) => {
    const url = new URL(req.url)
    const file = path.normalize(path.join(dist, decodeURIComponent(url.pathname)))
    if (url.host !== 'app' || !file.startsWith(dist + path.sep))
      return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(file).href)
  })
}
app.setName(APP_NAME)
app.setAppUserModelId('local.vector.workbench')
const dataDir = app.getPath('userData')
appPaths.data = dataDir
appPaths.resources = process.resourcesPath
appPaths.exe = process.execPath
let modules: Modules
let updater: Updater
let installUpdate = false
setLatexDataDir(dataDir)
const manual = new Map<string, AbortController>()
const isolated = app.commandLine.hasSwitch('user-data-dir')
const background = process.argv.includes('--background')
let web: Web, tray: ReturnType<typeof createTray>
let panels: PanelHost | undefined
let siteView: SiteView | undefined
let importer: ProjectImporter
let checking: Promise<void> | undefined
let nextRenewalCheck = 0
const webSettings = path.join(process.env.LOCALAPPDATA || dataDir, 'Vector', 'web.json')
function checkWeb() {
  if (isolated || closing) return
  if (checking) return checking
  checking = (async () => {
    if (web.origin) await web.checkForward()
    if (!web.origin && !closing) {
      const settings = endpoint(webSettings)
      if (settings) await web.listen(settings)
    }
    if (web.origin && Date.now() >= nextRenewalCheck) {
      nextRenewalCheck = Date.now() + 86400000
      renew()
    }
  })()
    .catch((e) => {
      web.error = String(e.message)
    })
    .finally(() => {
      checking = undefined
      tray.refresh()
    })
  return checking
}
function renew() {
  if (!web.origin || closing) return
  try {
    const cert = endpoint(webSettings)?.tls?.cert
    if (!cert || Date.parse(new X509Certificate(cert).validTo) > Date.now() + 30 * 86400000) return
    const node = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe')
    execFile(
      node,
      [path.join(home, 'scripts', 'certificate.mjs'), '--renew'],
      { windowsHide: true },
      (err) => {
        if (closing) return
        try {
          if (err) throw err
          const fresh = endpoint(webSettings)?.tls
          if (fresh) web.reloadCertificate(fresh)
        } catch {
          void dialog.showMessageBox(win, {
            message: 'Vector HTTPS renewal needs attention',
            detail: 'Check your Vercel CLI sign-in. See the guide for the renewal command.',
          })
        }
      },
    )
  } catch {
    web.error = 'Unable to check certificate expiry.'
  }
}
let win: BrowserWindow, engine: Engine, scheduler: Scheduler, learn: Learn, life: Life, door: Door
let closing = false
function show() {
  if (!win || win.isDestroyed() || closing) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
function revokeBrowsers() {
  show()
  if (
    dialog.showMessageBoxSync(win, {
      message: 'Disconnect all browsers and remove all passkeys?',
      detail: 'Every browser will need a new code from this PC to reconnect.',
      buttons: ['Cancel', 'Disconnect all'],
      defaultId: 0,
      cancelId: 0,
    }) === 1
  )
    web.revoke()
}
function quit() {
  if (closing) return
  if (engine.active.size || manual.size || learn.busy()) {
    show()
    if (
      dialog.showMessageBoxSync(win, {
        message: 'Stop active work and quit Vector?',
        detail:
          'Browser access and scheduled tasks will stop. Remote processes may continue after SSH disconnects.',
        buttons: ['Keep working', 'Stop and quit'],
        cancelId: 0,
        defaultId: 0,
      }) !== 1
    )
      return
  }
  closing = true
  tray.destroy()
  web.close()
  for (const key of engine.active.keys()) engine.stop(key)
  learn.dispose()
  // Life's jobs don't ask first: they pick up where they were next time.
  life.dispose()
  door.dispose()
  closeClaudeSessions()
  engine.panels = null
  panels?.dispose()
  siteView?.close()
  void disposeServices()
  for (const c of manual.values()) c.abort()
  void Promise.race([engine.tools.cleanup(), new Promise((r) => setTimeout(r, 3500))]).finally(() => {
    if (!win.isDestroyed()) win.destroy()
    if (installUpdate) updater.quitAndInstall()
    else app.quit()
  })
}
const checkImage = (image?: string) => {
  if (
    image !== undefined &&
    (!/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(image) || image.length > 8 * 1024 * 1024)
  )
    throw Error('Attach a JPEG or PNG up to 6 MB.')
}
let usageRefresh: NodeJS.Timeout | undefined
// Board chats and scrum runs start like a message the user sent.
const boardStart = (p: Project, t: { id: string }, text: string) => start(p, t.id, text)
function start(p: Project, key: string, text: string, image?: string) {
  const t = engine.find(p, key),
    m = engine.model(t.model)
  if (engine.active.has(t.id)) throw Error('Thread already running.')
  if (!text.trim() || text.length > 32000) throw Error('Enter a message up to 32,000 characters.')
  checkImage(image)
  if (image && !m.vision) throw Error('This model does not accept images.')
  void engine
    .run(p, t, text, image)
    .then(() => {
      if (closing || isolated || m.provider === 'demo' || m.provider === 'ollama') return
      clearTimeout(usageRefresh)
      usageRefresh = setTimeout(() => {
        if (!closing) void engine.refresh().catch(() => {})
      }, 5000).unref()
    })
    .catch((e) => console.error(e.message))
}
async function route(op: string, d: any, remote = false) {
  try {
    return await dispatch(op, d, remote)
  } catch (error) {
    if (
      !closing &&
      op !== 'view' &&
      op !== 'rendererFault' &&
      !(op === 'send' && error instanceof Error && error.message.startsWith('Confirm sharing')) &&
      !op.startsWith('import') &&
      engine.all().some((x) => x.lab) &&
      !engine.store.projects.get(d?.project || engine.chosen)?.lab
    ) {
      engine.incidents.record(remote ? 'browser' : 'desktop', op, error)
      engine.notify(null)
    }
    throw error
  }
}
// Reports investigated by Lab threads before the board took over still
// follow those threads.
function syncFeedback() {
  const lab = engine.all().find((p) => p.lab)
  if (lab) engine.feedback.sync((id) => lab.threads.find((t) => t.id === id))
}
// Creates the Vector Lab project from a Vector source folder, the same way
// scripts/setup-lab.mjs does.
async function setupLab() {
  const existing = engine.all().find((p) => p.lab)
  if (existing) return existing.id
  const root = (
    await dialog.showOpenDialog(win, {
      title: 'Choose your Vector source folder',
      properties: ['openDirectory'],
    })
  ).filePaths[0]
  if (!root) return
  const guide = path.join(root, 'VECTOR-LAB.md')
  if (!fs.existsSync(guide) || !fs.existsSync(path.join(root, 'src', 'engine.ts')))
    throw Error(
      'That folder is not a Vector source folder. Choose the one with VECTOR-LAB.md, such as your vector-harness clone.',
    )
  const lab = project(root, 'Vector Lab', engine.models.find((m) => m.tools)?.id || 'codex')
  if (engine.all().some((p) => p.root.toLowerCase() === lab.root.toLowerCase()))
    throw Error('That folder already has a project. Choose another clone of Vector for the Lab.')
  lab.lab = true
  lab.instructions = fs.readFileSync(guide, 'utf8').trim()
  engine.changed(lab)
  // Errors and reports waiting for a Lab go on its board right away.
  engine.fileLab()
  return lab.id
}
// A JPEG of the window for a feedback report, longest edge at most 1920 px.
async function captureWindow() {
  if (!win || win.isDestroyed()) throw Error('Open the Vector window first.')
  let image = await win.webContents.capturePage()
  const { width, height } = image.getSize()
  const scale = Math.min(1, 1920 / Math.max(width, height, 1))
  if (scale < 1)
    image = image.resize({
      width: Math.round(width * scale),
      height: Math.round(height * scale),
      quality: 'good',
    })
  return 'data:image/jpeg;base64,' + image.toJPEG(85).toString('base64')
}
// Opens a console that signs the bundled Claude Code CLI in with a Claude
// subscription. API keys in the environment are cleared so they are not used.
async function loginClaude() {
  const script = path.join(dataDir, 'Claude Sign In.cmd')
  fs.writeFileSync(
    script,
    [
      '@echo off',
      'setlocal',
      'set ANTHROPIC_API_KEY=',
      'set ANTHROPIC_AUTH_TOKEN=',
      'set ANTHROPIC_BASE_URL=',
      'set CLAUDE_CODE_OAUTH_TOKEN=',
      `"${claude}" auth login`,
      'echo Return to Vector and click Refresh in Connections.',
      'pause',
      '',
    ].join('\r\n'),
  )
  const err = await shell.openPath(script)
  if (err) throw Error(err)
}
function rendererFault(source: string) {
  if (!closing && engine.all().some((p) => p.lab) && !engine.store.projects.get(engine.chosen)?.lab) {
    engine.incidents.record('renderer', source, '')
  }
}
async function dispatch(op: string, d: any, remote = false) {
  if (closing) throw Error('Closing Vector')
  if (remote && op.startsWith('import')) throw Error('Import projects from the desktop.')
  switch (op) {
    case 'importScan': {
      const profile = isolated ? path.join(dataDir, 'import-profile') : app.getPath('home')
      const sources = await Promise.allSettled([claudeProjects(profile), codexProjects(profile)])
      return importer.preview(
        sources.flatMap((s) => (s.status === 'fulfilled' ? s.value : [])),
        sources.flatMap((s, i) =>
          s.status === 'rejected' ? [(i ? 'Codex' : 'Claude') + ' local project index unavailable.'] : [],
        ),
      )
    }
    case 'importExport': {
      const { filePaths } = await dialog.showOpenDialog(win, {
        title: 'Open Claude export',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Claude export', extensions: ['json', 'zip'] }],
      })
      if (!filePaths.length) return null
      const { projects, warnings } = await exportProjects(filePaths)
      return importer.preview(projects, warnings)
    }
    case 'importClear':
      if (typeof d.scan === 'string' && d.scan) importer.clear(d.scan)
      return
    case 'importProjects': {
      const result = await importer.commit(d)
      engine.notify(null)
      return result
    }
    case 'rendererFault':
      rendererFault(d?.source === 'panel' ? 'panel' : 'error')
      return
    case 'pair': {
      if (!web.origin && !door.open()) await checkWeb()
      const address = door.open() ? life.site + '/work' : web.origin
      if (!address) {
        await dialog.showMessageBox(win, {
          message: 'Browser access unavailable',
          detail: web.error || 'See the setup guide to enable private Tailscale access.',
        })
        return
      }
      const code = web.issue()
      const result = await dialog.showMessageBox(win, {
        message: 'Pair a trusted browser  ·  ' + code,
        detail:
          address +
          '\n\n' +
          (door.open() ? 'Sign in there' : 'Connect to Tailscale') +
          ' and enter this code within three minutes. Only pair a trusted browser. It can read projects, run commands and approve requests as you. Pairing survives restarts and renews for a year with use.\n\nFor remote recovery, choose Connections → Add passkey on your phone within ten minutes of pairing.',
        buttons: ['Done', 'Disconnect all browsers'],
        defaultId: 0,
        cancelId: 0,
      })
      if (result.response === 1) revokeBrowsers()
      return
    }
    case 'feedbackSubmit': {
      // Vector fills in its own version and where the report came from.
      const context = {
        ...(d?.context && typeof d.context === 'object' ? d.context : {}),
        version: app.getVersion(),
        web: remote,
      }
      const item = engine.feedback.submit({ ...d, context })
      engine.notify(null)
      return { id: item.id }
    }
    case 'feedbackList': {
      const lab = engine.all().find((x) => x.lab)
      return { items: engine.feedback.list(), lab: lab ? { id: lab.id } : null }
    }
    case 'feedbackImage':
      return engine.feedback.image(Number(d.id), Number(d.n))
    case 'feedbackStatus':
      engine.feedback.setStatus(Number(d.id), d.status)
      engine.notify(null)
      return
    case 'feedbackSeen':
      engine.feedback.seen(Array.isArray(d?.ids) ? d.ids.map(Number) : undefined)
      engine.notify(null)
      return
    case 'feedbackCapture':
      if (remote) throw Error('Capture the window from the Vector desktop app, or paste a screenshot.')
      return captureWindow()
    case 'labSetup':
      if (remote) throw Error('Set up Vector Lab from the desktop app.')
      return setupLab()
    case 'view':
      return engine.view()
    case 'inbox':
      return inbox(engine.all(), engine.view().approvals, engine.active.keys())
    case 'modules':
      return modules.handle(d || {}, remote)
    case 'update':
      if (d?.op === 'check' && !remote) return updater.check()
      if (d?.op === 'install' && !remote) return updater.install()
      return updater.state
    case 'defaultMode':
      engine.store.setDefaultMode(d.mode)
      engine.notify(null)
      return
    case 'refresh':
      return engine.refresh()
    case 'guide':
      return shell.openPath(unpacked(path.join(home, 'GUIDE.html')))
    case 'loginClaude':
      return loginClaude()
    case 'attach': {
      const file = (
        await dialog.showOpenDialog(win, {
          properties: ['openFile'],
          filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg'] }],
        })
      ).filePaths[0]
      if (!file) return
      if (fs.statSync(file).size > 6e6) throw Error('Image exceeds 6 MB.')
      return (
        'data:image/' +
        (/\.png$/i.test(file) ? 'png' : 'jpeg') +
        ';base64,' +
        fs.readFileSync(file).toString('base64')
      )
    }
    case 'choose': {
      const root = (
        await dialog.showOpenDialog(win, {
          title: 'Choose a project folder',
          properties: ['openDirectory', 'createDirectory'],
        })
      ).filePaths[0]
      if (!root) return
      const item = project(root, d.name || '')
      const p = engine.all().find((p) => p.root.toLowerCase() === item.root.toLowerCase()) || item
      engine.chosen = p.id
      engine.changed(p)
      return p.id
    }
    case 'stop':
      engine.stop(d.thread)
      return
    case 'approve':
      engine.approve(d.id, d.decision)
      return
    case 'browserView':
      if (remote || !panels) throw Error('Browser panels run in the Vector desktop window.')
      return panels.browser(d, d.action === 'suspend' ? '' : engine.get(d.project).id)
    case 'siteView':
      if (remote || !siteView) throw Error('The site’s pages open in the Vector desktop window.')
      return siteView.handle(d || {})
    case 'titleBar': {
      // The window's own buttons lie in the top bar, which has the area's color.
      const hex = /^#[0-9a-f]{6}$/i
      if (remote || !hex.test(d?.color) || !hex.test(d?.symbol)) throw Error('Invalid color.')
      win.setTitleBarOverlay({ color: d.color, symbolColor: d.symbol, height: 44 })
      return
    }
    case 'panelReply':
      if (remote) throw Error('Panels answer from the desktop window.')
      panels?.reply(d)
      return
  }
  // Lessons belong to no project (src/learn).
  if ((learnOps as readonly string[]).includes(op)) return learn.handle(op, d || {})
  if (op === 'lifeDoor' && !remote) {
    if (typeof d?.on !== 'boolean') return door.state()
    if (d.on && !life.site) throw Error('Connect your site first.')
    return door.turn(d.on)
  }
  if ((lifeOps as readonly string[]).includes(op) || (lifeDesktopOps as readonly string[]).includes(op)) {
    const answer = await life.handle(op, d || {}, remote)
    if (op === 'lifeDisconnect') await siteView?.forget()
    return answer
  }
  const p = engine.get(d.project)
  if (op.startsWith('schedule')) return scheduler.handle(op, d)
  if (op.startsWith('board')) return engine.kanban.handle(engine, op, d, boardStart)
  if (op.startsWith('environment')) {
    const answer = await environment(engine.store, p, op, d, path.join(dataDir, 'drafts'))
    if (op === 'environmentCreate' || op === 'environmentApply') engine.notify(null)
    return answer
  }
  switch (op) {
    case 'service':
      return callService(p, String(d.kind), String(d.op), d.data || {}, remote)
    case 'chatMode':
      return engine.setMode(p, engine.find(p, d.thread), d.mode, d.confirmed)
    case 'resume': {
      const t = engine.find(p, d.thread)
      if (!d.checkpoint || d.checkpoint !== resumePoint(t)) throw Error('This pause is no longer current.')
      start(p, t.id, resumeText)
      return
    }
    case 'windows':
      return engine.desktop.windows()
    case 'sharedWindow':
      return engine.desktop.owner === p.id ? engine.desktop.target : undefined
    case 'shareWindow':
      await engine.desktop.select(p.id, d.id)
      engine.notify(null)
      return
    case 'select':
      engine.chosen = p.id
      engine.notify(null)
      return
    case 'reveal':
      return shell.openPath(p.root)
    case 'settings': {
      const a = d.patch
      const previousTrust = p.trusted
      for (const key of ['name', 'instructions', 'memory'] as const)
        if (typeof a[key] === 'string') p[key] = a[key].trim().slice(0, key === 'name' ? 100 : 32000)
      for (const key of ['auto', 'trusted', 'pinned'] as const)
        if (typeof a[key] === 'boolean') p[key] = a[key]
      if (['off', 'risky', 'always'].includes(a.review)) p.review = a.review
      if (Array.isArray(a.team))
        p.team = a.team.filter((id: string) => engine.models.some((m) => m.id === id))
      if (previousTrust !== p.trusted) {
        if (!p.trusted)
          for (const t of p.threads) {
            delete t.folderAccess
            if (t.mode === 'full') t.mode = 'auto'
          }
        return engine.invalidate(p)
      }
      break
    }
    case 'newThread': {
      const t = thread(
        (d.title || 'New thread').slice(0, 100),
        engine.model(d.model || p.threads[0].model).id,
      )
      p.threads.push(t)
      engine.changed(p)
      return t.id
    }
    case 'model': {
      const t = engine.find(p, d.thread)
      if (engine.active.has(t.id)) throw Error('Wait for this thread to finish or stop it first.')
      const m = engine.model(d.model)
      if (remote && t.model !== m.id && t.messages.length && m.provider !== 'demo' && !d.confirmed)
        throw Error('Confirm conversation sharing before switching models.')
      if (!remote && t.model !== m.id && t.messages.length && m.provider !== 'demo') {
        const answer = await dialog.showMessageBox(win, {
          type: 'question',
          message: 'Continue this conversation with ' + m.label + '?',
          detail:
            'Future replies will use this project’s instructions, memory and prior messages, which may contain sensitive summaries. Raw tool results from other models are excluded.',
          buttons: ['Cancel', 'Switch'],
          defaultId: 0,
          cancelId: 0,
        })
        if (answer.response !== 1) return
      }
      if (!engine.active.has(t.id)) t.model = m.id
      break
    }
    case 'steer':
      engine.steer(p, engine.find(p, d.thread), String(d.text ?? ''))
      return
    case 'send': {
      const imported = engine.find(p, d.thread).imported
      if (imported && !imported.continued && !d.confirmed)
        throw Error('Confirm sharing the imported conversation before continuing.')
      start(p, d.thread, d.text, d.image)
      return
    }
    case 'list':
      return listFiles(p, d.folder)
    case 'read':
      return read(p, d.file)
    case 'write': {
      const hash = engine.store.write(p, d.file, d.text, d.hash)
      engine.notify(null)
      return hash
    }
    case 'history':
      return engine.store.history(p, d.file)
    case 'version':
      return engine.store.version(p, d.file, d.id)
    case 'host': {
      if (!engine.tools.hosts().includes(d.host) && !p.hosts.includes(d.host))
        throw Error('Unknown SSH alias.')
      p.hosts = p.hosts.filter((h) => h !== d.host)
      if (d.enabled) p.hosts.push(d.host)
      else p.grants = p.grants.filter((g) => g.host !== d.host)
      break
    }
    case 'revoke':
      p.grants = p.grants.filter((g) => g.cmd !== d.cmd || g.host !== d.host)
      break
    case 'cancelTool':
      manual.get(p.id)?.abort()
      return
    case 'terminal':
    case 'browser': {
      if (manual.has(p.id)) throw Error('A manual tool is already running.')
      const controller = new AbortController()
      manual.set(p.id, controller)
      try {
        if (op === 'browser') {
          if (engine.busyBrowser.has(p.id) && !['pause', 'close'].includes(d.action))
            throw Error('Agent is using the browser. Take over first.')
          return await engine.tools.browser(p, d.action, d.value || '', controller.signal)
        }
        if (d.remember && !canRemember(d.cmd))
          throw Error('This command needs individual review. Uncheck Save and run once.')
        if (d.remember && !p.grants.some((g) => g.cmd === d.cmd && g.host === d.host)) {
          const answer = remote
            ? { response: d.confirmed ? 1 : 0 }
            : await dialog.showMessageBox(win, {
                type: 'question',
                message: 'Allow agents to run this exact command without asking?',
                detail:
                  (d.host || 'Local PowerShell') +
                  '\n' +
                  d.cmd +
                  '\n\nCommands have your account permissions. A script’s contents can change. Output sharing requires separate approval.',
                buttons: ['Cancel', 'Save and run'],
                defaultId: 0,
                cancelId: 0,
              })
          if (answer.response !== 1) return 'Cancelled.'
          p.grants.push({ host: d.host, cmd: d.cmd, providers: [] })
          engine.changed(p)
        }
        return await engine.tools.run(p, d.host, d.cmd, controller.signal, (text) =>
          engine.notify({ thread: 'tool:' + p.id, text }),
        )
      } finally {
        manual.delete(p.id)
      }
    }
    default:
      throw Error('Unknown operation')
  }
  engine.changed(p)
}

async function open() {
  serveApp()
  // Only the microphone, only for the main window's app page (voice dictation).
  session.defaultSession.setPermissionRequestHandler((w, permission, done, details) =>
    done(
      allowMicrophone(
        {
          mainWindow: !!win && w === win.webContents,
          mainFrame: details.isMainFrame,
          url: details.requestingUrl,
          permission,
          mediaTypes: 'mediaTypes' in details ? details.mediaTypes : undefined,
        },
        appPage,
      ),
    ),
  )
  session.defaultSession.setPermissionCheckHandler(() => false)
  modules = new Modules(
    path.join(dataDir, 'modules.json'),
    app.getVersion(),
    packaged,
    fs.existsSync(path.join(dataDir, 'workspace.sqlite')),
  )
  updater = new Updater(
    () => win,
    () => {
      installUpdate = true
      quit()
    },
    packaged && !isolated,
  )
  const db = new Store(path.join(dataDir, 'workspace.sqlite'))
  importer = new ProjectImporter(
    db,
    path.join(isolated ? dataDir : app.getPath('documents'), 'Vector Imports'),
    (key) => manual.has(key) || [...engine.active.values()].some((run) => run.project === key),
  )
  web = new Web(
    home,
    (op, data) => route(op, data, true),
    db.db,
    () => void life.wake(),
  )
  engine = new Engine(db, new Tools(path.join(dataDir, 'browser-profiles')), (e) => {
    // Reports follow their Lab threads; any state change arrives as a refresh.
    if (e === null && engine) syncFeedback()
    if (!closing) web.send(e)
    if (!closing && win && !win.isDestroyed()) win.webContents.send('activity', e)
  })
  learn = new Learn(db.db, {
    infer: complete,
    models: () => engine.models,
    notify: (e) => engine.notify(e),
    usage: (m, report) => engine.meter.record(m, report),
    failed: (e) => {
      if (closing || !engine.all().some((x) => x.lab)) return
      engine.incidents.record('agent', 'learn', e)
      engine.notify(null)
    },
  })
  life = new Life(db.db, {
    fetch,
    seal: (text) => {
      if (!safeStorage.isEncryptionAvailable())
        throw Error(
          'This PC can’t store the key safely right now. Sign out of the PC and in again, then retry.',
        )
      return safeStorage.encryptString(text).toString('base64')
    },
    open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
    infer: complete,
    models: () => engine.models,
    notify: (e) => engine.notify(e),
    usage: (m, report) => engine.meter.record(m, report),
    failed: (e) => {
      if (closing || !engine.all().some((x) => x.lab)) return
      engine.incidents.record('agent', 'life', e)
      engine.notify(null)
    },
    handlers,
  })
  engine.notepad = { ready: () => life.ready(), read: (search, signal) => life.notepad(search, signal) }
  door = new Door(db.db, {
    tunnel: new Funnel(),
    web,
    report: (address) => life.door(address),
    changed: () => {
      engine.notify({ thread: 'life', text: '', replace: true })
      tray?.refresh()
    },
  })
  scheduler = new Scheduler(
    db.db,
    (pid, model, prompt, title) => {
      const p = engine.get(pid)
      if ([...engine.active.values()].filter((x) => x.project === pid).length >= maxActiveChats)
        throw Error('Project is busy.')
      const t = thread(title, engine.model(model).id)
      p.threads.push(t)
      start(p, t.id, prompt)
    },
    () => engine.notify(null),
  )
  win = new BrowserWindow({
    width: 1550,
    height: 950,
    minWidth: 850,
    minHeight: 570,
    backgroundColor: '#191919',
    titleBarStyle: 'hidden',
    titleBarOverlay: { height: 44, color: '#191919', symbolColor: '#eeeeee' },
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(home, 'out', 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  })
  win.setMenu(null)
  panels = new PanelHost(
    win,
    (e) => {
      if (!closing && !win.isDestroyed()) win.webContents.send('activity', e)
    },
    () => engine.chosen,
    pathToFileURL(path.join(home, 'GUIDE.html')).href,
  )
  engine.panels = panels.ask
  siteView = new SiteView(
    win,
    (e) => {
      if (!closing && !win.isDestroyed()) win.webContents.send('activity', e)
    },
    () => life.address,
  )
  win.webContents.on('render-process-gone', (_, details) => {
    if (details.reason !== 'clean-exit') rendererFault('render-process-gone')
  })
  win.webContents.on('unresponsive', () => rendererFault('unresponsive'))
  // Workspace windows: dockview opens popout.html and moves a panel group into
  // it. The page runs no code of its own; everything stays in this renderer.
  const popout = appOrigin + '/popout.html'
  win.webContents.setWindowOpenHandler(({ url }) =>
    url === popout
      ? {
          action: 'allow',
          overrideBrowserWindowOptions: {
            backgroundColor: '#191919',
            autoHideMenuBar: true,
            minWidth: 320,
            minHeight: 240,
            title: APP_NAME,
          },
        }
      : { action: 'deny' },
  )
  win.webContents.on('did-create-window', (child, { frameName }) => {
    child.setMenu(null)
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    child.webContents.on('will-navigate', (e, url) => {
      if (url !== popout) e.preventDefault()
    })
    panels?.addWindow(frameName, child)
  })
  // Workspace windows follow the main window to the tray and back.
  win.on('hide', () => panels?.windows().forEach((w) => w.hide()))
  win.on('show', () => panels?.windows().forEach((w) => w.showInactive()))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  ipcMain.handle('room', (e, op, data) => {
    if (
      e.sender !== win.webContents ||
      e.senderFrame !== win.webContents.mainFrame ||
      e.senderFrame.url !== appPage
    )
      throw Error('Untrusted sender')
    return route(op, data)
  })
  tray = createTray({
    isolated,
    home,
    show,
    quit,
    pair: () => {
      show()
      void route('pair', {})
    },
    revoke: revokeBrowsers,
    status: () =>
      (door.open() ? life.site : '') ||
      web.origin ||
      (web.error ? 'Browser offline · retrying' : 'Browser access unavailable'),
  })
  win.on('session-end', () => {
    closing = true
    web.close()
    door.dispose()
  })
  app.on('before-quit', (event) => {
    if (closing) return
    event.preventDefault()
    quit()
  })
  win.on('close', (event) => {
    if (closing) return
    event.preventDefault()
    // Closing the window quits Vector. quit() asks first when work is running.
    quit()
  })
  await win.loadURL(appPage)
  if (!background) show()
  if (!isolated) {
    void checkWeb()
    setInterval(checkWeb, 30000).unref()
    powerMonitor.on('resume', checkWeb)
  }
  await engine.refresh()
  // After the models are known, which its jobs need.
  void life.wake()
  if (!isolated) void door.tick()
  powerMonitor.on('resume', () => void life.wake())
  setInterval(() => {
    if (closing) return
    void life.tick()
    if (!isolated) void door.tick()
    scheduler.tick()
    engine.kanban.tick(engine, boardStart)
  }, 15000).unref()
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_, argv) => {
    if (!argv.includes('--background')) show()
  })
  app.on('window-all-closed', () => app.quit())
  app
    .whenReady()
    .then(open)
    .catch((err) => {
      dialog.showErrorBox('Vector', String(err))
      app.exit(1)
    })
}
