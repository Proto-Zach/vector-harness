// Question cards: the one waiting for an answer, and the compact record of an
// answered one.
import { useEffect, useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from 'react'
import { Check, CircleDashed, CircleHelp, Lightbulb, LoaderCircle, SkipForward } from 'lucide-react'
import { ErrorNote } from '../ui-kit.js'
import { useAction, type LearnState } from './state.js'
import {
  confidenceLabels,
  confidences,
  maxHints,
  type AnswerInput,
  type Purpose,
  type Question,
} from './types.js'

type Prose = ComponentType<{ text: string }>

const purposes: Record<Purpose, string> = {
  measure: 'Finding your starting point',
  predict: 'What do you expect?',
  check: 'Check',
  problem: 'Problem',
}

// Unsent answers, kept while the window is open so switching lessons loses nothing.
const drafts = new Map<string, AnswerInput>()

export function QuestionCard({
  question: q,
  lesson,
  waiting,
  act,
  onAct,
  number,
  status,
  Prose,
}: {
  question: Question
  lesson: string
  // The tutor is still working, so an answer can't be sent yet.
  waiting: boolean
  act: LearnState['act']
  onAct: () => void
  // Which problem this is.
  number?: number
  // The hint being written, or why it wasn't.
  status?: ReactNode
  Prose: Prose
}) {
  const key = lesson + ' ' + q.id
  const [draft, setDraft] = useState<AnswerInput>(() => drafts.get(key) || {})
  const { busy, error, run } = useAction()
  const hinting = useAction()
  const card = useRef<HTMLElement>(null)
  const change = (part: AnswerInput) => {
    const next = { ...draft, ...part }
    drafts.set(key, next)
    setDraft(next)
  }
  const ready = !waiting && !busy && !!(q.kind === 'choice' ? draft.choice : draft.text?.trim())
  const send = (dontKnow = false) => {
    if (dontKnow ? waiting || busy : !ready) return
    const thinking = draft.thinking?.trim()
    void run(dontKnow ? 'skip' : 'submit', async () => {
      onAct()
      await act('learnAnswer', {
        question: q.id,
        answer: {
          ...(dontKnow
            ? { dontKnow: true }
            : {
                ...(q.kind === 'choice' ? { choice: draft.choice } : { text: draft.text!.trim() }),
                ...(draft.confidence && { confidence: draft.confidence }),
              }),
          ...(thinking && { thinking }),
        } satisfies AnswerInput,
      })
      drafts.delete(key)
    })
  }
  // Answering removes the focused button. Pick focus up again so the keyboard
  // and screen readers continue at the new question.
  useEffect(() => {
    if (document.activeElement === document.body) card.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (q.kind !== 'choice') return
    const pick = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || !/^[1-9]$/.test(e.key)) return
      const target = e.target as HTMLElement
      if (target.closest?.('textarea, select, input:not([type=radio]), [contenteditable=true]')) return
      // A dialog or the phone's navigation covers the lesson.
      if (!card.current || card.current.closest('[inert]')) return
      const option = q.options?.[Number(e.key) - 1]
      if (!option || busy) return
      e.preventDefault()
      change({ choice: option.id })
      card.current.querySelectorAll<HTMLInputElement>('.learn-option input')[Number(e.key) - 1]?.focus()
    }
    window.addEventListener('keydown', pick)
    return () => window.removeEventListener('keydown', pick)
  })
  const submitKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      send()
    }
  }
  const label = 'learn-q-' + q.id
  const title = purposes[q.purpose] + (number ? ' ' + number : '')
  const hints = q.hints || []
  return (
    <section ref={card} className="learn-card" tabIndex={-1} aria-label={title} onKeyDown={submitKey}>
      <small className="learn-purpose">{title}</small>
      <div id={label}>
        <Prose text={q.prompt} />
      </div>
      {q.purpose === 'problem' && (
        <div className="learn-hints">
          <div role="log" aria-label="Hints">
            {hints.map((hint, i) => (
              <div key={i} className="learn-hint">
                <small>
                  Hint {i + 1} of {maxHints}
                </small>
                <Prose text={hint} />
              </div>
            ))}
          </div>
          {status}
          {hinting.error && <ErrorNote>{hinting.error}</ErrorNote>}
          <button
            className="learn-quiet"
            disabled={waiting || !!busy || !!hinting.busy || hints.length >= maxHints}
            onClick={() => void hinting.run('hint', () => act('learnHint'))}
          >
            {hinting.busy ? <LoaderCircle className="loader" size={14} /> : <Lightbulb size={14} />}
            {!hints.length
              ? 'Give me a hint'
              : hints.length < maxHints
                ? 'Give me another hint'
                : 'No hints left'}
          </button>
        </div>
      )}
      {q.kind === 'choice' ? (
        <div role="radiogroup" aria-labelledby={label} className="learn-options">
          {q.options?.map((option, i) => (
            <label key={option.id} className="learn-option">
              <input
                type="radio"
                name={label}
                checked={draft.choice === option.id}
                disabled={!!busy}
                onChange={() => change({ choice: option.id })}
              />
              <kbd aria-hidden="true">{i + 1}</kbd>
              <Prose text={option.text} />
            </label>
          ))}
        </div>
      ) : (
        <textarea
          aria-labelledby={label}
          rows={4}
          placeholder="Your answer, in your own words"
          value={draft.text || ''}
          disabled={!!busy}
          onChange={(e) => change({ text: e.target.value })}
        />
      )}
      <label className="learn-field">
        <span>
          Think out loud <small>Optional. Your reasoning helps the tutor find what to explain.</small>
        </span>
        <textarea
          rows={2}
          value={draft.thinking || ''}
          disabled={!!busy}
          onChange={(e) => change({ thinking: e.target.value })}
        />
      </label>
      <div className="learn-confidence">
        <span id={label + '-sure'}>How sure are you?</span>
        <div role="radiogroup" aria-labelledby={label + '-sure'} className="learn-segments">
          {confidences.map((level) => (
            <label key={level}>
              <input
                type="radio"
                name={label + '-sure'}
                checked={draft.confidence === level}
                disabled={!!busy}
                onChange={() => change({ confidence: level })}
              />
              <span>{confidenceLabels[level]}</span>
            </label>
          ))}
        </div>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="learn-actions">
        <button className="primary" disabled={!ready} title="Ctrl+Enter" onClick={() => send()}>
          {busy === 'submit' && <LoaderCircle className="loader" size={15} />}
          Submit answer
        </button>
        <button className="secondary" disabled={waiting || !!busy} onClick={() => send(true)}>
          {busy === 'skip' && <LoaderCircle className="loader" size={15} />}I don't know
        </button>
        {waiting && <small>You can answer when the tutor has finished.</small>}
      </div>
    </section>
  )
}

