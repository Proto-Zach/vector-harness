// An open lesson: header, reading column, plan map and the box to ask the tutor.
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react'
import {
  ArrowUp,
  Check,
  Dumbbell,
  FileText,
  Layers,
  LoaderCircle,
  Network,
  Pencil,
  Play,
  RotateCcw,
  SkipForward,
  Square,
  Trash2,
} from 'lucide-react'
import { errorText, IconBtn, ModelSelect, useRoom } from '../ui-base.js'
import { ErrorNote } from '../ui-kit.js'
import { showOnMap } from './LearnKnowledge.js'
import { PlanMap } from './LearnMap.js'
import { cardless, cardsDue, MaterialQuote, Standing, StrengthIcon } from './LearnParts.js'
import { choosePractice } from './LearnPractice.js'
import { AnsweredCard, QuestionCard } from './LearnQuestion.js'
import { openQuestion, timeline } from './layout.js'
import { LookedUp, Sources } from './LearnSources.js'
import { pageRanges } from './pages.js'
import { useAction, type LearnState } from './state.js'
import type { Concept, Entry, Lesson, Phase, Question, Source } from './types.js'

const MAP_KEY = 'vector.learn.map'
// Room for the reading column and the map side by side.
const SIDE_WIDTH = 880
const phases: [Phase, string][] = [
  ['measure', 'Measure'],
  ['plan', 'Plan'],
  ['teach', 'Teach'],
  ['done', 'Done'],
]

// Keeps the reader's place. New content is followed until its start reaches the
// top of the page and no further, because it is read from the top down. Once
// the person scrolls, nothing moves until they act or return to the end.
function useReading(items: string[], live: unknown) {
  const scroller = useRef<HTMLDivElement>(null)
  const at = useRef({
    items: [] as string[],
    following: true,
    anchor: '',
    set: 0,
    height: 0,
    end: true,
  }).current
  const find = (item: string) =>
    [...scroller.current!.querySelectorAll<HTMLElement>('[data-item]')].find((e) => e.dataset.item === item)
  const place = () => {
    const box = scroller.current
    if (box) at.height = box.scrollHeight
    const target = box && at.following && find(at.anchor)
    if (!target) return
    box.scrollTop += target.getBoundingClientRect().top - box.getBoundingClientRect().top - 20
    at.set = box.scrollTop
  }
  useLayoutEffect(() => {
    const added = items.filter((item) => !at.items.includes(item))
    const first = !at.items.length
    at.items = items
    if (first) at.anchor = items.at(-1) || ''
    else if (added.length) {
      if (!at.following && at.end) {
        at.following = true
        at.anchor = added[0]
      } else if (!items.includes(at.anchor) || at.anchor === 'live') at.anchor = added[0]
    }
    place()
  }, [items.join(' '), live])
  useEffect(() => {
    // The plan map gets its height only once it has been measured.
    const watch = new ResizeObserver(place)
    for (const part of scroller.current!.children) watch.observe(part)
    return () => watch.disconnect()
  }, [])
  return {
    scroller,
    onScroll: () => {
      const box = scroller.current!
      const left = box.scrollHeight - box.clientHeight - box.scrollTop
      // Content that got shorter pulls the page up; that isn't the person.
      const pulled = left < 2 && box.scrollHeight < at.height
      at.height = box.scrollHeight
      at.end = left < 60
      if (pulled) return
      if (Math.abs(box.scrollTop - at.set) > 2) at.following = false
    },
    // The person did something: follow what comes of it, starting at `item` or
    // at the first new thing.
    follow: (item = '') => {
      at.following = true
      at.anchor = item
    },
    stay: () => {
      at.following = false
      at.end = false
    },
    visit: (item: string) => {
      at.following = false
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
      find(item)?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' })
    },
  }
}

