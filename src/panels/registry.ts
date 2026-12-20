// Every panel kind the workspace offers. To add a tool, create
// src/panels/<kind>/index.tsx exporting a PanelKind and add it to the list
// below (one import, one entry). Order is the order in the "New panel" menu.
// An optional tool also gets an entry in src/modules/catalog.ts, so users can
// pick it in the setup wizard and turn it on or off in Settings > Modules.
// Panel code that only the renderer uses (three, pdfjs, CodeMirror...) is
// bundled by Vite; list such packages in package.json build.files with a "!"
// so the installer does not ship them twice.

import type { Json, PanelKind } from './contract.js'
import { builtins } from './builtins.js'
import { printer } from './printer/index.js'
import { slicer } from './slicer/index.js'
import { cadPanel } from './cad/index.js'
import { pcbPanel } from './pcb/index.js'
import { latexPanel } from './latex/index.js'

const kinds: PanelKind<any>[] = [
  ...builtins,
  // Tool panels go here, e.g. cad, pcb, slicer.
  printer,
  slicer,
  cadPanel,
  pcbPanel,
  latexPanel,
]

const byKind = new Map(kinds.map((k) => [k.kind, k]))
if (byKind.size !== kinds.length) throw Error('Two panel kinds share an id.')

// Kinds of modules the user turned off (src/modules/catalog.ts). They stay
// registered so saved layouts can say which module a panel needs, but menus,
// agents and file opening leave them out.
let off = new Set<string>()
export function setDisabledKinds(kinds: Iterable<string>) {
  off = new Set(kinds)
}
export function kindEnabled(kind: string) {
  return byKind.has(kind) && !off.has(kind)
}
// Every kind built into this version, on or off.
export function allPanelKinds(): PanelKind<any>[] {
  return kinds
}
// The kinds the user can open now.
export function panelKinds(): PanelKind<any>[] {
  return kinds.filter((k) => !off.has(k.kind))
}
export function panelKind(kind: string): PanelKind<any> | undefined {
  return byKind.get(kind)
}
// The kind that opens a project file, by extension.
export function kindForFile(file: string): PanelKind<any> | undefined {
  const lower = file.toLowerCase()
  return panelKinds().find((k) => k.files?.some((ext) => lower.endsWith(ext)) && k.fileState)
}
export function stateForFile(file: string): { kind: string; state: Json } | undefined {
  const k = kindForFile(file)
  return k && { kind: k.kind, state: k.fileState!(file) }
}
