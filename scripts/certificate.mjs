// Run with Node on the Windows desktop, never in response to browser requests.
import acme from 'acme-client'
import { execFile } from 'node:child_process'
import { X509Certificate, createPrivateKey, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { stripVTControlCharacters } from 'node:util'

const run = promisify(execFile)
const domain = 'zacharycroberts.com'
const host = 'vector.' + domain
const name = '_acme-challenge.vector'
const fqdn = name + '.' + domain
const directoryUrl = acme.directory.letsencrypt.production
const cli =
  process.env.VERCEL_CLI_FILE ||
  join(process.env.LOCALAPPDATA || '', 'Vector', 'cli', 'node_modules', 'vercel', 'dist', 'vc.js')
const day = 86_400_000

async function dns(...args) {
  // Do not echo CLI diagnostics, which may contain account or other zone details.
  try {
    const { stdout, stderr } = await run(process.execPath, [cli, 'dns', ...args], {
      windowsHide: true,
      timeout: 60_000,
      maxBuffer: 4_000_000,
      env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1', NO_COLOR: '1' },
    })
    return stripVTControlCharacters(stdout || stderr).trim()
  } catch {
    throw Error('Vercel DNS ' + args[0] + ' failed. Check your CLI sign-in and domain access.')
  }
}

function recordId(r) {
  const id = r?.id || r?.uid
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{5,128}$/.test(id) || id.startsWith('-'))
    throw Error('Unrecognized DNS record ID.')
  return id
}

export function matches(r, value) {
  const label = String(r?.name || '')
    .toLowerCase()
    .replace(/\.$/, '')
  const zone = r?.domain?.name || r?.domain
  return (
    r?.type === 'TXT' &&
    (!zone || zone === domain) &&
    [name, fqdn].includes(label) &&
    (r.value === value || r.value === '"' + value + '"')
  )
}

async function list() {
  const result = JSON.parse(await dns('ls', domain, '--json', '--limit', '100'))
  const group = result.records?.find?.((r) => r.domainName === domain)
  const rows =
    group?.records ??
    (Array.isArray(result) ? result : result.records || result.data?.records || result.data || result.dns)
  if (!Array.isArray(rows) || rows.length >= 100 || result.pagination?.next || result.next)
    throw Error('A complete Vercel DNS list is required. No DNS records will be removed.')
  rows.forEach(recordId)
  return rows
}

export function uniqueRecord(before, after, value) {
  const old = new Set(before.map(recordId))
  const added = after.filter((r) => matches(r, value) && !old.has(recordId(r)))
  if (added.length !== 1) throw Error('Could not identify the unique new TXT record.')
  return recordId(added[0])
}

async function waitForDns(value) {
  const resolvers = ['https://dns.google/resolve', 'https://cloudflare-dns.com/dns-query']
  const deadline = Date.now() + 300_000
  while (Date.now() < deadline) {
    const visible = await Promise.all(
      resolvers.map(async (r) => {
        const response = await fetch(r + '?name=' + fqdn + '&type=TXT', {
          headers: { accept: 'application/dns-json' },
          signal: AbortSignal.timeout(7000),
        }).catch(() => null)
        if (!response?.ok) return false
        const data = await response.json()
        return (
          data.Status === 0 &&
          data.Answer?.some(
            (entry) =>
              entry.type === 16 && matches({ name: entry.name, type: 'TXT', value: entry.data }, value),
          )
        )
      }),
    )
    if (visible.every(Boolean)) return
    await delay(8000)
  }
  throw Error('TXT propagation timed out. Check public DNS resolution.')
}

// acme-client suppresses errors from its remove callback. Keep explicit
// ownership here and surface a cleanup failure even if issuance succeeds.
export function challengeHandlers(query = dns, records = list, wait = waitForDns) {
  let created, cleanupFailure
  return {
    async create(authz, challenge, value) {
      if (
        created ||
        authz.identifier?.type !== 'dns' ||
        authz.identifier.value !== host ||
        authz.wildcard ||
        challenge.type !== 'dns-01' ||
        !/^[A-Za-z0-9_-]{43}$/.test(value)
      )
        throw Error('Unexpected ACME challenge.')
      const before = await records()
      if (before.some((r) => matches(r, value)))
        throw Error('This challenge already exists. Leaving it untouched.')
      console.log('Adding the temporary TXT challenge for ' + fqdn)
      const receipt = await query('add', domain, name, 'TXT', value)
      const token = receipt.match(/\brec_[A-Za-z0-9_-]+\b/)?.[0]
      for (let attempt = 0; attempt < 6; attempt++) {
        if (attempt) await delay(3000)
        const after = await records()
        if (!after.some((r) => matches(r, value))) continue
        const id = uniqueRecord(before, after, value)
        if (token && token !== id)
          throw Error('DNS creation receipt mismatch. Inspect ' + fqdn + ' manually.')
        created = { id, value }
        console.log('Waiting for public TXT propagation.')
        await wait(value)
        return
      }
      throw Error('Could not verify the new TXT ID. Inspect ' + fqdn + ' manually.')
    },
    async remove() {
      if (!created) return
      const { id, value } = created
      try {
        const inspected = JSON.parse(await query('inspect', id, '--json'))
        const entry = inspected.record || inspected.data?.record || inspected.data || inspected
        if (recordId(entry) !== id || !matches(entry, value)) throw Error('Record changed.')
        await query('remove', id, '--confirm-name', id)
        console.log('Removed the verified temporary TXT record ' + id + '.')
        created = undefined
      } catch {
        cleanupFailure = Error(
          'Could not confirm cleanup. Review only the temporary TXT record ' + id + ' at ' + fqdn + '.',
        )
        console.error(cleanupFailure.message)
      }
    },
    check() {
      if (cleanupFailure) throw cleanupFailure
    },
  }
}

