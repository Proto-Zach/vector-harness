import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { autoGit, defaultGeneral } from './general.js'
import { Store, project } from './store.js'
import { systemPrompt } from './prompt.js'
import { defaults } from './shared.js'

test('routine local git runs on its own, anything that loses work still asks', () => {
  for (const cmd of [
    'git status',
    'git init',
    'git add .',
    'git add -A',
    'git commit -m "Add parser; handle | in names"',
    "git commit -m 'Fix typo'",
    'git checkout -b fix-login',
    'git switch -c feature',
    'git switch master',
    'git merge fix-login',
    'git branch -d fix-login',
    'git mv notes.md docs/notes.md',
    'git log --oneline -5',
    'git diff -- src/app.ts',
    'git stash push -m "user work"',
    'git restore --staged secrets.env',
    'git remote -v',
  ])
    assert.equal(autoGit(cmd), true, cmd)
  for (const cmd of [
    'git push',
    'git push --force',
    'git reset --hard',
    'git clean -fdx',
    'git checkout -- .',
    'git checkout main',
    'git restore src/app.ts',
    'git branch -D old',
    'git commit --amend -m "x"',
    'git commit --no-verify -m "x"',
    'git add "--force" secret',
    'git stash drop',
    'git stash pop',
    'git remote add origin https://example.com/x.git',
    'git -C .. status',
    'git -c core.pager=calc log',
    'git status; rm -r src',
    'git log | Out-File x',
    'git commit -m "$(Remove-Item x)"',
    'git rebase main',
    'git diff --output=C:/x.txt',
    'npm test',
  ])
    assert.equal(autoGit(cmd), false, cmd)
})

test('general instructions default to git and file rules, and reach every prompt', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vector-general-'))
  const store = new Store(path.join(dir, 'w.sqlite'))
  assert.equal(store.general, defaultGeneral)
  assert.match(store.general, /git status/)
  assert.match(store.general, /organized/)
  store.setGeneral('  Use British spelling.  ')
  const again = new Store(path.join(dir, 'w.sqlite'))
  assert.equal(again.general, 'Use British spelling.')
  const m = { ...defaults.find((x) => x.tools)!, tools: true }
  const p = project(dir, 'Example', m.id)
  const prompt = systemPrompt({
    p,
    t: p.threads[0],
    m,
    lead: false,
    native: true,
    desktop: false,
    general: again.general,
  })
  assert.match(prompt, /General instructions \(all projects\): Use British spelling\./)
  assert.ok(prompt.indexOf('General instructions') < prompt.indexOf('Project instructions'))
  again.setGeneral('')
  assert.equal(new Store(path.join(dir, 'w.sqlite')).general, '')
  assert.doesNotMatch(
    systemPrompt({ p, t: p.threads[0], m, lead: false, native: true, desktop: false, general: '' }),
    /General instructions/,
  )
})
