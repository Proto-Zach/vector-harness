// The Board tab: a per-project kanban board (backend in src/board.ts). Cards
// are K-<n>; a card reaches "PR open" when an agent records its pull request.
// Type-only imports from board.ts: it pulls in node:sqlite and store code, which
// must not reach the renderer bundle.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { LoaderCircle, MessageSquare, Play, Plus, SquareKanban, Trash2, Unlock, Users, X } from 'lucide-react'
import type { BoardView, Card, Column } from './board.js'
import { modeLabels, type Project, type View } from './shared.js'
import { call, errorText, IconBtn, useRoom, when } from './ui-base.js'
import { EmptyState, ErrorNote } from './ui-kit.js'
import './board.css'

const columnOrder: Column[] = ['backlog', 'progress', 'review', 'pr', 'merged']
const columnNames: Record<Column, string> = {
  backlog: 'Backlog',
  progress: 'In progress',
  review: 'Review',
  pr: 'PR open',
  merged: 'Merged',
}
const label = (id: number) => 'K-' + id
// Same check as the backend; only GitHub pull request URLs become links.
const prLink = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/
const finished = (c: Card) => c.column === 'pr' || c.column === 'merged'

export function BoardPanel({ project, view }: { project: Project; view: View }) {
  return <Board key={project.id} project={project} view={view} />
}

