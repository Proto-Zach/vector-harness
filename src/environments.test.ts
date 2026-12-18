import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { environment, type Candidate } from './environments.js'
import { Store, project, read } from './store.js'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'vector-env-'))
  const source = join(root, 'source'),
    base = join(root, 'drafts')
  mkdirSync(join(source, 'docs'), { recursive: true })
  writeFileSync(join(source, 'docs', 'sample.md'), 'Initial')
  writeFileSync(join(source, 'README.md'), 'Read this')
  const store = new Store(':memory:')
  const parent = project(source, 'Paper')
  parent.trusted = true
  parent.memory = 'private'
  parent.hosts = ['example']
  parent.grants = [{ host: 'example', cmd: 'status', providers: ['claude'] }]
  store.save(parent)
  t.after(() => {
    store.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const call = (op: string, data: Record<string, unknown> = {}) => environment(store, parent, op, data, base)
  const create = () => {
    const id = call('environmentCreate', { files: ['docs/sample.md'], name: 'Paper draft' })
    return store.projects.get(id)!
  }
  return { parent, store, source, base, call, create }
}
test('drafts keep only selected files and start with independent permissions', (t) => {
  const { parent, store, base, call, create } = fixture(t)
  const draft = create()
  assert.equal(draft.trusted, false)
  assert.equal(draft.memory, '')
  assert.deepEqual(draft.hosts, [])
  assert.deepEqual(draft.grants, [])
  assert.equal(read(draft, 'docs/sample.md').text, 'Initial')
  assert.equal(read(draft, 'README.md').hash, 'new')
  assert.equal(call('environmentList')[0].draft, draft.id)
  assert.equal(environment(store, draft, 'environmentList', {}, base)[0].parent, parent.id)
  assert.throws(() => call('environmentReview', { draft: 'other' }), /does not belong/)
})
test('apply a reviewed change with history and allow new draft files', (t) => {
  const { parent, store, create, call } = fixture(t)
  const draft = create()
  const data = { draft: draft.id, file: 'docs/sample.md' }
  store.write(draft, data.file, 'Revised', read(draft, data.file).hash)
  assert.equal(read(parent, data.file).text, 'Initial')
  assert.deepEqual(call('environmentReview', data).changes, [{ file: data.file, state: 'Modified' }])
  const preview = call('environmentPreview', data)
  assert.equal(preview.original, 'Initial')
  assert.equal(preview.draft, 'Revised')
  call('environmentApply', { ...data, hash: preview.hash })
  assert.equal(read(parent, data.file).text, 'Revised')
  assert.equal(store.history(parent, data.file).length, 1)
  assert.deepEqual(call('environmentReview', data).changes, [])
  store.write(draft, 'new.md', 'new body', 'new')
  const file = { draft: draft.id, file: 'new.md' }
  assert.equal(call('environmentReview', file).changes[0].state, 'New')
  call('environmentApply', { ...file, hash: call('environmentPreview', file).hash })
  assert.equal(read(parent, file.file).text, 'new body')
})
test('apply refuses stale drafts and original files changed since copying', (t) => {
  const { parent, store, create, call } = fixture(t)
  const draft = create(),
    file = 'docs/sample.md'
  const data = { draft: draft.id, file }
  const hash = store.write(draft, file, 'Draft 1', read(draft, file).hash)
  const newer = store.write(draft, file, 'Draft 2', hash)
  assert.throws(() => call('environmentApply', { ...data, hash }), /after preview/)
  store.write(parent, file, 'New original', read(parent, file).hash)
  assert.throws(() => call('environmentApply', { ...data, hash: newer }), /Original changed/)
  assert.equal(call('environmentReview', data).changes[0].state, 'Conflict')
  assert.equal(read(parent, file).text, 'New original')
  store.write(draft, 'README.md', 'Alternate', 'new')
  assert.throws(() => call('environmentPreview', { draft: draft.id, file: 'README.md' }), /Original changed/)
})
test('refuses secrets, ignored paths, links, traversal, and binary files', (t) => {
  const { source, call } = fixture(t)
  mkdirSync(join(source, 'scratch'))
  symlinkSync(join(source, 'docs'), join(source, 'shortcut'), 'junction')
  writeFileSync(join(source, '.gitignore'), 'scratch/\n*.tmp.md\n')
  writeFileSync(join(source, 'docs', '.gitignore'), 'omit.md\n')
  writeFileSync(join(source, 'secret.txt'), 'hidden')
  writeFileSync(join(source, 'random.txt'), 'API_KEY="very-sensitive"')
  writeFileSync(join(source, 'binary.txt'), Buffer.from([255, 255]))
  for (const file of [
    'secret.txt',
    'random.txt',
    'binary.txt',
    'shortcut/sample.md',
    '../oops.txt',
    '.env',
    'scratch/test.md',
    'docs/omit.md',
    'file.tmp.md',
    'node_modules/code.js',
  ]) {
    assert.throws(() => call('environmentCreate', { name: 'Blocked', files: [file] }), file)
  }
  assert.deepEqual(
    call('environmentFiles', { folder: 'docs' }).map((f: Candidate) => f.name),
    ['sample.md'],
  )
  assert.equal(call('environmentList').length, 0)
})
