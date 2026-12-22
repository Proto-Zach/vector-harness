// The form for one feature, with a live preview in the viewport while it is
// open. Lengths take numbers or expressions over parameters.

import { useState } from 'react'
import { Code2 } from 'lucide-react'
import { evaluate, type Expr, type Part } from '../../cad/doc.js'
import { ErrorNote } from '../../ui-kit.js'
import { fieldsFor, ownerOf, planes, getAt, setAt, type Field, type Path } from './features.js'

export type Draft = Record<string, any>
export type Editing = {
  // Position in the timeline; the length of the timeline for a new feature.
  index: number
  isNew: boolean
  draft: Draft
  // Parameters changed by dragging a length that is a bare parameter.
  params: Record<string, Expr>
}

const number = (text: string): Expr | undefined => {
  const t = text.trim()
  if (!t) return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : t
}

export function ExprInput({
  value,
  params,
  optional,
  onChange,
  label,
  lazy,
}: {
  value: Expr | undefined
  params: Record<string, number>
  optional?: boolean
  onChange: (v: Expr | undefined) => void
  label: string
  // Report the value when the field is left, not on every key.
  lazy?: boolean
}) {
  const [typed, setTyped] = useState<string>()
  const text = typed ?? (value === undefined ? '' : String(value))
  let shown = ''
  let bad = ''
  try {
    if (text.trim()) {
      const v = evaluate(number(text)!, params)
      if (typeof number(text) === 'string') shown = '= ' + Math.round(v * 1000) / 1000
    }
  } catch (e) {
    bad = (e as Error).message
  }
  const send = (raw: string) => {
    const v = number(raw)
    if (v === undefined) return optional ? onChange(undefined) : undefined
    try {
      evaluate(v, params)
      onChange(v)
    } catch {
      // Half-typed expressions wait until they mean something.
    }
  }
  return (
    <span className="cad-expr">
      <input
        aria-label={label}
        value={text}
        placeholder={optional ? 'auto' : '0'}
        className={bad ? 'bad' : ''}
        title={bad || shown || 'A number or an expression, such as width/2'}
        spellCheck={false}
        onChange={(e) => {
          setTyped(e.target.value)
          if (!lazy) send(e.target.value)
        }}
        onKeyDown={(e) => lazy && e.key === 'Enter' && e.currentTarget.blur()}
        onBlur={() => {
          if (lazy && typed !== undefined) send(typed)
          setTyped(undefined)
        }}
      />
      {shown && <small>{shown}</small>}
    </span>
  )
}

function PointList({ value, onChange }: { value: Expr[][]; onChange: (v: Expr[][]) => void }) {
  return (
    <input
      key={JSON.stringify(value)}
      aria-label="Places"
      title="Centers on the face: x, y; x, y"
      defaultValue={value.map((p) => p.join(', ')).join('; ')}
      placeholder="x, y; x, y"
      onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), e.currentTarget.blur())}
      onBlur={(e) => {
        const next = e.target.value
          .split(';')
          .map((p) => p.split(',').map((x) => number(x)))
          .filter((p) => p.length === 2 && p.every((x) => x !== undefined)) as Expr[][]
        if (JSON.stringify(next) !== JSON.stringify(value)) onChange(next)
      }}
    />
  )
}

const count = (selector: string) => (selector.match(/@[^\s()]+/g) ?? []).length

