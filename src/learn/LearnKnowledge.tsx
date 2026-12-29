// The knowledge map: every concept learned so far, by subject, with what it
// rests on above it.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  Clock3,
  Dumbbell,
  LoaderCircle,
  Maximize,
  Search,
  Trash2,
  Waypoints,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { IconBtn } from '../ui-base.js'
import { EmptyState, ErrorNote } from '../ui-kit.js'
import { inOrder, layoutKnowledge } from './layout.js'
import { isDue, Standing, StrengthIcon, strengths, useWidth } from './LearnParts.js'
import { choosePractice } from './LearnPractice.js'
import { useAction, type LearnState } from './state.js'
import type { Concept, Strength } from './types.js'

// Room for the map and the details side by side.
const SIDE_WIDTH = 820
const PAD = 20
const minScale = 0.15,
  minFit = 0.3,
  maxScale = 1.6

// Kept while the window is open.
let saved = { subject: '', picked: '', list: false }

export function showOnMap(learn: LearnState, concept: string) {
  saved = { ...saved, subject: '', picked: concept }
  learn.open('map')
}

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' })
const describe = (c: Concept) =>
  `${c.title}. ${strengths[c.strength].label}${isDue(c) ? '. Due for practice' : ''}`

export function LearnKnowledge({ learn, compact }: { learn: LearnState; compact: boolean }) {
  if (learn.map!.concepts.length) return <Knowledge learn={learn} compact={compact} />
  return (
    <div className="learn-loading">
      <EmptyState
        icon={Waypoints}
        title="Each idea you learn in a lesson is added to your map."
        action={
          <button className="primary" onClick={() => learn.open('')}>
            Start your first lesson
          </button>
        }
      />
    </div>
  )
}

