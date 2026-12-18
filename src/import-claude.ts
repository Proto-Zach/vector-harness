import { createHash } from 'node:crypto'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { ImportedLine, SourceChat, SourceProject } from './import-types.js'

type Meta = Record<string, any>
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const objects = (v: unknown): Meta[] =>
  v && typeof v === 'object'
    ? Object.values(v)
        .slice(0, 200)
        .filter((x) => x && typeof x === 'object')
    : []
const identifier = /^[a-z0-9][\w-]{0,125}$/i
const sessionFile = /^local_[\w-]{1,120}\.json$/i
const excluded =
  /^(?:no-session(?:-.*)?|temp|tmp|subagents?|\.claude|\.git|\.ssh|\.aws|\.gnupg|AppData|node_modules|Windows|ProgramData|Program Files(?: \(x86\))?)$/i
const excludedSession = /(?:^|[-_])(?:no-session|subagents?|temp|tmp)(?:[-_]|$)/i
const key = (value: string) => 'claude:' + createHash('sha256').update(value).digest('hex')
const normalized = (location: string) => (process.platform === 'win32' ? location.toLowerCase() : location)

function parse(value: string): Meta {
  try {
    const item = JSON.parse(value.replace(/^\uFEFF/, ''))
    if (item && typeof item === 'object' && !Array.isArray(item)) return item
  } catch {
    /* Skip incomplete and unsupported metadata. */
  }
  return {}
}
function stamp(value: unknown) {
  const at = typeof value === 'number' ? value : Date.parse(text(value))
  return Number.isFinite(at) && at > 0 && at < 8.64e15 ? Math.trunc(at < 1e11 ? at * 1000 : at) : 0
}

// Only use paths derived from the supplied profile and validated local folder
// metadata. Never follow links, arbitrary transcript paths, shares or audit logs.
async function regular(file: string, directory = false) {
  try {
    const root = path.parse(file).root
    if (!root || /^[\\/]{2}/.test(file)) return false
    let current = root
    for (const part of file.slice(root.length).split(path.sep)) {
      if (!part || part === '.' || part === '..' || /[:\x00-\x1f]|[. ]$/.test(part)) return false
      current = path.join(current, part)
      const info = await lstat(current)
      if (info.isSymbolicLink()) return false
      if (current !== file || directory) {
        if (!info.isDirectory()) return false
      } else if (!info.isFile() || info.nlink !== 1) return false
    }
    return normalized(await realpath(file)) === normalized(file)
  } catch {
    return false
  }
}
async function children(folder: string, directory: boolean, pattern: RegExp, limit = 200) {
  const found: string[] = []
  if (!(await regular(folder, true))) return found
  let scanned = 0
  try {
    for await (const entry of await opendir(folder)) {
      if (++scanned > 2000 || found.length >= limit) break
      if (
        (directory ? entry.isDirectory() : entry.isFile()) &&
        !entry.isSymbolicLink() &&
        pattern.test(entry.name)
      )
        found.push(entry.name)
    }
  } catch {
    /* Missing or unavailable local data is optional. */
  }
  return found.sort()
}
async function bounded(file: string, limit: number, portion: 'whole' | 'head' | 'tail' = 'whole') {
  if (!(await regular(file))) return ''
  try {
    const handle = await open(file, 'r')
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.nlink !== 1 || (portion === 'whole' && info.size > limit)) return ''
      const start = portion === 'tail' ? Math.max(0, info.size - limit) : 0
      const bytes = Buffer.alloc(Math.min(info.size, limit))
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, start)
      const data = bytes.toString('utf8', 0, bytesRead)
      return start ? data.slice(data.indexOf('\n') + 1) : data
    } finally {
      await handle.close()
    }
  } catch {
    return ''
  }
}
const metadata = async (file: string) => parse(await bounded(file, 512 * 1024))

const synthetic =
  /^<(?:system-reminder|task-notification|local-command-(?:stdout|stderr|caveat)|command-(?:name|message|args)|ide_opened_file|ide_selection|teammate-message|tool_result|system|environment_context)\b/i
async function snapshot(file: string, session: string, at: number): Promise<ImportedLine[]> {
  const data = await bounded(file, 8 * 1024 * 1024, 'tail')
  const result: ImportedLine[] = []
  let total = 0
  for (let end = data.length; end > 0 && result.length < 500;) {
    const start = data.lastIndexOf('\n', end - 1) + 1
    const length = end - start
    end = start - 1
    if (!length || length > 256 * 1024) continue
    const item = parse(data.slice(start, start + length))
    if (item.type !== 'user' && item.type !== 'assistant') continue
    if (item.sessionId && item.sessionId !== session) continue
    if (
      item.isSidechain ||
      item.isMeta ||
      item.isCompactSummary ||
      item.agentId ||
      item.sourceToolAssistantUUID ||
      item.toolUseResult
    )
      continue
    const message = item.message
    if (!message || (message.role && message.role !== item.type)) continue
    const content = message.content
    if (item.type === 'user' && Array.isArray(content) && content.some((b) => b?.type === 'tool_result'))
      continue
    const value = Array.isArray(content)
      ? content
          .filter((b) => b?.type === 'text')
          .map((b) => text(b.text))
          .filter(Boolean)
          .join('\n')
      : text(content)
    if (!value || synthetic.test(value) || value.startsWith('[Request interrupted by user')) continue
    total += value.length
    if (total > 2 * 1024 * 1024) break
    result.push({
      role: item.type === 'user' ? 'user' : 'agent',
      text: value,
      at: stamp(item.timestamp) || at,
    })
  }
  return result.reverse()
}

