import { DatabaseSync } from 'node:sqlite'
import { open, lstat, realpath, readlink } from 'node:fs/promises'
import path from 'node:path'
import type { ImportedLine, SourceProject } from './import-types.js'

// Local Codex stores use internal versioned schemas. Never open the databases
// writable or follow arbitrary paths supplied by projects or rollout metadata.
type Row = Record<string, unknown>
const rows = (x: unknown): Row => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Row) : {})
const text = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
const plainPath = (s: string) => s.replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, '')
const normal = (s: string) => path.normalize(plainPath(s)).toLowerCase()
const within = (base: string, location: string) => {
  const rel = path.relative(normal(base), normal(location))
  return !!rel && !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)
}
const temporary =
  /^(?:\.codex|\.claude|\.ssh|\.aws|\.gnupg|\.cache|\.git|\.config|AppData|Temp|tmp|node_modules|\$Recycle\.Bin|Windows|ProgramData|Program Files(?: \(x86\))?)$/i
function parse(s: string) {
  try {
    return rows(JSON.parse(s))
  } catch {
    return {}
  }
}
function stamp(v: unknown) {
  let at = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : 0
  if (at < 1e11) at *= 1000
  return Number.isSafeInteger(at) && at > 0 && at < 8.64e15 ? at : 0
}

function local(home: string, location: string) {
  const raw = plainPath(location)
  if (
    !path.isAbsolute(raw) ||
    raw.startsWith('\\\\') ||
    raw.startsWith('//') ||
    path.parse(raw).root.toLowerCase() !== path.parse(home).root.toLowerCase() ||
    /[:\x00-\x1f]/.test(raw.slice(path.parse(raw).root.length)) ||
    raw.split(/[\\/]/).includes('..')
  )
    return ''
  return path.resolve(raw)
}

// Check each path component before accessing its children. Symlinks and
// junctions can route a seemingly local folder to a network volume.
async function regular(home: string, location: string, directory = false) {
  const file = local(home, location)
  if (!file) return ''
  try {
    const root = path.parse(file).root
    let current = root
    for (const part of file.slice(root.length).split(path.sep)) {
      if (!part) return ''
      current = path.join(current, part)
      const info = await lstat(current)
      if (
        info.isSymbolicLink() ||
        (current === file && !directory ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())
      )
        return ''
    }
    const resolved = await realpath(file)
    return normal(resolved) === normal(file) ? resolved : ''
  } catch {
    return ''
  }
}

function excluded(home: string, raw: string) {
  const parts = (within(home, raw) ? path.relative(home, raw) : raw).split(path.sep)
  return (
    parts.some((s) => temporary.test(s)) ||
    normal(raw) === normal(home) ||
    within(raw, home) ||
    raw === path.parse(raw).root
  )
}

async function projectRoot(home: string, raw: string) {
  const direct = await regular(home, raw, true)
  if (direct || !within(home, raw) || !(await regular(home, path.dirname(raw), true))) return direct
  // A desktop project can be a junction to a different directory in the
  // same profile. Validate its destination independently, without following
  // further redirects or resolving UNC, device or remote paths.
  try {
    const target = local(home, await readlink(raw))
    if (target && within(home, target) && !excluded(home, target)) return regular(home, target, true)
  } catch {}
  return ''
}

async function database(home: string, name: string) {
  const file = await regular(home, path.join(home, '.codex', name))
  if (!file) return
  try {
    const db = new DatabaseSync(file, { readOnly: true, allowExtension: false })
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
    return db
  } catch {
    return
  }
}

async function bounded(file: string, max: number, tail = false) {
  const handle = await open(file, 'r')
  try {
    const { size } = await handle.stat()
    if (size > max && !tail) return Buffer.alloc(0)
    const start = Math.max(0, size - max)
    const buf = Buffer.alloc(Math.min(size, max))
    const { bytesRead } = await handle.read(buf, 0, buf.length, start)
    const data = buf.subarray(0, bytesRead)
    return start ? data.subarray(data.indexOf(10) + 1) : data
  } finally {
    await handle.close()
  }
}

