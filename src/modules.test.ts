import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Modules } from './modules.js'
import { MODULES, moduleForPanel, moduleForService } from './modules/catalog.js'
import { callService, registerService } from './services.js'
import { project } from './store.js'
import { unpacked } from './app-paths.js'

// A stand-in for the LaTeX service's engine, so no download happens.
let installed = false
let release: () => void = () => {}
registerService('latex', {
  handle: (op) => op,
  engine: {
    status: () => ({ installed, busy: false }),
    install: () =>
      new Promise<void>((resolve) => {
        release = () => {
          installed = true
          resolve()
        }
      }),
    remove: async () => {
      installed = false
    },
  },
})

function fresh(existing = false) {
  const dir = mkdtempSync(join(tmpdir(), 'vector-modules-'))
  return { dir, modules: new Modules(join(dir, 'modules.json'), '1.2.3', false, existing) }
}

test('catalog maps panels and services to modules', () => {
  assert.equal(moduleForPanel('pcb')?.id, 'pcb')
  assert.equal(moduleForPanel('chat'), undefined)
  assert.equal(moduleForService('latex')?.id, 'latex')
  assert.equal(new Set(MODULES.flatMap((m) => m.panels)).size, MODULES.flatMap((m) => m.panels).length)
})

test('a new user starts with recommended modules and the wizard', async (t) => {
  const { dir, modules } = fresh()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const view = await modules.view()
  assert.equal(view.setupDone, false)
  assert.deepEqual(
    view.modules.filter((m) => m.enabled).map((m) => m.id),
    MODULES.filter((m) => m.recommended).map((m) => m.id),
  )
})

test('an existing user keeps every module', async (t) => {
  const { dir, modules } = fresh(true)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.ok((await modules.view()).modules.every((m) => m.enabled))
})

test('finish saves the choice and gates services of disabled modules', async (t) => {
  const { dir, modules } = fresh()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await modules.handle({ op: 'finish', enabled: ['plot', 'latex'] }, false)
  const saved = JSON.parse(readFileSync(join(dir, 'modules.json'), 'utf8'))
  assert.deepEqual(saved, { setupDone: true, enabled: ['plot', 'latex'] })
  const p = project(dir, 'Modules')
  assert.equal(await callService(p, 'latex', 'ping'), 'ping')
  await modules.handle({ op: 'enable', module: 'latex', on: false }, false)
  await assert.rejects(callService(p, 'latex', 'ping'), /LaTeX documents module is turned off/)
  await assert.rejects(modules.handle({ op: 'finish', enabled: ['nope'] }, false), /Unknown module/)
  await assert.rejects(modules.handle({ op: 'enable', module: 'plot', on: true }, true), /desktop/)
  // A second manager reads the saved file.
  const again = new Modules(join(dir, 'modules.json'), '1.2.3', false, true)
  assert.deepEqual(
    (await again.view()).modules.filter((m) => m.enabled).map((m) => m.id),
    ['plot'],
  )
})

test('engines install in the background and can be removed', async (t) => {
  const { dir, modules } = fresh()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const engine = async () => (await modules.view()).modules.find((m) => m.id === 'latex')!.engine!
  assert.deepEqual(await engine(), { installed: false, busy: false })
  await modules.handle({ op: 'install', module: 'latex' }, false)
  assert.equal((await engine()).busy, true)
  release()
  await delay(10)
  assert.deepEqual(await engine(), { installed: true, busy: false })
  await modules.handle({ op: 'uninstall', module: 'latex' }, false)
  assert.equal((await engine()).installed, false)
  await assert.rejects(modules.handle({ op: 'install', module: 'plot' }, false), /nothing to download/)
})

test('unpacked paths point next to app.asar', () => {
  assert.equal(
    unpacked('C:\\Vector\\resources\\app.asar\\out\\Desktop.exe'),
    'C:\\Vector\\resources\\app.asar.unpacked\\out\\Desktop.exe',
  )
  assert.equal(unpacked('/repo/out/Desktop.exe'), '/repo/out/Desktop.exe')
})