function folder(home: string, location: string) {
  const value = location.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '')
  if (
    !path.isAbsolute(value) ||
    /^[\\/]{2}/.test(value) ||
    normalized(path.parse(value).root) !== normalized(path.parse(home).root) ||
    value.split(/[\\/]/).includes('..') ||
    /[:\x00-\x1f]/.test(value.slice(path.parse(value).root.length))
  )
    return ''
  const absolute = path.resolve(value)
  const relative = path.relative(home, absolute)
  if (
    !relative ||
    relative.startsWith('..' + path.sep) ||
    relative === '..' ||
    relative.split(path.sep).some((part) => excluded.test(part))
  )
    return ''
  return absolute
}
function invalidSession(m: Meta) {
  return !!(
    m.parentSessionId ||
    m.isSidechain ||
    m.isSubagent ||
    /^(?:subagent|no-session|temp)$/i.test(text(m.sessionType))
  )
}

export async function claudeProjects(home: string): Promise<SourceProject[]> {
  home = path.resolve(home)
  const projects = new Map<string, SourceProject>()
  const knownSessions = new Set<string>()
  const skipped = new Set<string>()
  const roots = new Map<string, SourceProject>()
  const standalone = new Map<string, { file: string; meta: Meta; encoded: string }>()
  const local = path.join(home, 'AppData', 'Local')
  const appRoots = [
    path.join(local, 'Claude-Data', 'claude_pzs8sxrjxfjjc'),
    path.join(local, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude'),
    path.join(home, 'AppData', 'Roaming', 'Claude'),
    path.join(home, 'Library', 'Application Support', 'Claude'),
    path.join(home, '.config', 'Claude'),
  ]
  async function group(id: string, label: string, location: string, meta: Meta = {}, dir?: string) {
    const requested = folder(home, location)
    const same = requested && roots.get(normalized(requested))
    if (same && !dir) return same
    const uid = key(id)
    const existing = projects.get(uid)
    if (existing) return existing
    const root = requested && (await regular(requested, true)) ? requested : undefined
    const name = (label || (requested && path.basename(requested)) || 'Claude chats').slice(0, 150)
    const project: SourceProject = { provider: 'claude', key: uid, name, root, chats: [] }
    projects.set(uid, project)
    if (requested) roots.set(normalized(requested), project)
    const instructions =
      text(meta.instructions) || text(meta.customInstructions) || text(meta.projectInstructions)
    if (instructions) project.instructions = async () => instructions.slice(0, 32000)
    else {
      const options = dir ? ['instructions.md', 'CLAUDE.md'].map((name) => path.join(dir, name)) : []
      if (root) options.push(path.join(root, 'CLAUDE.md'))
      for (const file of options) {
        if (!(await regular(file))) continue
        project.instructions = async () => (await bounded(file, 128 * 1024)).slice(0, 32000)
        break
      }
    }
    return project
  }

  async function transcriptIndex(base: string, wanted?: string) {
    for (const name of await children(base, true, /^(?!\.)[^\\/]+$/, wanted ? 20 : 100)) {
      if (!wanted && excludedSession.test(name)) continue
      const dir = path.join(base, name)
      if (wanted) {
        const file = path.join(dir, wanted + '.jsonl')
        if (await regular(file)) return file
        continue
      }
      const index = await metadata(path.join(dir, 'sessions-index.json'))
      const entries = new Map(objects(index.entries).map((e) => [e.sessionId, e]))
      for (const f of await children(dir, false, /^[\w-]{1,128}\.jsonl$/i, 500)) {
        const id = f.slice(0, -6)
        if (!identifier.test(id) || excludedSession.test(id) || /^agent-/i.test(id)) continue
        const entry = entries.get(id) || {}
        if (invalidSession(entry)) {
          skipped.add(id)
          continue
        }
        standalone.set(id, { file: path.join(dir, f), meta: entry, encoded: name })
        if (standalone.size >= 1000) return
      }
    }
  }
  await transcriptIndex(path.join(home, '.claude', 'projects'))

  function add(project: SourceProject, id: string, meta: Meta, file?: string, fallback?: string) {
    if (knownSessions.has(id) || skipped.has(id) || (!file && !fallback)) return
    const at =
      stamp(meta.lastActivityAt) || stamp(meta.modified) || stamp(meta.createdAt) || stamp(meta.created)
    const chat: SourceChat = {
      key: key('chat:' + id),
      title: (
        text(meta.title) ||
        text(meta.customTitle) ||
        text(meta.summary) ||
        'Claude conversation'
      ).slice(0, 180),
      at,
      read: async () => {
        const lines = file ? await snapshot(file, id, at) : []
        if (!lines.length && fallback) {
          const row = await metadata(fallback)
          const initial = text(row.initialMessage)
          if (initial && !synthetic.test(initial) && !invalidSession(row))
            lines.push({ role: 'user', text: initial.slice(0, 32000), at: stamp(row.createdAt) || at })
        }
        return lines
      },
    }
    project.chats.push(chat)
    knownSessions.add(id)
  }
  const scanned = new Set<string>()
  let remaining = 800
  for (const kind of ['local-agent-mode-sessions', 'claude-code-sessions']) {
    for (const app of appRoots) {
      const base = path.join(app, kind)
      for (const account of await children(base, true, identifier, 12)) {
        if (excludedSession.test(account)) continue
        const owner = path.join(base, account)
        for (const org of await children(owner, true, identifier, 12)) {
          if (excludedSession.test(org)) continue
          const dir = path.join(owner, org)
          const spaces = new Map<string, SourceProject>()
          for (const space of objects((await metadata(path.join(dir, 'spaces.json'))).spaces)) {
            const id = text(space.id)
            if (!identifier.test(id) || excludedSession.test(id) || !text(space.name)) continue
            const selected = space.folders?.[0]
            const location = text(selected?.path) || text(selected)
            spaces.set(
              id,
              await group('space:' + id, text(space.name), location, space, path.join(dir, 'spaces', id)),
            )
          }
          const cache = path.join(dir, '.project-cache')
          for (const id of await children(cache, true, identifier, 100)) {
            if (excludedSession.test(id)) continue
            const folder = path.join(cache, id)
            const item = await metadata(path.join(folder, 'metadata.json'))
            if (text(item.name)) await group('project:' + id, text(item.name), '', item, folder)
          }
          for (const filename of await children(dir, false, sessionFile, 500)) {
            if (remaining-- <= 0) break
            const session = filename.slice(0, -5)
            if (scanned.has(session) || excludedSession.test(session)) continue
            const file = path.join(dir, filename)
            const item = await metadata(file)
            if (item.sessionId !== session) continue
            scanned.add(session)
            const cli = text(item.cliSessionId)
            if (cli && (!identifier.test(cli) || excludedSession.test(cli))) continue
            const chatId = cli || session
            const cowork = kind === 'local-agent-mode-sessions'
            const location =
              text(item.userSelectedFolders?.[0]?.path) ||
              text(item.userSelectedFolders?.[0]) ||
              text(item.originCwd) ||
              text(item.cwd)
            if (invalidSession(item) || (!cowork && !folder(home, location))) {
              skipped.add(chatId)
              continue
            }
            const space = spaces.get(item.spaceId)
            const localRoot = folder(home, location)
            if (!space && !localRoot && !cowork) continue
            if (
              !space &&
              !localRoot &&
              /(?:^|[\\/])(?:temp|tmp|no-session|subagents?)(?:[\\/]|$)/i.test(location)
            )
              continue
            const transcript =
              standalone.get(cli)?.file ||
              (cowork && cli
                ? await transcriptIndex(path.join(dir, session, '.claude', 'projects'), cli)
                : undefined)
            const fallback = cowork && text(item.initialMessage) ? file : undefined
            if ((!transcript && !fallback) || knownSessions.has(chatId) || skipped.has(chatId)) continue
            const project =
              space ||
              (await group(
                localRoot ? 'folder:' + normalized(localRoot) : 'cowork:' + account + ':' + org,
                localRoot ? '' : 'Claude Cowork',
                localRoot,
              ))
            add(project, chatId, item, transcript, fallback)
          }
        }
      }
    }
  }
  for (const [id, { file, meta, encoded }] of standalone) {
    if (knownSessions.has(id) || skipped.has(id)) continue
    // CLI-only projects often have no index. Read a bounded header for cwd and
    // timestamps, and never use prompt text as a title or an instruction.
    const head = (await bounded(file, 64 * 1024, 'head')).split('\n').slice(0, 24).map(parse)
    const row = head.find((v) => text(v.cwd)) || {}
    if (head.some(invalidSession) || (row.sessionId && row.sessionId !== id)) continue
    const location = text(meta.projectPath) || text(row.cwd)
    const localRoot = folder(home, location)
    if (location && !localRoot) continue
    const project = await group(
      localRoot ? 'folder:' + normalized(localRoot) : 'cli:' + encoded,
      localRoot ? '' : 'Claude Code',
      localRoot,
    )
    add(project, id, { ...meta, createdAt: row.timestamp || meta.createdAt }, file)
  }
  for (const project of projects.values()) project.chats.sort((a, b) => b.at - a.at)
  return [...projects.values()]
}