function store(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, data, { flag: 'wx', mode: 0o600 })
    renameSync(temp, file)
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
}

async function secureFolder(folder) {
  mkdirSync(folder, { recursive: true })
  for (const target of [resolve(folder, '..'), folder]) {
    const s = lstatSync(target)
    if (s.isSymbolicLink() || !s.isDirectory()) throw Error('Expected a regular private TLS directory.')
  }
  // Files created inside inherit only this user's access on Windows.
  const script = [
    "$ErrorActionPreference='Stop'",
    '$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User',
    '$acl=New-Object Security.AccessControl.DirectorySecurity',
    '$acl.SetOwner($sid)',
    '$acl.SetAccessRuleProtection($true,$false)',
    "$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')",
    '$acl.AddAccessRule($rule)',
    '[IO.Directory]::SetAccessControl($env:VECTOR_TLS_FOLDER,$acl)',
  ].join(';')
  await run(
    join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, env: { ...process.env, VECTOR_TLS_FOLDER: folder } },
  )
}

function validate(chain, key) {
  const leaf = new X509Certificate(chain)
  if (leaf.checkHost(host, { wildcards: false }) !== host || !leaf.checkPrivateKey(createPrivateKey(key)))
    throw Error('TLS key or domain mismatch.')
  return Date.parse(leaf.validTo)
}

async function main(args) {
  if (args.length !== 1 || !['--accept-agreement', '--renew'].includes(args[0]))
    throw Error(
      "Use --accept-agreement only after accepting the Let's Encrypt Subscriber Agreement and temporary Vercel TXT creation/removal. Use --renew for existing certificates.",
    )
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA)
    throw Error('Run on the Vector Windows desktop.')
  const folder = join(process.env.LOCALAPPDATA, 'Vector', 'tls')
  const [account, key, cert, consent] = ['account.pem', 'key.pem', 'cert.pem', 'agreement.json'].map((f) =>
    join(folder, f),
  )
  for (const f of [account, key, cert, consent]) {
    if (!existsSync(f)) continue
    const s = lstatSync(f)
    if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1) throw Error('Expected a regular TLS file.')
  }
  if (args[0] === '--renew') {
    if (![account, key, cert, consent].every((f) => existsSync(f)))
      throw Error('No established Vector certificate and agreement. Renewal skipped.')
    const agreed = JSON.parse(readFileSync(consent, 'utf8'))
    if (agreed.host !== host || agreed.directoryUrl !== directoryUrl || !Date.parse(agreed.acceptedAt))
      throw Error('Missing matching certificate consent.')
  }
  if (existsSync(cert)) {
    const expires = validate(readFileSync(cert), readFileSync(key))
    if (expires > Date.now() + 30 * day) {
      console.log('Certificate is valid through ' + new Date(expires).toISOString() + '. Renewal is not due.')
      return
    }
  }
  if (!isAbsolute(cli) || !existsSync(cli))
    throw Error('Set VERCEL_CLI_FILE to the absolute path of the installed Vercel dist/vc.js.')
  await secureFolder(folder)
  const lock = join(folder, 'issuing.lock')
  writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  try {
    await list()
    if (!existsSync(account)) store(account, await acme.crypto.createPrivateKey())
    if (!existsSync(key)) store(key, await acme.crypto.createPrivateKey())
    const serverKey = readFileSync(key)
    const client = new acme.Client({ directoryUrl, accountKey: readFileSync(account) })
    const [, csr] = await acme.crypto.createCsr({ commonName: host }, serverKey)
    const hooks = challengeHandlers()
    // The create hook verifies the exact TXT value via two independent DoH resolvers.
    // Avoid the library's additional check via the machine's stale DNS cache.
    const chain = await client.auto({
      csr,
      termsOfServiceAgreed: true,
      challengePriority: ['dns-01'],
      skipChallengeVerification: true,
      challengeCreateFn: hooks.create,
      challengeRemoveFn: hooks.remove,
    })
    const expires = validate(chain, serverKey)
    if (!(expires > Date.now()) || acme.crypto.splitPemChain(chain).length < 2)
      throw Error('Invalid or incomplete certificate chain.')
    store(cert, chain)
    if (args[0] === '--accept-agreement')
      store(consent, JSON.stringify({ host, directoryUrl, acceptedAt: new Date().toISOString() }))
    console.log(
      'Installed ' +
        host +
        ' certificate through ' +
        new Date(expires).toISOString() +
        '. Restart Vector to use it.',
    )
    hooks.check()
  } finally {
    unlinkSync(lock)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err.message)
    process.exitCode = 1
  })
}
