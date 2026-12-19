import { useMemo, useState } from 'react'
import { ChevronRight, ListFilter, Plus, Save, Trash2 } from 'lucide-react'
import { ModelIcon, useRoom } from './ui-base.js'
import type { Thread } from './shared.js'

type Definition = { id: string; name: string; query: string; state: Thread['state'] | ''; model: string }
type Saved = { active: string; items: Definition[] }
const states: Thread['state'][] = ['Waiting on you', 'Needs reply', 'Paused', 'Working', 'Idle', 'Interrupted']
const blank: Definition = { id: '', name: '', query: '', state: '', model: '' }

function load(key: string): Saved {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    if (
      Array.isArray(value?.items) &&
      value.items.every((d: Definition) =>
        Object.keys(blank).every((k) => typeof d?.[k as keyof Definition] === 'string'),
      )
    )
      return value
  } catch {
    /* An invalid local cache should not block project access. */
  }
  return { active: '', items: [] }
}

function excerpt(t: Thread, query: string) {
  const m = query ? t.messages.findLast((m) => m.text.toLowerCase().includes(query)) : t.messages.at(-1)
  if (!m) return ''
  const start = Math.max(0, m.text.toLowerCase().indexOf(query) - 28)
  return (start ? '…' : '') + m.text.slice(start, start + 150).replace(/\s+/g, ' ')
}

export function CustomView() {
  const { v, p, go, notice } = useRoom()
  const key = 'vector.views.' + p.id
  const [saved, setSaved] = useState(() => load(key))
  const [draft, setDraft] = useState<Definition>(
    () => saved.items.find((x) => x.id === saved.active) || blank,
  )
  const selected = saved.items.find((x) => x.id === draft.id)
  const name = draft.name.trim()
  const duplicate = saved.items.some((x) => x.id !== draft.id && x.name.toLowerCase() === name.toLowerCase())
  const modelNames = new Map(v.models.map((m) => [m.id, m.label]))
  for (const id of [...p.threads.map((t) => t.model), draft.model]) {
    if (id && !modelNames.has(id)) modelNames.set(id, id + ' (unavailable)')
  }
  const change = (patch: Partial<Definition>) => setDraft({ ...draft, ...patch })
  function persist(items: Definition[], next: Definition) {
    const data = { items, active: next.id }
    try {
      localStorage.setItem(key, JSON.stringify(data))
      setSaved(data)
      setDraft(next)
      return true
    } catch {
      notice('Could not save the view. Check local storage space.')
      return false
    }
  }
  function save() {
    if (!name || duplicate) return
    const next = { ...draft, id: draft.id || crypto.randomUUID(), name }
    const items = selected ? saved.items.map((x) => (x.id === next.id ? next : x)) : [...saved.items, next]
    if (persist(items, next)) notice('Saved ' + name)
  }
  function remove() {
    if (
      !selected ||
      !window.confirm('Remove “' + selected.name + '” from saved views? Your threads will stay.')
    )
      return
    const remaining = saved.items.filter((x) => x.id !== selected.id)
    persist(remaining, remaining[0] || blank)
  }
  const results = useMemo(() => {
    const q = draft.query.trim().toLowerCase()
    return p.threads
      .slice(1)
      .reverse()
      .filter((t) => (!draft.state || t.state === draft.state) && (!draft.model || t.model === draft.model))
      .map((t) => ({ t, snippet: excerpt(t, q) }))
      .filter(({ t, snippet }) => !q || t.title.toLowerCase().includes(q) || !!snippet)
  }, [p.threads, draft.query, draft.state, draft.model])

  return (
    <div className="y-scroll">
      <section className="view-inner custom-view">
        <div className="flex">
          <ListFilter size={19} />
          <h2 className="grow">Custom view</h2>
          <button className="secondary" onClick={() => persist(saved.items, blank)}>
            <Plus size={15} />
            New view
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          {saved.items.length > 0 && (
            <label className="field">
              Saved views
              <select
                value={draft.id}
                onChange={(e) =>
                  persist(saved.items, saved.items.find((x) => x.id === e.target.value) || blank)
                }
              >
                <option value="">New view</option>
                {saved.items.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            Search threads
            <input
              type="search"
              value={draft.query}
              onChange={(e) => change({ query: e.target.value })}
              placeholder="Title or message text"
              maxLength={500}
            />
          </label>
          <div className="view-filters">
            <label className="field">
              Status
              <select
                value={draft.state}
                onChange={(e) => change({ state: e.target.value as Definition['state'] })}
              >
                <option value="">Any status</option>
                {states.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label className="field">
              Model
              <select value={draft.model} onChange={(e) => change({ model: e.target.value })}>
                <option value="">Any model</option>
                {[...modelNames].map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="view-save">
            <input
              aria-label="View name"
              placeholder="View name"
              maxLength={80}
              value={draft.name}
              onChange={(e) => change({ name: e.target.value })}
            />
            <button className="primary" disabled={!name || duplicate} type="submit">
              <Save size={15} />
              {selected ? 'Update view' : 'Save view'}
            </button>
            {selected && (
              <button
                className="ico"
                type="button"
                onClick={remove}
                title="Remove view"
                aria-label="Remove view"
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
          {duplicate && <small role="alert">Choose a unique name for this project.</small>}
        </form>
        <div className="flex">
          <h3 className="grow">
            {results.length} matching {results.length === 1 ? 'thread' : 'threads'}
          </h3>
          <button onClick={() => change({ query: '', state: '', model: '' })}>Clear filters</button>
        </div>
        {!results.length && (
          <p className="dim">
            {p.threads.length === 1
              ? 'Start a thread to see it here.'
              : 'Try a different search, status, or model.'}
          </p>
        )}
        {results.map(({ t, snippet }) => (
          <button key={t.id} className="threadrow flex" onClick={() => go('Threads', t.id)}>
            <ModelIcon m={v.models.find((m) => m.id === t.model)} />
            <span className="grow cut">
              {t.title}
              <small className="cut">{snippet || modelNames.get(t.model)}</small>
            </span>
            <small>{t.state}</small>
            <ChevronRight size={15} />
          </button>
        ))}
      </section>
    </div>
  )
}
