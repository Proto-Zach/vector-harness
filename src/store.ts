import { DatabaseSync } from 'node:sqlite'
import { randomUUID, createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isMode, type Mode, type Project, type Thread, type Message } from './shared.js'

export const id = () => randomUUID()
export const hash = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
export const thread = (title: string, model: string): Thread => ({
  id: id(),
  title,
  model,
  state: 'Idle',
  messages: [],
  tasks: [],
})
export const msg = (role: Message['role'], text: string, extra: Partial<Message> = {}): Message => ({
  id: id(),
  at: Date.now(),
  role,
  text,
  ...extra,
})
export function project(root: string, name: string, model = 'codex'): Project {
  return {
    id: id(),
    name: name.trim() || path.basename(root),
    root: fs.realpathSync.native(root),
    pinned: true,
    updated: Date.now(),
    threads: [thread('Coordinator', model)],
    team: [],
    auto: false,
    trusted: false,
    instructions: '',
    memory: '',
    hosts: [],
    grants: [],
    artifacts: [],
    notes: [],
  }
}
const hidden =
  /^(?:\.git|node_modules|\.env(?:\..*)?|\.ssh|\.aws|\.codex|\.claude|\.gnupg|\.npmrc|\.netrc|id_(rsa|ed25519|ecdsa).*|.*\.(?:key|pem|pfx|p12))$/i

// Validate segments before joining. path.normalize would silently erase "..".
export function projectPath(rel: string, folder = false): string {
  if (typeof rel !== 'string' || /^[\\/]|^[a-z]:/i.test(rel))
    throw Error('Use a project-relative path, such as docs/notes.md. List "." for the project root.')
  const input = rel.replaceAll('\\', '/')
  if (!folder && (!input || input.endsWith('/') || /(^|\/)\.$/.test(input)))
    throw Error('A file name is required. Use list to inspect a folder.')
  const trimmed = folder ? input.replace(/\/+$/, '') : input
  if (!trimmed) return ''
  const parts: string[] = []
  for (const part of trimmed.split('/')) {
    if (part === '.') continue
    if (part === '..')
      throw Error('Parent directory traversal (..) is not allowed. Start at the project root.')
    if (hidden.test(part))
      throw Error('Restricted project path. Credential files and private folders are excluded.')
    if (
      !part ||
      /[. ]$|[:*?"<>|\x00-\x1f]/.test(part) ||
      /^(con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³]) *(\.|$)/i.test(part)
    )
      throw Error(
        'Invalid project path. Check for empty components, reserved names or unsupported characters.',
      )
    parts.push(part)
  }
  return parts.join('/')
}

