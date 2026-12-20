// The module manager (main process). Keeps which modules are turned on and
// whether the setup wizard ran, in %APPDATA%\Vector\modules.json, and installs
// or removes module engines through each service's engine hooks.
//
// Requests from the window: `modules` with {op}:
//   state                         ModulesView (catalog.ts)
//   finish {enabled}              end of the setup wizard: turn these on, the rest off
//   enable {module, on}           turn one module on or off (keeps its engine)
//   install {module}              start downloading its engine; poll state for progress
//   uninstall {module}            delete its downloaded engine
// Only state may come from the paired web client.

import fs from 'node:fs'
import path from 'node:path'
import {
  MODULES,
  moduleForService,
  moduleInfo,
  type EngineState,
  type ModuleId,
  type ModulesView,
} from './modules/catalog.js'
import { serviceFor, setServiceGate } from './services.js'

type Saved = { setupDone: boolean; enabled: ModuleId[] }

export class Modules {
  private saved: Saved
  private errors = new Map<ModuleId, string>()
  private running = new Map<ModuleId, Promise<unknown>>()

  constructor(
    private file: string,
    private version: string,
    private packaged: boolean,
    // An existing user's first start with modules: keep every tool they had.
    existingUser: boolean,
  ) {
    this.saved = this.load() ?? {
      setupDone: false,
      enabled: existingUser
        ? MODULES.map((m) => m.id)
        : MODULES.filter((m) => m.recommended).map((m) => m.id),
    }
    setServiceGate((kind) => {
      const m = moduleForService(kind)
      if (m && !this.enabled(m.id))
        throw Error(`The ${m.title} module is turned off. Turn it on in Settings > Modules.`)
    })
  }

  private load(): Saved | undefined {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      return {
        setupDone: raw.setupDone === true,
        enabled: Array.isArray(raw.enabled) ? raw.enabled.filter((id: string) => moduleInfo(id)) : [],
      }
    } catch {
      return undefined
    }
  }
  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(this.saved, null, 2))
    fs.renameSync(tmp, this.file)
  }

  enabled(id: ModuleId) {
    return this.saved.enabled.includes(id)
  }

  private async engine(id: ModuleId): Promise<EngineState | undefined> {
    const info = moduleInfo(id)!
    const hooks = info.engine && serviceFor(info.engine.service)?.engine
    if (!hooks) return undefined
    let state: EngineState
    try {
      state = await hooks.status()
    } catch (e) {
      state = { installed: false, busy: false, error: e instanceof Error ? e.message : String(e) }
    }
    const error = this.errors.get(id)
    return {
      ...state,
      busy: state.busy || this.running.has(id),
      ...(error && !state.error && !this.running.has(id) ? { error } : {}),
    }
  }

  async view(): Promise<ModulesView> {
    return {
      setupDone: this.saved.setupDone,
      version: this.version,
      packaged: this.packaged,
      modules: await Promise.all(
        MODULES.map(async (m) => {
          const engine = await this.engine(m.id)
          return { id: m.id, enabled: this.enabled(m.id), ...(engine ? { engine } : {}) }
        }),
      ),
    }
  }

  private known(id: unknown): ModuleId {
    const m = typeof id === 'string' ? moduleInfo(id) : undefined
    if (!m) throw Error('Unknown module ' + String(id))
    return m.id
  }

  // Starts an engine download and returns at once. Errors show in state.
  install(id: ModuleId) {
    const info = moduleInfo(id)!
    const hooks = info.engine && serviceFor(info.engine.service)?.engine
    if (!hooks) throw Error(info.title + ' has nothing to download.')
    if (this.running.has(id)) return
    this.errors.delete(id)
    const job = hooks
      .install()
      .catch((e) => void this.errors.set(id, e instanceof Error ? e.message : String(e)))
      .finally(() => this.running.delete(id))
    this.running.set(id, job)
  }

  async handle(d: Record<string, any>, remote: boolean) {
    const op = String(d.op || 'state')
    if (op === 'state') return this.view()
    if (remote) throw Error('Change modules from the desktop app.')
    switch (op) {
      case 'finish': {
        const on = new Set((Array.isArray(d.enabled) ? d.enabled : []).map((id: unknown) => this.known(id)))
        this.saved = { setupDone: true, enabled: MODULES.filter((m) => on.has(m.id)).map((m) => m.id) }
        this.save()
        return this.view()
      }
      case 'enable': {
        const id = this.known(d.module)
        const rest = this.saved.enabled.filter((x) => x !== id)
        this.saved.enabled = d.on
          ? MODULES.map((m) => m.id).filter((x) => x === id || rest.includes(x))
          : rest
        this.save()
        return this.view()
      }
      case 'install':
        this.install(this.known(d.module))
        return this.view()
      case 'uninstall': {
        const id = this.known(d.module)
        const info = moduleInfo(id)!
        const hooks = info.engine && serviceFor(info.engine.service)?.engine
        if (!hooks) throw Error(info.title + ' has nothing to remove.')
        if (this.running.has(id)) throw Error('Wait for the download to finish first.')
        this.errors.delete(id)
        await hooks.remove()
        return this.view()
      }
    }
    throw Error('Unknown modules request ' + op)
  }
}
