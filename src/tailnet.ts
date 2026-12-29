import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { isIP } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Server } from 'node:https'

const exe = join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe')
export const tailscale = exe
const run = promisify(execFile)
const status = async () =>
  JSON.parse((await run(exe, ['serve', 'status', '--json'], { windowsHide: true, timeout: 5000 })).stdout)
export const tailIP = (ip: string) => isIP(ip) === 4 && /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
export class Tailnet {
  private cli?: ChildProcess
  private dest = ''
  async active() {
    const config = await status()
    return (
      !!this.cli &&
      Object.values(config.Foreground || {}).some((x: any) => x.TCP?.['443']?.TCPForward === this.dest)
    )
  }
  constructor(
    private server: Server,
    private offline: (error: string) => void,
  ) {}
  async bind() {
    await new Promise<void>((ok, fail) => {
      this.server.once('error', fail)
      this.server.listen(0, '127.0.0.1', () => ok())
    })
    const a = this.server.address()
    if (!a || typeof a === 'string') throw Error('Local listener unavailable.')
    return a.port
  }
  async open() {
    const existing = await status()
    if (existing.TCP?.['443'] || Object.values(existing.Foreground || {}).some((x: any) => x.TCP?.['443']))
      throw Error('Another Tailscale service is using port 443.')
    const dest = (this.dest = '127.0.0.1:' + (await this.bind()))
    const cli = spawn(exe, ['serve', '--tcp=443', 'tcp://' + dest], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore'],
    })
    this.cli = cli
    const fail = () => {
      if (this.cli === cli) {
        this.close()
        this.offline('Tailscale forwarding stopped. Retrying automatically.')
      }
    }
    cli.once('error', fail)
    cli.once('exit', fail)
    for (let i = 0; i < 12 && this.cli === cli; i++) {
      await sleep(250)
      if (await this.active()) return
    }
    throw Error('Unable to start private Tailscale forwarding.')
  }
  close() {
    const cli = this.cli
    this.cli = undefined
    if (cli && cli.exitCode === null) cli.kill()
  }
}