export function resolveFile(root: string, rel: string, allowRoot = false) {
  if (fs.realpathSync.native(root) !== root) throw Error('Project root changed. Reopen the original folder.')
  const relative = projectPath(rel, allowRoot)
  if (!relative) return root
  let f = root
  for (const part of relative.split('/')) {
    f = path.join(f, part)
    let st
    try {
      st = fs.lstatSync(f)
    } catch (e: any) {
      if (e.code !== 'ENOENT') throw e
    }
    if (
      st &&
      (st.isSymbolicLink() || (!st.isDirectory() && st.nlink !== 1) || fs.realpathSync.native(f) !== f)
    )
      throw Error('Links and path aliases are not allowed')
  }
  return f
}
export function listFiles(p: Project, folder = '') {
  folder = projectPath(folder, true)
  const dir = resolveFile(p.root, folder, true)
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory())
    throw Error('Folder not found. List "." to see the available project folders.')
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => !hidden.test(d.name) && !d.isSymbolicLink() && (d.isDirectory() || d.isFile()))
    .map((d) => ({ name: d.name, dir: d.isDirectory(), path: folder ? folder + '/' + d.name : d.name }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
    .slice(0, 500)
}
export function read(p: Project, rel: string) {
  const f = resolveFile(p.root, rel)
  if (!fs.existsSync(f)) return { text: '', hash: 'new' }
  const st = fs.statSync(f)
  if (!st.isFile() || st.size > 1024 * 1024) throw Error('Choose a text file up to 1 MB.')
  const b = fs.readFileSync(f)
  if (b.includes(0) || !Buffer.from(b.toString()).equals(b)) throw Error('Only UTF-8 text can be edited.')
  return { text: b.toString(), hash: hash(b) }
}
export class Store {
  db: DatabaseSync
  defaultMode: Mode = 'auto'
  projects = new Map<string, Project>()
  constructor(filename: string) {
    this.db = new DatabaseSync(filename)
    this.db.exec(
      'PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, data TEXT); CREATE TABLE IF NOT EXISTS versions(id TEXT PRIMARY KEY,project TEXT,file TEXT,at INTEGER,body TEXT)',
    )
    this.db.exec('CREATE TABLE IF NOT EXISTS preferences(name TEXT PRIMARY KEY, value TEXT NOT NULL)')
    const mode = this.db.prepare("SELECT value FROM preferences WHERE name='defaultMode'").get()?.value
    if (isMode(mode) && mode !== 'full') this.defaultMode = mode
    for (const r of this.db.prepare('SELECT data FROM projects').all()) {
      const p: Project = JSON.parse(String(r.data))
      for (const t of p.threads) {
        // Auto without a per-chat grant retains the original project trust checks.
        t.mode = isMode(t.mode) ? t.mode : 'auto'
        if (t !== p.threads[0] && t.messages[0]?.role === 'handoff') t.parentId ??= p.threads[0].id
        if (t.state === 'Working' || t.state === 'Waiting on you') t.state = 'Interrupted'
      }
      this.projects.set(p.id, p)
    }
  }
  setDefaultMode(mode: unknown) {
    if (!isMode(mode) || mode === 'full') throw Error('Full Access requires confirmation in each chat.')
    this.db.prepare("INSERT OR REPLACE INTO preferences VALUES ('defaultMode', ?)").run(mode)
    this.defaultMode = mode
  }
  save(p: Project) {
    for (const t of p.threads) t.mode ??= this.defaultMode
    p.updated = Date.now()
    this.db.prepare('INSERT OR REPLACE INTO projects VALUES (?,?)').run(p.id, JSON.stringify(p))
    this.projects.set(p.id, p)
  }
  write(p: Project, rel: string, body: string, expected: string) {
    rel = projectPath(rel)
    if (typeof body !== 'string' || Buffer.byteLength(body) > 1024 * 1024 || body.includes('\0'))
      throw Error('Invalid text or file exceeds 1 MB')
    const old = read(p, rel)
    if (old.hash !== expected) throw Error('File changed since it was read. Reload it before writing.')
    if (old.hash !== 'new')
      this.db.prepare('INSERT INTO versions VALUES (?,?,?,?,?)').run(id(), p.id, rel, Date.now(), old.text)
    const dest = resolveFile(p.root, rel)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    const tmp = dest + '.' + id() + '.tmp'
    try {
      fs.writeFileSync(tmp, body, { flag: 'wx' })
      if (read(p, rel).hash !== expected) throw Error('Concurrent edit detected')
      fs.renameSync(tmp, dest)
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
    }
    p.artifacts = [rel, ...p.artifacts.filter((a) => a !== rel)].slice(0, 100)
    this.save(p)
    return hash(body)
  }
  history(p: Project, rel: string) {
    rel = projectPath(rel)
    return this.db
      .prepare('SELECT id,at FROM versions WHERE project=? AND file=? ORDER BY at DESC')
      .all(p.id, rel)
  }
  version(p: Project, rel: string, v: string) {
    rel = projectPath(rel)
    const row = this.db
      .prepare('SELECT body FROM versions WHERE project=? AND file=? AND id=?')
      .get(p.id, rel, v)
    if (!row) throw Error('Missing revision')
    return String(row.body)
  }
}
