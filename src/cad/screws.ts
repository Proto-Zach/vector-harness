// Hole sizes for metric screws, in mm.
// Clearance: ISO 273 (fine, medium, coarse). Tap drill: coarse pitch. Heads:
// ISO 4762 socket heads with the usual counterbore, ISO 10642 countersunk
// heads (theoretical diameter), ISO 4032 nuts across flats. Heat-set inserts:
// the common brass inserts for printed plastic; check the maker's sheet when
// yours differ and set diameter by hand.

export const screwSizes = ['M2', 'M2.5', 'M3', 'M4', 'M5', 'M6', 'M8', 'M10'] as const
export type ScrewSize = (typeof screwSizes)[number]
type Screw = {
  clearance: { close: number; normal: number; loose: number }
  tap: number
  // Recess diameter and the head's height.
  socket: [number, number]
  sink: number
  // Across flats and height of the nut or hex head.
  hex: [number, number]
  insert?: [diameter: number, length: number]
}
export const screws: Record<ScrewSize, Screw> = {
  M2: {
    clearance: { close: 2.2, normal: 2.4, loose: 2.6 },
    tap: 1.6,
    socket: [4.4, 2],
    sink: 4.4,
    hex: [4, 1.6],
    insert: [3.2, 4],
  },
  'M2.5': {
    clearance: { close: 2.7, normal: 2.9, loose: 3.1 },
    tap: 2.05,
    socket: [5.5, 2.5],
    sink: 5.5,
    hex: [5, 2],
    insert: [4, 5.7],
  },
  M3: {
    clearance: { close: 3.2, normal: 3.4, loose: 3.6 },
    tap: 2.5,
    socket: [6.5, 3],
    sink: 6.72,
    hex: [5.5, 2.4],
    insert: [4, 5.7],
  },
  M4: {
    clearance: { close: 4.3, normal: 4.5, loose: 4.8 },
    tap: 3.3,
    socket: [8, 4],
    sink: 8.96,
    hex: [7, 3.2],
    insert: [5.6, 8.1],
  },
  M5: {
    clearance: { close: 5.3, normal: 5.5, loose: 5.8 },
    tap: 4.2,
    socket: [10, 5],
    sink: 11.2,
    hex: [8, 4.7],
    insert: [6.4, 9.5],
  },
  M6: {
    clearance: { close: 6.4, normal: 6.6, loose: 7 },
    tap: 5,
    socket: [11, 6],
    sink: 13.44,
    hex: [10, 5.2],
    insert: [8, 12.7],
  },
  M8: {
    clearance: { close: 8.4, normal: 9, loose: 10 },
    tap: 6.8,
    socket: [15, 8],
    sink: 17.92,
    hex: [13, 6.8],
    insert: [9.7, 12.7],
  },
  M10: {
    clearance: { close: 10.5, normal: 11, loose: 12 },
    tap: 8.5,
    socket: [18, 10],
    sink: 22.4,
    hex: [16, 8.4],
  },
}

export type HoleSpec = {
  use: 'clearance' | 'tapped' | 'insert' | 'plain'
  size?: ScrewSize
  fit: 'close' | 'normal' | 'loose'
  head: 'none' | 'socket' | 'countersunk' | 'hex'
}
// The sizes a hole gets before anything is set by hand. depth is for blind
// holes such as inserts; without it the hole goes through.
export function holeSizes(h: HoleSpec): {
  diameter?: number
  depth?: number
  head?: { across: number; depth: number }
} {
  const s = h.size && screws[h.size]
  if (!s) return {}
  if (h.use === 'insert' && !s.insert)
    throw Error(`There is no usual insert for ${h.size}. Set the diameter by hand.`)
  const diameter =
    h.use === 'clearance'
      ? s.clearance[h.fit]
      : h.use === 'tapped'
        ? s.tap
        : h.use === 'insert'
          ? s.insert![0]
          : undefined
  const head =
    h.head === 'socket'
      ? { across: s.socket[0], depth: s.socket[1] }
      : h.head === 'countersunk'
        ? { across: s.sink, depth: 0 }
        : h.head === 'hex'
          ? // A little room so a printed pocket takes the nut.
            { across: s.hex[0] + 0.3, depth: s.hex[1] + 0.2 }
          : undefined
  return { diameter, head, ...(h.use === 'insert' && { depth: s.insert![1] + 1 }) }
}
