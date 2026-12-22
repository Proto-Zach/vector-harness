// Main-process services for workspace panels. A panel's view calls
// host.service(op, data); that reaches the handler registered here under the
// panel's kind. Use a service for anything that needs Node, the file system or
// a native process (a CAD kernel worker, kicad-cli, a slicer CLI).
//
// Register a service from src/services/<kind>.ts and import it in main.ts:
//
//   registerService('cad', {
//     async handle(op, data, ctx) { ... },
//     dispose() { ... },          // optional, runs when Vector quits
//   })
//
// ctx.project is the selected project (root folder, settings). Resolve every
// path a view sends with ctx.resolve, which rejects paths outside the project.
// ctx.remote is true when the request came from the paired web client; refuse
// anything that should only run from the desktop.

import path from 'node:path'
import type { Project } from './shared.js'
import type { EngineState } from './modules/catalog.js'
import type { PanelCommand } from './panels/contract.js'

export type ServiceContext = {
  project: Project
  remote: boolean
  resolve: (relative: string) => string
}
export type Service = {
  handle: (op: string, data: Record<string, unknown>, ctx: ServiceContext) => Promise<unknown> | unknown
  dispose?: () => void | Promise<void>
  // Agent commands that run here rather than in the panel's view (the ones
  // marked main in the panel kind). They work without an open window.
  agent?: AgentCommands
  // A large download the service needs (a toolchain, a slicing engine). The
  // module manager (src/modules.ts) installs and removes it through these
  // hooks, from the setup wizard and Settings > Modules. See modules/catalog.ts.
  engine?: EngineHooks
}
// Who runs a command: the agent's chat.
export type Caller = { id: string; name: string }
export type AgentCommands = {
  title: string
  description: string
  commands: Record<string, PanelCommand>
  run: (name: string, args: Record<string, unknown>, ctx: ServiceContext, caller: Caller) => Promise<unknown>
  // Shows an edit that is waiting for the person's approval, for example as a
  // preview in the panel. approval is the id of the request. Returns a function
  // that takes it down.
  waiting?: (
    name: string,
    args: Record<string, unknown>,
    ctx: ServiceContext,
    caller: Caller,
    approval: string,
  ) => Promise<() => void>
}
export type EngineHooks = {
  // Cheap: called every second while the module list is open.
  status: () => EngineState | Promise<EngineState>
  // Downloads and installs. May take many minutes; report progress in status.
  install: () => Promise<unknown>
  // Deletes what install downloaded. Never touches the user's own installs.
  remove: () => Promise<unknown>
}

const services = new Map<string, Service>()
// Refuses services of modules the user turned off. Set by src/modules.ts.
let gate: (kind: string) => void = () => {}
export function setServiceGate(check: (kind: string) => void) {
  gate = check
}
export function serviceFor(kind: string): Service | undefined {
  return services.get(kind)
}

export function registerService(kind: string, service: Service) {
  if (!/^[a-z][a-z0-9-]*$/.test(kind)) throw Error('Service names are lower-case words: ' + kind)
  if (services.has(kind)) throw Error('Service already registered: ' + kind)
  services.set(kind, service)
}

export function inside(root: string, relative: string) {
  const full = path.resolve(root, relative)
  const rel = path.relative(root, full)
  if (!relative || rel.startsWith('..') || path.isAbsolute(rel)) throw Error('Path is outside the project: ' + relative)
  return full
}

export async function callService(
  project: Project | undefined,
  kind: string,
  op: string,
  data: Record<string, unknown> = {},
  remote = false,
) {
  const service = services.get(kind)
  if (!service) throw Error('No service for panel kind ' + kind)
  if (!project) throw Error('Select a project first.')
  gate(kind)
  return service.handle(op, data, { project, remote, resolve: (rel) => inside(project.root, rel) })
}

// Kinds whose commands agents can run without an open panel.
export function agentKinds() {
  return [...services].flatMap(([kind, s]) => {
    if (!s.agent) return []
    try {
      gate(kind)
    } catch {
      // The module is turned off, so agents do not see it.
      return []
    }
    return [{ kind, agent: s.agent }]
  })
}
export function agentCommands(project: Project, kind: string) {
  const agent = services.get(kind)?.agent
  if (!agent) throw Error('No commands for panel kind ' + kind)
  gate(kind)
  return { agent, ctx: { project, remote: false, resolve: (rel: string) => inside(project.root, rel) } }
}

export async function disposeServices() {
  await Promise.allSettled([...services.values()].map((s) => s.dispose?.()))
}
