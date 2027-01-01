// Life mode's window: the sidebar and the main area. The data is in state.tsx
// and the contract with the main process in types.ts.
import { HeartPulse, Monitor, NotebookPen, Palette, SlidersHorizontal, Sun } from 'lucide-react'
import { Group } from '../ui-base.js'
import { EmptyState, ErrorNote } from '../ui-kit.js'
import { LifeSetup } from './LifeSetup.js'
import { GoalBar, LifeToday } from './LifeToday.js'
import { SitePage, type Site } from './SitePages.js'
import type { LifeData, LifeView } from './state.js'
import './life.css'

export { useLife } from './state.js'

const views = [
  { id: 'today', title: 'Today', icon: Sun },
  { id: 'setup', title: 'Setup', icon: SlidersHorizontal },
] as const
// With the site's pages in the window: the ones that are not in its menu. Its areas are in the bar.
const pages = [
  { path: '/', title: 'Today', icon: Sun },
  { path: '/notes', title: 'Notepad', icon: NotebookPen },
  { path: '/look', title: 'Themes', icon: Palette },
  { path: '/life/setup', title: 'Setup', icon: SlidersHorizontal },
] as const

export function LifeSidebar({
  life,
  site,
  onNavigate,
}: {
  life: LifeData
  site: Site
  onNavigate: () => void
}) {
  const open = (view: LifeView) => {
    life.show(view)
    onNavigate()
  }
  const row = (key: string, title: string, Icon: typeof Sun, here: boolean, go: () => void) => (
    <button
      key={key}
      className={'navrow' + (here ? ' selected' : '')}
      aria-current={here ? 'page' : undefined}
      onClick={go}
    >
      <Icon size={17} />
      {title}
    </button>
  )
  const goals = life.state?.today?.goals.filter((g) => !g.paused) ?? []
  return (
    <>
      <nav>
        {site.on ? (
          <>
            {pages.map(({ path, title, icon }) =>
              row(path, title, icon, life.view === 'today' && site.path === path, () => {
                site.open(path)
                open('today')
              }),
            )}
            {row('pc', 'This PC', Monitor, life.view === 'setup', () => open('setup'))}
          </>
        ) : (
          views.map(({ id, title, icon }) => row(id, title, icon, life.view === id, () => open(id)))
        )}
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

export function LifeMain({
  life,
  site,
  covered,
  compact,
}: {
  life: LifeData
  site: Site
  covered: boolean
  compact: boolean
}) {
  const { state, error, view } = life
  // Without a connection Vector's own copy of Today stands in.
  if (site.on && view === 'today' && !site.status?.failed)
    return (
      <>
        {state?.link === 'refused' && (
          <div className="life-notice life-offline" role="alert">
            <p>{state.error || 'Your site no longer accepts this PC.'}</p>
            <button className="secondary" onClick={() => life.show('setup')}>
              Connect again
            </button>
          </div>
        )}
        <SitePage site={site} covered={covered} />
      </>
    )
  return (
    <div className={'life y-scroll' + (compact ? ' life-compact' : '')}>
      {!state ? (
        <div className="life-center">{error ? <ErrorNote>{error}</ErrorNote> : <small>Loading…</small>}</div>
      ) : view === 'setup' ? (
        <LifeSetup life={life} state={state} />
      ) : state.today ? (
        <>
          {site.status?.failed && (
            <div className="life-notice life-offline" role="alert">
              <p>{site.status.failed} This is the day as it was last saved on this PC.</p>
              <button className="secondary" onClick={() => site.open(site.path)}>
                Try again
              </button>
            </div>
          )}
          <LifeToday life={life} state={state} today={state.today} />
        </>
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
