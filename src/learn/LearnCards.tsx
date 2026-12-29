// Flashcards: what is due, the review itself, and every card.
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { Eye, Layers, LoaderCircle, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { IconBtn } from '../ui-base.js'
import { EmptyState, ErrorNote } from '../ui-kit.js'
import { pause } from './cards.js'
import { cardless, cardsDue, isDue, whenDue } from './LearnParts.js'
import { useAction, type LearnState } from './state.js'
import { grades, maxBack, maxFront, type Card, type Grade } from './types.js'

type Prose = ComponentType<{ text: string }>
const labels: Record<Grade, string> = { again: 'Again', hard: 'Hard', good: 'Good', easy: 'Easy' }
const NEW = 'new'
const FEW = 50

// Kept while the window is open.
let savedSubject = ''

export function LearnCards({ learn, Prose }: { learn: LearnState; Prose: Prose }) {
  const [queue, setQueue] = useState<string[]>()
  // Counts reviews, so a last card that comes round again starts face up.
  const [turn, setTurn] = useState(0)
  const cards = learn.cards!
  // One may have been deleted in another window.
  const left = queue?.filter((id) => cards.some((c) => c.id === id))
  if (left?.length)
    return (
      <Review
        key={turn}
        card={cards.find((c) => c.id === left[0])!}
        left={left.length}
        learn={learn}
        Prose={Prose}
        onNext={(again) => {
          setTurn(turn + 1)
          setQueue(again ? [...left.slice(1), left[0]] : left.slice(1))
        }}
        onStop={() => setQueue(undefined)}
      />
    )
  return <Deck learn={learn} Prose={Prose} finished={!!queue} onReview={setQueue} />
}

function Review({
  card,
  left,
  learn,
  Prose,
  onNext,
  onStop,
}: {
  card: Card
  left: number
  learn: LearnState
  Prose: Prose
  onNext: (again: boolean) => void
  onStop: () => void
}) {
  const [shown, setShown] = useState(false)
  const { busy, error, run } = useAction()
  const box = useRef<HTMLElement>(null)
  useEffect(() => box.current?.focus({ preventScroll: true }), [])
  const show = () => {
    setShown(true)
    // The button that had the focus is gone.
    box.current?.focus({ preventScroll: true })
  }
  const grade = (how: Grade) =>
    void run(how, async () => {
      await learn.request('learnGrade', { card: card.id, grade: how })
      onNext(how === 'again')
    })
  return (
    <div className="y-scroll">
      <div
        className="learn-start learn-review"
        onKeyDown={(e) => {
          if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
          const how = grades[Number(e.key) - 1]
          // A focused button already answers to Space and Enter itself.
          const free = !(e.target as Element).closest('button')
          if (shown && how) grade(how)
          else if (free && (e.key === ' ' || e.key === 'Enter')) {
            e.preventDefault()
            if (shown) grade('good')
            else show()
          }
        }}
      >
        <div className="learn-review-head">
          <small role="status">{left === 1 ? 'Last card' : `${left} cards left`}</small>
          <button className="learn-quiet" onClick={onStop}>
            Stop
          </button>
        </div>
        <section className="learn-card learn-flash" ref={box} tabIndex={-1} aria-label="Flashcard">
          <Prose text={card.front} />
          {shown && (
            <div className="learn-flash-back" aria-live="polite">
              <Prose text={card.back} />
            </div>
          )}
        </section>
        {error && <ErrorNote>{error}</ErrorNote>}
        {shown ? (
          <div className="learn-grades" role="group" aria-label="How well did you remember it?">
            {grades.map((how, i) => (
              <button
                key={how}
                className="secondary"
                disabled={!!busy}
                title={`${labels[how]} (${i + 1})`}
                onClick={() => grade(how)}
              >
                {labels[how]}
                <small>{pause(card, how)}</small>
              </button>
            ))}
          </div>
        ) : (
          <div className="learn-actions">
            <button className="primary" title="Space" onClick={show}>
              <Eye size={14} />
              Show the answer
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function Deck({
  learn,
  Prose,
  finished,
  onReview,
}: {
  learn: LearnState
  Prose: Prose
  finished: boolean
  onReview: (queue: string[]) => void
}) {
  const cards = learn.cards!
  const [chosen, setChosen] = useState(savedSubject)
  const [text, setText] = useState('')
  const [all, setAll] = useState(false)
  // The card being changed, or NEW.
  const [editing, setEditing] = useState('')
  const { busy, error, run } = useAction()
  const names = useMemo(() => new Map(learn.list?.subjects.map((s) => [s.id, s.name])), [learn.list])
  const subjects = [...names].filter(([id]) => cards.some((c) => c.subject === id))
  const subject = subjects.some(([id]) => id === chosen) ? chosen : ''
  const mine = cards.filter((c) => !subject || c.subject === subject)
  const due = cardsDue(mine)
  const next = mine.reduce<Card | undefined>((a, b) => (a && a.due <= b.due ? a : b), undefined)
  const query = text.trim().toLowerCase()
  const found = mine
    .filter((c) => !query || (c.front + ' ' + c.back).toLowerCase().includes(query))
    .sort((a, b) => a.due - b.due)
  const shown = all || query ? found : found.slice(0, FEW)
  const lessons = (learn.list?.lessons || [])
    .filter((l) => !l.working && cardless(learn, l.id).length)
    .slice(0, 5)
  const add = editing === NEW && <CardForm learn={learn} subject={subject} onDone={() => setEditing('')} />
  const make = lessons.length > 0 && (
    <div className="learn-links">
      <small>Lessons without cards</small>
      {lessons.map((l) => (
        <button
          key={l.id}
          disabled={!!busy}
          title={`Make flashcards from “${l.title}”`}
          onClick={() =>
            void run(l.id, async () => {
              await learn.request('learnMakeCards', { lesson: l.id })
              learn.open(l.id)
            })
          }
        >
          {busy === l.id ? <LoaderCircle className="loader" size={14} /> : <Layers size={14} />}
          <span>Make cards from “{l.title}”</span>
        </button>
      ))}
    </div>
  )
  const problem = (error || learn.error) && <ErrorNote>{error || learn.error}</ErrorNote>
  if (!cards.length)
    return (
      <div className="y-scroll">
        <div className="learn-start learn-cards">
          <h1>Flashcards</h1>
          <p>
            Short questions that keep what you learned. Each comes back after a longer pause when you remember
            it.
          </p>
          {make}
          {problem}
          {add || (
            <EmptyState
              icon={Layers}
              title={
                lessons.length
                  ? 'You have no cards yet. Make some from a lesson, or write your own.'
                  : 'You have no cards yet. Finish an idea in a lesson, or write your own.'
              }
              action={
                <button className="secondary" onClick={() => setEditing(NEW)}>
                  <Plus size={14} />
                  Write a card
                </button>
              }
            />
          )}
        </div>
      </div>
    )
  return (
    <div className="y-scroll">
      <div className="learn-start learn-cards">
        <h1>Flashcards</h1>
        <p role="status">
          {finished && !due.length ? 'That’s all for now. ' : ''}
          {due.length
            ? `${due.length} of ${mine.length} ${mine.length === 1 ? 'card is' : 'cards are'} due.`
            : `Nothing is due. The next card comes back ${whenDue(next!.due)}.`}
        </p>
        <div className="learn-actions">
          <button className="primary" disabled={!due.length} onClick={() => onReview(due.map((c) => c.id))}>
            {due.length ? `Review ${due.length} ${due.length === 1 ? 'card' : 'cards'}` : 'Review'}
          </button>
          <button className="secondary" disabled={editing === NEW} onClick={() => setEditing(NEW)}>
            <Plus size={14} />
            Write a card
          </button>
        </div>
        {add}
        {problem}
        {make}
        <div className="learn-pair">
          <label className="learn-field">
            Subject
            <select value={subject} onChange={(e) => setChosen((savedSubject = e.target.value))}>
              <option value="">All subjects</option>
              {subjects.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <div className="learn-field">
            <label htmlFor="learn-card-search">Find a card</label>
            <span className="learn-search">
              <Search size={15} />
              <input
                id="learn-card-search"
                type="search"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </span>
          </div>
        </div>
        {!found.length && <p className="learn-none">No cards match “{text.trim()}”.</p>}
        <ul className="learn-deck">
          {shown.map((c) => (
            <li key={c.id}>
              {editing === c.id ? (
                <CardForm learn={learn} card={c} onDone={() => setEditing('')} />
              ) : (
                <CardRow
                  card={c}
                  subject={subject ? undefined : names.get(c.subject)}
                  learn={learn}
                  Prose={Prose}
                  onEdit={() => setEditing(c.id)}
                />
              )}
            </li>
          ))}
        </ul>
        {shown.length < found.length && (
          <button className="learn-quiet" onClick={() => setAll(true)}>
            Show all {found.length} cards
          </button>
        )}
      </div>
    </div>
  )
}

function CardRow({
  card,
  subject,
  learn,
  Prose,
  onEdit,
}: {
  card: Card
  subject?: string
  learn: LearnState
  Prose: Prose
  onEdit: () => void
}) {
  const [open, setOpen] = useState(false)
  const { busy, error, run } = useAction()
  const drop = () => {
    if (window.confirm('Delete this card? This can’t be undone.'))
      void run('drop', () => learn.request('learnDropCard', { card: card.id }))
  }
  return (
    <>
      <div className="learn-deck-row">
        <button aria-expanded={open} onClick={() => setOpen(!open)}>
          <Prose text={card.front} />
          <small>
            <span data-due={isDue(card) || undefined}>
              {isDue(card) ? (card.reviewed ? 'Due now' : 'New') : `Back ${whenDue(card.due)}`}
            </span>
            {subject && <span>{subject}</span>}
          </small>
        </button>
        <IconBtn title="Edit this card" onClick={onEdit}>
          <Pencil size={14} />
        </IconBtn>
        <IconBtn title="Delete this card" disabled={!!busy} onClick={drop}>
          <Trash2 size={14} />
        </IconBtn>
      </div>
      {open && (
        <div className="learn-deck-back">
          <Prose text={card.back} />
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </>
  )
}

function CardForm({
  learn,
  card,
  subject = '',
  onDone,
}: {
  learn: LearnState
  card?: Card
  subject?: string
  onDone: () => void
}) {
  const [front, setFront] = useState(card?.front || '')
  const [back, setBack] = useState(card?.back || '')
  const [into, setInto] = useState(card?.subject || subject)
  const { busy, error, run } = useAction()
  const ready = !!front.trim() && !!back.trim() && !busy
  const save = () =>
    ready &&
    void run('save', async () => {
      await learn.request('learnSaveCard', {
        ...(card && { card: card.id }),
        ...(into && { subject: into }),
        front,
        back,
      })
      onDone()
    })
  return (
    <div
      className="learn-card learn-card-form"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save()
        if (e.key === 'Escape') onDone()
      }}
    >
      <label className="learn-field">
        Question
        <textarea
          autoFocus
          rows={2}
          maxLength={maxFront}
          value={front}
          onChange={(e) => setFront(e.target.value)}
        />
      </label>
      <label className="learn-field">
        Answer
        <textarea rows={2} maxLength={maxBack} value={back} onChange={(e) => setBack(e.target.value)} />
      </label>
      {!card && (learn.list?.subjects.length || 0) > 0 && (
        <label className="learn-field">
          Subject
          <select value={into} onChange={(e) => setInto(e.target.value)}>
            <option value="">No subject</option>
            {learn.list!.subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="learn-actions">
        <button className="primary" disabled={!ready} title="Ctrl+Enter" onClick={save}>
          {busy && <LoaderCircle className="loader" size={14} />}
          Save card
        </button>
        <button className="secondary" onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  )
}
