// Run with Vector closed so the desktop reloads the project list.
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { project, Store } from '../out/store.js'

const root = realpathSync.native(path.resolve(fileURLToPath(new URL('..', import.meta.url))))
const store = new Store(path.join(process.env.APPDATA, 'Vector', 'workspace.sqlite'))
try {
  const existing = [...store.projects.values()].find((p) => p.root.toLowerCase() === root.toLowerCase())
  if (existing && !existing.lab) throw Error('This source folder already has a different project.')
  if (!existing) {
    const lab = project(root, 'Vector Lab', 'codex')
    lab.lab = true
    lab.watch = true
    lab.instructions = readFileSync(path.join(root, 'VECTOR-LAB.md'), 'utf8').trim()
    store.save(lab)
  }
  console.log(
    existing ? 'Vector Lab already installed.' : 'Vector Lab created with automatic investigations enabled.',
  )
} finally {
  store.db.close()
}
