// Every panel kind the workspace offers. To add a tool, create
// src/panels/<kind>/index.tsx exporting a PanelKind and add it to the list
// below (one import, one entry). Order is the order in the "New panel" menu.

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

export function panelKinds(): PanelKind<any>[] {
  return kinds
}
export function panelKind(kind: string): PanelKind<any> | undefined {
  return byKind.get(kind)
}
// The kind that opens a project file, by extension.
export function kindForFile(file: string): PanelKind<any> | undefined {
  const lower = file.toLowerCase()
  return kinds.find((k) => k.files?.some((ext) => lower.endsWith(ext)) && k.fileState)
}
export function stateForFile(file: string): { kind: string; state: Json } | undefined {
  const k = kindForFile(file)
  return k && { kind: k.kind, state: k.fileState!(file) }
}
