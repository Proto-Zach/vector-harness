// Moving things rigidly: the frames joints line up, and the turn and shift
// that takes one onto the other. Pure numbers.

import type { Vec } from './selectors.js'

export type Frame = { origin: Vec; x: Vec; y: Vec; z: Vec }
export const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
export const along = (a: Vec, d: Vec, k: number): Vec => [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k]
export const minus = (a: Vec, b: Vec) => along(a, b, -1)
export const scaled = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k]
const norm = (a: Vec) => scaled(a, 1 / (Math.hypot(...a) || 1))

// A frame with this direction as Z. X follows the part's X where it can, so
// the same face always gives the same frame.
export function frameAt(origin: Vec, dir: Vec): Frame {
  const z = norm(dir)
  const guide: Vec = Math.abs(z[0]) > 0.99 ? [0, z[0] > 0 ? 1 : -1, 0] : [1, 0, 0]
  const x = norm(minus(guide, scaled(z, dot(guide, z))))
  return { origin, x, y: cross(z, x), z }
}
export function turned(f: Frame, degrees: number): Frame {
  const t = (degrees * Math.PI) / 180
  const x = along(scaled(f.x, Math.cos(t)), f.y, Math.sin(t))
  return { ...f, x, y: cross(f.z, x) }
}
// The same place seen from behind.
export const turnedOver = (f: Frame): Frame => ({ ...f, y: scaled(f.y, -1), z: scaled(f.z, -1) })

// The turn about an axis through the origin, then the shift, that carries
// frame a onto frame b.
export function carry(a: Frame, b: Frame): { axis: Vec; angle: number; shift: Vec } {
  const turn = (v: Vec): Vec => {
    const [p, q, r] = [dot(v, a.x), dot(v, a.y), dot(v, a.z)]
    return along(along(scaled(b.x, p), b.y, q), b.z, r)
  }
  const [X, Y, Z] = [turn([1, 0, 0]), turn([0, 1, 0]), turn([0, 0, 1])]
  const cos = Math.max(-1, Math.min(1, (X[0] + Y[1] + Z[2] - 1) / 2))
  const angle = Math.acos(cos)
  let axis: Vec = [Y[2] - Z[1], Z[0] - X[2], X[1] - Y[0]]
  if (Math.hypot(...axis) < 1e-9 || Math.PI - angle < 1e-6) {
    // Half a turn: every vector plus its image lies along the axis.
    const sums: Vec[] = [along(X, [1, 0, 0], 1), along(Y, [0, 1, 0], 1), along(Z, [0, 0, 1], 1)]
    axis = angle < 1e-6 ? [0, 0, 1] : sums.sort((p, q) => Math.hypot(...q) - Math.hypot(...p))[0]
  }
  return { axis: norm(axis), angle: (angle * 180) / Math.PI, shift: minus(b.origin, turn(a.origin)) }
}
