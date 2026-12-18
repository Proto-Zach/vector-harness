import fs from 'node:fs'
import path from 'node:path'
import type { Project } from './shared.js'
import { id, listFiles, project, read, resolveFile, Store } from './store.js'

type Metadata = { parent: string; draft: string; created: number; baseline: Record<string, string> }
export type Link = { parent: string; draft: string; created: number; count: number }
export type Candidate = { name: string; path: string; dir: boolean }
export type Change = { file: string; state: 'New' | 'Modified' | 'Conflict' }
export type Preview = { file: string; original: string; draft: string; hash: string }

const dirDeny =
  /^(?:node_modules|dist|build|out|target|bin|obj|coverage|cache|__pycache__|vendor|venv|bower_components|tmp|temp|logs?)$/i
const privateName =
  /(?:^|[_.-])(?:passwords?|secrets?|credentials?|keys?|tokens?|auth|private|id_rsa|id_ed25519|cookies?|sessions?|env)(?:[_.-]|$)/i
const textFile =
  /\.(?:mdx?|txt|rst|rtf|tex|csv|tsv|jsonc?|yaml|yml|toml|ini|html?|css|scss|less|[mc]?[jt]sx?|py|sql|vue|svelte|rs|go|java|kt|c|cpp|h|hpp|cs|swift|xml|php|rb|sh|ps1|lua|r)$/i
const secretValue =
  /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-[a-z0-9_-]{16,}|gh[pousr]_\w{24,}|github_pat_\w+|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)|(?:password|token|secret|api[-_]?key)["']?\s*[:=]\s*["']?[^\s"'\r\n]{6,}/i

