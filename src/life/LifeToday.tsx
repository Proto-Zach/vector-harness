// The day: what to decide, what is planned and what was recorded by itself.
// Nothing here has to be ticked off, so changing an item is tucked away.
import { useState, type ReactNode } from 'react'
import { CalendarCheck, Check, CloudOff, Ellipsis, LoaderCircle, RefreshCw, X } from 'lucide-react'
import { IconBtn } from '../ui-base.js'
import { ErrorNote } from '../ui-kit.js'
import { useAction } from '../learn/state.js'
import type { Activity, Goal, PlanItem, Suggestion, Today } from './contract.js'
import type { LifeData } from './state.js'
import { addDays, ago, clockOf, dayOf, dayTitle, instant, timeText } from './time.js'
import type { LifeState } from './types.js'

const shownActivities = 6

export function LifeToday({ life, state, today }: { life: LifeData; state: LifeState; today: Today }) {
  const { busy, error, run } = useAction()
  const zone = today.timezone
  const now = Date.now()
  // The saved answer may be from an earlier day. What it says about today still holds.
  const day = dayOf(now, zone)
  const days = new Map<string, PlanItem[]>()
  for (const item of today.items) {
    const start = dayOf(item.startsAt, zone)
    // A slot ends just before its end time, so one until midnight isn't on the next day.
    const end = dayOf(Math.max(Date.parse(item.startsAt), Date.parse(item.endsAt) - 1), zone)
    if (end < day) continue
    // Something that began before today and is still going belongs to today.
    const on = start < day ? day : start
    days.set(on, [...(days.get(on) ?? []), item])
  }
  const { [day]: current = [], ...coming } = Object.fromEntries(days)
  const open = today.suggestions.filter((s) => s.status === 'open' && Date.parse(s.expiresAt) > now)
  const chosen = today.suggestions.filter((s) => s.status === 'chosen')
  const refresh = () => void run('refresh', () => life.act('lifeRefresh', { retry: true }))
  return (
    <div className="life-page">
      <header>
        <div className="grow">
          <h1>Today</h1>
          <p>{dayTitle(day)}</p>
        </div>
        {!state.error && state.synced && <small>Updated {ago(state.synced)}</small>}
        <IconBtn title="Update" disabled={!!busy} onClick={refresh}>
          <RefreshCw className={busy ? 'loader' : undefined} size={16} />
        </IconBtn>
      </header>
      {state.error && (
        <div className="life-notice" role="status">
          <CloudOff size={16} />
          <p>
            Showing what was saved {state.synced ? ago(state.synced) : 'earlier'}. {state.error}
          </p>
          {state.link === 'refused' && (
            <button className="secondary" onClick={() => life.show('setup')}>
              Open setup
            </button>
          )}
        </div>
      )}
      {state.waiting > 0 && !!state.error && (
        <p className="life-waiting">
          {state.waiting === 1 ? '1 change is' : `${state.waiting} changes are`} saved here and will be sent
          when the site is back.
        </p>
      )}
      {state.notes.map((note) => (
        <div key={note.id} className="life-notice" role="alert">
          <p>{note.text}</p>
          <IconBtn
            title="Dismiss"
            onClick={() => void run('seen', () => life.act('lifeSeen', { note: note.id }))}
          >
            <X size={15} />
          </IconBtn>
        </div>
      ))}
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="life-columns">
        <div>
          {open.length + chosen.length > 0 && (
            <Section title="Suggestions">
              {open.map((s) => (
                <SuggestionCard key={s.id} life={life} suggestion={s} />
              ))}
              {chosen.map((s) => (
                <p key={s.id} className="life-chosen">
                  <Check size={14} />
                  <span>
                    {s.title} · <b>{s.options.find((o) => o.id === s.chosen)?.label ?? s.chosen}</b>
                  </span>
                </p>
              ))}
            </Section>
          )}
          <Section title="Plan">
            {current.length ? (
              <Items life={life} items={current} zone={zone} day={day} />
            ) : (
              <p className="life-none">Nothing is planned today.</p>
            )}
          </Section>
          <Section title="Coming week">
            {Object.keys(coming).length ? (
              Object.keys(coming)
                .sort()
                .map((d) => (
                  <div key={d} className="life-day">
                    <h3>{d === addDays(day, 1) ? 'Tomorrow' : dayTitle(d)}</h3>
                    <Items life={life} items={coming[d]} zone={zone} day={day} />
                  </div>
                ))
            ) : (
              <p className="life-none">Nothing is planned yet.</p>
            )}
          </Section>
        </div>
        <div>
          <Section title="Goals">
            {today.goals.length ? (
              <ul className="life-goals">
                {today.goals.map((goal) => (
                  <GoalRow key={goal.key} goal={goal} />
                ))}
              </ul>
            ) : (
              <p className="life-none">Weekly goals will appear here.</p>
            )}
          </Section>
          <Activities life={life} activities={today.activities} zone={zone} />
          {today.problems.length > 0 && (
            <Section title="Needs attention">
              <ul className="life-problems">
                {today.problems.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  )
}

function SuggestionCard({ life, suggestion }: { life: LifeData; suggestion: Suggestion }) {
  const { busy, error, run } = useAction()
  return (
    <article className="life-suggestion">
      <h3>{suggestion.title}</h3>
      {suggestion.body && <p>{suggestion.body}</p>}
      <div className="life-actions">
        {suggestion.options.map((o) => (
          <button
            key={o.id}
            className="secondary"
            disabled={!!busy}
            onClick={() =>
              void run(o.id, () => life.act('lifeChoose', { suggestion: suggestion.id, option: o.id }))
            }
          >
            {busy === o.id && <LoaderCircle className="loader" size={14} />}
            {o.label}
          </button>
        ))}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </article>
  )
}

function Items({ life, items, zone, day }: { life: LifeData; items: PlanItem[]; zone: string; day: string }) {
  return (
    <ul className="life-items">
      {items.map((item) => (
        <Item key={item.id} life={life} item={item} zone={zone} day={day} />
      ))}
    </ul>
  )
}
const statuses = { planned: '', done: 'Done', skipped: 'Skipped', unknown: 'No record' }

function Item({ life, item, zone, day }: { life: LifeData; item: PlanItem; zone: string; day: string }) {
  const [open, setOpen] = useState(false)
  const { busy, error, run } = useAction()
  const settled = item.status === 'done' || item.status === 'skipped'
  // Done because something was recorded: "That wasn't me" is there for that.
  const change = item.movable && !(settled && item.activity)
  const act = (name: string, op: 'lifeMark' | 'lifeMove', data: object) =>
    void run(name, () => life.act(op, { item: item.id, ...data })).then((ok) => ok && setOpen(false))
  return (
    <li className={'life-item ' + item.status}>
      <div className="life-row">
        <span className="life-time">
          {item.allDay ? (
            'All day'
          ) : (
            <>
              {timeText(item.startsAt, zone)}
              <small>{timeText(item.endsAt, zone)}</small>
            </>
          )}
        </span>
        <span className="life-title">{item.title}</span>
        {statuses[item.status] && (
          <span className="life-status">
            {item.status === 'done' && <Check size={13} />}
            {statuses[item.status]}
          </span>
        )}
        {change && (
          <button
            className="ico"
            aria-expanded={open}
            aria-label={'Change ' + item.title}
            title="Change"
            onClick={() => setOpen(!open)}
          >
            <Ellipsis size={16} />
          </button>
        )}
      </div>
      {open && change && (
        <div className="life-change">
          {settled ? (
            <button
              className="secondary"
              disabled={!!busy}
              onClick={() => act('undo', 'lifeMark', { status: 'planned' })}
            >
              Undo {statuses[item.status].toLowerCase()}
            </button>
          ) : (
            <>
              <MoveForm
                item={item}
                zone={zone}
                day={day}
                busy={!!busy}
                move={(startsAt) => act('move', 'lifeMove', { startsAt })}
              />
              <button
                className="secondary"
                disabled={!!busy}
                onClick={() => act('done', 'lifeMark', { status: 'done' })}
              >
                Done
              </button>
              <button
                className="secondary"
                disabled={!!busy}
                onClick={() => act('skip', 'lifeMark', { status: 'skipped' })}
              >
                Skip
              </button>
            </>
          )}
          {error && <ErrorNote>{error}</ErrorNote>}
        </div>
      )}
    </li>
  )
}

function MoveForm({
  item,
  zone,
  day,
  busy,
  move,
}: {
  item: PlanItem
  zone: string
  day: string
  busy: boolean
  move: (startsAt: string) => void
}) {
  const was = { date: dayOf(item.startsAt, zone), time: clockOf(item.startsAt, zone) }
  const [to, setTo] = useState(was)
  const same = to.date === was.date && to.time === was.time
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        move(instant(to.date, to.time, zone))
      }}
    >
      <input
        type="date"
        aria-label="New day"
        required
        min={day}
        value={to.date}
        onChange={(e) => setTo({ ...to, date: e.target.value })}
      />
      {!item.allDay && (
        <input
          type="time"
          aria-label="New time"
          required
          value={to.time}
          onChange={(e) => setTo({ ...to, time: e.target.value })}
        />
      )}
      <button className="secondary" disabled={busy || same}>
        <CalendarCheck size={14} />
        Move
      </button>
    </form>
  )
}

