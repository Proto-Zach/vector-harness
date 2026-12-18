import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { hash, id, msg, project, thread, resolveFile, type Store } from './store.js'
import type { Project, Thread } from './shared.js'
import type { ImportResult, ImportScan, SourceProject, SourceChat, ImportedLine } from './import-types.js'

const fingerprint = (...parts: string[]) => hash(Buffer.from(JSON.stringify(parts)))
const clean = (s: string, n = 100) =>
  s
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .trim()
    .slice(0, n)
const safeName = (s: string) =>
  clean(s, 58)
    .replace(/[^ \p{L}\p{N}()_-]+/gu, '-')
    .trim() || 'Project'
const date = (n: number) => (Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000 ? n : 0)
const keyOf = (root: string) => (process.platform === 'win32' ? root.toLowerCase() : root)
const validRoot = (folder: string) => {
  if (!path.isAbsolute(folder) || /^[\\/]{2}/.test(folder)) throw Error('Not a local folder')
  const root = fs.realpathSync.native(folder)
  if (
    path.parse(root).root === root ||
    /^[\\/]{2}/.test(root) ||
    /[\\/](?:\.codex|\.claude|\.ssh|\.git|\.aws|\.gnupg)(?:[\\/]|$)/i.test(root) ||
    !fs.statSync(root).isDirectory()
  )
    throw Error('Unsupported folder')
  return root
}
const schema = z
  .object({
    scan: z.string(),
    items: z
      .array(
        z
          .object({
            id: z.string(),
            instructions: z.boolean(),
            chats: z.array(z.string()).max(5000),
            documents: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(500),
  })
  .strict()
type Candidate = SourceProject & { key: string; chatMap: Map<string, SourceChat> }
function instructionFile(root: string, provider: string) {
  try {
    const file = provider === 'codex' ? 'AGENTS.md' : 'CLAUDE.md'
    const filePath = resolveFile(root, file)
    if (!fs.statSync(filePath).isFile()) return
    return async () => {
      const current = resolveFile(root, file)
      if (fs.statSync(current).size > 128000) throw Error('Instructions too large')
      return fs.readFileSync(current, 'utf8')
    }
  } catch {
    return
  }
}

// A preview is a short-lived capability. Renderer input never specifies a
// source filename, folder, transcript body or destination path.
export class ProjectImporter {
  private scan = ''
  private candidates = new Map<string, Candidate>()
  private expiry?: NodeJS.Timeout
  private busy = false
  constructor(
    private store: Store,
    private destination: string,
    private inUse: (id: string) => boolean = () => false,
  ) {}
  private existing(s: SourceProject) {
    return [...this.store.projects.values()].find((p) =>
      s.root ? keyOf(p.root) === keyOf(s.root) : p.importKeys?.includes(s.key),
    )
  }
  preview(sources: SourceProject[], warnings: string[] = []): ImportScan {
    if (this.busy) throw Error('Another import is running.')
    this.clear()
    this.scan = id()
    const scan: ImportScan = { id: this.scan, projects: [], warnings: [...warnings] }
    const seen = new Set<string>()
    let rejected = 0
    for (const src of sources) {
      let root: string | undefined
      try {
        if (src.root) root = validRoot(src.root)
      } catch {
        rejected++
        continue
      }
      const projectKey = fingerprint(src.provider, src.key, root ? keyOf(root) : '')
      if (seen.has(projectKey)) continue
      seen.add(projectKey)
      const name = clean(src.name) || 'Imported project'
      const candidate: Candidate = {
        ...src,
        root,
        name,
        key: projectKey,
        chatMap: new Map(),
        instructions: src.instructions || (root ? instructionFile(root, src.provider) : undefined),
      }
      const existing = this.existing(candidate)
      if (existing?.lab || existing?.instructions.trim()) candidate.instructions = undefined
      const imported = new Set(existing?.threads.map((t) => t.imported?.key))
      const docs = new Set(existing?.importedDocs)
      candidate.documents = root
        ? []
        : src.documents?.filter((doc) => !docs.has(fingerprint(doc.name, doc.text)))
      const projectId = id()
      const chats = []
      const chatKeys = new Set<string>()
      for (const c of src.chats) {
        const key = fingerprint(src.provider, c.key)
        if (chatKeys.has(key)) continue
        chatKeys.add(key)
        const chatId = id(),
          title = clean(c.title) || 'Imported chat',
          at = date(c.at)
        candidate.chatMap.set(chatId, { ...c, key, title, at })
        chats.push({ id: chatId, title, at, imported: imported.has(key) })
      }
      this.candidates.set(projectId, candidate)
      scan.projects.push({
        id: projectId,
        name,
        root,
        provider: src.provider,
        existing: existing?.name,
        instructions: !!candidate.instructions,
        documents: candidate.documents?.length || 0,
        chats: chats.sort((a, b) => b.at - a.at),
      })
    }
    if (rejected) scan.warnings.push(rejected + ' unavailable or protected project folder(s) omitted.')
    this.expiry = setTimeout(() => this.clear(), 15 * 60000).unref()
    return scan
  }
  clear(scan?: string) {
    if (scan && scan !== this.scan) return
    clearTimeout(this.expiry)
    this.scan = ''
    this.candidates.clear()
  }

  async commit(input: unknown): Promise<ImportResult> {
    if (this.busy) throw Error('Another import is running.')
    const { scan, items } = schema.parse(input)
    if (!this.scan || scan !== this.scan)
      throw Error('Preview expired. Scan again and reselect the projects.')
    const seen = new Set<string>()
    const selections = items.map((item) => {
      const src = this.candidates.get(item.id)
      if (
        !src ||
        seen.has(item.id) ||
        item.chats.some((key) => !src.chatMap.has(key)) ||
        (item.instructions && !src.instructions) ||
        (item.documents && !src.documents?.length)
      )
        throw Error('Selection changed. Scan again.')
      seen.add(item.id)
      return { src, item }
    })
    const result: ImportResult = {
      projectId: '',
      created: 0,
      updated: 0,
      chats: 0,
      skipped: 0,
      documents: 0,
      warnings: [],
    }
    this.busy = true
    try {
      for (const { src, item } of selections) {
        const warn = (message: string) => {
          const full = src.name + ' — ' + message
          if (!result.warnings.includes(full)) result.warnings.push(full)
        }
        const addition: Thread[] = []
        const existing = this.existing(src)
        const imported = new Set(existing?.threads.map((t) => t.imported?.key))
        let instructions = ''
        if (item.instructions && src.instructions) {
          try {
            const value = (await src.instructions()).trim()
            if (value.length > 32000 || value.includes('\0')) throw Error()
            instructions = value
          } catch {
            warn('Could not read the instructions or they exceeded 32,000 characters.')
          }
        }
        let bytes = 0
        for (const chatId of new Set(item.chats)) {
          const chat = src.chatMap.get(chatId)!
          if (imported.has(chat.key)) {
            result.skipped++
            continue
          }
          if (bytes >= 8_000_000 || addition.length >= 250) {
            result.skipped++
            warn('Import more chats in another batch.')
            continue
          }
          try {
            const lines = await chat.read()
            const t = snapshot(src.provider, chat, lines, warn)
            if (!t) {
              result.skipped++
              warn('Empty or unsupported chats skipped.')
              continue
            }
            bytes += Buffer.byteLength(JSON.stringify(t))
            addition.push(t)
          } catch {
            result.skipped++
            warn('One or more chat files could not be read.')
          }
        }
        // Re-check after asynchronous reads. All writes for one project run
        // together, so an active thread or newly edited project cannot be lost.
        const current = this.existing(src)
        if (current !== existing || (current && this.inUse(current.id))) {
          warn('Project is busy or changed. Retry when idle.')
          result.skipped++
          continue
        }
        const createdFiles: string[] = []
        const createdDirs: string[] = []
        try {
          let root = current?.root || src.root
          if (root) {
            if (keyOf(validRoot(root)) !== keyOf(root)) throw Error()
          } else {
            fs.mkdirSync(this.destination, { recursive: true })
            if (keyOf(fs.realpathSync.native(this.destination)) !== keyOf(this.destination)) throw Error()
            root = fs.mkdtempSync(path.join(this.destination, safeName(src.name) + '-'))
            createdDirs.push(root)
          }
          const p: Project = current
            ? { ...current, threads: [...current.threads], artifacts: [...current.artifacts] }
            : project(root, src.name, src.provider)
          if (instructions && p.instructions.trim()) {
            instructions = ''
            warn('Existing project instructions were kept.')
          }
          if (instructions) p.instructions = instructions
          const docs = new Set(p.importedDocs)
          if (item.documents && src.documents?.length && !src.root) {
            if (keyOf(path.dirname(root)) !== keyOf(this.destination)) throw Error()
            const folder = fs.mkdtempSync(path.join(root, 'Documents-'))
            createdDirs.push(folder)
            for (const doc of src.documents) {
              const key = fingerprint(doc.name, doc.text)
              if (docs.has(key)) continue
              if (
                Buffer.byteLength(doc.text) > 1024 * 1024 ||
                doc.text.includes('\0') ||
                createdFiles.length >= 500
              ) {
                warn('Skipped oversized or unsupported documents.')
                continue
              }
              const file = path.join(
                folder,
                String(createdFiles.length + 1) + '-' + safeName(doc.name) + '.txt',
              )
              fs.writeFileSync(file, doc.text, { flag: 'wx' })
              createdFiles.push(file)
              p.artifacts.push(path.relative(root, file).replaceAll('\\', '/'))
              docs.add(key)
            }
            if (!createdFiles.length) {
              fs.rmdirSync(folder)
              createdDirs.pop()
            }
            p.importedDocs = [...docs]
          }
          if (current && !instructions && !addition.length && !createdFiles.length) {
            result.skipped++
            continue
          }
          p.importKeys = [...new Set([...(p.importKeys || []), src.key])]
          p.threads.push(
            ...addition.sort((a, b) => (a.messages.at(-1)?.at || 0) - (b.messages.at(-1)?.at || 0)),
          )
          this.store.save(p)
          result.projectId ||= p.id
          result.chats += addition.length
          result.documents = (result.documents || 0) + createdFiles.length
          if (current) result.updated++
          else result.created++
        } catch {
          for (const file of createdFiles)
            try {
              fs.unlinkSync(file)
            } catch {}
          for (const dir of createdDirs.reverse())
            try {
              fs.rmdirSync(dir)
            } catch {}
          result.skipped++
          warn('Could not save this project. Check the folder and try again.')
        }
      }
      this.clear()
      return result
    } finally {
      this.busy = false
    }
  }
}

function snapshot(
  provider: SourceProject['provider'],
  chat: SourceChat,
  lines: ImportedLine[],
  warn: (message: string) => void,
) {
  const t = thread(chat.title, provider)
  t.imported = { key: chat.key, provider }
  let size = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!['user', 'agent'].includes(line.role) || typeof line.text !== 'string' || !line.text.trim()) continue
    const text = line.text.slice(0, 64000)
    if (text.length !== line.text.length) warn('Long individual messages shortened to 64,000 characters.')
    size += Buffer.byteLength(text)
    if (size > 1000000 || t.messages.length >= 1000) {
      warn('Large chats include only the most recent messages (up to 1 MB or 1,000 messages per chat).')
      t.messages.push(msg('notice', 'Older messages were omitted during import.', { at: chat.at }))
      break
    }
    t.messages.push(
      msg(line.role, text, {
        at: date(line.at) || chat.at || Date.now(),
        model: line.role === 'agent' ? provider : undefined,
      }),
    )
  }
  t.messages.reverse()
  return t.messages.length ? t : undefined
}