const maxLines = 500
const maxBytes = 256 * 1024
const maxTotal = 2 * 1024 * 1024
// Only explicit user text and final replies. Never import reasoning items,
// tool requests/results, context attachments, or the agent's hidden prompts.
function line(item: Row, at: number): ImportedLine | undefined {
  let value = '',
    role: ImportedLine['role']
  if (item.type === 'userMessage' && Array.isArray(item.content)) {
    role = 'user'
    value = item.content
      .filter((part) => part?.type === 'text')
      .map((part) => text(part.text))
      .join('\n')
  } else if (item.type === 'agentMessage' || item.type === 'agent_message') {
    if (item.phase != null && item.phase !== 'final_answer') return
    role = 'agent'
    value = text(item.text ?? item.message)
  } else if (item.type === 'user_message') {
    role = 'user'
    value = text(item.message)
  } else return
  if (
    value &&
    !/^<(?:environment_context|permissions|system|developer|app-context|INSTRUCTIONS)\b/i.test(value)
  )
    return { role, text: value, at }
}

async function snapshot(home: string, id: string, log: string, at: number): Promise<ImportedLine[]> {
  const db = await database(home, 'thread_history_1.sqlite')
  const messages: ImportedLine[] = []
  let size = 0
  if (db)
    try {
      const items = db.prepare(
        "SELECT item_json,created_at_ms FROM thread_items WHERE thread_id=? AND item_type IN ('userMessage','agentMessage') AND length(CAST(item_json AS BLOB))<=? ORDER BY rollout_ordinal DESC LIMIT ?",
      )
      for (const r of items.iterate(id, maxBytes, maxLines * 2)) {
        const entry = line(parse(String(r.item_json)), stamp(r.created_at_ms) || at)
        if (!entry) continue
        size += entry.text.length
        if (size > maxTotal || messages.length >= maxLines) break
        messages.push(entry)
      }
      if (messages.length) return messages.reverse()
    } catch {
      messages.length = 0
      size = 0
    } finally {
      db.close()
    }

  const sessions = path.join(home, '.codex', 'sessions')
  const file = local(home, log)
  const base = path.basename(file)
  if (!file || !within(sessions, file) || !(base.endsWith('-' + id + '.jsonl') || base === id + '.jsonl'))
    return []
  const valid = await regular(home, file)
  if (!valid) return []
  const data = await bounded(valid, 8 * 1024 * 1024, true)
  for (let end = data.length; end > 0 && messages.length < maxLines;) {
    const start = data.lastIndexOf(10, end - 1) + 1
    const len = end - start
    end = start - 1
    if (!len || len > maxBytes) continue
    const entry = parse(data.toString('utf8', start, start + len))
    if (entry.type !== 'event_msg') continue
    const m = line(rows(entry.payload), stamp(entry.timestamp) || at)
    if (!m) continue
    size += m.text.length
    if (size > maxTotal) break
    messages.push(m)
  }
  return messages.reverse()
}

function stateRows(db: DatabaseSync) {
  const fields = new Set(
    db
      .prepare('PRAGMA table_info(threads)')
      .all()
      .map((r) => r.name),
  )
  if (!fields.has('id')) return []
  const names = [
    'id',
    'project_id',
    'source',
    'name',
    'title',
    'cwd',
    'updated_at_ms',
    'updated_at',
    'rollout_path',
  ]
  const columns = names
    .filter((k) => fields.has(k))
    .map((k) =>
      k === 'updated_at_ms' || k === 'updated_at'
        ? k
        : 'substr(' + k + ',1,' + (k === 'title' || k === 'name' ? 180 : 2048) + ') AS ' + k,
    )
  const filter = ['archived', 'ephemeral'].filter((k) => fields.has(k)).map((k) => 'coalesce(' + k + ',0)=0')
  for (const k of ['agent_path', 'agent_role', 'agent_nickname', 'attached_thread_parent_id', 'archived_at'])
    if (fields.has(k)) filter.push(k + ' IS NULL')
  if (fields.has('source')) filter.push("source IN ('cli','vscode','appServer','desktop')")
  if (fields.has('history_mode')) filter.push("coalesce(history_mode,'')<>'ephemeral'")
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='thread_spawn_edges' AND type='table'").get())
    filter.push('NOT EXISTS (SELECT 1 FROM thread_spawn_edges WHERE child_thread_id=threads.id)')
  const order = fields.has('updated_at_ms') ? 'updated_at_ms' : fields.has('updated_at') ? 'updated_at' : 'id'
  return db
    .prepare(
      'SELECT ' +
        columns.join(',') +
        ' FROM threads WHERE ' +
        (filter.join(' AND ') || '1') +
        ' ORDER BY ' +
        order +
        ' DESC LIMIT 4000',
    )
    .all()
}