export function LearnLesson({
  learn,
  lesson,
  Prose,
  compact,
}: {
  learn: LearnState
  lesson: Lesson
  Prose: ComponentType<{ text: string }>
  compact: boolean
}) {
  const { act, partial } = learn
  const { phase, working, ideas } = lesson
  const practice = lesson.kind === 'practice'
  const concepts = learn.map?.concepts || []
  const root = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(!compact)
  const [side, setSide] = useState(() => localStorage.getItem(MAP_KEY) !== 'hidden')
  const [above, setAbove] = useState(false)
  const step = useAction(),
    stop = useAction()
  useLayoutEffect(() => {
    const measure = () => setWide(!compact && root.current!.clientWidth >= SIDE_WIDTH)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(root.current!)
    return () => watch.disconnect()
  }, [compact])

  // The same list between fetches, so finished text isn't drawn again.
  const known = JSON.stringify(lesson.research?.sources ?? [])
  const sources = useMemo<Source[]>(() => JSON.parse(known), [known])
  const open = openQuestion(lesson.entries)
  const entries = timeline(lesson.entries)
  // Where each idea's part of the lesson starts.
  const starts = new Map<string, string>()
  for (const entry of entries)
    if ('idea' in entry && entry.idea && !starts.has(entry.idea) && ideas.some((i) => i.id === entry.idea))
      starts.set(entry.idea, entry.id)
  const problems = lesson.entries.filter((e): e is Question => e.type === 'question')
  const number = (id: string) => (practice ? problems.findIndex((q) => q.id === id) + 1 : undefined)
  // With a problem open, the tutor can only be writing a hint for it. That
  // belongs in the problem's card.
  const hinting = practice && !!open
  const planning = phase === 'plan' && ideas.length > 0
  const items = [
    ...entries.filter((e) => e !== open).map((e) => e.id),
    ...(planning ? ['plan'] : []),
    ...(working && !hinting ? ['live'] : []),
    ...(lesson.error && !working && !hinting ? ['error'] : []),
    ...(open ? [open.id] : []),
    ...(phase === 'done' ? ['done'] : []),
  ]
  const reading = useReading(items, partial)
  const go = (name: string, op: 'learnBegin' | 'learnSkip' | 'learnRetry') =>
    step.run(name, async () => {
      reading.follow()
      await act(op)
    })

  // In the plan phase the map is the page, so it isn't repeated beside it.
  const mappable = ideas.length > 0 && !planning
  const taught = new Set(starts.keys())
  const map = (jump: boolean) => (
    <PlanMap
      ideas={ideas}
      concepts={concepts}
      taught={taught}
      jump={jump}
      onVisit={(idea) => reading.visit(starts.get(idea)!)}
    />
  )
  const header = (
    <Header
      lesson={lesson}
      act={act}
      map={
        mappable && (
          <button
            className="learn-quiet"
            aria-expanded={wide ? side : above}
            onClick={() => {
              if (wide) {
                localStorage.setItem(MAP_KEY, side ? 'hidden' : 'shown')
                setSide(!side)
              } else {
                reading.stay()
                setAbove(!above)
              }
            }}
          >
            <Network size={15} />
            {wide ? 'Plan' : above ? 'Hide the plan' : 'Show the plan'}
          </button>
        )
      }
    />
  )
  const heading = (entry: Entry) =>
    'idea' in entry &&
    entry.idea &&
    starts.get(entry.idea) === entry.id && <IdeaHeading lesson={lesson} id={entry.idea} />
  // A new idea is named from the first word written about it.
  const opening = phase === 'teach' && ideas.find((i) => i.state === 'current' && !starts.has(i.id))
  const landed = concepts.filter((c) => c.lesson === lesson.id).map((c) => c.id)
  const uncarded = cardless(learn, lesson.id).length > 0
  const cards = (learn.cards || []).filter((c) => c.lesson === lesson.id)
  // The plan is due and waits for the web search.
  const searching = lesson.research?.state === 'working' && !!lesson.research.awaited
  const status = working ? (
    <div className="learn-live">
      {opening && <IdeaHeading lesson={lesson} id={opening.id} />}
      {partial && <Prose text={partial} />}
      <div className="learn-working">
        <LoaderCircle className="loader" size={15} />
        {partial
          ? 'Writing…'
          : searching
            ? 'Finishing the web search…'
            : phase === 'done'
              ? 'Writing flashcards…'
              : 'Thinking…'}
        <button
          className="learn-quiet"
          disabled={!!stop.busy}
          onClick={() => void stop.run('stop', () => act('learnStop'))}
        >
          <Square size={12} />
          Stop
        </button>
        {searching && !partial && (
          <button
            className="learn-quiet"
            disabled={!!stop.busy}
            onClick={() => void stop.run('stop', () => act('learnNoResearch'))}
          >
            Go on without it
          </button>
        )}
      </div>
    </div>
  ) : lesson.error ? (
    <div className="learn-failed">
      <ErrorNote>{lesson.error}</ErrorNote>
      <button className="secondary" disabled={!!step.busy} onClick={() => void go('retry', 'learnRetry')}>
        <RotateCcw size={14} />
        Try again
      </button>
    </div>
  ) : null
  const item = (id: string, content: ReactNode) => (
    <div key={id} data-item={id} className="learn-item">
      {content}
    </div>
  )
  return (
    <Sources value={sources}>
      <div className="learn-lesson" ref={root}>
        {wide && header}
        <div className="learn-body">
          <div className="learn-column">
            <div className="y-scroll" ref={reading.scroller} onScroll={reading.onScroll}>
              {!wide && header}
              {!wide && mappable && above && (
                <section className="learn-above" aria-label="Plan">
                  {map(false)}
                </section>
              )}
              <div className="learn-reading">
                {!practice && item('goal', <Goal lesson={lesson} act={act} />)}
                {entries.map((entry) => {
                  if (entry === open) return null
                  return item(
                    entry.id,
                    <>
                      {heading(entry)}
                      <Passage
                        entry={entry}
                        working={working}
                        number={number(entry.id)}
                        needed={
                          entry.type === 'question' && (
                            <Needed ids={entry.concepts} concepts={concepts} learn={learn} />
                          )
                        }
                        Prose={Prose}
                      />
                    </>,
                  )
                })}
                {planning &&
                  item(
                    'plan',
                    <PlanReview
                      lesson={lesson}
                      learn={learn}
                      Prose={Prose}
                      map={map(false)}
                      busy={step.busy === 'begin'}
                      onBegin={() => void go('begin', 'learnBegin')}
                      onAsk={() => reading.follow()}
                    />,
                  )}
                {!hinting && status && item(working ? 'live' : 'error', status)}
                {open &&
                  item(
                    open.id,
                    <>
                      {heading(open)}
                      <QuestionCard
                        question={open}
                        lesson={lesson.id}
                        waiting={working}
                        act={act}
                        onAct={() => reading.follow(open.id)}
                        number={number(open.id)}
                        status={hinting && status}
                        Prose={Prose}
                      />
                    </>,
                  )}
                {phase === 'done' &&
                  practice &&
                  item('done', <PracticeDone lesson={lesson} concepts={concepts} learn={learn} />)}
                {phase === 'done' &&
                  !practice &&
                  item(
                    'done',
                    <div className="learn-done">
                      <Tally lesson={lesson} />
                      <div className="learn-actions">
                        <button className="primary" onClick={() => learn.open('')}>
                          Start another lesson
                        </button>
                        {landed.length > 0 && (
                          <button className="secondary" onClick={() => choosePractice(learn, landed)}>
                            <Dumbbell size={14} />
                            Practice these ideas
                          </button>
                        )}
                        {uncarded && !working && !lesson.error && (
                          <button
                            className="secondary"
                            disabled={!!step.busy}
                            onClick={() =>
                              void step.run('cards', async () => {
                                reading.follow()
                                await act('learnMakeCards')
                              })
                            }
                          >
                            <Layers size={14} />
                            Make flashcards
                          </button>
                        )}
                        {cards.length > 0 && !uncarded && (
                          <button className="secondary" onClick={() => learn.open('cards')}>
                            <Layers size={14} />
                            {cardsDue(cards).length ? 'Review' : 'See'} {cards.length}{' '}
                            {cards.length === 1 ? 'flashcard' : 'flashcards'}
                          </button>
                        )}
                      </div>
                    </div>,
                  )}
                {(step.error || stop.error || learn.error) && (
                  <ErrorNote>{step.error || stop.error || learn.error}</ErrorNote>
                )}
                {(phase === 'measure' || phase === 'teach' || hinting) && !working && (
                  <button
                    className="learn-quiet learn-skip"
                    disabled={!!step.busy}
                    onClick={() => void go('skip', 'learnSkip')}
                  >
                    <SkipForward size={14} />
                    {practice
                      ? 'Skip this problem'
                      : phase === 'measure'
                        ? 'Skip to the plan'
                        : 'Skip this idea'}
                  </button>
                )}
              </div>
            </div>
            {(phase === 'teach' || phase === 'practice') && (
              <AskBox
                lesson={lesson}
                act={act}
                onAsk={() => reading.follow()}
                label="Ask the tutor"
                placeholder={practice ? 'Ask the tutor about this problem' : 'Ask the tutor about this idea'}
              />
            )}
          </div>
          {wide && mappable && side && (
            <aside className="learn-side" aria-label="Plan">
              {map(true)}
            </aside>
          )}
        </div>
        <div className="learn-hidden" role="status">
          {working ? 'The tutor is working.' : open ? 'A question is waiting for you.' : ''}
        </div>
      </div>
    </Sources>
  )
}

