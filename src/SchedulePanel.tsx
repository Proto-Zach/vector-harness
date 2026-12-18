/// <reference types="vite/client" />
import { useEffect, useState } from 'react'
import { CalendarClock, Pause, Play, Plus, RotateCw, Trash2 } from 'lucide-react'
import type { Schedule, ScheduleInput } from './schedule.js'
import type { Project, View } from './shared.js'
import { APP_NAME } from './brand.js'
import { call, errorText, IconBtn, when } from './ui-base.js'
import './schedule.css'

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const empty: ScheduleInput = {
  title: '',
  model: 'demo',
  prompt: '',
  cadence: 'daily',
  weekday: 1,
  time: '09:00',
  minutes: 60,
}

export function SchedulePanel({ project, view }: { project: Project; view: View }) {
  return <Tasks key={project.id} project={project} view={view} />
}
function Tasks({ project, view }: { project: Project; view: View }) {
  const [tasks, setTasks] = useState<Schedule[]>([])
  const [draft, setDraft] = useState<ScheduleInput | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let cancelled = false
    call('scheduleList', { project: project.id })
      .then((rows) => {
        if (!cancelled) setTasks(rows)
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err))
      })
    return () => {
      cancelled = true
    }
  }, [view, project.id])
  async function update(op: string, values: Record<string, unknown>) {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      setTasks(await call(op, { project: project.id, ...values }))
      if (op === 'scheduleCreate') setDraft(null)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="schedule-panel y-scroll">
      <div className="flex">
        <CalendarClock size={19} />
        <h2 className="grow">Scheduled tasks</h2>
        {!draft && (
          <button className="secondary" onClick={() => setDraft(empty)}>
            <Plus size={15} />
            New task
          </button>
        )}
      </div>
      <p className="dim">
        Each run opens a thread in {project.name}. Tasks run on local time while {APP_NAME} is open and this
        computer is awake. Missed runs are skipped.
      </p>
      {error && (
        <p className="schedule-alert" role="alert">
          {error}
        </p>
      )}
      {draft && (
        <form
          className="schedule-form"
          onSubmit={(e) => {
            e.preventDefault()
            void update('scheduleCreate', draft)
          }}
        >
          <label>
            Task name
            <input
              required
              autoFocus
              maxLength={100}
              placeholder="Morning project review"
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
          </label>
          <label>
            Instructions
            <textarea
              required
              rows={4}
              maxLength={8000}
              placeholder="Summarize changes and list anything that needs my attention."
              value={draft.prompt}
              onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
            />
          </label>
          <div className="schedule-fields">
            <label>
              Repeat
              <select
                value={draft.cadence}
                onChange={(e) => setDraft({ ...draft, cadence: e.target.value as ScheduleInput['cadence'] })}
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="interval">Interval</option>
              </select>
            </label>
            {draft.cadence === 'weekly' && (
              <label>
                Day
                <select
                  value={draft.weekday}
                  onChange={(e) => setDraft({ ...draft, weekday: Number(e.target.value) })}
                >
                  {days.map((d, i) => (
                    <option value={i} key={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {draft.cadence === 'interval' ? (
              <label>
                Minutes
                <input
                  type="number"
                  required
                  min={5}
                  max={10080}
                  value={draft.minutes || ''}
                  onChange={(e) => setDraft({ ...draft, minutes: Number(e.target.value) })}
                />
              </label>
            ) : (
              <label>
                Time
                <input
                  required
                  type="time"
                  value={draft.time}
                  onChange={(e) => setDraft({ ...draft, time: e.target.value })}
                />
              </label>
            )}
          </div>
          <label>
            Model
            <select value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })}>
              {view.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <small>
            {draft.model === 'demo'
              ? 'Demo runs are simulated offline. Choose another model for live tasks.'
              : 'Each run uses the selected model and the project’s saved permissions. New approvals will wait for you.'}
          </small>
          <div className="flex schedule-actions">
            <button type="button" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={
                busy ||
                !draft.title.trim() ||
                !draft.prompt.trim() ||
                !view.models.some((m) => m.id === draft.model)
              }
            >
              Schedule task
            </button>
          </div>
        </form>
      )}
      {!draft && !tasks.length && (
        <p className="schedule-empty">
          No scheduled tasks yet. Create a task for a daily check, weekly review, or recurring reminder.
        </p>
      )}
      {tasks.map((task) => (
        <article key={task.id}>
          <div className="flex">
            <h3 className="grow">{task.title}</h3>
            {task.paused && <span className="tag">Paused</span>}
            <IconBtn
              title="Run now"
              disabled={busy}
              onClick={() => void update('scheduleRun', { id: task.id })}
            >
              <Play size={16} />
            </IconBtn>
            <IconBtn
              title={task.paused ? 'Resume schedule' : 'Pause schedule'}
              disabled={busy}
              onClick={() => void update('scheduleToggle', { id: task.id })}
            >
              {task.paused ? <RotateCw size={16} /> : <Pause size={16} />}
            </IconBtn>
            <IconBtn
              title="Delete schedule"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm('Delete the schedule for “' + task.title + '”? Existing threads will stay.')
                )
                  void update('scheduleDelete', { id: task.id })
              }}
            >
              <Trash2 size={16} />
            </IconBtn>
          </div>
          <small>
            {task.cadence === 'interval'
              ? 'Every ' + task.minutes + ' min'
              : (task.cadence === 'weekly' ? days[task.weekday] : 'Daily') + ' at ' + task.time}{' '}
            · {view.models.find((m) => m.id === task.model)?.label || task.model}
          </small>
          <p>{task.prompt}</p>
          <small>
            {!task.paused && <>Next {when(task.next)} · </>}
            {task.last ? 'Last attempt ' + when(task.last) : 'No runs yet'}
          </small>
          {task.error && <p className="schedule-alert">{task.error}</p>}
        </article>
      ))}
    </section>
  )
}
