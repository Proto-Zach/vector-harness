import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { chromium } from 'playwright'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import { Passkeys } from './passkeys.js'

const origin = 'https://vector.example.test'
const other = 'https://other.example.test'

test('passkey options require HTTPS, verification, a discoverable credential and a paired session', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const keys = new Passkeys(db)
  for (const bad of [
    'http://vector.example.test',
    origin + '/path',
    'https://127.0.0.1',
    'https://u@example.test',
  ]) {
    await assert.rejects(keys.beginRegistration(bad, 'session'), /HTTPS/)
    await assert.rejects(keys.beginLogin(bad), /HTTPS/)
  }
  await assert.rejects(keys.beginRegistration(origin, ''), /Pair/)
  const options = await keys.beginRegistration(origin, 'session')
  assert.equal(options.rp.id, 'vector.example.test')
  assert.equal(options.authenticatorSelection?.userVerification, 'required')
  assert.equal(options.authenticatorSelection?.residentKey, 'required')
  assert.equal(options.authenticatorSelection?.requireResidentKey, true)
  await assert.rejects(keys.beginLogin(origin), /No passkey/)
  const invalid = {} as RegistrationResponseJSON
  await assert.rejects(keys.finishRegistration(origin, 'other', invalid), /expired/)
  await assert.rejects(keys.finishRegistration(origin, 'session', invalid), /verification failed/)
  await assert.rejects(keys.finishRegistration(origin, 'session', invalid), /expired/)
  await keys.beginRegistration(origin, 'session')
  await assert.rejects(keys.finishRegistration(other, 'session', invalid), /expired/)
  for (let i = 0; i < 13; i++) await keys.beginRegistration(origin, String(i))
  await assert.rejects(keys.finishRegistration(origin, '0', invalid), /expired/)
  const future = Date.now() + 121_000
  t.mock.method(Date, 'now', () => future)
  await assert.rejects(keys.finishRegistration(origin, '12', invalid), /expired/)
})

test(
  'offline virtual passkey verifies signatures, survives reopen and blocks replay and revocation races',
  { timeout: 30_000 },
  async (t) => {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    const keys = new Passkeys(db)
    const browser = await chromium.launch({ channel: 'msedge', headless: true })
    t.after(() => browser.close())
    const context = await browser.newContext({ serviceWorkers: 'block' })
    await context.route('**/*', (route) =>
      route.request().url() === origin + '/'
        ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Offline test</title>' })
        : route.abort(),
    )
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)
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
    await page.goto(origin)
    const options = await keys.beginRegistration(origin, 'paired')
    const response = (await page.evaluate(async (input) => {
      const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(JSON.parse(input))
      const credential = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential
      return credential.toJSON()
    }, JSON.stringify(options))) as RegistrationResponseJSON
    await keys.finishRegistration(origin, 'paired', response)
    await assert.rejects(keys.finishRegistration(origin, 'paired', response), /expired/)
    const reopened = new Passkeys(db)
    await assert.rejects(reopened.beginLogin(other), /No passkey/)
    const next = await reopened.beginRegistration(origin, 'paired')
    assert.equal(next.user.id, options.user.id)
    assert.equal(next.excludeCredentials?.[0].id, response.id)
    const assertIdentity = async () => {
      const attempt = await reopened.beginLogin(origin)
      assert.equal(attempt.options.rpId, 'vector.example.test')
      assert.equal(attempt.options.userVerification, 'required')
      assert.equal(attempt.options.allowCredentials, undefined)
      const signed = (await page.evaluate(async (input) => {
        const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(JSON.parse(input))
        const credential = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential
        return credential.toJSON()
      }, JSON.stringify(attempt.options))) as AuthenticationResponseJSON
      return { id: attempt.id, signed }
    }
    const login = await assertIdentity()
    const verified = reopened.finishLogin(origin, login.id, login.signed)
    await assert.rejects(reopened.finishLogin(origin, login.id, login.signed), /expired/)
    await verified
    assert.ok(Number(db.prepare('SELECT counter FROM passkey_credentials').get()?.counter) > 0)
    const replay = await reopened.beginLogin(origin)
    await assert.rejects(reopened.finishLogin(origin, replay.id, login.signed), /verification failed/)
    const forged = await assertIdentity()
    forged.signed.response.signature = 'AAAA'
    await assert.rejects(reopened.finishLogin(origin, forged.id, forged.signed), /verification failed/)
    const last = await assertIdentity()
    const inFlight = reopened.finishLogin(origin, last.id, last.signed)
    keys.revokeAll()
    await assert.rejects(inFlight, /expired/)
    await assert.rejects(reopened.beginLogin(origin), /No passkey/)
    await assert.rejects(reopened.finishRegistration(origin, 'paired', response), /expired/)
  },
)