function Board({ project, view }: { project: Project; view: View }) {
  const { go } = useRoom()
  const [board, setBoard] = useState<BoardView>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [open, setOpen] = useState<number>()
  const [confirmFull, setConfirmFull] = useState(false)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  useEffect(() => {
    let cancelled = false
    call('boardList', { project: project.id })
      .then((b: BoardView) => {
        if (!cancelled) setBoard(b)
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err))
      })
    return () => {
      cancelled = true
    }
  }, [view, project.id])
  // Runs one board op. Returns the full answer (the view plus extras such as
  // {thread} or {started, message}), or undefined when it failed.
  async function run(op: string, values: Record<string, unknown> = {}): Promise<any> {
    if (busy) return
    setError('')
    setBusy(op)
    try {
      const answer = await call(op, { project: project.id, ...values })
      setBoard({ cards: answer.cards, settings: answer.settings, mode: answer.mode })
      return answer
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy('')
    }
  }
  const spinner = (op: string) => busy === op && <LoaderCircle className="loader" size={14} />
  const card = open === undefined ? undefined : board?.cards.find((c) => c.id === open)
  const settings = board?.settings
  const shownMode = settings?.auto && settings.mode ? settings.mode : board?.mode
  function toggleAuto() {
    if (!board) return
    if (board.settings.auto) void run('boardAuto', { on: false })
    else if (board.mode === 'full') setConfirmFull(true)
    else void run('boardAuto', { on: true })
  }
  return (
    <section className="board-panel y-scroll">
      <div className="flex board-head">
        <SquareKanban size={19} />
        <h2 className="grow">Board</h2>
        <button
          className="secondary"
          disabled={!!busy || !board}
          onClick={async () => {
            setMessage('')
            const answer = await run('boardScrum')
            if (typeof answer?.message === 'string') setMessage(answer.message)
          }}
        >
          {spinner('boardScrum') || <Users size={15} />}
          Run scrum
        </button>
      </div>
      <div className="board-auto">
        <button
          className="board-switch"
          role="switch"
          aria-checked={!!settings?.auto}
          aria-describedby="board-auto-help"
          disabled={!!busy || !board}
          onClick={toggleAuto}
        >
          Auto scrum
          <span aria-hidden="true" />
        </button>
        <small id="board-auto-help" className="dim">
          {shownMode ? 'Uses ' + modeLabels[shownMode] + ' mode' : ''}
          {settings?.auto && settings.at ? ' · on since ' + when(settings.at) : ''}
        </small>
      </div>
      <p className="dim board-help">
        Scrums hand ready cards to teammates when team mode is on. A card is done when its pull request is open.
      </p>
      {message && (
        <p className="board-message" role="status">
          {message}
        </p>
      )}
      {settings?.error && <ErrorNote>Auto scrum stopped: {settings.error}</ErrorNote>}
      {error && !card && <ErrorNote>{error}</ErrorNote>}
      <form
        className="board-add"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!title.trim()) return
          if (await run('boardCreate', { title: title.trim(), description: description.trim() })) {
            setTitle('')
            setDescription('')
          }
        }}
      >
        <label>
          New card
          <input
            required
            maxLength={200}
            placeholder="What needs doing"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          Description
          <textarea
            rows={2}
            maxLength={8000}
            placeholder="Details, acceptance criteria, links"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <div>
          <button className="primary" disabled={!!busy || !title.trim()}>
            {spinner('boardCreate') || <Plus size={15} />}
            Add to backlog
          </button>
        </div>
      </form>
      {!board && !error && <p className="dim">Loading…</p>}
      {board && !board.cards.length && (
        <EmptyState icon={SquareKanban} title="No cards yet. Add one to the backlog to plan work for this project." />
      )}
      {board && (
        <div className="board-columns">
          {columnOrder.map((col) => {
            const cards = board.cards.filter((c) => c.column === col).sort((a, b) => a.order - b.order)
            return (
              <section key={col} className="board-column" aria-label={columnNames[col]}>
                <h3>
                  {columnNames[col]} <span className="dim">{cards.length}</span>
                </h3>
                <ul>
                  {cards.map((c) => (
                    <li key={c.id} className="board-card">
                      <button className="board-card-open" aria-haspopup="dialog" onClick={() => setOpen(c.id)}>
                        <span className="board-id">{label(c.id)}</span>
                        <span className="board-title">{c.title}</span>
                        {c.blocked && (
                          <span className="board-blocked" title={c.blocked}>
                            Blocked<span className="board-sr">: {c.blocked}</span>
                          </span>
                        )}
                      </button>
                      {c.pr && prLink.test(c.pr) && (
                        <a className="board-pr" href={c.pr} target="_blank" rel="noreferrer">
                          PR #{c.pr.split('/').at(-1)}
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </div>
      )}
      {card && (
        <CardDialog
          key={card.id}
          card={card}
          project={project}
          view={view}
          busy={busy}
          error={error}
          run={run}
          close={() => {
            setOpen(undefined)
            setError('')
          }}
          openThread={(id) => go('Threads', id)}
        />
      )}
      {confirmFull && (
        <Sheet title="Turn on auto scrum in Full Access?" close={() => setConfirmFull(false)}>
          <p className="desc">
            The coordinator is in Full Access mode. Auto scrum starts workers on ready cards by itself, and they
            run in Full Access: files, commands, browser, desktop and memory are approved without asking.
            Restricted paths stay blocked.
          </p>
          <div className="actions">
            <button className="secondary" autoFocus onClick={() => setConfirmFull(false)}>
              Cancel
            </button>
            <button
              className="danger"
              disabled={!!busy}
              onClick={() => {
                setConfirmFull(false)
                void run('boardAuto', { on: true, confirm: true })
              }}
            >
              Turn on in Full Access
            </button>
          </div>
        </Sheet>
      )}
    </section>
  )
}

function CardDialog({
  card,
  project,
  view,
  busy,
  error,
  run,
  close,
  openThread,
}: {
  card: Card
  project: Project
  view: View
  busy: string
  error: string
  run: (op: string, values?: Record<string, unknown>) => Promise<any>
  close: () => void
  openThread: (id: string) => void
}) {
  const [title, setTitle] = useState(card.title)
  const [description, setDescription] = useState(card.description)
  const [deleting, setDeleting] = useState(false)
  const lead = project.threads[0]?.model
  const [model, setModel] = useState(
    lead && view.models.some((m) => m.id === lead) ? lead : (view.models[0]?.id ?? ''),
  )
  const [pending, setPending] = useState<(() => void) | null>(null)
  const [changed, setChanged] = useState(false)
  const seen = useRef({ title: card.title, description: card.description })
  const dirty = title !== card.title || description !== card.description
  useEffect(() => {
    const last = seen.current
    if (card.title === last.title && card.description === last.description) return
    seen.current = { title: card.title, description: card.description }
    if (title === last.title && description === last.description) {
      setTitle(card.title)
      setDescription(card.description)
      setChanged(false)
    } else {
      setChanged(title !== card.title || description !== card.description)
    }
  }, [card.title, card.description])
  // A resolved conflict does not come back on the next edit.
  useEffect(() => {
    if (!dirty) setChanged(false)
  }, [dirty])
  const spinner = (op: string) => busy === op && <LoaderCircle className="loader" size={14} />
  const id = card.id
  const guard = (action: () => void) => {
    if (dirty) setPending(() => action)
    else action()
  }
  const tryClose = () => guard(close)
  return (
    <>
    <Sheet title={label(id) + ' · ' + card.title} close={tryClose} wide>
      {error && <ErrorNote>{error}</ErrorNote>}
      <p className="desc">
        {columnNames[card.column]} · Added by {card.addedBy}
        {card.attempts ? ' · ' + card.attempts + (card.attempts === 1 ? ' attempt' : ' attempts') : ''}
      </p>
      {card.blocked && (
        <div className="board-blocked-note">
          <p className="grow">
            <strong>Blocked:</strong> {card.blocked}
          </p>
          <button
            className="secondary"
            disabled={!!busy}
            onClick={() => void run('boardUpdate', { id, unblock: true })}
          >
            {spinner('boardUpdate') || <Unlock size={14} />}
            Unblock
          </button>
        </div>
      )}
      {card.pr && prLink.test(card.pr) && (
        <p>
          Pull request:{' '}
          <a href={card.pr} target="_blank" rel="noreferrer">
            {card.pr}
          </a>
        </p>
      )}
      <form
        className="board-edit"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty && title.trim()) {
            // Keep the draft equal to what is saved, so the refresh is not seen as a conflict.
            setTitle(title.trim())
            setDescription(description.trim())
            void run('boardUpdate', { id, title: title.trim(), description: description.trim() })
          }
        }}
      >
        <label className="field">
          Title
          <input required autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field">
          Description
          <textarea
            rows={5}
            maxLength={8000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        {changed && dirty && (
          <p className="dim" role="status">
            This card changed while you were editing. Saving will replace those changes.
          </p>
        )}
        <div className="actions">
          <button className="secondary" disabled={!!busy || !dirty || !title.trim()}>
            {spinner('boardUpdate')}
            Save changes
          </button>
        </div>
      </form>
      <hr />
      <div className="board-controls">
        <label>
          Move to
          <select
            value={card.column}
            disabled={!!busy}
            onChange={(e) => void run('boardMove', { id, column: e.target.value })}
          >
            {columnOrder.map((c) => (
              <option key={c} value={c}>
                {columnNames[c]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Model
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {view.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <button
          className="secondary"
          disabled={!!busy || !model || finished(card)}
          title={finished(card) ? 'This card already has a pull request.' : undefined}
          onClick={() =>
            guard(async () => {
              const answer = await run('boardStart', { id, model })
              if (typeof answer?.thread === 'string') {
                close()
                openThread(answer.thread)
              }
            })
          }
        >
          {spinner('boardStart') || <Play size={14} />}
          Start chat
        </button>
      </div>
      <h3>Linked chats</h3>
      {!card.threads.length ? (
        <p className="dim">No chats yet.</p>
      ) : (
        <ul className="board-threads">
          {card.threads.map((t) => {
            const th = project.threads.find((x) => x.id === t)
            return (
              <li key={t}>
                {th ? (
                  <button
                    onClick={() =>
                      guard(() => {
                        close()
                        openThread(th.id)
                      })
                    }
                  >
                    <MessageSquare size={14} />
                    <span className="cut grow">{th.title}</span>
                    <small className="dim">{th.state}</small>
                  </button>
                ) : (
                  <span className="dim">Deleted chat</span>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <h3>History</h3>
      <ol className="board-history">
        {[...card.history].reverse().map((h, i) => (
          <li key={i}>
            <time dateTime={new Date(h.at).toISOString()}>{when(h.at)}</time> {h.text}
          </li>
        ))}
      </ol>
      <hr />
      <div className="actions">
        {deleting ? (
          <>
            <span className="grow">Delete {label(id)}? Linked chats stay.</span>
            <button className="secondary" autoFocus onClick={() => setDeleting(false)}>
              Cancel
            </button>
            <button
              className="danger"
              disabled={!!busy}
              onClick={async () => {
                if (await run('boardDelete', { id })) close()
              }}
            >
              {spinner('boardDelete') || <Trash2 size={14} />}
              Delete card
            </button>
          </>
        ) : (
          <button className="danger" onClick={() => setDeleting(true)}>
            <Trash2 size={14} />
            Delete…
          </button>
        )}
      </div>
    </Sheet>
    {pending && (
      <Sheet title="Discard unsaved changes?" close={() => setPending(null)}>
        <p className="desc">Your edits to this card have not been saved.</p>
        <div className="actions">
          <button className="secondary" autoFocus onClick={() => setPending(null)}>
            Keep editing
          </button>
          <button
            className="danger"
            onClick={() => {
              const action = pending
              setPending(null)
              action()
            }}
          >
            Discard
          </button>
        </div>
      </Sheet>
    )}
    </>
  )
}

// Open dialogs, topmost last. Only the topmost handles Escape and Tab.
const openSheets: HTMLElement[] = []

// A dialog owned by this panel. ModalBox closes the app-level modal, so the
// board uses the same markup and keys with its own close handler.
function Sheet({
  title,
  close,
  wide = false,
  children,
}: {
  title: string
  close: () => void
  wide?: boolean
  children: ReactNode
}) {
  const box = useRef<HTMLElement>(null)
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    if (!box.current?.contains(document.activeElement)) box.current?.focus()
    const mine = box.current
    if (mine) openSheets.push(mine)
    const key = (e: KeyboardEvent) => {
      if (!mine || openSheets[openSheets.length - 1] !== mine) return
      if (e.key === 'Escape') {
        e.stopPropagation()
        latest.current()
      } else if (e.key === 'Tab') {
        const items = [
          ...mine.querySelectorAll<HTMLElement>(
            'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])',
          ),
        ].filter((el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null)
        if (!items.length) {
          e.preventDefault()
          mine.focus()
          return
        }
        const first = items[0]
        const last = items[items.length - 1]
        const active = document.activeElement
        if (e.shiftKey && (active === first || active === mine || !mine.contains(active))) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && (active === last || !mine.contains(active))) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      const at = openSheets.indexOf(mine as HTMLElement)
      if (at >= 0) openSheets.splice(at, 1)
      back?.focus?.()
    }
  }, [])
  return (
    <div
      className="sheet"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-label={title}
        aria-modal="true"
        className={'dialog board-dialog' + (wide ? ' wide' : '')}
      >
        <div className="flex">
          <h2 className="grow cut">{title}</h2>
          <IconBtn title="Close" onClick={close}>
            <X size={18} />
          </IconBtn>
        </div>
        {children}
      </section>
    </div>
  )
}
