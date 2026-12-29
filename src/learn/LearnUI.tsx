// Learn mode's window: the sidebar and the main area. The data is in state.tsx
// and the contract with the main process in types.ts.
import { Fragment } from 'react'
import { CheckCircle2, Dumbbell, Layers, LoaderCircle, Plus, Waypoints } from 'lucide-react'
import { Group } from '../ui-base.js'
import { ErrorNote } from '../ui-kit.js'
import { LearnCards } from './LearnCards.js'
import { LearnKnowledge } from './LearnKnowledge.js'
import { LearnLesson } from './LearnLesson.js'
import { cardsDue, isDue } from './LearnParts.js'
import { LearnPractice } from './LearnPractice.js'
import { LearnStart } from './LearnStart.js'
import { views, type LearnState } from './state.js'
import type { LessonSummary } from './types.js'
import './learn.css'

export { useLearn, type LearnState } from './state.js'

export function LearnSidebar({ learn, onNavigate }: { learn: LearnState; onNavigate: () => void }) {
  const open = (id: string) => {
    learn.open(id)
    onNavigate()
  }
  const lessons = [...(learn.list?.lessons || [])].sort((a, b) => b.updated - a.updated)
  const names = new Map(learn.list?.subjects.map((s) => [s.id, s.name]))
  // Subjects in the order they were last studied.
  const groups = new Map<string, LessonSummary[]>()
  for (const lesson of lessons) {
    const id = names.has(lesson.subject) ? lesson.subject : ''
    groups.set(id, [...(groups.get(id) || []), lesson])
  }
  const due: Record<string, number> = {
    practice: learn.map?.concepts.filter(isDue).length || 0,
    cards: cardsDue(learn.cards || []).length,
  }
  return (
    <>
      <nav className="learn-views">
        {(
          [
            ['', Plus, 'New lesson'],
            ['practice', Dumbbell, 'Practice'],
            ['cards', Layers, 'Flashcards'],
            ['map', Waypoints, 'Knowledge map'],
          ] as const
        ).map(([view, Icon, label]) => (
          <button
            key={view}
            className={'navrow' + (learn.selected === view ? ' selected' : '')}
            aria-current={learn.selected === view ? 'page' : undefined}
            onClick={() => open(view)}
          >
            <Icon size={18} />
            <span className="grow">{label}</span>
            {due[view] > 0 && (
              <small className="learn-count" aria-label={`${due[view]} due`} title={`${due[view]} due`}>
                {due[view]}
              </small>
            )}
          </button>
        ))}
      </nav>
      <div className="y-scroll sidenav learn-nav">
        {learn.list && !lessons.length && <p className="learn-none">Your lessons will appear here.</p>}
        {[...groups].map(([id, list]) => (
          <Fragment key={id}>
            <Group title={names.get(id) || (groups.size > 1 ? 'Other lessons' : 'Lessons')}>
              {list.map((lesson) => (
                <LessonRow
                  key={lesson.id}
                  lesson={lesson}
                  selected={lesson.id === learn.selected}
                  onClick={() => open(lesson.id)}
                />
              ))}
            </Group>
          </Fragment>
        ))}
      </div>
    </>
  )
}

function LessonRow({
  lesson,
  selected,
  onClick,
}: {
  lesson: LessonSummary
  selected: boolean
  onClick: () => void
}) {
  const practice = lesson.kind === 'practice'
  return (
    <button
      className={'navrow' + (selected ? ' selected' : '')}
      aria-current={selected ? 'page' : undefined}
      title={lesson.title}
      onClick={onClick}
    >
      {practice && <Dumbbell size={14} role="img" aria-label="Practice" />}
      <span className="cut grow">{lesson.title}</span>
      {lesson.working ? (
        <LoaderCircle className="loader" size={14} role="img" aria-label="The tutor is working" />
      ) : lesson.phase === 'done' ? (
        <CheckCircle2 className="learn-finished" size={14} role="img" aria-label="Finished" />
      ) : (
        (lesson.phase === 'teach' || lesson.phase === 'practice') && (
          <small aria-label={`${lesson.done} of ${lesson.total} ${practice ? 'problems' : 'ideas'} done`}>
            {lesson.done}/{lesson.total}
          </small>
        )
      )}
    </button>
  )
}

export function LearnMain({ learn, compact }: { learn: LearnState; compact: boolean }) {
  const { selected, lesson, Prose, error } = learn
  return (
    <div className={'learn' + (compact ? ' learn-compact' : '')}>
      {!selected ? (
        <LearnStart learn={learn} compact={compact} />
      ) : selected === 'cards' && learn.cards && Prose ? (
        <LearnCards learn={learn} Prose={Prose} />
      ) : selected !== 'cards' && views.includes(selected) && learn.map ? (
        selected === 'map' ? (
          <LearnKnowledge learn={learn} compact={compact} />
        ) : (
          <LearnPractice learn={learn} />
        )
      ) : lesson && Prose ? (
        <LearnLesson key={lesson.id} learn={learn} lesson={lesson} Prose={Prose} compact={compact} />
      ) : (
        <div className="learn-loading">
          {error ? (
            <>
              <ErrorNote>{error}</ErrorNote>
              <button className="secondary" onClick={() => void learn.refresh()}>
                Try again
              </button>
            </>
          ) : (
            <small>Loading…</small>
          )}
        </div>
      )}
    </div>
  )
}
