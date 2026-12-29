// Pieces shared by Learn mode's views.
import { useLayoutEffect, useState, type RefObject } from 'react'
import { ChevronDown, Circle, CircleCheck, CircleDashed, Clock3, Quote, X } from 'lucide-react'
import { IconBtn, useRoom } from '../ui-base.js'
import type { LearnState } from './state.js'
import type { Card, Concept, Strength } from './types.js'

const MODEL_KEY = 'vector.learn.model'

// The model for the next lesson or practice: the one used last, or else the
// first real one.
// The last one chosen in Learn, else the one the open project's chat uses.
export function useModel() {
  const { v, p } = useRoom()
  const [chosen, choose] = useState(() => localStorage.getItem(MODEL_KEY) || '')
  const model =
    v.models.find((m) => m.id === chosen) ||
    v.models.find((m) => m.id === p?.threads[0]?.model && m.provider !== 'demo') ||
    v.models.find((m) => m.provider !== 'demo') ||
    v.models[0]
  return { model, choose, remember: () => model && localStorage.setItem(MODEL_KEY, model.id) }
}

export function useWidth(element: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const measure = () => setWidth(element.current!.clientWidth)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(element.current!)
    return () => watch.disconnect()
  }, [])
  return width
}

export const strengths: Record<Strength, { icon: typeof Circle; label: string }> = {
  new: { icon: Circle, label: 'Not practiced yet' },
  shaky: { icon: CircleDashed, label: 'Shaky' },
  solid: { icon: CircleCheck, label: 'Solid' },
}
export const isDue = ({ due }: { due: number }) => due <= Date.now()

const relative = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' })
export function whenDue(due: number) {
  const hours = Math.ceil((due - Date.now()) / 3600000)
  return hours <= 1 ? 'within the hour' : relative.format(Math.ceil(hours / 24), 'day')
}
export function dueText(concept: Concept) {
  if (isDue(concept)) return 'Due for practice'
  return 'Practice ' + relative.format(Math.ceil((concept.due - Date.now()) / 86400000), 'day')
}

// Longest overdue first.
export const cardsDue = (cards: Card[]) => cards.filter(isDue).sort((a, b) => a.due - b.due)
// The ideas learned in a lesson that no card covers yet.
export const cardless = ({ map, cards }: LearnState, lesson: string) =>
  cards
    ? (map?.concepts || []).filter((c) => c.lesson === lesson && !cards.some((k) => k.concept === c.id))
    : []

export function StrengthIcon({ concept, size = 14 }: { concept: Concept; size?: number }) {
  const { icon: Icon } = strengths[concept.strength]
  return <Icon className="learn-strength" data-strength={concept.strength} size={size} />
}

// Strength, due date and whatever else there is to say, in one line.
export function Standing({ concept, more }: { concept: Concept; more?: string }) {
  return (
    <small className="learn-standing">
      <span>{strengths[concept.strength].label}</span>
      <span data-due={isDue(concept) || undefined}>
        {isDue(concept) && <Clock3 size={12} />}
        {dueText(concept)}
      </span>
      {more && <span>{more}</span>}
    </small>
  )
}

// Text a lesson is about. Shows its start; the rest opens in place.
export function MaterialQuote({
  title,
  text,
  note,
  onRemove,
}: {
  title: string
  text: string
  note?: string
  onRemove?: () => void
}) {
  const [open, setOpen] = useState(false)
  const long = text.length > 160 || text.split('\n').length > 2
  return (
    <section className="learn-quote" aria-label={title}>
      <div className="learn-quote-head">
        <Quote size={14} />
        <strong className="cut grow">{title}</strong>
        {onRemove && (
          <IconBtn title="Remove this text" onClick={onRemove}>
            <X size={15} />
          </IconBtn>
        )}
      </div>
      <blockquote className="learn-plain" data-open={open || undefined} tabIndex={open ? 0 : undefined}>
        {text}
      </blockquote>
      {note && <small>{note}</small>}
      {long && (
        <button className="learn-quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronDown size={14} className={open ? undefined : 'closed'} />
          {open ? 'Show less' : 'Show all of it'}
        </button>
      )}
    </section>
  )
}
