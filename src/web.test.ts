import test from 'node:test'
import assert from 'node:assert/strict'
import { Web, tailIP } from './web.js'
import { chromium, webkit } from 'playwright'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { Engine } from './engine.js'
import { Store, project, thread } from './store.js'
import { Tools } from './tools.js'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { Tailnet } from './tailnet.js'
const localhost = { ip: '127.0.0.1', host: '127.0.0.1', port: 0 }
test(
  'mobile HTTPS browser recovers with a passkey after losing its cookie',
  { timeout: 35000 },
  async (t) => {
    // Use a disposable certificate and replace only the Tailscale transport.
    const { pki } = createRequire(import.meta.url)('node-forge')
    const pair = pki.rsa.generateKeyPair(2048)
    const cert = pki.createCertificate()
    cert.publicKey = pair.publicKey
    cert.validity.notAfter = new Date(Date.now() + 3600000)
    cert.setSubject([{ name: 'commonName', value: 'localhost' }])
    cert.setIssuer(cert.subject.attributes)
    cert.sign(pair.privateKey)
    const tls = {
      key: Buffer.from(pki.privateKeyToPem(pair.privateKey)),
      cert: Buffer.from(pki.certificateToPem(cert)),
    }
    const endpoint = { ...localhost, host: 'localhost', tls }
    t.mock.method(Tailnet.prototype, 'open', async function (this: Tailnet) {
      endpoint.port = await this.bind()
    })
    const db = new Store(':memory:')
    db.save(project(process.cwd(), 'Phone', 'demo'))
    const engine = new Engine(db, new Tools(os.tmpdir()), () => {})
    const web = new Web(
      process.cwd(),
      async (op) => {
        assert.equal(op, 'view')
        return engine.view()
      },
      db.db,
    )
    t.after(() => {
      web.close()
      db.db.close()
    })
    await web.listen(endpoint)
    web.origin = 'https://localhost:' + endpoint.port
    const browser = await chromium.launch({ channel: 'msedge', headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage({
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    page.setDefaultTimeout(8000)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    })
    await page.goto(web.origin)
    await page.locator('#web-code').fill(web.issue())
    await page.getByText('Connect to desktop').click()
    await page.getByTitle('Connections', { exact: true }).click()
    const enrolled = page.waitForResponse((r) => r.url().endsWith('/passkey/register'))
    await page.getByText('Add passkey', { exact: true }).click()
    assert.equal((await enrolled).status(), 200)
    await page.context().clearCookies()
    await page.reload()
    await page.getByText('Sign in with a passkey').click()
    await page.getByText('What are we working on?').waitFor()
    const cookie = (await page.context().cookies()).find((c) => c.name === '__Host-Vector')
    assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Strict')
    web.revoke()
    await page.locator('#web-code').waitFor()
    await page.getByText('Sign in with a passkey').click()
    await page.getByText(/Could not verify a passkey/).waitFor()
  },
)
test('web authentication restricts RPC, origins, pairing attempts and logout', async (t) => {
  const web = new Web(process.cwd(), async (op) => op)
  t.after(() => web.close())
  const origin = await web.listen(localhost)
  let cookie = ''
  const post = (path: string, data: object, source = origin) =>
    fetch(origin + path, {
      method: 'POST',
      body: JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', 'X-Vector': '1', Origin: source, Cookie: cookie },
    })
  assert.equal(tailIP('100.99.198.78'), true)
  assert.equal(tailIP('192.168.0.12'), false)
  assert.equal((await post('/rpc', { op: 'view' })).status, 401)
  assert.equal((await post('/rpc', { op: 'chatMode' })).status, 401)
  const old = web.issue()
  for (let i = 0; i < 5; i++) assert.equal((await post('/pair', { code: 'bad' })).status, 403)
  assert.equal((await post('/pair', { code: old })).status, 429)
  const code = web.issue()
  assert.equal((await post('/pair', { code }, 'https://other.invalid')).status, 403)
  const res = await post('/pair', { code })
  cookie = res.headers.get('set-cookie')!.split(';')[0]
  assert.equal(res.status, 200)
  assert.equal((await post('/pair', { code })).status, 403)
  assert.deepEqual(await (await post('/rpc', { op: 'view' })).json(), { result: 'view' })
  assert.equal((await post('/rpc', { op: 'loginClaude' })).status, 403)
  assert.equal((await post('/rpc', { op: 'pair' })).status, 403)
  assert.deepEqual(await (await post('/rpc', { op: 'lifeState' })).json(), { result: 'lifeState' })
  for (const op of [
    'importScan',
    'importExport',
    'importProjects',
    'importClear',
    'lifeConnect',
    'lifeDisconnect',
  ])
    assert.equal((await post('/rpc', { op })).status, 403)
  assert.equal((await post('/rpc', { op: 'view' }, 'https://example.org')).status, 403)
  assert.equal((await post('/logout', {})).status, 200)
  assert.equal((await post('/rpc', { op: 'view' })).status, 401)
})
for (const [width, height] of [
  [428, 926],
  [926, 428],
]) {
  test(`iPhone ${width}x${height} uses one pane with the composer on screen`, async (t) => {
    const db = new Store(':memory:')
    db.save(project(process.cwd(), 'Phone layout', 'demo'))
    const engine = new Engine(db, new Tools(os.tmpdir()), () => {}, undefined, null)
    const web = new Web(process.cwd(), async (op) => {
      if (op === 'view') return engine.view()
      throw Error('Unexpected operation')
    })
    const origin = await web.listen(localhost)
    t.after(() => {
      web.close()
      db.db.close()
    })
    const browser = await chromium.launch({ channel: 'msedge', headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true })
    page.setDefaultTimeout(6500)
    await page.goto(origin)
    await page.locator('#web-code').fill(web.issue())
    await page.getByText('Connect to desktop').click()
    await page.getByText('What are we working on?').waitFor()
    assert.ok(await page.locator('.pane-switch').isVisible(), 'pane switch visible')
    const shown = async () => [
      await page.locator('.coordinator').isVisible(),
      await page.locator('.workpane').isVisible(),
    ]
    assert.equal((await shown()).filter(Boolean).length, 1, 'exactly one pane shown')
    const box = await page.locator('.composer').first().boundingBox()
    assert.ok(box, 'composer rendered')
    assert.ok(
      box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
      `composer ${JSON.stringify(box)} within ${width}x${height}`,
    )
  })
}
test('web compresses large replies, caches hashed assets and coalesces refresh signals', async (t) => {
  const big = 'x'.repeat(200_000)
  const web = new Web(process.cwd(), async (op) => (op === 'view' ? { big } : op))
  t.after(() => web.close())
  const origin = await web.listen(localhost)
  const headers = { 'Content-Type': 'application/json', 'X-Vector': '1', Origin: origin }
  const paired = await fetch(origin + '/pair', {
    method: 'POST',
    headers,
    body: JSON.stringify({ code: web.issue() }),
  })
  const cookie = paired.headers.get('set-cookie')!.split(';')[0]
  const view = await fetch(origin + '/rpc', {
    method: 'POST',
    headers: { ...headers, Cookie: cookie, 'Accept-Encoding': 'gzip, br' },
    body: JSON.stringify({ op: 'view' }),
  })
  assert.equal(view.headers.get('content-encoding'), 'br')
  assert.ok(Number(view.headers.get('content-length')) < 10_000)
  assert.deepEqual(await view.json(), { result: { big } })
  const plain = await fetch(origin + '/rpc', {
    method: 'POST',
    headers: { ...headers, Cookie: cookie, 'Accept-Encoding': 'identity' },
    body: JSON.stringify({ op: 'view' }),
  })
  assert.equal(plain.headers.get('content-encoding'), null)
  assert.deepEqual(await plain.json(), { result: { big } })
  const page = await fetch(origin + '/')
  assert.equal(page.headers.get('cache-control'), 'no-store')
  const script = (await page.text()).match(/assets\/[\w-]+\.js/)
  if (script) {
    const asset = await fetch(origin + '/' + script[0], { headers: { 'Accept-Encoding': 'gzip' } })
    assert.equal(asset.status, 200)
    assert.equal(asset.headers.get('content-encoding'), 'gzip')
    assert.match(asset.headers.get('cache-control')!, /immutable/)
    await asset.arrayBuffer()
  }
  // The stylesheet's fonts arrive as they are on disk.
  const fonts = script ? readdirSync('dist/assets').filter((f) => f.endsWith('.woff2')) : []
  for (const name of fonts) {
    const font = await fetch(origin + '/assets/' + name)
    assert.equal(font.headers.get('content-type'), 'font/woff2')
    assert.deepEqual(Buffer.from(await font.arrayBuffer()), readFileSync('dist/assets/' + name))
  }
  const stream = await fetch(origin + '/events', { headers: { Cookie: cookie } })
  const reader = stream.body!.getReader()
  const decoder = new TextDecoder()
  let received = ''
  void (async () => {
    for (;;) {
      const chunk = await reader.read().catch(() => null)
      if (!chunk || chunk.done) return
      received += decoder.decode(chunk.value)
    }
  })()
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  await wait(100)
  received = ''
  web.send({ thread: 'a', text: 'one' })
  for (let i = 0; i < 20; i++) web.send(null)
  web.send({ thread: 'a', text: 'two' })
  await wait(300)
  const events = received.split('\n\n').filter(Boolean)
  assert.deepEqual(events, [
    'data: ' + JSON.stringify({ thread: 'a', text: 'one' }),
    'data: ' + JSON.stringify({ thread: 'a', text: 'two' }),
    'data: null',
  ])
  void reader.cancel()
})
for (const kind of ['Edge', 'WebKit']) {
  test(
    kind + ' mobile pairs, displays projects and receives live thread events',
    { skip: kind === 'WebKit' && !existsSync(webkit.executablePath()) },
    async (t) => {
      const db = new Store(':memory:')
      const p = project(process.cwd(), 'Browser test', 'demo')
      db.save(p)
      const web = new Web(process.cwd(), async (op, data) => {
        if (op === 'view') return engine.view()
        if (op === 'chatMode')
          return engine.setMode(p, engine.find(p, data.thread), data.mode, data.confirmed)
        throw Error('Unexpected operation')
      })
      // Scripted replies use the legacy loop, never a real provider.
      const engine = new Engine(db, new Tools(os.tmpdir()), (e) => web.send(e), undefined, null)
      const origin = await web.listen(localhost)
      t.after(() => {
        web.close()
        db.db.close()
      })
      const browser =
        kind === 'Edge'
          ? await chromium.launch({ channel: 'msedge', headless: true })
          : await webkit.launch({ headless: true })
      t.after(() => browser.close())
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      })
      page.setDefaultTimeout(6500)
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(origin)
      // WebKit sends Origin: null on POST when a page uses no-referrer.
      // Test the real form and keep rejecting null origins on the server.
      const pairing = page.waitForResponse((response) => response.url() === origin + '/pair')
      await page.locator('#web-code').fill(web.issue())
      await page.getByText('Connect to desktop').click()
      const response = await pairing
      assert.equal((await response.request().allHeaders()).origin, origin)
      assert.equal(response.status(), 200)
      await page.getByText('What are we working on?').waitFor()
      await page.getByLabel('Chat permissions').first().selectOption('plan')
      await page.locator('.chat-mode[data-mode="plan"]').first().waitFor()
      assert.equal(p.threads[0].mode, 'plan')
      assert.ok(
        await page
          .locator('.composer')
          .first()
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
      )
      // The Lab points to its Board; there is no separate bug inbox.
      p.lab = true
      engine.incidents.record('agent', 'read', 'Restricted path')
      engine.notify(null)
      await page.getByText(/arrive as cards on the Board tab/).waitFor()
      assert.equal(await page.getByRole('button', { name: /Bug inbox/ }).count(), 0)
      p.lab = false
      engine.notify(null)
      await engine.run(p, p.threads[0], 'Test browser')
      await page.getByText('Offline demo', { exact: true }).first().waitFor()
      const worker = thread('Layout review', 'codex')
      p.threads.push(worker)
      engine.infer = async () => 'Question for you: Which font?'
      await engine.run(p, worker, 'Review typography')
      const card = page.locator('.thread-card').filter({ hasText: 'Layout review' })
      await card.getByText('Needs reply').waitFor()
      await card.getByText(/Which font/).waitFor()
      await card.getByRole('button', { name: 'Open thread · Layout review' }).click()
      await page.getByLabel('Thread message').waitFor()
      engine.infer = async () => 'Applied.'
      await engine.run(p, worker, 'Use the default')
      await page.getByRole('button', { name: 'Coordinator', exact: true }).click()
      await card.getByText('Done').waitFor()
      engine.status = { codex: 'ChatGPT signed in' }
      engine.meter.refresh({ codex: [{ label: '7-day', usedPercent: 22 }] }, {}, Date.now())
      engine.meter.record(engine.model('codex'), { inputTokens: 15, outputTokens: 5 })
      engine.notify(null)
      await page.getByTitle('Connections', { exact: true }).click()
      await page.getByText('22% used', { exact: true }).waitFor()
      await page.getByText(/Tokens in Vector only/).click()
      await page.getByRole('cell', { name: '20', exact: true }).waitFor()
      if (process.env.VECTOR_SHOTS)
        await page.screenshot({ path: path.join(os.tmpdir(), 'vector-mobile.png') })
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth))
      assert.deepEqual(errors, [])
    },
  )
}
