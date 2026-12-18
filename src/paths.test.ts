import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listFiles, project, projectPath, read, resolveFile, Store } from './store.js'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'vector-paths-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  const root = join(dir, 'Sample project')
  mkdirSync(join(root, 'Project notes', 'drafts'), { recursive: true })
  writeFileSync(join(root, 'README.md'), 'Welcome')
  writeFileSync(join(root, 'Project notes', 'drafts', 'Résumé.md'), 'Draft')
  writeFileSync(join(root, '.env.local'), 'excluded')
  return { dir, p: project(root, 'Sample project', 'demo') }
}

test('agent list accepts dot and conventional relative folder syntax, with canonical paths', (t) => {
  const { p } = fixture(t)
  for (const folder of [undefined, '', '.', './', '.\\', '././']) {
    assert.deepEqual(listFiles(p, folder), [
      { name: 'Project notes', dir: true, path: 'Project notes' },
      { name: 'README.md', dir: false, path: 'README.md' },
    ])
  }
  assert.equal(resolveFile(p.root, '.', true), p.root)
  for (const folder of ['Project notes/', './Project notes', '.\\Project notes\\', 'Project notes/./']) {
    const [child] = listFiles(p, folder)
    assert.equal(child.path, 'Project notes/drafts')
    const [entry] = listFiles(p, './' + child.path + '/')
    assert.equal(entry.path, 'Project notes/drafts/Résumé.md')
    assert.equal(read(p, './' + entry.path).text, 'Draft')
  }
  assert.throws(() => listFiles(p, './missing/'), /Folder not found/)
  assert.throws(() => listFiles(p, './README.md/'), /Folder not found/)
})

test('file aliases share canonical artifact and revision paths without disabling stale-write checks', (t) => {
  const { p } = fixture(t)
  const store = new Store(':memory:')
  t.after(() => store.db.close())
  const path = 'Project notes/drafts/Résumé.md'
  const windows = '.\\Project notes\\drafts\\Résumé.md'
  assert.equal(projectPath(windows), path)
  const original = read(p, windows)
  const second = store.write(p, './' + path, 'Second draft', original.hash)
  assert.throws(() => store.write(p, windows, 'Stale', original.hash), /changed/)
  store.write(p, windows, 'Final', second)
  assert.deepEqual(p.artifacts, [path])
  const revisions = store.history(p, './' + path)
  assert.equal(revisions.length, 2)
  assert.deepEqual(revisions.map((r) => store.version(p, windows, String(r.id))).sort(), [
    'Draft',
    'Second draft',
  ])
  assert.equal(read(p, path).text, 'Final')
  for (const invalid of ['', '.', './', '.\\', './README.md/', 'Project notes/.']) {
    assert.throws(() => read(p, invalid), /file name/)
  }
})

test('dot prefixes never mask traversal, absolute paths, protected files or Windows aliases', (t) => {
  const { p } = fixture(t)
  for (const bad of [
    '/',
    '\\',
    '/outside',
    '\\outside',
    '\\\\host\\share',
    'C:\\private',
    'C:private',
    './C:/private',
    '../outside',
    './..\\outside',
    'Project notes/../README.md',
    './Project notes/./../../outside',
    './.env.local',
    '.\\.SSH\\config',
    './.git/config',
    './keys/cert.pem',
    './id_ed25519',
    './docs//x',
    './docs/file.txt:stream',
    './NUL.txt',
    './CONOUT$',
    './COM1',
    './name./file',
  ]) {
    assert.throws(() => read(p, bad), bad)
    assert.throws(() => listFiles(p, bad), bad)
  }
})

test('canonical folder and file names still reject junctions and hard links', (t) => {
  const { dir, p } = fixture(t)
  const other = join(dir, 'other')
  mkdirSync(other)
  writeFileSync(join(other, 'notes.md'), 'Outside')
  symlinkSync(other, join(p.root, 'linked'), 'junction')
  linkSync(join(other, 'notes.md'), join(p.root, 'alias.md'))
  assert.throws(() => listFiles(p, './linked/'), /Links/)
  assert.throws(() => read(p, '.\\linked\\notes.md'), /Links/)
  assert.throws(() => read(p, './alias.md'), /Links/)
})
