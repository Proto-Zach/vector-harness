import { _electron } from 'playwright'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'

const dir = mkdtempSync(path.join(os.tmpdir(), 'vector-check-'))
const root = path.join(dir, 'sample')
mkdirSync(root)
writeFileSync(path.join(root, 'hello.md'), 'Hello, Vector')
const args = ['--user-data-dir=' + path.join(dir, 'profile'), '.']
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const start = () => _electron.launch({ args, env, timeout: 20000 })
let app
try {
  app = await start()
  const page = await app.firstWindow({ timeout: 15000 })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(8000)
  await app.evaluate(
    ({ dialog, app }, sample) => {
      if (!app.getPath('userData').startsWith(sample.dir)) throw Error('Not isolated')
      dialog.showOpenDialog = async () => ({ filePaths: [sample.root], canceled: false })
    },
    { root, dir },
  )
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const shot = async (name) => {
    if (process.env.VECTOR_SHOTS)
      await page.screenshot({ path: path.join(os.tmpdir(), 'vector-' + name + '.png') })
  }
  await page.locator('.sidebar').waitFor()
  await shot('home')
  await page.locator('nav button').first().click()
  await page.getByLabel('Project name').fill('Vector Desktop')
  await button('Choose folder').click()
  const permissions = page.getByLabel('Chat permissions').first()
  assert.equal(await permissions.inputValue(), 'auto')
  await permissions.selectOption('manual')
  await page.locator('.chat-mode[data-mode="manual"]').first().waitFor()
  await button('Try offline demo').click()
  await button('Start offline demo').click()
  await page.getByText('This was an offline example', { exact: false }).first().waitFor()
  await page.locator('.loader').first().waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.thread-card[data-status="Done"]').count(), 2)
  await page.getByRole('button', { name: 'Open thread · Review the test plan' }).click()
  await page.getByTitle('Back to threads').waitFor()
  assert.equal(await page.getByText('Check search behavior and privacy.', { exact: true }).count(), 0)
  await shot('demo')
  await button('Context').click()
  await page.getByText('hello.md', { exact: true }).first().waitFor()
  await page.getByTitle('New tab').click()
  await button('Terminal').click()
  await page.getByLabel('Command', { exact: true }).fill('Write-Output vector_test_ok')
  await button('Run').click()
  await page.locator('pre').filter({ hasText: 'exit 0' }).waitFor()
  await button('Scheduled').click()
  await page
    .locator('main')
    .getByText(/scheduled tasks/i)
    .first()
    .waitFor()
  await shot('schedule')
  await page.getByTitle('New tab').click()
  await button('Custom view').click()
  await page.getByPlaceholder('Title or message text').fill('review')
  await page.getByLabel('View name').fill('Reviews')
  await button('Save view').click()
  await page.getByText('Saved Reviews').waitFor()
  await page.getByTitle('New tab').click()
  await button('Environments').click()
  await button('New draft').click()
  await page.getByText('hello.md', { exact: true }).first().waitFor()
  const result = await page.evaluate(async () => {
    const room = window.room
    const v = await room.call('view'),
      project = v.project.id
    await room.call('scheduleCreate', {
      project,
      title: 'Test',
      prompt: 'Show a demo',
      model: 'demo',
      cadence: 'daily',
    })
    const jobs = await room.call('scheduleList', { project })
    return { threads: v.project.threads.length, status: v.status, jobs: jobs.length }
  })
  assert.equal(result.threads, 3)
  assert.equal(result.jobs, 1)
  assert.deepEqual(errors, [])
  console.log('Desktop integration', result)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await app.close()
  args.push('--background')
  app = await start()
  const restored = await app.firstWindow()
  await restored.getByText('Two demo threads finished.', { exact: false }).first().waitFor({ timeout: 9000 })
  assert.equal(await restored.getByLabel('Chat permissions').first().inputValue(), 'manual')
  console.log('Project restored after restart')
  if (process.platform === 'win32') {
    const visibility = await app.evaluate(({ BrowserWindow, app }) => {
      const win = BrowserWindow.getAllWindows()[0]
      const states = [win.isVisible()]
      app.emit('second-instance', {}, ['vector'])
      states.push(win.isVisible())
      win.close()
      states.push(win.isVisible())
      app.emit('second-instance', {}, ['vector', '--background'])
      states.push(win.isVisible())
      app.emit('second-instance', {}, ['vector'])
      states.push(win.isVisible())
      return states
    })
    assert.deepEqual(visibility, [false, true, false, false, true])
    assert.equal(existsSync(path.join(dir, 'profile', 'startup-initialized')), false)
    console.log('Background launch, close-to-tray and reopen passed')
  }
  const profile = path.join(dir, 'profile', 'import-profile')
  const local = path.join(profile, 'Source folder')
  mkdirSync(local, { recursive: true })
  mkdirSync(path.join(profile, '.codex'), { recursive: true })
  writeFileSync(
    path.join(profile, '.codex', '.codex-global-state.json'),
    JSON.stringify({ 'local-projects': { abc: { name: 'Local sample', rootPaths: [local] } } }),
  )
  const exported = path.join(dir, 'projects.json')
  writeFileSync(
    exported,
    JSON.stringify([
      {
        uuid: 'abc',
        name: 'Export sample',
        docs: [{ filename: 'notes.md', content: 'Test doc' }],
        prompt_template: 'Example instructions',
        conversations: [
          {
            uuid: 'c',
            name: 'Source chat',
            chat_messages: [
              { sender: 'human', text: 'Example question' },
              { sender: 'assistant', text: 'Example response' },
            ],
          },
        ],
      },
    ]),
  )
  await app.evaluate(({ dialog, BrowserWindow }, file) => {
    dialog.showOpenDialog = async () => ({ filePaths: [file], canceled: false })
    BrowserWindow.getAllWindows()[0].setSize(850, 570)
  }, exported)
  restored.setDefaultTimeout(8500)
  const click = async (name) => restored.getByRole('button', { name, exact: true }).first().click()
  await restored.getByTitle('Toggle sidebar (Ctrl+B)').first().waitFor()
  if (!(await restored.locator('.sidebar').isVisible()))
    await restored.getByTitle('Toggle sidebar (Ctrl+B)').first().click()
  await click('Projects')
  await click('Import from Claude or Codex')
  await restored.getByLabel('Select Codex project Local sample').check()
  await click('Import')
  await click('Open project')
  await restored.getByTitle('Project settings').first().waitFor()
  const readProject = () => restored.evaluate(async () => (await window.room.call('view')).project)
  assert.equal((await readProject()).name, 'Local sample')
  if (!(await restored.locator('.sidebar').isVisible()))
    await restored.getByTitle('Toggle sidebar (Ctrl+B)').first().click()
  await click('Projects')
  await click('Import from Claude or Codex')
  await restored.getByLabel('Select Codex project Local sample').waitFor()
  assert.ok(await restored.getByLabel('Select Codex project Local sample').isDisabled())
  await click('Open export')
  await restored.getByLabel('Select Claude project Export sample').check()
  assert.ok(!(await restored.getByLabel('Project instructions', { exact: true }).isChecked()))
  await restored.getByLabel('Project instructions', { exact: true }).check()
  await restored.getByLabel(/Text documents/).check()
  await click('Choose chats')
  await restored.getByLabel('Source chat').check()
  if (process.env.VECTOR_SHOTS)
    await restored.screenshot({ path: path.join(os.tmpdir(), 'vector-import.png') })
  await click('Import')
  await click('Open project')
  await restored.locator('.threadrow').filter({ hasText: 'Source chat' }).click()
  await restored.getByText('Example response', { exact: true }).first().waitFor()
  await restored.getByText(/Imported from Claude/).waitFor()
  await assert.rejects(
    restored.evaluate(async () => {
      const p = (await window.room.call('view')).project
      await window.room.call('send', { project: p.id, thread: p.threads[1].id, text: 'Do not send' })
    }),
    /Confirm sharing/,
  )
  const imported = await readProject()
  assert.equal(imported.threads[1].messages[1].text, 'Example response')
  assert.equal(imported.instructions, 'Example instructions')
  assert.equal(imported.artifacts.length, 1)
  assert.equal(imported.trusted, false)
  console.log(
    'Imported local Codex project and selected Claude chat, instructions and document in isolated profile',
  )
} catch (e) {
  if (app) {
    const page = app.windows()[0]
    if (page)
      console.error(
        (
          await page
            .locator('body')
            .innerText({ timeout: 2000 })
            .catch(() => '')
        ).slice(0, 1100),
      )
  }
  throw e
} finally {
  if (app) await app.close().catch(() => {})
  if (path.dirname(dir) === path.resolve(os.tmpdir()) && path.basename(dir).startsWith('vector-check-'))
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
}
