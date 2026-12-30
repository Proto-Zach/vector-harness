import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import https from 'node:https'
import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Passkeys } from './passkeys.js'
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs'
import { gzip, brotliCompress, constants as zlib } from 'node:zlib'
import { promisify } from 'node:util'
import path from 'node:path'
import { networkInterfaces } from 'node:os'
import type { Live } from './shared.js'
import { Tailnet, tailIP } from './tailnet.js'
import { learnOps } from './learn/types.js'
import { lifeOps } from './life/types.js'
export { tailIP }

const allowed = new Set<string>([
  ...learnOps,
  ...lifeOps,
  'rendererFault',
  'feedbackSubmit',
  'feedbackList',
  'feedbackImage',
  'feedbackStatus',
  'feedbackSeen',
  'feedbackCapture',
  'labSetup',
  'view',
  'inbox',
  'modules',
  'update',
  'select',
  'newThread',
  'chatMode',
  'defaultMode',
  'resume',
  'model',
  'settings',
  'send',
  'approve',
  'stop',
  'steer',
  'refresh',
  'list',
  'read',
  'write',
  'history',
  'version',
  'host',
  'revoke',
  'browser',
  'terminal',
  'cancelTool',
  'scheduleCreate',
  'scheduleToggle',
  'scheduleList',
  'scheduleDelete',
  'scheduleRun',
  'boardList',
  'boardCreate',
  'boardUpdate',
  'boardMove',
  'boardDelete',
  'boardStart',
  'boardScrum',
  'boardAuto',
  'environmentList',
  'environmentPreview',
  'environmentCreate',
  'environmentFiles',
  'environmentReview',
  'environmentApply',
  'sharedWindow',
])
// All that a home screen widget may do, however it got its pairing.
const widgetOps = new Set(['inbox', 'approve', 'send'])
const policy =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
type Endpoint = { ip: string; host: string; port: number; tls?: { key: Buffer; cert: Buffer } }
const day = 86_400_000
const lifetime = 365 * day
const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const gzipAsync = promisify(gzip)
const brotliAsync = promisify(brotliCompress)
// Phones reach the desktop over Tailscale, often through a relay on cellular.
// A project view can be several megabytes of JSON, so compress anything worth it.
type Encoding = 'br' | 'gzip' | ''
export function pickEncoding(header: string | string[] | undefined): Encoding {
  const accepted = String(header || '')
    .toLowerCase()
    .split(',')
    .map((x) => x.trim().split(';'))
    .filter(([, q]) => !q || !/^q=0(\.0*)?$/.test(q.trim()))
    .map(([name]) => name)
  return accepted.includes('br') ? 'br' : accepted.includes('gzip') ? 'gzip' : ''
}
export function compress(body: Buffer, encoding: Encoding, quality: 'fast' | 'small' = 'fast') {
  if (encoding === 'br')
    return brotliAsync(body, {
      params: {
        [zlib.BROTLI_PARAM_QUALITY]: quality === 'fast' ? 4 : 9,
        [zlib.BROTLI_PARAM_SIZE_HINT]: body.length,
      },
    })
  if (encoding === 'gzip') return gzipAsync(body, { level: quality === 'fast' ? 5 : 9 })
  return Promise.resolve(body)
}
// Live text is batched briefly; full refresh signals are throttled because each
// one makes every browser download the whole project view.
const textDelay = 40
const refreshGap = 400
// The packaged page forbids network access; the browser build talks back to this server.
const allowConnect = (s: string) => s.replace("connect-src 'none'", "connect-src 'self'")
// Compares without telling how much matched.
function sameSecret(given: string | string[] | undefined, key: string) {
  const hash = (text: string) => createHash('sha256').update(text).digest()
  return typeof given === 'string' && timingSafeEqual(hash(given), hash(key))
}
function siteOrigin(given: string | string[] | undefined): string {
  if (typeof given !== 'string' || !URL.canParse(given)) return ''
  const url = new URL(given)
  const local = url.protocol === 'http:' && url.hostname === '127.0.0.1'
  return url.origin === given && (url.protocol === 'https:' || local) ? given : ''
}
export class Web {
  private forward?: Tailnet
  private passkeys: Passkeys
  private loginAttempts: number[] = []
  private generation = 0
  private streams = new Map<ServerResponse, string>()
  private code = ''
  private expires = 0
  private attempts = 0
  private heartbeat?: NodeJS.Timeout
  private server?: http.Server
  private pending = ''
  private textTimer?: NodeJS.Timeout
  private refreshTimer?: NodeJS.Timeout
  private lastRefresh = 0
  private assets = new Map<string, { mtime: number; raw: Buffer; packed: Map<Encoding, Promise<Buffer>> }>()
  origin = ''
  error = ''
  async checkForward() {
    const forward = this.forward
    if (forward && !(await forward.active()) && this.forward === forward) this.close()
  }
  reloadCertificate(tls: { key: Buffer; cert: Buffer }) {
    if (this.server instanceof https.Server) this.server.setSecureContext(tls)
  }
  constructor(
    private home: string,
    private route: (op: string, data: any) => Promise<any>,
    private db = new DatabaseSync(':memory:'),
    private nudged: () => void = () => {},
  ) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS web_sessions (digest TEXT PRIMARY KEY, origin TEXT NOT NULL, expires INTEGER NOT NULL, paired INTEGER NOT NULL)',
    )
    if (!db.prepare("SELECT 1 FROM pragma_table_info('web_sessions') WHERE name='widget'").get())
      db.exec('ALTER TABLE web_sessions ADD COLUMN widget INTEGER NOT NULL DEFAULT 0')
    db.prepare('DELETE FROM web_sessions WHERE expires <= ?').run(Date.now())
    this.passkeys = new Passkeys(db)
  }
  // Without an origin: is this device still paired at all? Its stream was opened
  // with the origin checked.
  private session(key: string, origin?: string) {
    return key
      ? (this.db
          .prepare(
            'SELECT expires, paired, widget FROM web_sessions WHERE digest=? AND origin=coalesce(?,origin) AND expires>?',
          )
          .get(key, origin ?? null, Date.now()) as
          { expires: number; paired: number; widget: number } | undefined)
      : undefined
  }
  issue() {
    this.code = randomInt(100000000).toString().padStart(8, '0')
    this.expires = Date.now() + 3 * 60_000
    this.attempts = 0
    return this.code
  }
  revoke(key?: string) {
    if (key) this.db.prepare('DELETE FROM web_sessions WHERE digest=?').run(key)
    else {
      this.generation++
      this.db.exec('DELETE FROM web_sessions')
      this.passkeys.revokeAll()
      this.code = ''
    }
    this.disconnect(key)
  }
  private disconnect(key?: string) {
    for (const [res, token] of this.streams)
      if (!key || token === key) {
        res.end()
        this.streams.delete(res)
      }
  }
  send(event: Live | null) {
    if (!this.streams.size) return
    if (event) {
      this.pending += 'data: ' + JSON.stringify(event) + '\n\n'
      this.textTimer ??= setTimeout(() => this.flushText(), textDelay)
    } else
      this.refreshTimer ??= setTimeout(
        () => this.flushRefresh(),
        Math.max(0, this.lastRefresh + refreshGap - Date.now()),
      )
  }
  private flushText() {
    clearTimeout(this.textTimer)
    this.textTimer = undefined
    const out = this.pending
    this.pending = ''
    if (out) this.write(out)
  }
  private flushRefresh() {
    this.refreshTimer = undefined
    // Text queued before the refresh must arrive first.
    this.flushText()
    this.lastRefresh = Date.now()
    this.write('data: null\n\n')
  }
  private write(chunk: string) {
    for (const [res, key] of this.streams) {
      if (!this.session(key)) this.disconnect(key)
      else if (res.writableLength > 1_000_000) res.destroy()
      else res.write(chunk)
    }
  }
  // Compress the app bundle ahead of the first visit so the phone's first load
  // is not held up while the desktop packs a megabyte of JavaScript.
  private warm() {
    const dir = path.join(this.home, 'dist', 'assets')
    let files: string[] = []
    try {
      files = readdirSync(dir).filter((f) => /^[a-z0-9_-]+\.(css|js)$/i.test(f))
    } catch {
      return
    }
    for (const encoding of ['br', 'gzip'] as const)
      for (const f of files) void this.asset(path.join(dir, f), encoding).catch(() => {})
  }
  private asset(file: string, encoding: Encoding) {
    const mtime = statSync(file).mtimeMs
    let entry = this.assets.get(file)
    if (!entry || entry.mtime !== mtime) {
      const text = readFileSync(file, 'utf8')
      entry = { mtime, raw: Buffer.from(allowConnect(text)), packed: new Map() }
      this.assets.set(file, entry)
    }
    if (!encoding || entry.raw.length < 1024)
      return Promise.resolve({ body: entry.raw, encoding: '' as Encoding })
    let packed = entry.packed.get(encoding)
    if (!packed) {
      packed = compress(entry.raw, encoding, 'small')
      entry.packed.set(encoding, packed)
      packed.catch(() => entry!.packed.delete(encoding))
    }
    return packed.then((body) => ({ body, encoding }))
  }
  private sweep() {
    this.db.prepare('DELETE FROM web_sessions WHERE expires <= ?').run(Date.now())
    for (const key of new Set(this.streams.values())) if (!this.session(key)) this.disconnect(key)
    for (const res of this.streams.keys()) res.write(': keepalive\n\n')
  }
  private async request(req: IncomingMessage, res: ServerResponse, door: boolean) {
    res.setHeader('Content-Security-Policy', policy)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const json = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    const encoding = pickEncoding(req.headers['accept-encoding'])
    const packed = async (status: number, type: string, body: Buffer, as: Encoding) => {
      const headers: Record<string, string | number> = { 'Content-Type': type, Vary: 'Accept-Encoding' }
      if (as) headers['Content-Encoding'] = as
      headers['Content-Length'] = body.length
      res.writeHead(status, headers)
      res.end(body)
    }
    const deny = (error = 'Access denied') => json(403, { error })
    if (req.socket.remoteAddress !== '127.0.0.1') return deny()
    // The door's requests come from the site, which says where the browser is.
    // It is believed because only the site has the key.
    if (door && !(this.door && sameSecret(req.headers['x-vector-door'], this.door.key))) return deny()
    // The site has work for this PC: look now instead of within a minute. It
    // says nothing and starts nothing else, so the site's key is enough.
    if (door && req.method === 'POST' && req.url === '/nudge') {
      req.resume()
      this.nudged()
      return json(200, { ok: true })
    }
    const origin = door ? siteOrigin(req.headers['x-vector-origin']) : this.origin
    if (!origin || (!door && req.headers.host !== new URL(origin).host)) return deny()
    const open = () => (door ? !!this.door : !!this.origin)
    const secure = origin.startsWith('https:') || door
    const cookie = secure ? '__Host-Vector' : 'VectorDevice'
    if (req.headers.origin && req.headers.origin !== origin)
      return deny(
        'Open the Vector address directly in Safari and reload. The browser sent a different origin.',
      )
    if (req.headers['sec-fetch-site'] === 'cross-site' && req.url !== '/') return deny()
    const url = req.url || ''
    const token =
      req.headers.cookie
        ?.split(/;\s*/)
        .find((s) => s.startsWith(cookie + '='))
        ?.slice(cookie.length + 1) || ''
    const key = /^[a-f0-9]{64}$/.test(token) ? digest(token) : ''
    const signed = this.session(key, origin)
    // The site says when the caller is a widget. Its pairing stays a widget's.
    const widget = (door && req.headers['x-vector-scope'] === 'widget') || !!signed?.widget
    if (widget && !['/pair', '/rpc', '/logout'].includes(url)) return deny()
    const setCookie = (value: string, seconds = lifetime / 1000) =>
      res.setHeader(
        'Set-Cookie',
        cookie +
          '=' +
          value +
          '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' +
          seconds +
          (secure ? '; Secure' : ''),
      )
    if (
      signed &&
      signed.expires <= Date.now() + lifetime - day &&
      (url === '/session' || url === '/events' || url === '/rpc')
    ) {
      this.db.prepare('UPDATE web_sessions SET expires=? WHERE digest=?').run(Date.now() + lifetime, key)
      setCookie(token)
    }
    if (req.method === 'GET') {
      if (url === '/session') return json(200, { ok: !!signed })
      if (url === '/events') {
        if (!signed) return json(401, { error: 'Pair your browser.' })
        if (this.streams.size >= 16) return json(429, { error: 'Too many connections.' })
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'X-Accel-Buffering': 'no',
          // A proxy that compresses would hold small events back.
          'Cache-Control': 'no-store, no-transform',
        })
        res.write('data: null\n\n')
        this.streams.set(res, key)
        res.on('close', () => this.streams.delete(res))
        return
      }
      if (url === '/guide' && !signed) return deny()
      const asset = /^\/assets\/[a-z0-9_-]+\.(css|js|woff2)$/i.test(url)
      if (!asset && url !== '/' && url !== '/guide') return json(404, { error: 'Unknown page' })
      const file =
        url === '/guide'
          ? path.join(this.home, 'GUIDE.html')
          : path.join(this.home, 'dist', asset ? url.slice(1) : 'index.html')
      const type = url.endsWith('.js') ? 'text/javascript' : url.endsWith('.css') ? 'text/css' : 'text/html'
      // A font is binary and already compressed.
      if (url.endsWith('.woff2')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        return packed(200, 'font/woff2', readFileSync(file), '')
      }
      // Built assets carry a content hash, so the phone can keep them. The page
      // itself stays uncached so a desktop update reaches the browser.
      if (asset) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      if (door && !asset) {
        // On the site everything of Vector's sits under /pc (web-client.ts).
        const page = allowConnect(readFileSync(file, 'utf8'))
          .replaceAll('"./assets/', '"/pc/assets/')
          .replace('<title>', '<meta name="vector-root" content="/pc" />\n    <title>')
        return packed(200, type + '; charset=utf-8', Buffer.from(page), '')
      }
      const out = await this.asset(file, encoding)
      return packed(200, type + '; charset=utf-8', out.body, out.encoding)
    }
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      req.headers['x-vector'] !== '1' ||
      req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json'
    )
      return deny(
        'The browser did not send the required request headers. Reload the page directly in Safari.',
      )
    const signin = url === '/passkey/signin' || url === '/passkey/signin/options'
    if (!signed && url !== '/pair' && !signin) return json(401, { error: 'Pair your browser.' })
    const generation = this.generation
    if (signin) {
      this.loginAttempts = this.loginAttempts.filter((at) => at > Date.now() - 60000)
      if (this.loginAttempts.length >= 60) return json(429, { error: 'Wait a minute before trying again.' })
      this.loginAttempts.push(Date.now())
    }
    let bytes = 0
    const chunks = []
    for await (const chunk of req) {
      bytes += chunk.length
      if (bytes > (url === '/pair' ? 128 : url.startsWith('/passkey/') ? 65536 : 10_000_000))
        return json(413, { error: 'Message too large.' })
      chunks.push(chunk)
    }
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (generation !== this.generation || !open()) return deny()
    const trust = (paired: number) => {
      const token = randomBytes(32).toString('hex')
      this.db
        .prepare('INSERT INTO web_sessions(digest,origin,expires,paired,widget) VALUES(?,?,?,?,?)')
        .run(digest(token), origin, Date.now() + lifetime, paired, widget ? 1 : 0)
      if (key) this.revoke(key)
      setCookie(token)
      return json(200, { ok: true })
    }
    if (url === '/pair') {
      if (this.attempts >= 5) return json(429, { error: 'Request a new code.' })
      if (!this.code || this.expires <= Date.now() || payload.code !== this.code) {
        this.attempts++
        return deny(
          !this.code
            ? 'No active code. Click Pair browser in Vector on the PC.'
            : this.expires <= Date.now()
              ? 'The code expired. Request a new one on the PC.'
              : 'That code does not match the latest code on the PC.',
        )
      }
      this.code = ''
      return trust(Date.now())
    }
    if (signin) {
      try {
        if (url.endsWith('/options')) return json(200, await this.passkeys.beginLogin(origin))
        await this.passkeys.finishLogin(origin, payload.id, payload.response)
        if (generation !== this.generation || !open()) return deny()
        return trust(0)
      } catch {
        return deny('Could not verify a passkey for this desktop. Try again or pair with a code.')
      }
    }
    const current = this.session(key, origin)
    if (!current) return deny()
    if (url === '/passkey/register/options' || url === '/passkey/register') {
      if (!current.paired || current.paired + 600000 <= Date.now())
        return deny('For security, sign out and pair with a new desktop code before adding a passkey.')
      if (url.endsWith('/options')) return json(200, await this.passkeys.beginRegistration(origin, key))
      await this.passkeys.finishRegistration(origin, key, payload.response)
      this.db.prepare('UPDATE web_sessions SET paired=0 WHERE digest=?').run(key)
      return json(200, { ok: true })
    }
    if (url === '/logout') {
      this.revoke(key)
      setCookie('', 0)
      return json(200, { ok: true })
    }
    if (url !== '/rpc' || !allowed.has(payload.op)) return deny()
    // A widget answers once. Standing permissions are given in Vector itself.
    if (widget && (!widgetOps.has(payload.op) || payload.data?.decision === 'save')) return deny()
    const result = await this.route(payload.op, payload.data || {})
    const body = Buffer.from(JSON.stringify({ result }))
    if (!encoding || body.length < 2048) return packed(200, 'application/json', body, '')
    return packed(200, 'application/json', await compress(body, encoding), encoding)
  }
  private handler(door: boolean) {
    return (req: IncomingMessage, res: ServerResponse) =>
      void this.request(req, res, door).catch((e) => {
        if (res.headersSent) {
          res.end()
          return
        }
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            error: e instanceof SyntaxError ? 'Invalid request' : String(e.message).slice(0, 600),
          }),
        )
      })
  }
  // The way in for the self-care site, which forwards a signed-in owner's
  // browser here through a tunnel (door.ts). The tunnel's address is public, so
  // nothing is answered without the key.
  private door?: { key: string; server: http.Server }
  async openDoor(key: string): Promise<number> {
    if (key.length < 32) throw Error('The site’s key is too short.')
    this.closeDoor()
    const server = http.createServer(this.handler(true))
    server.keepAliveTimeout = 65_000
    server.headersTimeout = 70_000
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    this.door = { key, server }
    this.beat()
    this.warm()
    return (server.address() as { port: number }).port
  }
  closeDoor() {
    this.door?.server.close()
    this.door?.server.closeAllConnections()
    this.door = undefined
  }
  private beat() {
    this.heartbeat ??= setInterval(() => this.sweep(), 18000).unref()
  }
  async listen(endpoint: Endpoint) {
    const { ip, host, port, tls } = endpoint
    this.error = ''
    const handler = this.handler(false)
    const server = (this.server = tls
      ? https.createServer({ ...tls, minVersion: 'TLSv1.2' }, handler)
      : http.createServer(handler))
    // Reuse connections across a slow tailnet path instead of paying a new TLS
    // handshake for each request after five idle seconds.
    server.keepAliveTimeout = 65_000
    server.headersTimeout = 70_000
    if (server instanceof https.Server) {
      this.forward = new Tailnet(server, (reason) => {
        this.error = reason
        this.close()
      })
      try {
        await this.forward.open()
      } catch (e) {
        this.close()
        throw e
      }
      this.origin = new URL('https://' + host + ':' + port).origin
    } else {
      if (ip !== '127.0.0.1') throw Error('Plain HTTP is restricted to local tests.')
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, ip, () => resolve())
      })
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw Error('Web address unavailable.')
      this.origin = new URL('http://' + host + ':' + addr.port).origin
    }
    this.beat()
    this.warm()
    return this.origin
  }
  close() {
    clearTimeout(this.textTimer)
    clearTimeout(this.refreshTimer)
    this.textTimer = this.refreshTimer = undefined
    this.pending = ''
    this.generation++
    this.code = ''
    this.disconnect()
    this.forward?.close()
    this.forward = undefined
    if (!this.door) {
      clearInterval(this.heartbeat)
      this.heartbeat = undefined
    }
    this.server?.close()
    this.server?.closeAllConnections()
    this.origin = ''
  }
}
export function endpoint(file: string): Endpoint | undefined {
  if (!existsSync(file)) return
  const { ip, host } = JSON.parse(readFileSync(file, 'utf8'))
  if (
    !tailIP(ip) ||
    !Object.entries(networkInterfaces()).some(
      ([name, nics]) => /^Tailscale$/i.test(name) && nics?.some((n) => n.address === ip),
    )
  )
    throw Error('Waiting for Tailscale. Vector will retry automatically.')
  if (typeof host !== 'string' || !/^[a-z0-9.-]+$/.test(host)) throw Error('Invalid host')
  const tlsPath = path.join(path.dirname(file), 'tls')
  return {
    ip,
    host,
    port: 443,
    tls: {
      key: readFileSync(path.join(tlsPath, 'key.pem')),
      cert: readFileSync(path.join(tlsPath, 'cert.pem')),
    },
  }
}
