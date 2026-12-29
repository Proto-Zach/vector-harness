// Learn mode's window: the sidebar and the main area. The data is in state.tsx
// and the contract with the main process in types.ts.
import { Fragment } from 'react'
import { CheckCircle2, LoaderCircle, Plus } from 'lucide-react'
import { Group } from '../ui-base.js'
import { ErrorNote } from '../ui-kit.js'
import { LearnLesson } from './LearnLesson.js'
import { LearnStart } from './LearnStart.js'
import type { LearnState } from './state.js'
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
  return (
    <>
      <nav>
        <button
          className={'navrow' + (learn.selected ? '' : ' selected')}
          aria-current={learn.selected ? undefined : 'page'}
          onClick={() => open('')}
        >
          <Plus size={18} />
          New lesson
        </button>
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
  return (
    <button
      className={'navrow' + (selected ? ' selected' : '')}
      aria-current={selected ? 'page' : undefined}
      title={lesson.title}
      onClick={onClick}
    >
      <span className="cut grow">{lesson.title}</span>
      {lesson.working ? (
        <LoaderCircle className="loader" size={14} role="img" aria-label="The tutor is working" />
      ) : lesson.phase === 'done' ? (
        <CheckCircle2 className="learn-finished" size={14} role="img" aria-label="Finished" />
      ) : (
        lesson.phase === 'teach' && (
          <small aria-label={`${lesson.done} of ${lesson.total} ideas done`}>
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