export async function codexProjects(home: string): Promise<SourceProject[]> {
  const config = await regular(home, path.join(home, '.codex', '.codex-global-state.json'))
  const state = config ? parse((await bounded(config, 8 * 1024 * 1024)).toString('utf8')) : {}
  const assignments = rows(state['thread-project-assignments'])
  const orphaned = new Set(
    Array.isArray(state['projectless-thread-ids']) ? state['projectless-thread-ids'] : [],
  )
  const aliases = new Map<string, string>()
  for (const host of Object.values(rows(state['app-server-project-id-by-legacy-project-id-by-host'])))
    for (const [id, target] of Object.entries(rows(host))) if (text(target)) aliases.set(id, text(target))

  const groups = new Map<string, { name: string; paths: string[] }>()
  let threads: Row[] = []
  const db = await database(home, 'state_5.sqlite')
  if (db)
    try {
      try {
        const records = db
          .prepare(
            'SELECT p.id,substr(p.name,1,180) AS name,substr(r.path,1,2048) AS path FROM projects p LEFT JOIN project_roots r ON r.project_id=p.id ORDER BY p.position,r.position LIMIT 500',
          )
          .all()
        for (const record of records) {
          const key = text(record.id)
          if (!key) continue
          const group = groups.get(key) ?? { name: text(record.name), paths: [] as string[] }
          if (text(record.path)) group.paths.push(text(record.path))
          groups.set(key, group)
        }
      } catch {
        /* Older Codex builds only have legacy desktop assignments. */
      }
      threads = stateRows(db)
    } finally {
      db.close()
    }

  for (const [legacyId, meta] of Object.entries(rows(state['local-projects'])).slice(0, 500)) {
    const r = rows(meta)
    const key = aliases.get(legacyId) || legacyId
    if (r.archived || r.deleted || !text(r.name) || groups.has(key)) continue
    groups.set(key, {
      name: text(r.name).slice(0, 180),
      paths: Array.isArray(r.rootPaths) ? r.rootPaths.slice(0, 24).map(text) : [],
    })
  }
  const byId = new Map<string, SourceProject[]>()
  const byRoot = new Map<string, SourceProject>()
  const result: SourceProject[] = []
  async function add(id: string, name: string, paths: string[], cli = false) {
    const members: SourceProject[] = []
    for (const loc of paths.length ? paths : ['']) {
      const raw = local(home, loc)
      if (raw && excluded(home, raw)) continue
      const root = raw ? await projectRoot(home, raw) : ''
      if (cli && !root) continue
      let item = root ? byRoot.get(normal(root)) : undefined
      if (!item) {
        const title = members.length && root ? name + ' · ' + path.basename(root) : name
        const key = 'codex:' + id + (members.length ? ':root:' + members.length : '')
        item = {
          provider: 'codex',
          name: title || 'Codex project',
          key,
          ...(root ? { root } : {}),
          chats: [],
        }
        result.push(item)
        if (root) byRoot.set(normal(root), item)
      }
      if (raw && root) byRoot.set(normal(raw), item)
      if (!members.includes(item)) members.push(item)
    }
    if (members.length) byId.set(id, members)
  }
  for (const [id, g] of groups) await add(id, g.name, g.paths)
  const nearest = (cwd: string, choices: SourceProject[]) => {
    for (let here = cwd; here !== path.dirname(here); here = path.dirname(here)) {
      const item = byRoot.get(normal(here))
      if (item && choices.includes(item)) return item
    }
  }
  for (const t of threads) {
    const id = text(t.id)
    if (!id || orphaned.has(id)) continue
    const assignment = rows(assignments[id])
    if (assignment.projectKind && assignment.projectKind !== 'local') continue
    const linked = text(assignment.projectId) || text(t.project_id)
    const group = linked ? byId.get(aliases.get(linked) ?? linked) : undefined
    const cwd = local(home, text(t.cwd))
    let project = group
      ? (cwd && nearest(cwd, group)) || group[0]
      : !linked && cwd
        ? nearest(cwd, result)
        : undefined
    if (!project && !linked && cwd && t.source === 'cli' && byRoot.size < 500) {
      await add('cli:' + normal(cwd), path.basename(cwd), [cwd], true)
      project = byRoot.get(normal(cwd))
    }
    if (!project) continue
    const at = stamp(t.updated_at_ms) || stamp(t.updated_at)
    const log = text(t.rollout_path)
    project.chats.push({
      key: 'codex:' + id,
      title: text(t.name) || text(t.title) || 'Untitled conversation',
      at,
      read: () => snapshot(home, id, log, at),
    })
  }
  return result
}