function Knowledge({ learn, compact }: { learn: LearnState; compact: boolean }) {
  const all = learn.map!.concepts
  const [form, setForm] = useState(saved)
  const [text, setText] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const wide = useWidth(root) >= SIDE_WIDTH && !compact
  const change = (part: Partial<typeof form>) => setForm((saved = { ...form, ...part }))

  const names = useMemo(() => new Map(learn.list?.subjects.map((s) => [s.id, s.name])), [learn.list])
  const byId = useMemo(() => new Map(all.map((c) => [c.id, c])), [all])
  // Subjects, the one learned in last first. Ideas without one go last.
  const groups = useMemo(() => {
    const found = new Map<string, Concept[]>()
    for (const c of inOrder([...all].sort((a, b) => a.learned - b.learned))) {
      const id = names.has(c.subject) ? c.subject : ''
      found.set(id, [...(found.get(id) || []), c])
    }
    const last = (items: Concept[]) => Math.max(...items.map((c) => c.learned))
    return [...found]
      .map(([id, items]) => ({ id, name: names.get(id) || 'No subject', items }))
      .sort((a, b) => Number(!a.id) - Number(!b.id) || last(b.items) - last(a.items))
  }, [all, names])
  const subject = groups.some((g) => g.id && g.id === form.subject) ? form.subject : ''
  const shown = useMemo(() => (subject ? groups.filter((g) => g.id === subject) : groups), [groups, subject])
  const query = text.trim().toLowerCase()
  const matches = useMemo(
    () =>
      query
        ? new Set(
            shown
              .flatMap((g) => g.items)
              .filter((c) => (c.title + ' ' + c.claim).toLowerCase().includes(query))
              .map((c) => c.id),
          )
        : undefined,
    [shown, query],
  )
  const concept = byId.get(form.picked)
  const near = useMemo(
    () =>
      concept
        ? new Set([...concept.needs, ...all.filter((c) => c.needs.includes(concept.id)).map((c) => c.id)])
        : undefined,
    [concept, all],
  )
  const reveal = (id?: string) => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    root.current
      ?.querySelector(`[data-concept="${CSS.escape(id || '')}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: calm ? 'auto' : 'smooth' })
  }
  // A picked idea may be off screen, or be covered once the details open.
  useEffect(() => reveal(form.picked), [form.picked, form.list, wide])
  useEffect(() => {
    if (matches && !matches.has(form.picked)) reveal([...matches][0])
  }, [matches])
  const pick = (id: string) => {
    const to = byId.get(id)
    // Something in another subject can be reached from the details.
    const elsewhere = to && subject && to.subject !== subject
    change({ picked: id, ...(elsewhere && { subject: '' }) })
  }
  const toggle = (id: string) => pick(form.picked === id ? '' : id)
  const close = () => {
    root.current?.querySelector<HTMLElement>(`[data-concept="${CSS.escape(form.picked)}"]`)?.focus()
    change({ picked: '' })
  }

  const details = concept && (
    <Details
      key={concept.id}
      concept={concept}
      concepts={byId}
      subject={names.get(concept.subject)}
      learn={learn}
      onPick={pick}
      onClose={close}
      onForgotten={() => change({ picked: '' })}
    />
  )
  return (
    <div
      className="learn-know"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && form.picked) close()
      }}
    >
      <header className="learn-know-head">
        <h1>Knowledge map</h1>
        <span className="learn-search">
          <Search size={15} />
          <input
            type="search"
            aria-label="Search your ideas"
            placeholder="Search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || !matches?.size) return
              const list = [...matches]
              pick(list[(list.indexOf(form.picked) + 1) % list.length])
            }}
          />
          <small role="status">{matches && `${matches.size} found`}</small>
        </span>
        <select aria-label="Subject" value={subject} onChange={(e) => change({ subject: e.target.value })}>
          <option value="">All subjects</option>
          {groups.flatMap((g) =>
            g.id ? (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ) : (
              []
            ),
          )}
        </select>
        <div className="learn-segments" role="group" aria-label="Show as">
          {[false, true].map((list) => (
            <button key={String(list)} aria-pressed={form.list === list} onClick={() => change({ list })}>
              {list ? 'List' : 'Map'}
            </button>
          ))}
        </div>
      </header>
      {learn.error && <ErrorNote>{learn.error}</ErrorNote>}
      <div className={'learn-body' + (wide ? '' : ' learn-stacked')}>
        {form.list ? (
          <div className="y-scroll learn-list">
            {matches?.size === 0 && <p className="learn-none">No ideas match “{text.trim()}”.</p>}
            {shown.map((g) => {
              const items = g.items.filter((c) => !matches || matches.has(c.id))
              return (
                items.length > 0 && (
                  <section key={g.id} aria-label={g.name}>
                    <h2>{g.name}</h2>
                    <ul>
                      {items.map((c) => (
                        <li key={c.id}>
                          <button
                            data-concept={c.id}
                            aria-expanded={c.id === form.picked}
                            onClick={() => toggle(c.id)}
                          >
                            <StrengthIcon concept={c} size={15} />
                            <span>
                              {c.title}
                              <Standing concept={c} />
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )
              )
            })}
          </div>
        ) : (
          <Canvas groups={shown} picked={form.picked} near={near} matches={matches} onPick={toggle} />
        )}
        {wide ? (
          <aside className="learn-side" aria-label="About the map">
            {details || <Overview concepts={shown.flatMap((g) => g.items)} learn={learn} subject={subject} />}
          </aside>
        ) : (
          details && (
            <section className="learn-sheet" aria-label="About this idea">
              {details}
            </section>
          )
        )}
      </div>
    </div>
  )
}

const Canvas = memo(function Canvas({
  groups,
  picked,
  near,
  matches,
  onPick,
}: {
  groups: { id: string; name: string; items: Concept[] }[]
  picked: string
  near?: Set<string>
  matches?: Set<string>
  onPick: (id: string) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const width = Math.max(0, useWidth(box) - 2 * PAD)
  const [scale, setScale] = useState(1)
  // Where to scroll once the new size is on the page.
  const target = useRef<{ left: number; top: number }>(undefined)
  const map = useMemo(() => layoutKnowledge(groups, { width }), [groups, width])
  const byId = useMemo(() => new Map(groups.flatMap((g) => g.items).map((c) => [c.id, c])), [groups])
  // Zooms around a point of the view, its centre by default.
  const zoom = (to: number, x?: number, y?: number) => {
    const view = box.current!
    const next = Math.min(maxScale, Math.max(minScale, to))
    const px = (x ?? view.clientWidth / 2) - PAD,
      py = (y ?? view.clientHeight / 2) - PAD
    target.current = {
      left: ((view.scrollLeft + px) * next) / scale - px,
      top: ((view.scrollTop + py) * next) / scale - py,
    }
    setScale(next)
  }
  useLayoutEffect(() => {
    if (target.current) box.current!.scrollTo(target.current)
    target.current = undefined
  }, [scale])
  const fit = () => {
    const view = box.current!
    const across = (view.clientWidth - 2 * PAD) / map.width,
      down = (view.clientHeight - 2 * PAD) / map.height
    target.current = { left: 0, top: 0 }
    // A long map stays large enough to recognize, and scrolls.
    setScale(Math.max(minFit, Math.min(1, across, down)))
  }
  useEffect(() => {
    // Ctrl+wheel is also what a trackpad pinch sends. React's own listener
    // can't stop the window from zooming.
    const view = box.current!
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const at = view.getBoundingClientRect()
      zoom(scale * Math.exp(-e.deltaY / 300), e.clientX - at.left, e.clientY - at.top)
    }
    view.addEventListener('wheel', wheel, { passive: false })
    return () => view.removeEventListener('wheel', wheel)
  }, [scale])
  const related = (from: string, to: string) => from === picked || to === picked
  return (
    <div className="learn-canvas">
      <div className="learn-canvas-view" ref={box}>
        <div style={{ width: map.width * scale, height: map.height * scale }}>
          <div
            className="learn-graph"
            style={{ width: map.width, height: map.height, transform: `scale(${scale})` }}
          >
            <svg width={map.width} height={map.height} aria-hidden="true">
              {[...map.edges]
                .sort((a, b) => Number(related(a.from, a.to)) - Number(related(b.from, b.to)))
                .map((edge) => (
                  <path
                    key={edge.from + ' ' + edge.to}
                    d={edge.d}
                    className={
                      related(edge.from, edge.to)
                        ? 'related'
                        : matches && !(matches.has(edge.from) && matches.has(edge.to))
                          ? 'faint'
                          : undefined
                    }
                  />
                ))}
            </svg>
            {map.groups.map((g) => {
              const group = groups.find((it) => it.id === g.id)!
              return (
                <h2 key={g.id} style={{ top: g.y }}>
                  {group.name}
                  <small>
                    {group.items.length} {group.items.length === 1 ? 'idea' : 'ideas'}
                  </small>
                </h2>
              )
            })}
            {map.nodes.map((node) => {
              const c = byId.get(node.id)!
              return (
                <button
                  key={node.id}
                  className="learn-node"
                  data-concept={node.id}
                  data-strength={c.strength}
                  data-near={near?.has(node.id) || undefined}
                  data-faint={(matches && !matches.has(node.id)) || undefined}
                  aria-label={describe(c)}
                  aria-expanded={picked === node.id}
                  title={describe(c)}
                  style={{ left: node.x, top: node.y, width: node.w, height: node.h }}
                  onClick={() => onPick(node.id)}
                >
                  <StrengthIcon concept={c} />
                  <span>{c.title}</span>
                  {isDue(c) && <Clock3 className="learn-due" size={12} />}
                </button>
              )
            })}
          </div>
        </div>
      </div>
      <div className="learn-zoom" role="group" aria-label="Zoom">
        <IconBtn title="Zoom out" disabled={scale <= minScale} onClick={() => zoom(scale / 1.25)}>
          <ZoomOut size={16} />
        </IconBtn>
        <small>{Math.round(scale * 100)}%</small>
        <IconBtn title="Zoom in" disabled={scale >= maxScale} onClick={() => zoom(scale * 1.25)}>
          <ZoomIn size={16} />
        </IconBtn>
        <IconBtn title="Fit the map" onClick={fit}>
          <Maximize size={16} />
        </IconBtn>
      </div>
    </div>
  )
})

// What the marks mean, and how much there is of each.
function Overview({ concepts, learn, subject }: { concepts: Concept[]; learn: LearnState; subject: string }) {
  const due = concepts.filter(isDue)
  return (
    <div className="learn-details">
      <h2>
        {concepts.length} {concepts.length === 1 ? 'idea' : 'ideas'}
        {!subject && ' learned'}
      </h2>
      <ul className="learn-legend">
        {(['solid', 'shaky', 'new'] as Strength[]).map((strength) => {
          const { icon: Icon, label } = strengths[strength]
          return (
            <li key={strength}>
              <Icon className="learn-strength" data-strength={strength} size={15} />
              {label}
              <small>{concepts.filter((c) => c.strength === strength).length}</small>
            </li>
          )
        })}
        <li>
          <Clock3 className="learn-due" size={15} />
          Due for practice
          <small>{due.length}</small>
        </li>
      </ul>
      <p>Each idea rests on the ones above it. Select one to see what it says.</p>
      {due.length > 0 && (
        <button className="secondary" onClick={() => choosePractice(learn, [], subject)}>
          <Dumbbell size={14} />
          Practice what is due
        </button>
      )}
    </div>
  )
}

function Details({
  concept: c,
  concepts,
  subject,
  learn,
  onPick,
  onClose,
  onForgotten,
}: {
  concept: Concept
  concepts: Map<string, Concept>
  subject?: string
  learn: LearnState
  onPick: (id: string) => void
  onClose: () => void
  onForgotten: () => void
}) {
  const { busy, error, run } = useAction()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    // Following a link here removed the link. Continue at the new idea.
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true })
  }, [])
  const lesson = learn.list?.lessons.find((l) => l.id === c.lesson)
  const links = (title: string, list: Concept[]) =>
    list.length > 0 && (
      <div className="learn-links">
        <small>{title}</small>
        {list.map((it) => (
          <button key={it.id} title={describe(it)} onClick={() => onPick(it.id)}>
            <StrengthIcon concept={it} />
            <span>{it.title}</span>
          </button>
        ))}
      </div>
    )
  const forget = () => {
    const sure = window.confirm(
      `Take “${c.title}” off your map? You won't practice it any more, and its flashcards are deleted. This can't be undone.`,
    )
    if (sure)
      void run('forget', async () => {
        await learn.request('learnForget', { concept: c.id })
        onForgotten()
      })
  }
  return (
    <div className="learn-details">
      <div className="learn-details-head">
        <h2 ref={heading} tabIndex={-1}>
          {c.title}
        </h2>
        <IconBtn title="Close" onClick={onClose}>
          <X size={16} />
        </IconBtn>
      </div>
      <div className="learn-details-standing">
        <StrengthIcon concept={c} />
        <Standing concept={c} />
      </div>
      <p>{c.claim}</p>
      <div className="learn-actions">
        <button className="primary" onClick={() => choosePractice(learn, [c.id])}>
          <Dumbbell size={14} />
          Practice this
        </button>
        <button className="learn-quiet" disabled={!!busy} onClick={forget}>
          {busy ? <LoaderCircle className="loader" size={14} /> : <Trash2 size={14} />}
          Forget…
        </button>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {links(
        'Rests on',
        c.needs.flatMap((id) => concepts.get(id) || []),
      )}
      {links(
        'What rests on it',
        [...concepts.values()].filter((it) => it.needs.includes(c.id)),
      )}
      <div className="learn-links">
        <small>
          Learned {day(c.learned)}
          {subject && ` in ${subject}`}
          {c.practiced && `. Last practiced ${day(c.practiced)}`}
        </small>
        {lesson && (
          <button title={'Open the lesson: ' + lesson.title} onClick={() => learn.open(lesson.id)}>
            <ArrowRight size={14} />
            <span>Open “{lesson.title}”</span>
          </button>
        )}
      </div>
    </div>
  )
}
