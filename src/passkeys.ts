import { randomBytes, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import type { DatabaseSync } from 'node:sqlite'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { APP_NAME } from './brand.js'

const lifetime = 120_000
const expired = () => Error('Passkey request expired or already used. Start again.')
const failed = () => Error('Passkey verification failed. Start again.')
type Pending = { challenge: string; origin: string; until: number; handle: string }

// The HTTP layer supplies the configured origin, never a value from the request body.
function relyingParty(origin: string) {
  const url = new URL(origin)
  if (
    url.origin !== origin ||
    url.protocol !== 'https:' ||
    isIP(url.hostname) ||
    !/^[a-z0-9.-]+$/.test(url.hostname) ||
    url.hostname.endsWith('.')
  )
    throw Error('Passkeys require the HTTPS desktop address.')
  return url.hostname
}

function remember(requests: Map<string, Pending>, key: string, value: Pending, limit: number) {
  requests.delete(key)
  for (const [id, p] of requests) if (p.until <= Date.now()) requests.delete(id)
  if (requests.size >= limit) requests.delete(requests.keys().next().value!)
  requests.set(key, value)
}

// Consume before awaiting the verifier, even if the browser sent an invalid response.
function take(requests: Map<string, Pending>, key: string, origin: string) {
  const pending = requests.get(key)
  requests.delete(key)
  if (!pending || pending.origin !== origin || pending.until <= Date.now()) throw expired()
  return pending
}

export class Passkeys {
  private registrations = new Map<string, Pending>()
  private logins = new Map<string, Pending>()

  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS passkey_owner (
        origin TEXT PRIMARY KEY, handle TEXT UNIQUE NOT NULL
      );
      CREATE TABLE IF NOT EXISTS passkey_credentials (
        handle TEXT NOT NULL REFERENCES passkey_owner(handle) ON DELETE CASCADE,
        id TEXT PRIMARY KEY, public_key BLOB NOT NULL, counter INTEGER NOT NULL
      );
    `)
  }

  private owner(origin: string) {
    return this.db.prepare('SELECT handle FROM passkey_owner WHERE origin=?').get(origin)?.handle as
      string | undefined
  }

  private current(pending: Pending) {
    if (pending.until <= Date.now() || this.owner(pending.origin) !== pending.handle) throw expired()
  }

  async beginRegistration(origin: string, sessionDigest: string) {
    const rpID = relyingParty(origin)
    if (!sessionDigest || typeof sessionDigest !== 'string') throw Error('Pair your browser first.')
    this.db
      .prepare('INSERT OR IGNORE INTO passkey_owner(origin,handle) VALUES(?,?)')
      .run(origin, randomBytes(32).toString('base64url'))
    const handle = this.owner(origin)!
    const known = this.db.prepare('SELECT id FROM passkey_credentials WHERE handle=?').all(handle)
    const options = await generateRegistrationOptions({
      rpID,
      rpName: APP_NAME,
      userName: APP_NAME + ' desktop',
      userID: new Uint8Array(Buffer.from(handle, 'base64url')),
      timeout: lifetime,
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: known.map(({ id }) => ({ id: String(id) })),
    })
    const pending = { origin, handle, challenge: options.challenge, until: Date.now() + lifetime }
    this.current(pending)
    remember(this.registrations, sessionDigest, pending, 12)
    return options
  }

  async finishRegistration(origin: string, sessionDigest: string, response: RegistrationResponseJSON) {
    const pending = take(this.registrations, sessionDigest, origin)
    this.current(pending)
    if (response?.clientExtensionResults?.credProps?.rk === false) throw failed()
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: origin,
      expectedRPID: relyingParty(origin),
      requireUserVerification: true,
      requireUserPresence: true,
    }).catch(() => {
      throw failed()
    })
    if (!result.verified || !result.registrationInfo.userVerified) throw failed()
    const { id, publicKey, counter } = result.registrationInfo.credential
    if (response.id !== id) throw failed()
    this.current(pending)
    const added = this.db
      .prepare(
        `
      INSERT OR IGNORE INTO passkey_credentials(handle,id,public_key,counter)
      SELECT handle,?,?,? FROM passkey_owner WHERE origin=? AND handle=?
    `,
      )
      .run(id, publicKey, counter, origin, pending.handle)
    if (added.changes !== 1) throw failed()
  }

  async beginLogin(origin: string) {
    const rpID = relyingParty(origin)
    const handle = this.owner(origin)
    if (!handle || !this.db.prepare('SELECT 1 FROM passkey_credentials WHERE handle=?').get(handle))
      throw Error('No passkey is enrolled. Pair this browser from your desktop first.')
    // Omitting allowCredentials selects discoverable credentials without publishing their IDs.
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'required',
      timeout: lifetime,
    })
    const id = randomUUID()
    const pending = { origin, handle, challenge: options.challenge, until: Date.now() + lifetime }
    this.current(pending)
    remember(this.logins, id, pending, 48)
    return { id, options }
  }

  async finishLogin(origin: string, id: string, response: AuthenticationResponseJSON) {
    const pending = take(this.logins, id, origin)
    this.current(pending)
    if (response?.response?.userHandle !== pending.handle || typeof response.id !== 'string') throw failed()
    const stored = this.db
      .prepare('SELECT public_key,counter FROM passkey_credentials WHERE handle=? AND id=?')
      .get(pending.handle, response.id)
    if (!stored || !(stored.public_key instanceof Uint8Array)) throw failed()
    const counter = Number(stored.counter)
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: origin,
      expectedRPID: relyingParty(origin),
      requireUserVerification: true,
      credential: { id: response.id, publicKey: new Uint8Array(stored.public_key), counter },
    }).catch(() => {
      throw failed()
    })
    if (!result.verified || !result.authenticationInfo.userVerified) throw failed()
    this.current(pending)
    // Prevent a verified but stale assertion from overwriting a newer counter.
    const updated = this.db
      .prepare(
        `
      UPDATE passkey_credentials SET counter=? WHERE id=? AND handle=? AND counter=?
    `,
      )
      .run(result.authenticationInfo.newCounter, response.id, pending.handle, counter)
    if (updated.changes !== 1) throw failed()
  }

  revokeAll() {
    this.registrations.clear()
    this.logins.clear()
    // Rotate the identity as well. This invalidates verifications in flight, even
    // in a second instance sharing the same database.
    this.db.exec(
      'SAVEPOINT revoke_passkeys; DELETE FROM passkey_credentials; DELETE FROM passkey_owner; RELEASE revoke_passkeys;',
    )
  }
}