// Being wrong before the explanation is expected and useful, so only a question
// after it gets a caution, and nothing gets an alarm.
function verdictOf(q: Question, working: boolean) {
  const learned = q.purpose === 'check' || q.purpose === 'problem'
  if (!q.answer) return { icon: SkipForward, text: 'Skipped', tone: 'quiet' }
  if (q.answer.dontKnow) return { icon: CircleHelp, text: "You didn't know yet", tone: 'quiet' }
  if (q.verdict === 'right') return { icon: Check, text: 'Right', tone: 'ok' }
  if (q.verdict === 'partly') return { icon: CircleDashed, text: 'Partly right', tone: 'near' }
  if (q.verdict === 'wrong')
    return {
      icon: CircleDashed,
      text: learned ? 'Not yet' : 'Not quite',
      tone: learned ? 'near' : 'quiet',
    }
  if (working) return { icon: LoaderCircle, text: 'Judging…', tone: 'quiet' }
  return { icon: Check, text: 'Answered', tone: 'quiet' }
}

export function AnsweredCard({
  question: q,
  working,
  number,
  needed,
  Prose,
}: {
  question: Question
  working: boolean
  number?: number
  // The concepts a problem needed.
  needed?: ReactNode
  Prose: Prose
}) {
  const { icon: Icon, text, tone } = verdictOf(q, working)
  const title = purposes[q.purpose] + (number ? ' ' + number : '')
  const hints = q.hints?.length || 0
  const chosen = q.options?.find((o) => o.id === q.answer?.choice)
  const right = q.options?.find((o) => o.id === q.correct)
  const own = q.answer?.dontKnow ? undefined : (chosen?.text ?? q.answer?.text)
  const sure = q.answer?.confidence && confidenceLabels[q.answer.confidence]
  return (
    <section className="learn-answered" data-tone={tone} aria-label={title + '. ' + text}>
      <div className="learn-verdict">
        <Icon size={15} className={text === 'Judging…' ? 'loader' : undefined} />
        <strong>{text}</strong>
        <small>
          {title}
          {hints > 0 && ` · ${hints} ${hints === 1 ? 'hint' : 'hints'}`}
        </small>
      </div>
      <Prose text={q.prompt} />
      {(own || right) && (
        <dl>
          {own && (
            <div>
              <dt>
                Your answer{chosen && chosen === right && ', the right one'}
                {sure && ' · ' + sure}
              </dt>
              <dd>{chosen ? <Prose text={own} /> : <p className="learn-plain">{own}</p>}</dd>
            </div>
          )}
          {right && right !== chosen && (
            <div>
              <dt>Right answer</dt>
              <dd>
                <Prose text={right.text} />
              </dd>
            </div>
          )}
          {q.answer?.thinking && (
            <div>
              <dt>Your thinking</dt>
              <dd className="learn-plain">{q.answer.thinking}</dd>
            </div>
          )}
        </dl>
      )}
      {!own && !right && q.answer?.thinking && (
        <p className="learn-plain learn-thinking">{q.answer.thinking}</p>
      )}
      {/* The tutor's explanation follows a prediction and says the same. */}
      {q.why && q.purpose !== 'predict' && (
        <div className="learn-why">
          <Prose text={q.why} />
        </div>
      )}
      {needed}
    </section>
  )
}
