import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { chromium, type BrowserContext, type ElementHandle, type Page } from 'playwright'
import type { Project } from './shared.js'

const windows = process.platform === 'win32'
const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const maxOutput = 64 * 1024
const tailOutput = 16 * 1024

// This is a best-effort filter. The sharing prompt is the privacy boundary.
export function redact(text: string): string {
  return stripVTControlCharacters(text)
    .replace(
      /-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/gi,
      '[private key hidden]',
    )
    .replace(/((?:^|[^\w])(?:authorization|set-cookie|cookie)\s*[:=]\s*)[^\r\n]+/gi, '$1[redacted]')
    .replace(
      /((?:^|[^\w-])[\w-]{0,80}(?:password|passwd|passphrase|secret|api[-_]?key|token|access[-_]?key|credential|sessionid)[\w-]{0,80}["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,&;]+)/gi,
      '$1[redacted]',
    )
    .replace(/(\b(?:Bearer|Basic)\s+)[a-z0-9._~+/=-]{8,}/gi, '$1[redacted]')
    .replace(/(\b[\w+.-]+:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
    .replace(
      /\b(?:sk-[\w-]{12,}|gh[pousr]_\w{16,}|github_pat_\w+|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/g,
      '[redacted]',
    )
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]/g, '')
}

// Enumerate explicit aliases only. Never run ssh -G or expand user input as flags.
export function parseHosts(config: string): string[] {
  const aliases = new Set<string>()
  for (const line of config.split(/\r?\n/)) {
    const match = /^\s*Host(?:\s*=\s*|\s+)([^#]+)/i.exec(line)
    if (!match) continue
    for (const token of match[1].trim().split(/\s+/)) {
      const name = token.replace(/^"([^"]+)"$/, '$1')
      if (/^[a-z0-9_][a-z0-9_.-]{0,252}$/i.test(name)) aliases.add(name)
    }
  }
  return [...aliases].sort()
}

function childEnvironment() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(?:path|pathext|home|userprofile|appdata|localappdata|homedrive|homepath|username|userdomain|computername|systemdrive|systemroot|windir|temp|tmp|comspec|programfiles(?:\(x86\))?|programw6432|programdata|processor_architecture|number_of_processors|ssh_auth_sock|lang|lc_all)$/i.test(
        k,
      ),
    ),
  )
}

export function commandLine(host: string, cmd: string) {
  if (!cmd.trim() || cmd.includes('\0') || cmd.length > 16000)
    throw Error('Enter a command of 1–16000 characters.')
  if (host) {
    return {
      bin: windows ? join(system, 'OpenSSH', 'ssh.exe') : '/usr/bin/ssh',
      args: [
        '-n',
        '-T',
        '-x',
        '-a',
        '-oBatchMode=yes',
        '-oStrictHostKeyChecking=yes',
        '-oUpdateHostKeys=no',
        '-oClearAllForwardings=yes',
        '-oPermitLocalCommand=no',
        '-oControlMaster=no',
        '-oControlPath=none',
        '-oConnectTimeout=12',
        '-oServerAliveInterval=15',
        '-oServerAliveCountMax=2',
        host,
        cmd,
      ],
    }
  }
  if (!windows) return { bin: '/bin/sh', args: ['-c', cmd] }
  // Pass one literal argument. PowerShell is the explicitly approved command interpreter.
  const body = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);\n' + cmd
  return {
    bin: join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', body],
  }
}

function killTree(proc: ChildProcess) {
  if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) return
  if (windows) {
    const killer = spawn(join(system, 'taskkill.exe'), ['/PID', String(proc.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    })
    killer.once('error', () => proc.kill())
    killer.once('exit', (code) => {
      if (code) proc.kill()
    })
  } else {
    try {
      process.kill(-proc.pid, 'SIGKILL')
    } catch {
      proc.kill()
    }
  }
}

type Field = { element: ElementHandle; label: string; editable: boolean }
type Session = {
  context: BrowserContext
  page: Page
  controls: Map<string, Field>
  paused: boolean
  url: string
}
type Result = { text: string; image?: string }

