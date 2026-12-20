// How slicer data crosses from the main process to the panel. Typed arrays
// travel as base64 so the same reply works over Electron IPC and the paired
// web client's JSON. Pure: no Node or browser-only APIs at import time.

import type { GcodeStats, Toolpath } from './gcode.js'

export type WireToolpath = {
  positions: string
  types: string
  typeNames: string[]
  layers: { z: number; start: number }[]
  stats: GcodeStats
}
export type WireMesh = {
  positions: string
  triangles: number
  min: [number, number, number]
  max: [number, number, number]
}

export function toBase64(view: ArrayBufferView): string {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64')
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
export function fromBase64(text: string): Uint8Array {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(text, 'base64'))
  const s = atob(text)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}
export function floats(text: string) {
  const b = fromBase64(text)
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4)
}

export function encodeToolpath(t: Toolpath): WireToolpath {
  return {
    positions: toBase64(t.positions),
    types: toBase64(t.types),
    typeNames: t.typeNames,
    layers: t.layers,
    stats: t.stats,
  }
}
export function decodeToolpath(w: WireToolpath): Toolpath {
  return {
    positions: floats(w.positions),
    types: fromBase64(w.types),
    typeNames: w.typeNames,
    layers: w.layers,
    stats: w.stats,
  }
}