// Unknown and negated ignore rules never opt a file back into a draft. Handle
// project and nested .gitignore files without invoking a shell or repository hooks.
function policy(p: Project) {
  const cache = new Map<string, string[]>()
  function rules(folder: string) {
    if (!cache.has(folder)) {
      const name = folder ? folder + '/.gitignore' : '.gitignore'
      const text = read(p, name).text
      cache.set(
        folder,
        text
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter((s) => s && !s.startsWith('!') && !s.startsWith('#')),
      )
    }
    return cache.get(folder)!
  }
  return (file: string, dir = false) => {
    if (typeof file !== 'string' || !file || file.includes('\\') || file.length > 600) return false
    const parts = file.split('/')
    if (parts.length > 20 || (!dir && !textFile.test(file))) return false
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i],
        folder = dir || i < parts.length - 1
      if (!part || part.startsWith('.') || privateName.test(part) || (folder && dirDeny.test(part)))
        return false
      for (const rule of rules(parts.slice(0, i).join('/'))) {
        if (!folder && rule.endsWith('/')) continue
        const pattern = rule.replace(/\/$/, '')
        const subject = pattern.includes('/') ? parts.slice(0, i + 1).join('/') : part
        if (path.matchesGlob(subject.toLowerCase(), pattern.replace(/^\//, '').toLowerCase())) return false
      }
    }
    return true
  }
}

function safeRead(p: Project, file: string, allowed = policy(p)) {
  if (!allowed(file)) throw Error('Restricted or ignored file: ' + file)
  const data = read(p, file)
  if (secretValue.test(data.text) || /[\x00-\x08\x0e-\x1f]/.test(data.text))
    throw Error('Possible sensitive or binary content in ' + file)
  return data
}

function inspect(
  original: Project,
  draft: Project,
  item: Metadata,
  file: string,
  allowParent = policy(original),
  allowDraft = policy(draft),
) {
  const source = safeRead(draft, file, allowDraft)
  if (source.hash === 'new') throw Error('Draft file is missing. Deletions are never applied.')
  const parent = safeRead(original, file, allowParent)
  const expected = item.baseline[file] ?? 'new'
  return { source, parent, expected }
}

export function environment(store: Store, p: Project, op: string, data: any, base: string): any {
  store.db.exec(
    'CREATE TABLE IF NOT EXISTS environments(draft TEXT PRIMARY KEY,parent TEXT,created INTEGER,baseline TEXT)',
  )
  const links: Metadata[] = store.db
    .prepare('SELECT * FROM environments WHERE draft=? OR parent=? ORDER BY created DESC')
    .all(p.id, p.id)
    .map((row) => ({
      parent: String(row.parent),
      draft: String(row.draft),
      created: Number(row.created),
      baseline: JSON.parse(String(row.baseline)),
    }))
  if (op === 'environmentList')
    return links.map(({ baseline, ...link }) => ({ ...link, count: Object.keys(baseline).length }))
  if (op === 'environmentFiles') {
    const folder = data.folder || '',
      allowed = policy(p)
    if (folder && !allowed(folder, true)) throw Error('Restricted folder')
    return listFiles(p, folder).filter((item) => allowed(item.path, item.dir))
  }
  if (op === 'environmentCreate') {
    if (links.some((link) => link.draft === p.id)) throw Error('Start new drafts from the original project.')
    if (typeof data.name !== 'string' || !data.name.trim() || data.name.length > 100)
      throw Error('Enter a draft name.')
    if (!Array.isArray(data.files) || data.files.length < 1 || data.files.length > 50)
      throw Error('Select 1–50 text files.')
    const selected = new Map<string, string>()
    const baseline: Record<string, string> = {}
    const allowed = policy(p)
    let total = 0
    for (const file of data.files) {
      const state = safeRead(p, file, allowed)
      if (state.hash === 'new') throw Error('File unavailable: ' + file)
      total += Buffer.byteLength(state.text)
      if (total > 8 * 1024 * 1024) throw Error('Select at most 8 MB of text.')
      selected.set(file, state.text)
      baseline[file] = state.hash
    }
    fs.mkdirSync(base, { recursive: true })
    const storage = fs.realpathSync.native(base)
    const relative = path.relative(p.root, storage)
    if (!relative || (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..'))
      throw Error('Draft storage must be outside the original project.')
    const folder = path.join(storage, id())
    fs.mkdirSync(folder)
    const draft = project(folder, data.name, p.threads[0].model)
    for (const [name, text] of selected) {
      const dest = resolveFile(draft.root, name)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, text, { flag: 'wx' })
    }
    store.db
      .prepare('INSERT INTO environments VALUES(?,?,?,?)')
      .run(draft.id, p.id, Date.now(), JSON.stringify(baseline))
    store.save(draft)
    return draft.id
  }
  const link = links.find((item) => item.draft === data.draft)
  if (!link) throw Error('Draft does not belong to this project.')
  const original = store.projects.get(link.parent),
    draft = store.projects.get(link.draft)
  if (!original || !draft || path.dirname(draft.root) !== fs.realpathSync.native(base))
    throw Error('Linked project is unavailable.')
  if (op === 'environmentReview') {
    const files = new Set(Object.keys(link.baseline)),
      folders = ['']
    const allowParent = policy(original),
      allowDraft = policy(draft)
    const changes: Change[] = []
    let scanned = 0,
      skipped = 0,
      remaining = 16 * 1024 * 1024
    while (folders.length && scanned < 1000) {
      const entries = listFiles(draft, folders.shift()!)
      if (entries.length === 500) skipped++
      for (const entry of entries) {
        if (++scanned > 1000) {
          skipped++
          break
        }
        if (!allowDraft(entry.path, entry.dir)) continue
        if (entry.dir) folders.push(entry.path)
        else files.add(entry.path)
      }
    }
    for (const file of files) {
      if (remaining <= 0) {
        skipped++
        continue
      }
      try {
        const { source, parent, expected } = inspect(original, draft, link, file, allowParent, allowDraft)
        remaining -= Buffer.byteLength(source.text) + Buffer.byteLength(parent.text)
        if (source.hash === parent.hash || source.hash === expected) continue
        changes.push({
          file,
          state: parent.hash !== expected ? 'Conflict' : expected === 'new' ? 'New' : 'Modified',
        })
      } catch {
        skipped++
      }
    }
    return { changes, skipped }
  }
  const { source, parent, expected } = inspect(original, draft, link, data.file)
  if (parent.hash !== expected)
    throw Error('Original changed since the draft was made. Review the files manually.')
  if (op === 'environmentPreview')
    return { file: data.file, original: parent.text, draft: source.text, hash: source.hash }
  if (op === 'environmentApply') {
    if (source.hash !== data.hash) throw Error('Draft changed after preview. Review it again.')
    if (source.hash === expected) throw Error('No changes to apply.')
    link.baseline[data.file] = store.write(original, data.file, source.text, expected)
    store.db
      .prepare('UPDATE environments SET baseline=? WHERE draft=?')
      .run(JSON.stringify(link.baseline), draft.id)
    return true
  }
  throw Error('Unknown environment action')
}