export function webURL(value: string) {
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw Error('Use an http or https address without credentials.')
  return url.href
}

// Runs in the page, once when numbering an element and again before acting on it.
function describe(el: Element | SVGElement | HTMLElement) {
  const rect = el.getBoundingClientRect()
  const input = el as HTMLInputElement
  if (
    !rect.width ||
    !rect.height ||
    getComputedStyle(el).visibility === 'hidden' ||
    input.disabled ||
    el.matches(
      'input[type=password],input[type=file],[autocomplete*=password],[autocomplete=one-time-code],[autocomplete^=cc-]',
    )
  )
    return null
  const tag = el.getAttribute('role') || el.localName
  const editable = el.matches(
    'input:not([type]),input[type=text],input[type=email],input[type=search],input[type=url],input[type=tel],textarea,[contenteditable=true]',
  )
  const label =
    el.getAttribute('aria-label') ||
    input.labels?.[0]?.textContent ||
    el.textContent ||
    input.placeholder ||
    el.getAttribute('title') ||
    el.getAttribute('name') ||
    el.getAttribute('alt') ||
    ''
  return {
    label: (
      tag +
      ' ' +
      label.trim().replace(/\s+/g, ' ').slice(0, 100) +
      ' ' +
      (el.getAttribute('href') || '')
    ).trim(),
    editable,
  }
}

export class Tools {
  private sessions = new Map<string, Session>()
  private busy = new Set<string>()
  private jobs = new Set<() => void>()
  private stopping = new Set<Promise<void>>()
  private nextControl = 1
  preview(project: string, action: string, value: string) {
    if (action === 'open') return webURL(value)
    const s = this.sessions.get(project)
    if (!s) throw Error('Open a project URL first.')
    if (action === 'snapshot') return 'Read ' + s.page.url()
    const target = s.controls.get(value.trim().split(/\s+/)[0])
    if (!target) throw Error('Control expired. Take another snapshot.')
    return [s.url, target.label, value].join('\n')
  }
  private disposed = false
  constructor(
    private profileRoot: string,
    private options: { headless?: boolean; timeout?: number } = {},
  ) {}

  hosts() {
    try {
      return parseHosts(readFileSync(join(homedir(), '.ssh', 'config'), 'utf8'))
    } catch {
      return []
    }
  }

