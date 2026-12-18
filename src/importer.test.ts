import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store, project } from './store.js'
import { visibleProject } from './conversation.js'
import { ProjectImporter } from './importer.js'
import { exportProjects } from './import-export.js'
import type { SourceProject } from './import-types.js'
import { crc32 } from 'node:zlib'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'vector-portable-'))
  const root = join(home, 'Existing')
  const destination = join(home, 'Imports')
  const db = new Store(join(home, 'test.db'))
  const importer = new ProjectImporter(db, destination)
  mkdirSync(root)
  t.after(() => {
    importer.clear()
    db.db.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const p: SourceProject = {
    name: 'Example',
    key: 'source',
    root,
    provider: 'codex',
    chats: [
      {
        key: 'one',
        title: 'First chat',
        at: 1500,
        read: async () => [
          { role: 'user', text: 'Test', at: 1200 },
          { role: 'agent', text: 'Verified', at: 1300 },
        ],
      },
    ],
  }
  return { home, root, destination, db, importer, p }
}
test('preview exposes metadata only and creates a project in place without chats or permissions', async (t) => {
  const { importer, db, p, root, destination } = fixture(t)
  let reads = 0
  writeFileSync(join(root, 'AGENTS.md'), 'sensitive instructions')
  p.chats[0].read = async () => {
    reads++
    return []
  }
  const scan = importer.preview([p])
  assert.equal(scan.projects[0].instructions, true)
  assert.ok(!JSON.stringify(scan).includes('sensitive'))
  assert.equal(db.projects.size, 0)
  const result = await importer.commit({
    scan: scan.id,
    items: [{ id: scan.projects[0].id, instructions: false, chats: [] }],
  })
  assert.equal(result.created, 1)
  assert.equal(reads, 0)
  const actual = db.projects.get(result.projectId)!
  assert.equal(actual.instructions, '')
  assert.equal(actual.threads.length, 1)
  assert.equal(actual.trusted, false)
  assert.equal(actual.auto, false)
  assert.deepEqual(actual.grants, [])
  assert.deepEqual(readdirSync(root), ['AGENTS.md'])
  assert.equal(existsSync(destination), false)
})
test('existing folders merge selected snapshots only once without replacing current settings or history', async (t) => {
  const { db, importer, p, root } = fixture(t)
  const current = project(root, 'Old name', 'claude')
  current.memory = 'notes'
  current.instructions = 'existing'
  db.save(current)
  p.instructions = async () => 'bad'
  const scan = importer.preview([p])
  const prev = scan.projects[0]
  assert.equal(prev.existing, 'Old name')
  assert.equal(prev.instructions, false)
  const selection = {
    scan: scan.id,
    items: [{ id: prev.id, chats: [prev.chats[0].id], instructions: false }],
  }
  const result = await importer.commit(selection)
  assert.equal(result.chats, 1)
  assert.equal(result.updated, 1)
  const stored = db.projects.get(current.id)!
  assert.equal(stored.name, current.name)
  assert.equal(stored.memory, 'notes')
  assert.equal(stored.instructions, 'existing')
  assert.equal(stored.threads[1].messages[1].at, 1300)
  assert.equal(stored.threads[1].messages[1].text, 'Verified')
  assert.equal(stored.threads[1].imported?.provider, 'codex')
  assert.equal(visibleProject(stored).threads[0].messages.length, 0)
  await assert.rejects(importer.commit(selection), /expired/)
  const fresh = importer.preview([p])
  assert.equal(fresh.projects[0].chats[0].imported, true)
  const item = fresh.projects[0]
  assert.equal(
    (
      await importer.commit({
        scan: fresh.id,
        items: [{ id: item.id, chats: [item.chats[0].id], instructions: false }],
      })
    ).chats,
    0,
  )
  assert.equal(db.projects.get(current.id)!.threads.length, 2)
})
test('stale selections, arbitrary paths and active project merges are rejected', async (t) => {
  const { importer, db, p, root, destination } = fixture(t)
  const s = importer.preview([p])
  const i = { id: s.projects[0].id, instructions: false, chats: [] }
  await assert.rejects(importer.commit({ scan: s.id, items: [{ ...i, root: 'C:/' }] }))
  await assert.rejects(importer.commit({ scan: s.id, items: [{ ...i, chats: ['not discovered'] }] }))
  assert.equal(db.projects.size, 0)
  const busy = new ProjectImporter(db, destination, () => true)
  db.save(project(root, 'Busy'))
  const fresh = busy.preview([p])
  const res = await busy.commit({
    scan: fresh.id,
    items: [{ ...i, id: fresh.projects[0].id, chats: [fresh.projects[0].chats[0].id] }],
  })
  assert.equal(res.updated, 0)
  assert.match(res.warnings[0], /busy/)
})

// Single uncompressed entry for exercising the ZIP reader without external programs.
function archive(name: string, contents: string) {
  const filename = Buffer.from(name),
    bytes = Buffer.from(contents)
  const local = Buffer.alloc(30),
    central = Buffer.alloc(46),
    end = Buffer.alloc(22)
  local.writeUInt32LE(0x04034b50)
  central.writeUInt32LE(0x02014b50)
  end.writeUInt32LE(0x06054b50)
  for (const [b, offset] of [
    [local, 14],
    [central, 16],
  ] as const) {
    b.writeUInt32LE(crc32(bytes), offset)
    b.writeUInt32LE(bytes.length, offset + 4)
    b.writeUInt32LE(bytes.length, offset + 8)
    b.writeUInt16LE(filename.length, offset + 12)
  }
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + filename.length, 12)
  end.writeUInt32LE(local.length + filename.length + bytes.length, 16)
  return Buffer.concat([local, filename, bytes, central, filename, end])
}
test('Claude ZIP and JSON group only explicit links and import text documents with safe names', async (t) => {
  const { importer, db, home, destination } = fixture(t)
  const zip = join(home, 'data.zip'),
    conversations = join(home, 'conversations.json')
  const raw = archive(
    'projects/p1.json',
    JSON.stringify({
      uuid: 'p1',
      name: '../Test',
      root: 'C:/',
      prompt_template: 'Short answers',
      docs: [{ filename: '../attack.exe', content: 'example' }],
    }),
  )
  writeFileSync(zip, raw)
  const c = {
    uuid: 'a',
    project_uuid: 'p1',
    name: 'My chat',
    chat_messages: [
      { sender: 'human', text: 'question' },
      {
        sender: 'assistant',
        content: [
          { type: 'thinking', text: 'omit' },
          { type: 'text', text: 'answer' },
        ],
      },
      { sender: 'system', text: 'omit' },
    ],
  }
  writeFileSync(conversations, JSON.stringify([c, { ...c, uuid: 'b', project_uuid: null }]))
  const data = await exportProjects([zip, conversations])
  assert.equal(data.projects.length, 2)
  assert.equal(data.projects[0].chats.length, 1)
  const preview = importer.preview(data.projects)
  const row = preview.projects[0]
  assert.equal(row.root, undefined)
  const result = await importer.commit({
    scan: preview.id,
    items: [{ id: row.id, documents: true, chats: [row.chats[0].id], instructions: true }],
  })
  assert.equal(result.documents, 1)
  const saved = db.projects.get(result.projectId)!
  assert.equal(saved.instructions, 'Short answers')
  assert.ok(saved.root.startsWith(destination))
  assert.equal(saved.threads[1].model, 'claude')
  assert.deepEqual(
    saved.threads[1].messages.map((m) => m.text),
    ['question', 'answer'],
  )
  assert.ok(saved.artifacts[0].endsWith('.txt'))
  assert.equal(readFileSync(join(saved.root, saved.artifacts[0]), 'utf8'), 'example')
  assert.deepEqual(readFileSync(zip), raw)
  const again = importer.preview(data.projects).projects[0]
  assert.equal(again.documents, 0)
  assert.equal(again.instructions, false)
  assert.equal(again.chats[0].imported, true)
})
test('invalid exports and archives with traversing member names fail safely', async (t) => {
  const { home } = fixture(t)
  const zip = join(home, 'bad.zip'),
    json = join(home, 'bad.json')
  writeFileSync(zip, archive('../projects.json', '[]'))
  writeFileSync(json, JSON.stringify([{ api_key: 'omit' }]))
  await assert.rejects(exportProjects([zip]))
  await assert.rejects(exportProjects([json]), /No Claude/)
})
