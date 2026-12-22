// The panel contract. Every dockable tool in Vector's workspace (chat, plot,
// browser, CAD, PCB, slicer, ...) is a PanelKind registered in registry.ts.
//
// A panel has two halves:
// - The view, a React component that runs in the renderer (desktop window and
//   the paired web client). It must not import Electron or Node modules.
// - An optional service that runs in the main process for work that needs
//   Node, native binaries or the file system (a CAD kernel, kicad-cli, a slicer
//   CLI). Services live in src/services/<kind>.ts and are reached from the view
//   with host.service(op, data). See src/services.ts.
//
// Agents see panels through one Vector tool, `panel`:
//   panel list                               open panels, kinds and their commands
//   panel open {kind, state?}                open a panel (or focus a singleton)
//   panel command {panel, name, args?}       run a command a kind declares
// Commands are how agents drive a tool: a CAD kind might declare `load`,
// `set_parameter` and `export`; a slicer `slice`. The view handles them with
// host.onCommand while it is mounted.

import type { ComponentType } from 'react'
import type { LucideIcon } from 'lucide-react'
import { z, type ZodType } from 'zod'
import type { Project, View } from '../shared.js'

// A JSON-serializable value. Panel state is saved with the layout, so it must
// survive JSON.stringify. Keep it small: store a file path, not file contents.
export type Effect = 'view' | 'edit' | 'share'
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

export type PanelCommand = {
  // What the command does, in words the model reads.
  description: string
  // Arguments, validated before the view sees them. Becomes JSON Schema for the
  // agent. Use z.object({...}).
  args: ZodType
  // 'view' changes only what is on screen (allowed in every permission mode).
  // 'edit' changes project files or runs a process, and follows the same rules
  // as the write tool: denied in Plan mode, asks when edits are not authorized.
  // 'share' sends what the panel shows (a signed-in web page, say) to the
  // model provider: denied in Plan mode, asks each time below Full Access.
  effect: Effect
  // Runs in the main process, in the kind's service (Service.command), so it
  // works while the panel is hidden or another project is on screen. Agents may
  // then use the kind itself as the panel id.
  main?: boolean
}

export type PanelKind<S extends Json = Json> = {
  // Stable id used in saved layouts and by agents, e.g. 'plot', 'cad', 'pcb'.
  kind: string
  title: string
  icon: LucideIcon
  // One line for agents and the "New panel" menu.
  description: string
  component: ComponentType<PanelProps<S>>
  // State for a panel opened from the menu.
  initial: () => S
  // Only one panel of this kind per window; opening it again focuses it.
  singleton?: boolean
  // Needs the desktop window (an Electron view or a local process). The web
  // client shows a short notice instead of the component.
  desktopOnly?: boolean
  // File extensions this kind opens, lower case with the dot ('.step'). The
  // "Open with" action and agents use fileState to turn a project path into
  // state.
  files?: string[]
  fileState?: (file: string) => S
  commands?: Record<string, PanelCommand>
  // Arguments a panel adds to its main commands, such as the file it shows.
  mainArgs?: (state: S) => Record<string, unknown>
}

export type PanelProps<S extends Json = Json> = {
  // This panel instance's id, unique within the window.
  id: string
  project: Project
  view: View
  state: S
  // Replaces the saved state. The layout is saved shortly after.
  setState: (next: S) => void
  setTitle: (title: string) => void
  // False while the panel's tab is hidden behind another. Pause render loops.
  visible: boolean
  host: PanelHost
}

export type PanelHost = {
  // The same request API the rest of the UI uses (window.room.call).
  call: (op: string, data?: Record<string, unknown>) => Promise<any>
  // Calls the main-process service registered for this panel's kind.
  service: (op: string, data?: Record<string, unknown>) => Promise<any>
  // Opens another panel, returning its id. A singleton is focused instead.
  open: (kind: string, state?: Json) => string
  // Handles agent commands while the panel is mounted. Return a short text
  // result (what the agent reads), a value that JSON.stringify can encode, or
  // {text, image} with a PNG/JPEG/WebP/GIF data URL under 4 MB to show a
  // vision model what the panel shows.
  // Throw to report a failure. Returns an unsubscribe function.
  onCommand: (handler: (name: string, args: any) => Promise<unknown> | unknown) => () => void
  // True in the desktop window, false in the paired web client.
  desktop: boolean
}

// Requests between the main process and the window. Internal to the workspace.
export type PanelAsk =
  | { op: 'list' }
  | { op: 'open'; kind: string; state?: Json | Record<string, unknown> }
  // check: true validates the command and returns a CommandCheck without running it.
  | { op: 'command'; panel: string; name: string; args?: unknown; check?: boolean }
export type PanelRequest = PanelAsk & { id: string; project: string }
export type PanelReply = { id: string; ok: boolean; value?: unknown; error?: string }
export type PanelBridge = (project: string, request: PanelAsk) => Promise<unknown>
// The reply to a command check: what the command will do.
export type CommandCheck = {
  effect: Effect
  title: string
  // Set for a main command: run it in this kind's service with these arguments.
  main?: { kind: string; args: Record<string, unknown> }
}

// Commands as agents read them, with arguments as JSON Schema.
export function describeCommands(commands: Record<string, PanelCommand>) {
  return Object.fromEntries(
    Object.entries(commands).map(([name, c]) => {
      const { $schema: _, ...args } = z.toJSONSchema(c.args) as Record<string, unknown>
      return [name, { description: c.description, effect: c.effect, args }]
    }),
  )
}