  async run(
    p: Project,
    host: string,
    cmd: string,
    signal: AbortSignal,
    delta: (s: string) => void,
  ): Promise<string> {
    signal.throwIfAborted()
    if (this.disposed) throw Error('Tools closed')
    if (typeof host !== 'string' || (host && (!p.hosts.includes(host) || !this.hosts().includes(host))))
      throw Error('Choose an enabled host alias from your SSH config.')
    if (realpathSync.native(p.root) !== p.root) throw Error('Project folder changed')
    const { bin, args } = commandLine(host, cmd)
    return new Promise((resolve, reject) => {
      const proc = spawn(bin, args, {
        cwd: p.root,
        env: childEnvironment(),
        windowsHide: true,
        detached: !windows,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let output = '',
        tail = '',
        omitted = 0,
        received = 0,
        limited = false,
        finished = false,
        reason = ''
      // Past the limit, keep only the last lines: errors and summaries come last.
      const keep = (text: string) => {
        tail += text
        if (tail.length > tailOutput) {
          const cut = tail.indexOf('\n', tail.length - tailOutput)
          const at = cut < 0 ? tail.length - tailOutput : cut + 1
          omitted += at
          tail = tail.slice(at)
        }
      }
      const emit = (text: string) => {
        if (finished || reason || !text) return
        output += text
        delta(text)
      }
      // Hold partial lines so tokens split between stream chunks cannot leak to the UI.
      const flushers = [proc.stdout, proc.stderr].map((stream) => {
        let rest = '',
          inKey = false
        const line = (s: string) => {
          if (/-----BEGIN [\w ]*PRIVATE KEY-----/i.test(s)) inKey = true
          if (inKey) {
            if (/-----END [\w ]*PRIVATE KEY-----/i.test(s)) {
              inKey = false
              emit('[private key hidden]\n')
            }
          } else if (limited) keep(redact(s))
          else emit(redact(s))
        }
        stream.setEncoding('utf8')
        stream.on('data', (s: string) => {
          if (finished) return
          received += Buffer.byteLength(s)
          if (!limited && received > maxOutput) {
            limited = true
            emit('\n[output over 64 KiB: the middle is omitted, the end follows when the command exits]\n')
          }
          rest += s
          const lines = rest.split('\n')
          rest = lines.pop()!
          for (const l of lines) line(l + '\n')
        })
        return () => {
          if (rest) line(rest)
        }
      })
      let watchdog: NodeJS.Timeout | undefined
      const release = () => {
        finished = true
        this.jobs.delete(cancel)
        clearTimeout(timer)
        clearTimeout(watchdog)
        signal.removeEventListener('abort', cancel)
      }
      const stop = (message: string) => {
        if (finished || reason) return
        reason = message + (host ? ' The remote process may still be running.' : '')
        // An exited shell can leave a child holding a pipe open. Bound cleanup
        // even when the OS can no longer resolve the shell's process tree.
        const stopped = new Promise<void>((done) => {
          proc.once('close', () => done())
          watchdog = setTimeout(() => {
            proc.stdout.destroy()
            proc.stderr.destroy()
            release()
            reject(Error(reason + ' Child process termination could not be confirmed.'))
            done()
          }, 2500)
        })
        this.stopping.add(stopped)
        void stopped.finally(() => this.stopping.delete(stopped))
        killTree(proc)
      }
      const cancel = () => stop('Command cancelled.')
      const timer = setTimeout(() => stop('Command timed out.'), this.options.timeout ?? 120_000)
      this.jobs.add(cancel)
      signal.addEventListener('abort', cancel, { once: true })
      proc.once('error', (e) => {
        if (!finished) {
          release()
          reject(e)
        }
      })
      proc.once('close', (code, sig) => {
        if (finished) return
        if (reason) {
          release()
          reject(Error(reason))
          return
        }
        for (const flush of flushers) flush()
        if (limited) emit((omitted ? '[' + Math.ceil(omitted / 1024) + ' KiB omitted]\n' : '') + tail)
        emit('\n[exit ' + (code ?? sig) + ']')
        release()
        resolve(output)
      })
    })
  }

  private async launch(id: string, signal: AbortSignal) {
    if (!/^[\w-]+$/.test(id)) throw Error('Invalid project ID')
    const chrome = join(
      process.env.ProgramFiles || 'C:\\Program Files',
      'Google',
      'Chrome',
      'Application',
      'chrome.exe',
    )
    const context = await chromium.launchPersistentContext(join(this.profileRoot, id), {
      channel: windows ? (existsSync(chrome) ? 'chrome' : 'msedge') : undefined,
      headless: this.options.headless ?? false,
      chromiumSandbox: true,
      acceptDownloads: false,
      viewport: null,
      timeout: 20_000,
      env: childEnvironment() as Record<string, string>,
    })
    if (this.disposed || signal.aborted) {
      await context.close()
      throw Error('Browser cancelled')
    }
    context.setDefaultTimeout(6500)
    context.setDefaultNavigationTimeout(20_000)
    const s: Session = {
      context,
      page: context.pages()[0] || (await context.newPage()),
      controls: new Map(),
      paused: false,
      url: '',
    }
    context.on('page', (page) => {
      s.page = page
      s.url = ''
    })
    context.on('close', () => {
      if (this.sessions.get(id) === s) this.sessions.delete(id)
    })
    this.sessions.set(id, s)
    return s
  }

  private async snapshot(s: Session, includeImage: boolean): Promise<Result> {
    const page = s.page
    webURL(page.url())
    const url = page.url()
    for (const c of s.controls.values()) void c.element.dispose().catch(() => {})
    s.controls.clear()
    const handles = await page
      .locator('a[href],button,input,select,textarea,[role="button"],[role="link"],[contenteditable=true]')
      .elementHandles()
    const lines: string[] = []
    for (const el of handles) {
      const info = lines.length < 65 ? await el.evaluate(describe).catch(() => null) : null
      if (!info) {
        void el.dispose().catch(() => {})
        continue
      }
      const key = String(this.nextControl++)
      s.controls.set(key, { element: el, ...info })
      lines.push('[' + key + '] ' + info.label.slice(0, 210))
    }
    const body = await page.locator('body').innerText()
    const text = redact(
      (await page.title()) + '\n' + url + '\n\n' + lines.join('\n') + '\n\n' + body.slice(0, 12000),
    )
    let image: string | undefined
    if (includeImage) {
      const bytes = await page.screenshot({
        type: 'jpeg',
        quality: 65,
        scale: 'css',
        mask: [
          page.locator(
            'input[type=password],[autocomplete*=password],[autocomplete=one-time-code],[autocomplete^=cc-]',
          ),
        ],
      })
      image = 'data:image/jpeg;base64,' + bytes.toString('base64')
    }
    if (page !== s.page || page.url() !== url || s.paused) throw Error('Page changed. Take another snapshot.')
    s.url = url
    return { text, image }
  }

  async browser(p: Project, action: string, value: string, signal: AbortSignal): Promise<Result> {
    signal.throwIfAborted()
    if (this.disposed) throw Error('Tools closed')
    let s = this.sessions.get(p.id)
    if (action === 'pause' && s) {
      s.paused = true
      return { text: 'Manual control. Resume to let agents use this browser.' }
    }
    if (this.busy.has(p.id)) throw Error('Project browser is busy. Wait for the previous request.')
    if (action === 'close') {
      await s?.context.close()
      return { text: 'Browser closed.' }
    }
    if (s?.paused && action !== 'resume') throw Error('Browser under manual control.')
    if (!s && action !== 'open') throw Error('Open a project URL first.')
    const url = action === 'open' ? webURL(value) : ''
    this.busy.add(p.id)
    const abort = () => {
      void s?.context.close().catch(() => {})
    }
    try {
      s ??= await this.launch(p.id, signal)
      signal.addEventListener('abort', abort, { once: true })
      signal.throwIfAborted()
      if (s.page.isClosed()) s.page = s.context.pages().at(-1) ?? (await s.context.newPage())
      const page = s.page
      if (action === 'open') await page.goto(url, { waitUntil: 'domcontentloaded' })
      else if (action === 'resume') s.paused = false
      else if (action === 'click' || action === 'fill') {
        const [, key, content] = /^\s*(\d+)(?:\s([\s\S]*))?$/.exec(value) ?? []
        const target = s.controls.get(key)
        if (!target || page.url() !== s.url) throw Error('Control expired. Take a new snapshot.')
        const current = await target.element.evaluate(describe).catch(() => null)
        if (!current || current.label !== target.label || page !== s.page || s.paused)
          throw Error('Control changed. Take a new snapshot.')
        if (action === 'fill') {
          if (!current.editable || content === undefined)
            throw Error('Select a text field and supply its number followed by text.')
          await target.element.fill(content)
        } else await target.element.click()
      } else if (action !== 'snapshot') throw Error('Unknown browser action')
      if (s.paused) throw Error('Browser under manual control.')
      const result = await this.snapshot(s, action === 'snapshot')
      signal.throwIfAborted()
      return result
    } finally {
      signal.removeEventListener('abort', abort)
      this.busy.delete(p.id)
    }
  }

  async cleanup() {
    this.disposed = true
    for (const stop of this.jobs) stop()
    await Promise.allSettled([...this.stopping, ...[...this.sessions.values()].map((s) => s.context.close())])
    this.sessions.clear()
  }
}