// The words beside it say the same, so it is hidden from screen readers.
export function GoalBar({ goal }: { goal: Goal }) {
  return (
    <progress
      className="life-bar"
      aria-hidden="true"
      max={goal.weeklyTarget}
      value={Math.min(goal.thisWeek, goal.weeklyTarget)}
    />
  )
}

function GoalRow({ goal }: { goal: Goal }) {
  return (
    <li>
      <span>{goal.title}</span>
      {goal.paused ? (
        <small>Paused</small>
      ) : (
        <>
          <span className="life-count">
            {goal.thisWeek} of {goal.weeklyTarget} this week
          </span>
          <GoalBar goal={goal} />
          <small>
            {goal.average === null
              ? 'First week'
              : `Four-week average: ${Math.round(goal.average * 10) / 10} a week`}
          </small>
        </>
      )}
    </li>
  )
}

function Activities({ life, activities, zone }: { life: LifeData; activities: Activity[]; zone: string }) {
  const [all, setAll] = useState(false)
  const shown = all ? activities : activities.slice(0, shownActivities)
  return (
    <Section title="Recorded for you">
      {shown.length ? (
        <ul className="life-activities">
          {shown.map((a) => (
            <ActivityRow key={a.id} life={life} activity={a} zone={zone} />
          ))}
        </ul>
      ) : (
        <p className="life-none">What your devices record will appear here.</p>
      )}
      {activities.length > shownActivities && (
        <button className="life-quiet" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${activities.length}`}
        </button>
      )}
    </Section>
  )
}

function ActivityRow({ life, activity, zone }: { life: LifeData; activity: Activity; zone: string }) {
  // Removing can't be undone here, so it takes a second click.
  const [asking, ask] = useState(false)
  const { busy, error, run } = useAction()
  const minutes = activity.endedAt
    ? Math.round((Date.parse(activity.endedAt) - Date.parse(activity.startedAt)) / 60_000)
    : 0
  const day = new Date(activity.startedAt).toLocaleDateString(undefined, { timeZone: zone, weekday: 'short' })
  return (
    <li>
      <div>
        <span>{activity.title}</span>
        <small>
          {day} {timeText(activity.startedAt, zone)}
          {minutes > 0 && ` · ${minutes} min`} · from {activity.source}
        </small>
      </div>
      {asking ? (
        <span className="life-ask">
          <button
            className="danger"
            disabled={!!busy}
            onClick={() => void run('dismiss', () => life.act('lifeDismiss', { activity: activity.id }))}
          >
            Remove
          </button>
          <button className="life-quiet" onClick={() => ask(false)}>
            Keep
          </button>
        </span>
      ) : (
        <button
          className="life-quiet"
          aria-label={`${activity.title}: that wasn’t me`}
          onClick={() => ask(true)}
        >
          That wasn’t me
        </button>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </li>
  )
}
