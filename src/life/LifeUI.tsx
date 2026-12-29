// Life mode's window: the sidebar and the main area. The data is in state.tsx
// and the contract with the main process in types.ts.
import { HeartPulse, SlidersHorizontal, Sun } from 'lucide-react'
import { Group } from '../ui-base.js'
import { EmptyState, ErrorNote } from '../ui-kit.js'
import { LifeSetup } from './LifeSetup.js'
import { GoalBar, LifeToday } from './LifeToday.js'
import type { LifeData, LifeView } from './state.js'
import './life.css'

export { useLife } from './state.js'

const views = [
  { id: 'today', title: 'Today', icon: Sun },
  { id: 'setup', title: 'Setup', icon: SlidersHorizontal },
] as const

export function LifeSidebar({ life, onNavigate }: { life: LifeData; onNavigate: () => void }) {
  const open = (view: LifeView) => {
    life.show(view)
    onNavigate()
  }
  const goals = life.state?.today?.goals.filter((g) => !g.paused) ?? []
  return (
    <>
      <nav>
        {views.map(({ id, title, icon: Icon }) => (
          <button
            key={id}
            className={'navrow' + (life.view === id ? ' selected' : '')}
            aria-current={life.view === id ? 'page' : undefined}
            onClick={() => open(id)}
          >
            <Icon size={17} />
            {title}
          </button>
        ))}
      </nav>
      <div className="y-scroll sidenav">
        {goals.length > 0 && (
          <Group title="This week">
            <ul className="life-side-goals">
              {goals.map((goal) => (
                <li key={goal.key}>
                  <span className="cut">{goal.title}</span>
                  <small>
                    {goal.thisWeek} of {goal.weeklyTarget}
                  </small>
                  <GoalBar goal={goal} />
                </li>
              ))}
            </ul>
          </Group>
        )}
      </div>
    </>
  )
}

export function LifeMain({ life, compact }: { life: LifeData; compact: boolean }) {
  const { state, error, view } = life
  return (
    <div className={'life y-scroll' + (compact ? ' life-compact' : '')}>
      {!state ? (
        <div className="life-center">{error ? <ErrorNote>{error}</ErrorNote> : <small>Loading…</small>}</div>
      ) : view === 'setup' ? (
        <LifeSetup life={life} state={state} />
      ) : state.today ? (
        <LifeToday life={life} state={state} today={state.today} />
      ) : (
        <div className="life-center">
          <EmptyState
            icon={HeartPulse}
            title="Connect your self-care site to see your day here."
            action={
              <button className="primary" onClick={() => life.show('setup')}>
                Connect your site
              </button>
            }
          />
        </div>
      )}
    </div>
  )
}
