// Working with several parts: moving joints, pulling the parts apart to look
// inside, and finding parts that run into each other.

import { useEffect, useRef, useState } from 'react'
import { evaluate, type Expr, type Feature } from '../../cad/doc.js'
import type { CadOp } from '../../cad/ops.js'
import type { CadModel } from './model.js'

type Joint = Extract<Feature, { type: 'joint' }>
const fmt = (x: number) => (Math.round(x * 100) / 100).toString()

export function Assembly({
  model,
  explode,
  setExplode,
  onClash,
}: {
  model: CadModel
  explode: number
  setExplode: (by: number) => void
  onClash: (a: string, b: string) => void
}) {
  const { part, result, edit, drive, settle, run } = model
  const [moving, setMoving] = useState<{ id: string; value: number }>()
  const [clashes, setClashes] = useState<{ a: string; b: string; volume: number }[]>()
  // An answer about an older version of the part would mislead.
  useEffect(() => setClashes(undefined), [part])
  if (!part) return null
  const joints = part.features.filter(
    (f): f is Joint => f.type === 'joint' && f.kind !== 'rigid' && !f.suppressed,
  )
  const params = result?.params ?? {}
  const num = (x: Expr | undefined, fallback: number) => {
    try {
      return x === undefined ? fallback : evaluate(x, params)
    } catch {
      return fallback
    }
  }
  const field = (j: Joint) => (j.kind === 'revolute' ? 'angle' : 'offset')
  // A joint set by a parameter moves the parameter.
  const ops = (j: Joint, value: number): CadOp[] => {
    const now = j[field(j)]
    return typeof now === 'string' && now in part.params
      ? [{ op: 'set_parameter', name: now, value }]
      : [{ op: 'update_feature', id: j.id, changes: { [field(j)]: value } }]
  }
  const move = (j: Joint, value: number) => {
    setMoving({ id: j.id, value })
    const next = structuredClone(part)
    const now = j[field(j)]
    if (typeof now === 'string' && now in next.params) next.params[now] = value
    else (next.features.find((f) => f.id === j.id) as Joint)[field(j)] = value
    void drive(JSON.stringify(next))
  }
  // Arrow keys move in small steps, so they count as one move once they rest.
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined)
  const latest = useRef(() => {})
  useEffect(() => () => clearTimeout(rest.current), [])
  const drop = async () => {
    clearTimeout(rest.current)
    if (!moving) return
    const j = joints.find((x) => x.id === moving.id)
    setMoving(undefined)
    const kept = j && moving.value !== num(j[field(j)], 0) && (await edit(ops(j, moving.value)))
    if (!kept) settle()
  }
  latest.current = () => void drop()
  const bodies = result?.stats.bodies.length ?? 0
  return (
    <section className="cad-motion">
      <h3>Assembly</h3>
      {joints.map((j) => {
        const turn = j.kind === 'revolute'
        const value = moving?.id === j.id ? moving.value : num(j[field(j)], 0)
        return (
          <label key={j.id}>
            <span className="cut" title={j.id}>
              {j.name || j.id}
            </span>
            <input
              type="range"
              aria-label={`Move ${j.name || j.id}`}
              min={num(j.min, turn ? -180 : Math.min(0, value - 50))}
              max={num(j.max, turn ? 180 : Math.max(50, value + 50))}
              step={turn ? 1 : 0.5}
              value={value}
              onChange={(e) => move(j, Number(e.target.value))}
              onPointerUp={() => void drop()}
              onKeyUp={() => {
                clearTimeout(rest.current)
                rest.current = setTimeout(() => latest.current(), 600)
              }}
              onBlur={() => void drop()}
            />
            <small>
              {fmt(value)}
              {turn ? '°' : ' mm'}
            </small>
          </label>
        )
      })}
      {bodies > 1 && (
        <>
          <label>
            <span>Pull apart</span>
            <input
              type="range"
              aria-label="Pull parts apart"
              min={0}
              max={1}
              step={0.02}
              value={explode}
              onChange={(e) => setExplode(Number(e.target.value))}
            />
          </label>
          <button
            className="cad-link"
            onClick={() =>
              run('interference', { text: model.text }).then(
                (r) => setClashes(r.clashes),
                () => {},
              )
            }
          >
            Check for clashes
          </button>
          {clashes && !clashes.length && <p className="cad-ok">No parts overlap.</p>}
          {!!clashes?.length && (
            <ul className="cad-rules">
              {clashes.map((c) => (
                <li key={c.a + c.b} className="bad">
                  <button className="cad-feature" onClick={() => onClash(c.a, c.b)}>
                    <span>
                      {c.a} and {c.b} overlap by {fmt(c.volume)} mm³
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