export function FeatureForm({
  editing,
  part,
  params,
  error,
  hint,
  warning,
  changes,
  picking,
  setPicking,
  onChange,
  onApply,
  onCancel,
  extra,
  files,
  bodies,
}: {
  editing: Editing
  part: Part
  params: Record<string, number>
  error?: string
  // What still has to be chosen before the feature can be built.
  hint?: string
  warning?: string
  changes: string[]
  picking?: string
  setPicking: (key: string | undefined) => void
  onChange: (draft: Draft) => void
  onApply: () => void
  onCancel: () => void
  extra?: React.ReactNode
  // What can be placed as a component, and the bodies there are.
  files: string[]
  bodies: string[]
}) {
  const [raw, setRaw] = useState<string>()
  const [rawError, setRawError] = useState('')
  const d = editing.draft
  const set = (path: Path, value: unknown) => onChange(setAt(d, path, value))
  const field = (f: Field) => {
    const key = f.path.join('.')
    const value = getAt(d, f.path)
    switch (f.kind) {
      case 'expr':
        return (
          <ExprInput
            label={f.label}
            value={value}
            params={params}
            optional={f.optional}
            onChange={(v) => {
              // A place needs all three numbers once one is given.
              const list = f.path.slice(0, -1)
              if (f.optional && typeof f.path.at(-1) === 'number') {
                const size = (f.path[0] === 'at' && d.type !== 'text') || f.path[0] === 'rotate' ? 3 : 2
                const now = getAt(d, list) ?? []
                const next = Array.from({ length: size }, (_, k) => now[k] ?? 0)
                next[f.path.at(-1) as number] = v ?? 0
                return set(list, next.every((x) => x === 0) ? undefined : next)
              }
              set(f.path, v)
            }}
          />
        )
      case 'toggle':
        return (
          <input
            type="checkbox"
            aria-label={f.label}
            checked={!!value}
            onChange={(e) => set(f.path, e.target.checked)}
          />
        )
      case 'text':
        return (
          <input aria-label={f.label} value={value ?? ''} onChange={(e) => set(f.path, e.target.value)} />
        )
      case 'choice':
        return (
          <select aria-label={f.label} value={value ?? ''} onChange={(e) => set(f.path, e.target.value)}>
            {f.options!.some(([v]) => v === value) || (
              <option value={value ?? ''}>{value ?? 'Choose…'}</option>
            )}
            {f.options!.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        )
      case 'feature':
      case 'body': {
        const list = part.features.slice(0, editing.index).filter((x) => 'operation' in x)
        const ids = f.kind === 'body' ? bodies.map((id) => ({ id, name: undefined })) : list
        return (
          <select
            aria-label={f.label}
            value={value ?? ''}
            onChange={(e) => set(f.path, e.target.value || undefined)}
          >
            {f.kind === 'body' && <option value="">Latest</option>}
            {ids.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name || x.id}
              </option>
            ))}
          </select>
        )
      }
      case 'face':
      case 'ref':
        return (
          <button
            type="button"
            className={picking === key ? 'chosen' : ''}
            aria-pressed={picking === key}
            title={value || undefined}
            onClick={() => setPicking(picking === key ? undefined : key)}
          >
            <span className="cut">
              {picking === key
                ? f.kind === 'face'
                  ? 'Click a flat face'
                  : 'Click a face or edge'
                : value || 'Pick…'}
            </span>
          </button>
        )
      case 'points':
        return (
          <span className="cad-expr">
            <PointList value={value ?? []} onChange={(v) => set(f.path, v)} />
            <button
              type="button"
              className={picking === key ? 'chosen' : ''}
              aria-pressed={picking === key}
              title="Click the face to add places"
              onClick={() => setPicking(picking === key ? undefined : key)}
            >
              {picking === key ? 'Done' : 'Click'}
            </button>
          </span>
        )
      case 'file':
        return (
          <select aria-label={f.label} value={value ?? ''} onChange={(e) => set(f.path, e.target.value)}>
            <option value="">Choose a part, STEP file or circuit…</option>
            {[...new Set([...(value ? [value] : []), ...files])].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        )
      case 'component':
        return (
          <select aria-label={f.label} value={value ?? ''} onChange={(e) => set(f.path, e.target.value)}>
            <option value="">Choose…</option>
            {[...new Set(bodies.map(ownerOf))].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        )
      case 'bodies': {
        const on: string[] = value ?? []
        return (
          <span className="cad-checks">
            {bodies
              .filter((x) => x !== d.body)
              .map((x) => (
                <span key={x}>
                  <input
                    type="checkbox"
                    aria-label={x}
                    checked={on.includes(x)}
                    onChange={(e) => set(f.path, e.target.checked ? [...on, x] : on.filter((y) => y !== x))}
                  />{' '}
                  {x}
                </span>
              ))}
          </span>
        )
      }
      case 'plane':
        return (
          <span className="cad-expr">
            <select
              aria-label={f.label}
              value={typeof value === 'string' ? value : 'face'}
              onChange={(e) => (e.target.value === 'face' ? setPicking(key) : set(f.path, e.target.value))}
            >
              {planes.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
              <option value="face">{typeof value === 'object' ? value.face : 'A face…'}</option>
            </select>
            {picking === key && <small>Click a flat face</small>}
          </span>
        )
      case 'until':
        return (
          <span className="cad-expr">
            <select
              aria-label={f.label}
              value={!value ? '' : value === 'all' ? 'all' : 'face'}
              onChange={(e) => {
                if (e.target.value === 'face') setPicking(key)
                else set(f.path, e.target.value || undefined)
              }}
            >
              <option value="">By distance</option>
              <option value="all">Through everything</option>
              <option value="face">{value && value !== 'all' ? 'Up to ' + value : 'Up to a face…'}</option>
            </select>
            {picking === key && <small>Click a flat face</small>}
          </span>
        )
      case 'edges':
      case 'faces': {
        const n = count(String(value ?? ''))
        const on = picking === key
        return (
          <button
            type="button"
            className={on ? 'chosen' : ''}
            title={String(value)}
            aria-pressed={on}
            onClick={() => setPicking(on ? undefined : key)}
          >
            {on ? `Click ${f.kind} in the view` : n ? `${n} picked` : `Rule: ${value}`}
          </button>
        )
      }
    }
  }
  return (
    <form
      className="cad-form"
      onSubmit={(e) => {
        e.preventDefault()
        onApply()
      }}
    >
      <h3>
        {editing.isNew ? 'New ' : ''}
        {d.name || d.id || d.type}
        <button
          type="button"
          className="cad-raw"
          aria-label="Edit as JSON"
          title="Edit as JSON"
          onClick={() => setRaw(raw === undefined ? JSON.stringify(d, null, 2) : undefined)}
        >
          <Code2 size={14} />
        </button>
      </h3>
      {raw !== undefined ? (
        <>
          <textarea
            aria-label="Feature as JSON"
            value={raw}
            spellCheck={false}
            onChange={(e) => {
              setRaw(e.target.value)
              try {
                onChange(JSON.parse(e.target.value))
                setRawError('')
              } catch (err) {
                setRawError((err as Error).message)
              }
            }}
          />
          {rawError && <ErrorNote>{rawError}</ErrorNote>}
        </>
      ) : (
        <>
          <label>
            <span>Name</span>
            <input
              aria-label="Name"
              value={d.name ?? ''}
              placeholder={d.id}
              onChange={(e) => set(['name'], e.target.value || undefined)}
            />
          </label>
          {extra}
          {fieldsFor(d).map((f) => (
            <label key={f.path.join('.')}>
              <span>{f.label}</span>
              {field(f)}
            </label>
          ))}
        </>
      )}
      {hint ? <p className="cad-hint">{hint}</p> : error && <ErrorNote>{error}</ErrorNote>}
      {!error && warning && <p className="cad-warn">{warning}</p>}
      {!error && changes.length > 0 && (
        <ul className="cad-changes">
          {changes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      )}
      <div className="cad-form-actions">
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!!hint || !!error || !!rawError}>
          {editing.isNew ? 'Add' : 'Apply'}
        </button>
      </div>
    </form>
  )
}
