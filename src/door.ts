// Work and Learn on the self-care site, without Tailscale on the phone.
//
// The site (workout-planner, lib/life/door.ts) forwards a signed-in owner's
// browser to this PC through Tailscale Funnel. The Funnel address is public, so
// web.ts answers only requests with a key that the site alone can add, and then
// still asks each browser for a pairing code or passkey. Off until the owner
// turns it on here, and the site forwards nothing until they allow the address
// there. docs/LIFE.md, "Work and Learn on the site".
import { execFile, spawn } from 'node:child_process'
import type { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { tailscale } from './tailnet.js'

export type DoorState = {
  on: boolean
  // enable: Tailscale wants the owner's yes first, at `link`. waiting: the site
  // is waiting for theirs.
  state: 'off' | 'starting' | 'enable' | 'waiting' | 'open' | 'error'
  address?: string
  link?: string
  error?: string
}
export type Report = { state: 'off' | 'waiting' | 'allowed'; key?: string }
export interface Tunnel {
  address(): Promise<string>
  // Runs until stop() or until it ends by itself.
  start(port: number, on: { link: (url: string) => void; end: (reason: string) => void }): void
  ready(): Promise<boolean>
  stop(): void
}

const port = 8443
export class Funnel implements Tunnel {
  private cli?: ReturnType<typeof spawn>
  private host = ''
  private run = async (...args: string[]) =>
    JSON.parse((await promisify(execFile)(tailscale, args, { windowsHide: true, timeout: 5000 })).stdout)
  async address() {
    const status = await this.run('status', '--json')
    this.host = String(status.Self?.DNSName ?? '').replace(/\.$/, '')
    if (status.BackendState !== 'Running' || !this.host)
      throw Error('Tailscale isn’t running on this PC. Open it and sign in.')
    return `https://${this.host}:${port}`
  }
  start(to: number, on: Parameters<Tunnel['start']>[1]) {
    this.stop()
    // In the foreground, so it ends with Vector.
    const cli = spawn(tailscale, ['funnel', '--https=' + port, 'http://127.0.0.1:' + to], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.cli = cli
    let said = ''
    const read = (chunk: Buffer) => {
      said = (said + chunk).slice(-4000)
      const link = /https:\/\/login\.tailscale\.com\/\S+/.exec(said)?.[0]
      if (link) on.link(link)
    }
    cli.stdout?.on('data', read)
    cli.stderr?.on('data', read)
    const end = () => {
      if (this.cli !== cli) return
      this.cli = undefined
      const why = said.trim().split('\n').at(-1)?.slice(0, 200)
      on.end('Tailscale closed the way in.' + (why ? ' It said: ' + why : ''))
    }
    cli.once('error', end)
    cli.once('exit', end)
  }
  async ready() {
    if (!this.cli) return false
    const status = await this.run('funnel', 'status', '--json')
    return Object.values(status.Foreground ?? {}).some((x: any) => x.AllowFunnel?.[`${this.host}:${port}`])
  }
  stop() {
    const cli = this.cli
    this.cli = undefined
    if (cli && cli.exitCode === null) cli.kill()
  }
}

const minute = 60_000
export class Door {
  private now: DoorState = { on: false, state: 'off' }
  private busy?: Promise<void>
  private running = false
  private up = false
  private key = ''
  private reportAt = 0
  private retryAt = 0
  private failures = 0
  private closed = false
  constructor(
    private db: DatabaseSync,
    private opts: {
      tunnel: Tunnel
      web: { openDoor: (key: string) => Promise<number>; closeDoor: () => void }
      // Tells the site the address, or null when this is turned off.
      report: (address: string | null) => Promise<Report>
      changed: () => void
      clock?: () => number
    },
  ) {
    db.exec('CREATE TABLE IF NOT EXISTS door(id INTEGER PRIMARY KEY CHECK(id=1), on_ INTEGER NOT NULL)')
    this.now.on = db.prepare('SELECT on_ FROM door').get()?.on_ === 1
    if (this.now.on) this.now.state = 'starting'
  }
  private clock() {
    return (this.opts.clock ?? Date.now)()
  }
  state(): DoorState {
    return { ...this.now }
  }
  open() {
    return this.now.state === 'open'
  }
  private set(next: Omit<DoorState, 'on'>) {
    const was = JSON.stringify(this.now)
    this.now = { on: this.now.on, ...next }
    if (JSON.stringify(this.now) !== was) this.opts.changed()
  }
  async turn(on: boolean): Promise<DoorState> {
    this.db.prepare('INSERT OR REPLACE INTO door VALUES(1,?)').run(on ? 1 : 0)
    this.now.on = on
    if (on) {
      this.retryAt = this.failures = 0
      this.set({ state: 'starting' })
      void this.tick()
    } else {
      this.shut()
      this.set({ state: 'off' })
      // Closed here already. The site hears it now, or finds nobody home.
      await this.opts.report(null).catch(() => {})
    }
    return this.state()
  }
  private shut() {
    this.opts.tunnel.stop()
    this.opts.web.closeDoor()
    this.running = this.up = false
    this.key = ''
    this.reportAt = 0
  }
  dispose() {
    this.closed = true
    this.shut()
  }
  // Main calls this every few seconds.
  tick(): Promise<void> {
    if (!this.now.on || this.closed || this.clock() < this.retryAt) return Promise.resolve()
    return (this.busy ??= this.step().finally(() => (this.busy = undefined)))
  }
  private async step() {
    const gone = () => this.closed || !this.now.on
    try {
      const { tunnel, web, report } = this.opts
      const address = await tunnel.address()
      if (gone()) return
      if (address !== this.now.address) this.reportAt = 0
      if (this.clock() >= this.reportAt) {
        const answer = await report(address)
        if (gone()) return
        if (!answer.key) throw Error('The site gave no key. Update the site.')
        if (answer.key !== this.key || !this.running) {
          this.up = false
          const port = await web.openDoor(answer.key)
          if (gone()) return web.closeDoor()
          this.key = answer.key
          this.running = true
          tunnel.start(port, {
            link: (link) => {
              if (!gone() && !this.up) this.set({ state: 'enable', address, link })
            },
            end: (reason) => {
              if (gone()) return
              this.shut()
              this.fail(reason, address)
            },
          })
        }
        this.now.address = address
        const allowed = answer.state === 'allowed'
        // While the owner is about to allow it, look often.
        this.reportAt = this.clock() + (allowed ? 10 * minute : 0)
        this.allowed = allowed
      }
      this.up = await tunnel.ready()
      if (gone()) return
      if (this.up) {
        this.failures = 0
        this.set({ state: this.allowed ? 'open' : 'waiting', address })
      } else if (this.now.state !== 'enable' && this.now.state !== 'error')
        this.set({ state: 'starting', address })
    } catch (e) {
      if (!gone()) this.fail((e as Error).message, this.now.address)
    }
  }
  private allowed = false
  private fail(error: string, address?: string) {
    this.retryAt = this.clock() + Math.min(5 * minute, 15_000 * 2 ** this.failures++)
    this.set({ state: 'error', error, ...(address && { address }) })
  }
}
