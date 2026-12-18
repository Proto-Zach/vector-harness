import { openPromise } from 'yauzl'
import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { createHash } from 'node:crypto'
import type { SourceProject, ImportedLine } from './import-types.js'

const bytesLimit = 96 * 1024 * 1024
const string = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
const key = (x: any) =>
  string(x.uuid) || string(x.id) || createHash('sha256').update(JSON.stringify(x)).digest('hex')
const timestamp = (v: unknown) => Date.parse(string(v)) || 0
const textParts = (parts: any) =>
  Array.isArray(parts)
    ? parts
        .filter((x) => x?.type === 'text')
        .map((x) => string(x.text))
        .filter(Boolean)
        .join('\n\n')
    : ''
function messages(rows: any[]): ImportedLine[] {
  const result: ImportedLine[] = []
  for (const row of rows) {
    const role = row?.sender === 'human' ? 'user' : row?.sender === 'assistant' ? 'agent' : undefined
    const text = textParts(row?.content) || string(row?.text)
    if (role && text) result.push({ role, text, at: timestamp(row.created_at) })
  }
  return result
}

// Read only selected JSON files and recognized export members. No archive
// path or project metadata is ever used as a local source or destination.
export async function exportProjects(files: string[]) {
  const projects = new Map<string, SourceProject>()
  const chats = new Map<string, { id: string; row: any }>()
  let bytes = 0
  const warnings: string[] = []
  const check = (n: number) => {
    if (bytes + n > bytesLimit)
      throw Error('The export exceeds 96 MB of JSON. Open a smaller selection of extracted JSON files.')
  }
  function ingest(data: Buffer) {
    bytes += data.length
    let value: any
    try {
      value = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''))
    } catch {
      throw Error('Could not read the export. Select valid Claude JSON files or the original ZIP.')
    }
    const rows = Array.isArray(value) ? value : [value]
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      if (Array.isArray(row.chat_messages)) {
        const id = string(row.project_uuid) || string(row.project_id) || string(row.project?.uuid)
        chats.set(key(row), { id, row })
      } else if (
        string(row.name) &&
        (Array.isArray(row.docs) ||
          'prompt_template' in row ||
          'project_instructions' in row ||
          ('description' in row && row.uuid))
      ) {
        const id = key(row)
        const instructions = string(row.prompt_template) || string(row.project_instructions)
        const docs = Array.isArray(row.docs) ? row.docs : []
        const documents = docs
          .filter((d: any) => string(d?.content))
          .map((d: any) => ({
            name: string(d.filename) || string(d.name) || 'Document',
            text: d.content as string,
          }))
        if (documents.length !== docs.length)
          warnings.push('Some attachments had no exported text and were left out.')
        projects.set(id, {
          provider: 'claude',
          key: 'export:' + id,
          name: string(row.name),
          chats: [],
          documents,
          instructions: instructions ? async () => instructions : undefined,
        })
        if (Array.isArray(row.conversations))
          for (const c of row.conversations)
            if (Array.isArray(c?.chat_messages)) chats.set(key(c), { id, row: c })
      }
    }
  }
  if (files.length > 200) throw Error('Select up to 200 JSON files at once.')
  for (const file of files) {
    if (extname(file).toLowerCase() === '.json') {
      check((await stat(file)).size)
      const data = await readFile(file)
      check(data.length)
      ingest(data)
    } else if (extname(file).toLowerCase() === '.zip') {
      const zip = await openPromise(file, { lazyEntries: true, autoClose: false })
      try {
        if (zip.entryCount > 50000)
          throw Error('Too many entries in this archive. Select the extracted JSON instead.')
        for await (const entry of zip.eachEntry()) {
          if (
            !/(?:^|\/)(?:projects\.json|conversations\.json|projects\/[^/]+\.json|conversations\/[^/]+\.json)$/i.test(
              entry.fileName,
            )
          )
            continue
          check(entry.uncompressedSize)
          const stream = await zip.openReadStreamPromise(entry)
          const chunks: Buffer[] = []
          let size = 0
          for await (const chunk of stream) {
            size += chunk.length
            check(size)
            chunks.push(chunk)
          }
          ingest(Buffer.concat(chunks))
        }
      } finally {
        zip.close()
      }
    } else throw Error('Choose a Claude JSON export or ZIP file.')
  }
  for (const [chatId, { id, row }] of chats) {
    const group = id || 'unassigned'
    if (!projects.has(group)) {
      projects.set(group, {
        provider: 'claude',
        key: 'export:' + group,
        name: string(row.project?.name) || (id ? 'Claude project ' + id.slice(0, 8) : 'Claude conversations'),
        chats: [],
      })
      if (!id)
        warnings.push(
          'Chats without a project ID are grouped under Claude conversations. Vector does not guess which project they belong to.',
        )
    }
    projects
      .get(group)!
      .chats.push({
        key: 'export:' + chatId,
        title: string(row.name) || 'Untitled chat',
        at: timestamp(row.updated_at) || timestamp(row.created_at),
        read: async () => messages(row.chat_messages),
      })
  }
  if (!projects.size)
    throw Error(
      'No Claude project or conversation records found. Choose projects.json, conversations.json, a project JSON file or the original export ZIP.',
    )
  return { projects: [...projects.values()], warnings: [...new Set(warnings)] }
}