function Header({ lesson, act, map }: { lesson: Lesson; act: LearnState['act']; map: ReactNode }) {
  const { v, notice } = useRoom()
  const [title, setTitle] = useState<string>()
  const change = async (op: 'learnRename' | 'learnModel' | 'learnDelete', data = {}) => {
    try {
      await act(op, data)
    } catch (err) {
      notice(errorText(err))
    }
  }
  const save = () => {
    const next = title?.trim()
    setTitle(undefined)
    if (next && next !== lesson.title) void change('learnRename', { title: next })
  }
  const model = (id: string) => void change('learnModel', { model: id })
  const skipped = lesson.ideas.filter((i) => i.state === 'skipped').length
  const now = phases.findIndex(([phase]) => phase === lesson.phase)
  return (
    <header className="learn-head">
      <div className="learn-title">
        {title === undefined ? (
          <button title="Rename lesson" onClick={() => setTitle(lesson.title)}>
            <h1 className="cut">{lesson.title}</h1>
            <Pencil size={13} />
          </button>
        ) : (
          <input
            aria-label="Lesson title"
            autoFocus
            maxLength={100}
            value={title}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') save()
              if (e.key === 'Escape') setTitle(undefined)
            }}
          />
        )}
      </div>
      <div className="learn-tools">
        {map}
        {v.models.some((m) => m.id === lesson.model) ? (
          <ModelSelect value={lesson.model} onChange={model} />
        ) : (
          <select aria-label="Model" value="" onChange={(e) => model(e.target.value)}>
            <option value="" disabled>
              Model unavailable
            </option>
            {v.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="learn-delete">
        <IconBtn
          title={lesson.kind === 'practice' ? 'Delete practice' : 'Delete lesson'}
          onClick={() => {
            const kept =
              lesson.kind === 'practice'
                ? ''
                : ' Its ideas stay on your knowledge map, and so do its flashcards.'
            if (window.confirm(`Delete “${lesson.title}”? This can't be undone.${kept}`))
              void change('learnDelete')
          }}
        >
          <Trash2 size={16} />
        </IconBtn>
      </div>
      {lesson.kind === 'practice' ? (
        <PracticeProgress lesson={lesson} />
      ) : (
        <div className="learn-progress">
          <ol aria-label="Lesson steps">
            {phases.map(([phase, label], i) => (
              <li
                key={phase}
                aria-current={i === now ? 'step' : undefined}
                className={i < now || lesson.phase === 'done' ? 'past' : undefined}
              >
                {(i < now || lesson.phase === 'done') && <Check size={12} aria-label="Finished:" />}
                {label}
              </li>
            ))}
          </ol>
          {lesson.total > 0 && (lesson.phase === 'teach' || lesson.phase === 'done') && (
            <>
              <progress aria-label="Ideas done" value={lesson.done} max={lesson.total} />
              <small>
                {lesson.done - skipped} of {lesson.total} ideas
                {skipped > 0 && `, ${skipped} skipped`}
              </small>
            </>
          )}
        </div>
      )}
    </header>
  )
}

function PracticeProgress({ lesson }: { lesson: Lesson }) {
  const posed = lesson.entries.filter((e) => e.type === 'question').length
  return (
    <div className="learn-progress learn-problems">
      <small>
        {lesson.phase === 'done'
          ? `${lesson.done} of ${lesson.total} problems`
          : `Problem ${Math.max(1, posed)} of ${lesson.total}`}
      </small>
      <progress aria-label="Problems done" value={lesson.done} max={Math.max(1, lesson.total)} />
    </div>
  )
}

function Needed({ ids = [], concepts, learn }: { ids?: string[]; concepts: Concept[]; learn: LearnState }) {
  const needed = concepts.filter((c) => ids.includes(c.id))
  if (!needed.length) return null
  return (
    <div className="learn-needed">
      <small>It needed</small>
      {needed.map((c) => (
        <button key={c.id} title={`Show “${c.title}” on the map`} onClick={() => showOnMap(learn, c.id)}>
          {c.title}
        </button>
      ))}
    </div>
  )
}

function PracticeDone({
  lesson,
  concepts,
  learn,
}: {
  lesson: Lesson
  concepts: Concept[]
  learn: LearnState
}) {
  const { busy, error, run } = useAction()
  const problems = lesson.entries.filter((e): e is Question => e.type === 'question')
  const used = new Set(problems.flatMap((q) => q.concepts || []))
  const practiced = concepts.filter((c) => used.has(c.id))
  const right = problems.filter((q) => q.verdict === 'right').length
  const again = () => {
    if (!practiced.length) return learn.open('practice')
    void run('again', async () => {
      await learn.create('learnPractice', {
        concepts: practiced.map((c) => c.id),
        model: lesson.model,
        total: lesson.total,
      })
    })
  }
  return (
    <div className="learn-done">
      <p>
        You solved {right} of {problems.length} {problems.length === 1 ? 'problem' : 'problems'}.
      </p>
      {practiced.length > 0 && (
        <div className="learn-results">
          <h2>Where these ideas stand now</h2>
          <ul>
            {practiced.map((c) => (
              <li key={c.id}>
                <StrengthIcon concept={c} size={16} />
                <span>
                  {c.title}
                  <Standing concept={c} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="learn-actions">
        <button className="primary" disabled={!!busy} onClick={again}>
          {busy ? <LoaderCircle className="loader" size={15} /> : <Dumbbell size={14} />}
          Practice again
        </button>
        <button className="secondary" onClick={() => learn.open('')}>
          Start another lesson
        </button>
      </div>
    </div>
  )
}

function Goal({ lesson, act }: { lesson: Lesson; act: LearnState['act'] }) {
  return (
    <div className="learn-goal">
      {lesson.material && <MaterialQuote title="What this lesson is about" text={lesson.material} />}
      {lesson.pdf && (
        <p className="learn-source">
          <FileText size={14} />
          <span>
            {lesson.pdf.name}
            <small>
              {lesson.pdf.from === lesson.pdf.to
                ? `Page ${lesson.pdf.from}`
                : `Pages ${lesson.pdf.from} to ${lesson.pdf.to}`}
            </small>
          </span>
        </p>
      )}
      <small>Your goal</small>
      <p>{lesson.goal}</p>
      {lesson.background && <small>You already know: {lesson.background}</small>}
      {lesson.research && <LookedUp research={lesson.research} act={act} />}
    </div>
  )
}

function IdeaHeading({ lesson, id }: { lesson: Lesson; id: string }) {
  const index = lesson.ideas.findIndex((i) => i.id === id)
  if (index < 0) return null
  const { pages } = lesson.ideas[index]
  return (
    <div className="learn-idea">
      <small>
        Idea {index + 1} of {lesson.ideas.length}
        {pages?.length ? `, from ${pages.length > 1 ? 'pages' : 'page'} ${pageRanges(pages)}` : ''}
      </small>
      <h2>{lesson.ideas[index].title}</h2>
    </div>
  )
}

function Passage({
  entry,
  working,
  number,
  needed,
  Prose,
}: {
  entry: Entry
  working: boolean
  number?: number
  needed: ReactNode
  Prose: ComponentType<{ text: string }>
}) {
  if (entry.type === 'learner') return <div className="learn-said learn-plain">{entry.text}</div>
  if (entry.type === 'question')
    return <AnsweredCard question={entry} working={working} number={number} needed={needed} Prose={Prose} />
  return (
    <>
      {entry.kind === 'repair' && <small className="learn-stamp">Another way to see it</small>}
      {entry.kind === 'summary' && <small className="learn-stamp">Looking back</small>}
      <Prose text={entry.text} />
    </>
  )
}

function Tally({ lesson }: { lesson: Lesson }) {
  const count = (state: string) => lesson.ideas.filter((i) => i.state === state).length
  const landed = count('landed'),
    skipped = count('skipped')
  if (!lesson.ideas.length) return null
  return (
    <p>
      You worked through {landed} {landed === 1 ? 'idea' : 'ideas'}
      {skipped > 0 && ` and skipped ${skipped}`}.
    </p>
  )
}

function PlanReview({
  lesson,
  learn,
  Prose,
  map,
  busy,
  onBegin,
  onAsk,
}: {
  lesson: Lesson
  learn: LearnState
  Prose: ComponentType<{ text: string }>
  map: ReactNode
  busy: boolean
  onBegin: () => void
  onAsk: () => void
}) {
  return (
    <section className="learn-plan" aria-label="Your plan">
      {lesson.known && (
        <div className="learn-known">
          <small>What you already know</small>
          <Prose text={lesson.known} />
        </div>
      )}
      <h2>Your plan</h2>
      <p>
        {lesson.ideas.length} {lesson.ideas.length === 1 ? 'idea' : 'ideas'}, from what you know at the top to
        your goal at the bottom.
      </p>
      {map}
      <div className="learn-actions">
        <button className="primary" disabled={lesson.working || busy} onClick={onBegin}>
          {busy ? <LoaderCircle className="loader" size={15} /> : <Play size={14} />}
          Start teaching
        </button>
      </div>
      <AskBox
        lesson={lesson}
        act={learn.act}
        onAsk={onAsk}
        label="Ask for changes to the plan"
        placeholder="Want something changed? For example: skip the history, add an example with code"
      />
    </section>
  )
}

const asks = new Map<string, string>()
function AskBox({
  lesson,
  act,
  onAsk,
  label,
  placeholder,
}: {
  lesson: Lesson
  act: LearnState['act']
  onAsk: () => void
  label: string
  placeholder: string
}) {
  const key = lesson.id + ' ' + lesson.phase
  const [text, setText] = useState(() => asks.get(key) || '')
  const { busy, error, run } = useAction()
  const input = useRef<HTMLTextAreaElement>(null)
  const change = (next: string) => {
    asks.set(key, next)
    setText(next)
  }
  useEffect(() => {
    const box = input.current!
    box.style.height = 'auto'
    box.style.height = box.scrollHeight + 'px'
  }, [text])
  const ready = !!text.trim() && !busy && !lesson.working
  const send = () => {
    if (!ready) return
    void run('ask', async () => {
      onAsk()
      await act('learnAsk', { text: text.trim() })
      change('')
    })
  }
  return (
    <div className="learn-ask">
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="inputbox">
        <textarea
          ref={input}
          aria-label={label}
          placeholder={placeholder}
          rows={1}
          value={text}
          readOnly={!!busy}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        <button className="ico send" aria-label={label} title={label} disabled={!ready} onClick={send}>
          {busy ? <LoaderCircle className="loader" size={16} /> : <ArrowUp size={17} />}
        </button>
      </div>
    </div>
  )
}
