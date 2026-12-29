// The practice start view: what is due, and what to practice now.
import { useMemo, useState } from 'react'
import { Dumbbell, LoaderCircle, Search } from 'lucide-react'
import { ModelSelect } from '../ui-base.js'
import { EmptyState, ErrorNote } from '../ui-kit.js'
import { isDue, Standing, StrengthIcon, useModel } from './LearnParts.js'
import { useAction, type LearnState } from './state.js'
import { maxTargets, type Concept } from './types.js'

const totals = [2, 4, 6, 8]
// Rows shown before "Show all".
const FEW = 8

// Kept while the window is open.
let saved = { subject: '', picked: [] as string[], total: 4 }

// Opens the practice view with these concepts ticked, or with a subject chosen.
export function choosePractice(learn: LearnState, concepts: string[], subject = '') {
  saved = { ...saved, subject, picked: concepts }
  learn.open('practice')
}

export function LearnPractice({ learn }: { learn: LearnState }) {
  const concepts = learn.map!.concepts
  const [form, setForm] = useState(saved)
  // Concepts that were ticked elsewhere come first, where they can be seen.
  const [brought] = useState(() => new Set(saved.picked))
  const [all, setAll] = useState(false)
  const [text, setText] = useState('')
  const { model, choose, remember } = useModel()
  const { busy, error, run } = useAction()
  const change = (part: Partial<typeof form>) => setForm((saved = { ...form, ...part }))
  const names = useMemo(() => new Map(learn.list?.subjects.map((s) => [s.id, s.name])), [learn.list])
  const subjects = [...names].filter(([id]) => concepts.some((c) => c.subject === id))
  const subject = subjects.some(([id]) => id === form.subject) ? form.subject : ''
  // One may have been taken off the map since it was ticked.
  const picked = form.picked.filter((id) => concepts.some((c) => c.id === id))
  const start = () =>
    model &&
    run('start', async () => {
      const { id } = await learn.request('learnPractice', {
        model: model.id,
        total: form.total,
        ...(picked.length ? { concepts: picked } : subject && { subject }),
      })
      remember()
      saved = { ...saved, picked: [] }
      learn.open(id)
    })
  if (!concepts.length)
    return (
      <div className="learn-loading">
        <EmptyState
          icon={Dumbbell}
          title="Ideas you learn in a lesson come back here to practice."
          action={
            <button className="primary" onClick={() => learn.open('')}>
              Start your first lesson
            </button>
          }
        />
      </div>
    )
  const query = text.trim().toLowerCase()
  const shown = concepts
    .filter((c) => !subject || c.subject === subject)
    .filter((c) => !query || (c.title + ' ' + c.claim).toLowerCase().includes(query))
    .sort((a, b) => a.due - b.due)
  const first = shown.filter((c) => brought.has(c.id))
  const rest = shown.filter((c) => !brought.has(c.id))
  const due = rest.filter(isDue),
    later = rest.filter((c) => !isDue(c))
  const total = first.length + due.length
  // A search or a short list needs no "Show all".
  const open = all || !!query || shown.length <= FEW
  const toggle = (id: string) =>
    change({ picked: picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id] })
  const group = (title: string, list: Concept[]) =>
    list.length > 0 && (
      <div className="learn-picks" role="group" aria-label={title}>
        <small>{title}</small>
        {list.map((c) => (
          <label key={c.id} className="learn-pick">
            <input
              type="checkbox"
              checked={picked.includes(c.id)}
              disabled={!!busy}
              onChange={() => toggle(c.id)}
            />
            <StrengthIcon concept={c} />
            <span>
              {c.title}
              <Standing concept={c} more={subject ? undefined : names.get(c.subject)} />
            </span>
          </label>
        ))}
      </div>
    )
  const where = subject ? ` in ${names.get(subject)}` : ''
  return (
    <div className="y-scroll">
      <div className="learn-start learn-practice">
        <h1>Practice what you've learned</h1>
        <p>
          New problems that need your ideas, without saying which. Working that out is part of the practice.
        </p>
        <div className="learn-pair">
          <label className="learn-field">
            Subject
            <select value={subject} onChange={(e) => change({ subject: e.target.value })}>
              <option value="">All subjects</option>
              {subjects.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {concepts.length > FEW && (
            <div className="learn-field">
              <label htmlFor="learn-pick-search">Find an idea</label>
              <span className="learn-search">
                <Search size={15} />
                <input
                  id="learn-pick-search"
                  type="search"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </span>
            </div>
          )}
        </div>
        <div className="learn-picklist">
          {group('Your choice', first)}
          {group(`Due now (${due.length})`, open ? due : due.slice(0, FEW))}
          {!total && !query && <p className="learn-none">Nothing is due{where}. You can still practice.</p>}
          {open && group('Later', later)}
          {!shown.length && <p className="learn-none">No ideas match “{text.trim()}”.</p>}
          {!open && (
            <button className="learn-quiet" onClick={() => setAll(true)}>
              Show all {shown.length} ideas
            </button>
          )}
        </div>
        <div className="learn-pair">
          <div className="learn-field">
            <span id="learn-total">Problems</span>
            <div role="radiogroup" aria-labelledby="learn-total" className="learn-segments">
              {totals.map((n) => (
                <label key={n}>
                  <input
                    type="radio"
                    name="learn-total"
                    checked={form.total === n}
                    onChange={() => change({ total: n })}
                  />
                  <span>{n}</span>
                </label>
              ))}
            </div>
          </div>
          <label className="learn-field">
            Model
            <ModelSelect value={model?.id || ''} onChange={choose} />
          </label>
        </div>
        {(error || learn.error) && <ErrorNote>{error || learn.error}</ErrorNote>}
        <div className="learn-actions learn-go">
          <button className="primary" disabled={!model || !!busy} onClick={start}>
            {busy && <LoaderCircle className="loader" size={15} />}
            Start practice
          </button>
          <small role="status">
            {picked.length
              ? `${picked.length} ${picked.length === 1 ? 'idea' : 'ideas'} chosen` +
                (picked.length > maxTargets ? `. This uses the ${maxTargets} most due.` : '')
              : `Uses what is most due${where}`}
          </small>
          {picked.length > 0 && (
            <button className="learn-quiet" onClick={() => change({ picked: [] })}>
              Clear
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
