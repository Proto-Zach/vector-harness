// The parts of the CAD panel's side column that list things: parameters, the
// timeline, design rules, notes and the shared history.

import { useState } from 'react'
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  CircleSlash,
  Eye,
  EyeOff,
  FileClock,
  Pencil,
  Plus,
  Redo2,
  Trash2,
  Undo2,
  User,
} from 'lucide-react'
import type { Rule } from '../../cad/doc.js'
import { IconBtn, when } from '../../ui-base.js'
import { ErrorNote } from '../../ui-kit.js'
import { ExprInput } from './FeatureForm.js'
import type { CadModel } from './model.js'

const fmt = (x: number) => (Math.round(x * 100) / 100).toString()

export function Parameters({ model }: { model: CadModel }) {
  const [name, setName] = useState<string>()
  const { part, result, edit, setError } = model
  if (!part) return null
  return (
    <section>
      <h3>Parameters</h3>
      <table className="cad-params">
        <tbody>
          {Object.entries(part.params).map(([key, value]) => (
            <tr key={key}>
              <td>{key}</td>
              <td>
                <input
                  key={key + String(value)}
                  aria-label={key}
                  defaultValue={String(value)}
                  onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                  onBlur={(e) => {
                    const raw = e.target.value.trim()
                    if (!raw || raw === String(value)) return
                    const n = Number(raw)
                    void edit([{ op: 'set_parameter', name: key, value: Number.isFinite(n) ? n : raw }])
                  }}
                />
              </td>
              <td className="cad-val">
                {typeof value === 'string' && result?.params && key in result.params
                  ? fmt(result.params[key])
                  : ''}
              </td>
              <td>
                <IconBtn
                  title={'Remove ' + key}
                  onClick={() => void edit([{ op: 'remove_parameter', name: key }])}
                >
                  <Trash2 size={13} />
                </IconBtn>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {name === undefined ? (
        <button className="cad-link" onClick={() => setName('')}>
          <Plus size={13} /> Parameter
        </button>
      ) : (
        <form
          className="cad-inline"
          onSubmit={(e) => {
            e.preventDefault()
            const n = name.trim()
            setName(undefined)
            if (!n) return
            if (!/^[A-Za-z_]\w*$/.test(n))
              return setError('Parameter names are a letter or _ then letters, digits or _.')
            void edit([{ op: 'set_parameter', name: n, value: 10 }])
          }}
        >
          <input
            autoFocus
            aria-label="New parameter name"
            placeholder="Name, such as wall"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name || setName(undefined)}
          />
        </form>
      )}
    </section>
  )
}

export function Timeline({
  model,
  onEdit,
  active,
}: {
  model: CadModel
  onEdit: (k: number) => void
  active?: number
}) {
  const { part, result, upTo, setUpTo, edit } = model
  const [over, setOver] = useState<number>()
  if (!part) return null
  return (
    <section>
      <h3>Timeline</h3>
      <ol className="cad-timeline">
        {part.features.map((f, k) => {
          const s = result?.status.find((x) => x.id === f.id)
          const rolled = upTo !== undefined && k > upTo
          const bad = s && !s.ok
          return (
            <li
              key={f.id}
              draggable
              onDragStart={(e) => e.dataTransfer.setData('text/cad-feature', f.id)}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes('text/cad-feature')) return
                e.preventDefault()
                setOver(k)
              }}
              onDragLeave={() => setOver(undefined)}
              onDrop={(e) => {
                setOver(undefined)
                const id = e.dataTransfer.getData('text/cad-feature')
                if (id && id !== f.id) void edit([{ op: 'move_feature', id, after: f.id }])
              }}
              className={[
                rolled && 'rolled',
                upTo === k && 'marker',
                over === k && 'marker',
                active === k && 'active',
                bad && 'bad',
                s?.warn && 'warn',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <button className="cad-feature" onClick={() => onEdit(k)} title="Edit. Drag to reorder.">
                {f.suppressed ? (
                  <CircleSlash size={14} />
                ) : bad || s?.warn ? (
                  <AlertTriangle size={14} />
                ) : (
                  <CheckCircle2 size={14} />
                )}
                <span className="cut">{f.name || f.id}</span>
                <small>{f.type}</small>
              </button>
              <IconBtn
                title={upTo === k ? 'Show the whole part' : 'Show the part up to here'}
                onClick={() => setUpTo(upTo === k ? undefined : k)}
              >
                <FileClock size={13} />
              </IconBtn>
              <IconBtn
                title={f.suppressed ? 'Unsuppress' : 'Suppress'}
                onClick={() =>
                  void edit([
                    { op: 'update_feature', id: f.id, changes: { suppressed: f.suppressed ? null : true } },
                  ])
                }
              >
                {f.suppressed ? <Eye size={13} /> : <EyeOff size={13} />}
              </IconBtn>
              <IconBtn title="Delete" onClick={() => void edit([{ op: 'remove_feature', id: f.id }])}>
                <Trash2 size={13} />
              </IconBtn>
              {bad && <ErrorNote>{s.error}</ErrorNote>}
              {s?.warn && <p className="cad-warn">{s.warn}</p>}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

const ruleKinds: Record<string, () => Rule> = {
  'Minimum wall': () => ({ id: '', type: 'min_wall', value: 2 }),
  'Maximum size': () => ({ id: '', type: 'max_size', x: 256, y: 256, z: 256 }),
  'Maximum volume': () => ({ id: '', type: 'max_volume', value: 100 }),
  'Bodies do not overlap': () => ({ id: '', type: 'no_interference' }),
  'Compare parameters': () => ({ id: '', type: 'compare', left: 1, is: '>=', right: 0 }),
}
export function Rules({
  model,
  onLook,
}: {
  model: CadModel
  onLook: (at: [number, number, number]) => void
}) {
  const { part, rules, result, edit } = model
  const [open, setOpen] = useState<string>()
  if (!part) return null
  const params = result?.params ?? {}
  const list = part.rules ?? []
  const save = (rule: Rule) => void edit([{ op: 'set_rule', rule }])
  return (
    <section>
      <h3>Design rules</h3>
      <ul className="cad-rules">
        {list.map((r) => {
          const s = rules.find((x) => x.id === r.id)
          return (
            <li key={r.id} className={s && !s.ok ? 'bad' : ''}>
              <button
                className="cad-feature"
                aria-expanded={open === r.id}
                onClick={() => {
                  setOpen(open === r.id ? undefined : r.id)
                  if (s?.at) onLook(s.at)
                }}
              >
                {s && !s.ok ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />}
                <span className="cut">{s?.label ?? r.type}</span>
              </button>
              <IconBtn title="Remove rule" onClick={() => void edit([{ op: 'remove_rule', id: r.id }])}>
                <Trash2 size={13} />
              </IconBtn>
              {s && <small className={s.ok ? 'dim' : 'cad-warn'}>{s.found}</small>}
              {open === r.id && r.type !== 'no_interference' && (
                <div className="cad-rule-form">
                  {r.type === 'compare' ? (
                    <>
                      <ExprInput
                        lazy
                        label="Left"
                        value={r.left}
                        params={params}
                        onChange={(v) => save({ ...r, left: v! })}
                      />
                      <select
                        aria-label="Comparison"
                        value={r.is}
                        onChange={(e) => save({ ...r, is: e.target.value as typeof r.is })}
                      >
                        {['<', '<=', '=', '>=', '>'].map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </select>
                      <ExprInput
                        lazy
                        label="Right"
                        value={r.right}
                        params={params}
                        onChange={(v) => save({ ...r, right: v! })}
                      />
                    </>
                  ) : r.type === 'max_size' ? (
                    (['x', 'y', 'z'] as const).map((a) => (
                      <ExprInput
                        lazy
                        key={a}
                        label={a.toUpperCase()}
                        value={r[a]}
                        optional
                        params={params}
                        onChange={(v) => save({ ...r, [a]: v })}
                      />
                    ))
                  ) : (
                    <ExprInput
                      lazy
                      label="Limit"
                      value={r.value}
                      params={params}
                      onChange={(v) => save({ ...r, value: v! })}
                    />
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <select
        className="cad-add"
        aria-label="Add a design rule"
        value=""
        onChange={(e) => {
          const make = ruleKinds[e.target.value]
          if (!make) return
          let n = 1
          while (list.some((r) => r.id === 'rule' + n)) n++
          save({ ...make(), id: 'rule' + n })
        }}
      >
        <option value="">Add a rule…</option>
        {Object.keys(ruleKinds).map((k) => (
          <option key={k}>{k}</option>
        ))}
      </select>
    </section>
  )
}

export function Notes({
  model,
  onLook,
}: {
  model: CadModel
  onLook: (at: [number, number, number]) => void
}) {
  const notes = model.part?.notes ?? []
  if (!notes.length) return null
  return (
    <section>
      <h3>Notes</h3>
      <ul className="cad-rules">
        {notes.map((n, k) => (
          <li key={n.id}>
            <button className="cad-feature" onClick={() => n.at && onLook(n.at)}>
              <b>{k + 1}</b>
              <span>{n.text}</span>
            </button>
            <IconBtn title="Remove note" onClick={() => void model.edit([{ op: 'remove_note', id: n.id }])}>
              <Trash2 size={13} />
            </IconBtn>
            {n.author && <small className="dim">{n.author}</small>}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function History({ model }: { model: CadModel }) {
  const list = model.session?.history ?? []
  return (
    <section>
      <h3>History</h3>
      {!list.length && (
        <p className="cad-empty">Edits by you and your agents show here until Vector closes.</p>
      )}
      <ul className="cad-history">
        {list.slice(0, 80).map((h) => {
          const Icon = h.author.kind === 'agent' ? Bot : h.author.kind === 'person' ? User : Pencil
          return (
            <li key={h.rev} className={h.undone ? 'undone' : ''}>
              <Icon size={14} />
              <div>
                <span>{h.label}</span>
                <small className="dim">
                  {h.author.name} · {when(h.at)}
                </small>
              </div>
              <IconBtn
                title={(h.undone ? 'Redo: ' : 'Undo: ') + h.label}
                onClick={() => void model.run(h.undone ? 'redo' : 'undo', { rev: h.rev }).catch(() => {})}
              >
                {h.undone ? <Redo2 size={13} /> : <Undo2 size={13} />}
              </IconBtn>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
