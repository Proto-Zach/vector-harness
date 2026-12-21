// Vector's modules: the optional tools a user picks in the setup wizard and
// can add or remove later in Settings > Modules.
//
// A module groups panel kinds (src/panels/registry.ts) and the main-process
// services behind them (src/services.ts). Its code ships with Vector, because
// panel code is small. What is large is a module's engine (the PCB toolchain,
// the slicing engine, a TeX engine): engines are downloaded on demand into
// %APPDATA%\Vector and can be deleted again. A module whose panel kind is not
// built into this version of Vector is left out of every list.
//
// This file is shared by the main process and the window, so it must not
// import React, Electron or Node modules.

export type ModuleId = 'plot' | 'browser' | 'cad' | 'pcb' | 'slicer' | 'printer' | 'latex' | 'dictation'

export type ModuleInfo = {
  id: ModuleId
  title: string
  // One line in the wizard and the module list.
  description: string
  // Panel kinds this module adds. A kind belongs to one module.
  panels: string[]
  // The service that owns the module's engine, if it has one. Its engine hooks
  // (Service.engine) install, report and remove it.
  engine?: {
    service: string
    // What gets downloaded, in words, and its approximate size on disk.
    label: string
    megabytes: number
    // Shown under the engine line, e.g. that an installed TeX Live is used first.
    note?: string
  }
  // Ticked in the setup wizard for a new user.
  recommended?: boolean
}

export const MODULES: ModuleInfo[] = [
  {
    id: 'plot',
    title: 'Plots',
    description: 'Charts from data files and agent output (Vega-Lite).',
    panels: ['plot'],
    recommended: true,
  },
  {
    id: 'browser',
    title: 'Web browser',
    description: 'Browse the web next to your chats and let agents see what you see.',
    panels: ['browser'],
    recommended: true,
  },
  {
    id: 'cad',
    title: '3D CAD',
    description: 'Parametric 3D parts in code, with a live viewer and STEP/STL export.',
    panels: ['cad'],
  },
  {
    id: 'pcb',
    title: 'PCB design',
    description: 'Schematics and circuit boards from code (tscircuit), with fabrication files.',
    panels: ['pcb'],
    engine: {
      service: 'pcb',
      label: 'PCB engine (tscircuit)',
      megabytes: 800,
      note: 'KiCad is optional. When it is installed, Vector uses it for design rule checks.',
    },
  },
  {
    id: 'slicer',
    title: 'Vector Slicer',
    description: 'Slice 3D models for printing with OrcaSlicer profiles.',
    panels: ['slicer'],
    engine: {
      service: 'slicer',
      label: 'Slicing engine (OrcaSlicer, portable)',
      megabytes: 540,
      note: 'A 200 MB download, checked against a pinned SHA-256. An installed OrcaSlicer is not needed.',
    },
  },
  {
    id: 'printer',
    title: 'Printer control',
    description: 'Watch and control Bambu Lab printers on your network.',
    panels: ['printer'],
  },
  {
    id: 'latex',
    title: 'LaTeX documents',
    description: 'Write LaTeX with a live PDF preview, like Overleaf.',
    panels: ['latex'],
    engine: {
      service: 'latex',
      label: 'TeX engine (Tectonic)',
      megabytes: 60,
      note: 'Not needed when TeX Live or MiKTeX is installed. Tectonic fetches packages as documents need them.',
    },
  },
  {
    // No panel: it adds the mic button to the composer (desktop only).
    id: 'dictation',
    title: 'Voice dictation',
    description: 'Speak into the message box with the mic button. Speech is turned into text on this computer.',
    panels: [],
    engine: {
      service: 'dictation',
      label: 'Speech engine (whisper.cpp) and base.en model',
      megabytes: 175,
      note: 'A 157 MB download checked against pinned SHA-256 values. Saved on drive D: in D:\\Vector\\Modules\\whisper, never on C:.',
    },
  },
]

const byPanel = new Map(MODULES.flatMap((m) => m.panels.map((k) => [k, m] as const)))
const byService = new Map(MODULES.filter((m) => m.engine).map((m) => [m.engine!.service, m] as const))
const byId = new Map(MODULES.map((m) => [m.id, m]))

export function moduleInfo(id: string): ModuleInfo | undefined {
  return byId.get(id as ModuleId)
}
// The module a panel kind belongs to. Undefined for core kinds (chat, threads).
export function moduleForPanel(kind: string): ModuleInfo | undefined {
  return byPanel.get(kind)
}
// The module a service belongs to, by its panel kinds or its engine.
export function moduleForService(kind: string): ModuleInfo | undefined {
  return byPanel.get(kind) ?? byService.get(kind)
}

// What the window gets from `modules` → state.
export type EngineState = {
  installed: boolean
  busy: boolean
  // 0..1 while downloading, when the engine can tell.
  progress?: number
  // A short line: version, where it was found, what it is doing.
  detail?: string
  error?: string
  // Installed outside Vector (TeX Live, say): nothing to download or remove.
  external?: boolean
}
export type ModuleState = {
  id: ModuleId
  enabled: boolean
  // Missing when the module has no engine or this build has no hooks for it.
  engine?: EngineState
}
export type ModulesView = {
  // False until the setup wizard has been finished once.
  setupDone: boolean
  modules: ModuleState[]
  // The version of Vector, shown in the wizard.
  version: string
  // True in the installed app (not a development checkout).
  packaged: boolean
}
