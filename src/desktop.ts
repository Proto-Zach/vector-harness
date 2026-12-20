import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { redact } from './tools.js'
import { unpacked } from './app-paths.js'
type Target = { id: string; title: string; app: string }
type Control = { id: string; op: 'press' | 'replace'; label: string }
const helper = unpacked(fileURLToPath(new URL('./Desktop.exe', import.meta.url)))
export function native(payload: Record<string, string>, signal?: AbortSignal): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      helper,
      [],
      { windowsHide: true, signal, timeout: 9000, encoding: 'utf8' },
      (err, stdout) => {
        if (err) return reject(Error('Windows app did not respond. Try another window.'))
        try {
          const result = JSON.parse(stdout)
          if (result.error) throw Error(result.error)
          resolve(result)
        } catch (e) {
          reject(e)
        }
      },
    )
    child.stdin?.on('error', reject)
    child.stdin?.end(JSON.stringify(payload))
  })
}
export class Desktop {
  target?: Target
  owner = ''
  controls = new Map<string, Control>()
  counter = 0
  private busy = false
  constructor(private use = native) {}
  async windows(): Promise<Target[]> {
    return this.use({ op: 'windows' })
  }
  async select(pid: string, key: string) {
    if (!key) {
      this.target = undefined
      this.owner = ''
      this.controls.clear()
      return
    }
    const item = (await this.windows()).find((w) => w.id === key)
    if (!item) throw Error('Window is no longer available.')
    this.controls.clear()
    this.target = item
    this.owner = pid
  }
  async request(
    pid: string,
    args: { action: string; key?: string; text?: string },
    signal: AbortSignal,
    confirm: (title: string, detail: string) => Promise<unknown>,
  ) {
    const target = this.target
    if (!target || pid !== this.owner)
      throw Error('No window shared with this project. Select one in Desktop.')
    if (this.busy) throw Error('Desktop is in use by another thread.')
    this.busy = true
    const check = () => {
      signal.throwIfAborted()
      if (target !== this.target || pid !== this.owner) throw Error('Window sharing ended.')
    }
    try {
      check()
      if (args.action === 'inspect') {
        this.controls.clear()
        const info = await this.use({ op: 'inspect', window: target.id }, signal)
        check()
        const rows = (info.controls as Control[]).map((item) => {
          const key = String(++this.counter)
          this.controls.set(key, item)
          return key + ' ' + item.op + ' ' + item.label
        })
        const body = redact(target.title + '\n' + rows.join('\n') + '\n' + info.text.slice(0, 5000))
        await confirm('Share this app snapshot with the agent?', body)
        check()
        return body
      }
      const ctl = this.controls.get(args.key || '')
      if (!ctl || args.action !== ctl.op)
        throw Error('Inspect the window first and choose a current control.')
      await confirm(
        ctl.op === 'press' ? 'Press this button?' : 'Replace the entire field?',
        target.title + '\n' + ctl.label + '\n' + (args.text || ''),
      )
      check()
      if (!this.controls.has(args.key!)) throw Error('Control expired.')
      this.controls.clear()
      const result = await this.use(
        { op: ctl.op, control: ctl.id, window: target.id, value: args.text || '' },
        signal,
      )
      return result.text as string
    } finally {
      this.busy = false
    }
  }
}
