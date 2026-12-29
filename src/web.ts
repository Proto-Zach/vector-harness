import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import https from 'node:https'
import { randomBytes, randomInt, createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Passkeys } from './passkeys.js'
import { readFileSync, existsSync } from 'node:fs'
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
const policy =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
type Endpoint = { ip: string; host: string; port: number; tls?: { key: Buffer; cert: Buffer } }
const day = 86_400_000
const lifetime = 365 * day
const digest = (token: string) => createHash('sha256').update(token).digest('hex')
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
  ) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS web_sessions (digest TEXT PRIMARY KEY, origin TEXT NOT NULL, expires INTEGER NOT NULL, paired INTEGER NOT NULL)',
    )
    db.prepare('DELETE FROM web_sessions WHERE expires <= ?').run(Date.now())
    this.passkeys = new Passkeys(db)
  }
  private session(key: string) {
    return key
      ? (this.db
          .prepare('SELECT expires, paired FROM web_sessions WHERE digest=? AND origin=? AND expires>?')
          .get(key, this.origin, Date.now()) as { expires: number; paired: number } | undefined)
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
    for (const [res, key] of this.streams) {
      if (!this.session(key)) this.disconnect(key)
      else if (res.writableLength > 1_000_000) res.destroy()
      else res.write('data: ' + JSON.stringify(event) + '\n\n')
    }
  }
  private sweep() {
    this.db.prepare('DELETE FROM web_sessions WHERE expires <= ?').run(Date.now())
    for (const key of new Set(this.streams.values())) if (!this.session(key)) this.disconnect(key)
    for (const res of this.streams.keys()) res.write(': keepalive\n\n')
  }
  async listen(endpoint: Endpoint) {
    const { ip, host, port, tls } = endpoint
    this.error = ''
    const cookie = tls ? '__Host-Vector' : 'VectorDevice'
    const request = async (req: IncomingMessage, res: ServerResponse) => {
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
      const deny = (error = 'Access denied') => json(403, { error })
      const remote = req.socket.remoteAddress || ''
      if (!this.origin || req.headers.host !== new URL(this.origin).host || !remote || remote !== '127.0.0.1')
        return deny()
      if (req.headers.origin && req.headers.origin !== this.origin)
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
      const signed = this.session(key)
      const setCookie = (value: string, seconds = lifetime / 1000) =>
        res.setHeader(
          'Set-Cookie',
          cookie +
            '=' +
            value +
            '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' +
            seconds +
            (tls ? '; Secure' : ''),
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
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' })
          res.write('data: null\n\n')
          this.streams.set(res, key)
          res.on('close', () => this.streams.delete(res))
          return
        }
        if (url === '/guide' && !signed) return deny()
        const asset = /^\/assets\/[a-z0-9_-]+\.(css|js)$/i.test(url)
        if (!asset && url !== '/' && url !== '/guide') return json(404, { error: 'Unknown page' })
        const file =
          url === '/guide'
            ? path.join(this.home, 'GUIDE.html')
            : path.join(this.home, 'dist', asset ? url.slice(1) : 'index.html')
        const type = url.endsWith('.js') ? 'text/javascript' : url.endsWith('.css') ? 'text/css' : 'text/html'
        const body = readFileSync(file, 'utf8').replace("connect-src 'none'", "connect-src 'self'")
        res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
        res.end(body)
        return
      }
      if (
        req.method !== 'POST' ||
        req.headers.origin !== this.origin ||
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
      if (generation !== this.generation || !this.origin) return deny()
      const trust = (paired: number) => {
        const token = randomBytes(32).toString('hex')
        this.db
          .prepare('INSERT INTO web_sessions(digest,origin,expires,paired) VALUES(?,?,?,?)')
          .run(digest(token), this.origin, Date.now() + lifetime, paired)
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
          if (url.endsWith('/options')) return json(200, await this.passkeys.beginLogin(this.origin))
          await this.passkeys.finishLogin(this.origin, payload.id, payload.response)
          if (generation !== this.generation || !this.origin) return deny()
          return trust(0)
        } catch {
          return deny('Could not verify a passkey for this desktop. Try again or pair with a code.')
        }
      }
      const current = this.session(key)
      if (!current) return deny()
      if (url === '/passkey/register/options' || url === '/passkey/register') {
        if (!current.paired || current.paired + 600000 <= Date.now())
          return deny('For security, sign out and pair with a new desktop code before adding a passkey.')
        if (url.endsWith('/options'))
          return json(200, await this.passkeys.beginRegistration(this.origin, key))
        await this.passkeys.finishRegistration(this.origin, key, payload.response)
        this.db.prepare('UPDATE web_sessions SET paired=0 WHERE digest=?').run(key)
        return json(200, { ok: true })
      }
      if (url === '/logout') {
        this.revoke(key)
        setCookie('', 0)
        return json(200, { ok: true })
      }
      if (url !== '/rpc' || !allowed.has(payload.op)) return deny()
      const result = await this.route(payload.op, payload.data || {})
      json(200, { result })
    }
    const handler = (req: IncomingMessage, res: ServerResponse) =>
      void request(req, res).catch((e) => {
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
    const server = (this.server = tls
      ? https.createServer({ ...tls, minVersion: 'TLSv1.2' }, handler)
      : http.createServer(handler))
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
    this.heartbeat = setInterval(() => this.sweep(), 18000).unref()
    return this.origin
  }
  close() {
    this.generation++
    this.code = ''
    this.disconnect()
    this.forward?.close()
    this.forward = undefined
    clearInterval(this.heartbeat)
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
