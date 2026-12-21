// The Feedback launcher, form, update popups and "Your reports" list.
// Reports go to Vector Lab (src/feedback.ts, src/maintenance.ts), which
// investigates each one in its own thread. See docs/DESIGN-STANDARD.md §6.

import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react'
import {
  Bug,
  Camera,
  Check,
  CircleHelp,
  FlaskConical,
  ImagePlus,
  Lightbulb,
  LoaderCircle,
  MessageSquareText,
  MousePointerClick,
  X,
} from 'lucide-react'
import {
  feedbackLimits,
  feedbackPriorities,
  feedbackTitle,
  type FeedbackContext,
  type FeedbackItem,
  type FeedbackKind,
  type FeedbackPriority,
  type FeedbackStatus,
} from './feedback-shared.js'
import {
  buildContext,
  describeElement,
  installFeedbackCapture,
  onOpenFeedback,
  pickElement,
  prepareImage,
  recentErrorCount,
} from './feedback/capture.js'
import { desktop } from './panels/context.js'
import { ErrorNote, EmptyState } from './ui-kit.js'
import { call, errorText, IconBtn, useRoom, when } from './ui-base.js'
import './feedback.css'

const kinds: { key: FeedbackKind; label: string; icon: typeof Bug; hint: string }[] = [
  { key: 'bug', label: 'Bug', icon: Bug, hint: 'What went wrong? What did you expect to happen?' },
  { key: 'idea', label: 'Idea', icon: Lightbulb, hint: 'What should Vector do, and what would it save you?' },
  {
    key: 'feedback',
    label: 'Feedback',
    icon: MessageSquareText,
    hint: 'What is working for you, or getting in your way?',
  },
  { key: 'question', label: 'Question', icon: CircleHelp, hint: 'What are you trying to do?' },
]
const kindLabel = (k: FeedbackKind) => kinds.find((x) => x.key === k)!.label
const priorityLabel: Record<FeedbackPriority, string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'High',
  urgent: 'Urgent',
}
export const statusLabel: Record<FeedbackStatus, string> = {
  new: 'Waiting for the Lab',
  investigating: 'Investigating',
  needs_info: 'Needs you',
  replied: 'Lab replied',
  resolved: 'Resolved',
  declined: 'Dismissed',
}
const ref = (id: number) => '#' + id
type Element = NonNullable<FeedbackContext['element']>

// Mounted once by the shell, outside the inert board.
// onModal tells the shell when the form is on screen, so it can make the rest
// of the window inert. It is false while the person points at something.
export function FeedbackLauncher({ onModal }: { onModal: (modal: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const { v, dialog } = useRoom()
  const summary = v.feedback
  const tab = useRef<HTMLButtonElement>(null)
  const [preset, setPreset] = useState<{ kind?: FeedbackKind; message?: string; element?: Element }>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    installFeedbackCapture()
    const off = onOpenFeedback((p) => {
      setPreset(p)
      setOpen(true)
    })
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setPreset({})
        setOpen(true)
      }
    }
    window.addEventListener('keydown', key)
    return () => {
      off()
      window.removeEventListener('keydown', key)
    }
  }, [])
  useEffect(() => onModal(open && !busy), [open, busy])
  useEffect(() => () => onModal(false), [])
  const attention = summary?.attention ?? 0
  const close = () => {
    setOpen(false)
    setPreset({})
    requestAnimationFrame(() => tab.current?.focus())
  }
  return (
    <>
      {!open && !busy && (
        <button
          ref={tab}
          className="fb-tab"
          aria-haspopup="dialog"
          aria-label={attention ? `Send feedback (${attention} need your attention)` : 'Send feedback'}
          title="Report a bug, share an idea or ask a question (Ctrl Shift F)"
          onClick={() => setOpen(true)}
        >
          <MessageSquareText size={15} />
          <span>Feedback</span>
          {attention > 0 && <span className="fb-tab-badge">{attention > 9 ? '9+' : attention}</span>}
        </button>
      )}
      {!open && !busy && <FeedbackUpdates />}
      {open && (
        <FeedbackForm
          preset={preset}
          close={close}
          hide={setBusy}
          mine={() => {
            close()
            dialog('feedback')
          }}
        />
      )}
    </>
  )
}

function FeedbackForm({
  preset,
  close,
  hide,
  mine,
}: {
  preset: { kind?: FeedbackKind; message?: string; element?: Element }
  close: () => void
  // Hides the form while the person points at something or the window is captured.
  hide: (hidden: boolean) => void
  mine: () => void
}) {
  const { v } = useRoom()
  const [kind, setKind] = useState<FeedbackKind>(preset.kind || 'bug')
  const [priority, setPriority] = useState<FeedbackPriority>('normal')
  const [blocking, setBlocking] = useState(false)
  const [message, setMessage] = useState(preset.message || '')
  const [element, setElement] = useState<Element | undefined>(preset.element)
  const [shots, setShots] = useState<string[]>([])
  const [away, setAway] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [details, setDetails] = useState(false)
  const [sent, setSent] = useState<number>()
  const [settingUp, setSettingUp] = useState(false)
  const text = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const active = kinds.find((k) => k.key === kind)!
  const lab = !!v.feedback?.lab
  useEffect(() => {
    text.current?.focus()
  }, [away])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (away) return
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      } else if (e.key === 'Enter' && e.ctrlKey && sent === undefined) {
        e.preventDefault()
        void send()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  async function step<T>(work: () => Promise<T>) {
    setAway(true)
    hide(true)
    // Let the form leave the screen first.
    await new Promise((r) => setTimeout(r, 120))
    try {
      return await work()
    } finally {
      hide(false)
      setAway(false)
    }
  }
  const add = (shot: string) => {
    setShots((list) => {
      if (list.length >= feedbackLimits.images) {
        setError('You can attach up to 3 images.')
        return list
      }
      return [...list, shot]
    })
  }
  async function point() {
    const el = await step(pickElement)
    if (el) setElement(describeElement(el))
  }
  async function capture() {
    setError('')
    try {
      add(await step(() => call('feedbackCapture')))
    } catch (err) {
      setError(errorText(err))
    }
  }
  async function files(list: Iterable<Blob>) {
    setError('')
    for (const f of list) {
      try {
        add(await prepareImage(f))
      } catch (err) {
        setError(errorText(err))
      }
    }
  }
  const paste = (e: ClipboardEvent) => {
    const images = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
    if (!images.length) return
    e.preventDefault()
    void files(images)
  }
  async function send() {
    if (!message.trim() || sending) return
    setSending(true)
    setError('')
    try {
      const { id } = await call('feedbackSubmit', {
        kind,
        priority,
        blocking,
        message,
        context: buildContext(element),
        images: shots,
      })
      setShots([])
      setSent(id)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSending(false)
    }
  }
  async function setupLab() {
    setSettingUp(true)
    setError('')
    try {
      await call('labSetup')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSettingUp(false)
    }
  }
  const reset = () => {
    setSent(undefined)
    setMessage('')
    setElement(undefined)
    setKind('bug')
    setPriority('normal')
    setBlocking(false)
    setDetails(false)
  }

  if (away) return null
  return (
    <>
      <div className="fb-scrim" onMouseDown={close} />
      <section className="fb-panel" role="dialog" aria-modal="true" aria-labelledby="fb-title">
        <header className="fb-head">
          <h2 id="fb-title">{sent !== undefined ? 'Thanks for the report' : 'Send feedback'}</h2>
          <IconBtn title="Close feedback" onClick={close}>
            <X size={17} />
          </IconBtn>
        </header>
        {sent !== undefined ? (
          <div className="fb-body fb-done">
            <span className="fb-done-icon">
              <Check size={22} />
            </span>
            <p className="fb-done-ref" role="status">
              {kindLabel(kind)} {ref(sent)} {lab ? 'is with Vector Lab.' : 'is saved.'}
            </p>
            <p className="fb-done-copy">
              {lab
                ? 'The Lab opens a thread for it, finds the cause and reports back here. You can follow it and reply in Your reports.'
                : 'Set up Vector Lab and it will investigate this report and the ones after it.'}
            </p>
            <div className="fb-done-actions">
              {!lab && desktop && (
                <button className="primary" disabled={settingUp} onClick={setupLab}>
                  {settingUp ? <LoaderCircle size={14} className="loader" /> : <FlaskConical size={15} />}
                  Set up Vector Lab…
                </button>
              )}
              <button className={lab || !desktop ? 'primary' : 'secondary'} onClick={mine}>
                Track it
              </button>
              <button className="secondary" onClick={reset}>
                Send another
              </button>
            </div>
            {error && <ErrorNote>{error}</ErrorNote>}
          </div>
        ) : (
          <form
            className="fb-body"
            onSubmit={(e) => {
              e.preventDefault()
              void send()
            }}
          >
            <div className="fb-kinds" role="radiogroup" aria-label="Type of feedback">
              {kinds.map((k) => (
                <button
                  key={k.key}
                  type="button"
                  role="radio"
                  aria-checked={kind === k.key}
                  className="fb-kind"
                  onClick={() => setKind(k.key)}
                >
                  <k.icon size={17} />
                  {k.label}
                </button>
              ))}
            </div>
            <textarea
              ref={text}
              aria-label="Details"
              className="fb-text"
              rows={5}
              maxLength={feedbackLimits.message}
              placeholder={active.hint}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onPaste={paste}
              required
            />
            <div className="fb-priority">
              <span id="fb-priority-label">Priority</span>
              <div className="fb-seg" role="radiogroup" aria-labelledby="fb-priority-label">
                {feedbackPriorities.map((p) => (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={priority === p}
                    data-level={p}
                    onClick={() => setPriority(p)}
                  >
                    {priorityLabel[p]}
                  </button>
                ))}
              </div>
            </div>
            <label className="fb-blocking" data-on={blocking}>
              <input type="checkbox" checked={blocking} onChange={(e) => setBlocking(e.target.checked)} />
              <span>
                <strong>This is blocking my work</strong>
                <small>The Lab takes blocking reports first.</small>
              </span>
            </label>
            <div className="fb-tools">
              <button type="button" className="fb-tool" onClick={point}>
                <MousePointerClick size={15} />
                {element ? 'Point again' : 'Point at it'}
              </button>
              {desktop && (
                <button
                  type="button"
                  className="fb-tool"
                  disabled={shots.length >= feedbackLimits.images}
                  onClick={capture}
                >
                  <Camera size={15} />
                  Capture window
                </button>
              )}
              <button
                type="button"
                className="fb-tool"
                disabled={shots.length >= feedbackLimits.images}
                onClick={() => file.current?.click()}
              >
                <ImagePlus size={15} />
                Add image
              </button>
              <input
                ref={file}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                hidden
                onChange={(e) => {
                  const input = e.currentTarget
                  void files([...(input.files ?? [])]).then(() => (input.value = ''))
                }}
              />
            </div>
            {element && (
              <div className="fb-chip">
                <span>Pointing at</span>
                <span className="cut grow" title={element.selector}>
                  {elementSummary(element)}
                </span>
                <button type="button" aria-label="Remove the element" onClick={() => setElement(undefined)}>
                  <X size={13} />
                </button>
              </div>
            )}
            {shots.length > 0 && (
              <ul className="fb-shots" aria-label="Attached images">
                {shots.map((s, i) => (
                  <li key={i}>
                    <img src={s} alt={'Attached image ' + (i + 1)} />
                    <button
                      type="button"
                      aria-label={'Remove image ' + (i + 1)}
                      onClick={() => setShots(shots.filter((_, j) => j !== i))}
                    >
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div>
              <button
                type="button"
                className="fb-linkish"
                aria-expanded={details}
                onClick={() => setDetails(!details)}
              >
                {details ? 'Hide' : 'Show'} what's included automatically
              </button>
              {details && (
                <ul className="fb-included">
                  <li>
                    Your Vector version, window size and whether you're on the desktop or a paired browser
                  </li>
                  <li>The open tab, dialog and panels, and your last few views</li>
                  <li>
                    {recentErrorCount()
                      ? `${recentErrorCount()} recent error message${recentErrorCount() === 1 ? '' : 's'} from this window`
                      : 'Recent error messages from this window (none so far)'}
                  </li>
                  {element && <li>The part of Vector you pointed at (never what you typed in it)</li>}
                  <li>Never your chats, files or project paths</li>
                </ul>
              )}
            </div>
            {!lab && (
              <p className="fb-note">
                <FlaskConical size={14} /> Vector Lab is not set up yet. Your report is saved and waits for
                it.
              </p>
            )}
            {error && <ErrorNote>{error}</ErrorNote>}
            <footer className="fb-foot">
              <button type="button" className="fb-linkish fb-mine" onClick={mine}>
                Your reports
                {!!v.feedback?.attention && <span className="fb-tab-badge">{v.feedback.attention}</span>}
              </button>
              <button type="submit" className="primary" disabled={sending || !message.trim()}>
                {sending && <LoaderCircle size={14} className="loader" />}
                {sending ? 'Sending…' : 'Send ' + active.label.toLowerCase()}
              </button>
            </footer>
          </form>
        )}
      </section>
    </>
  )
}

export function elementSummary(e: Element) {
  const name = e.label || e.text || e.role || ''
  return [
    name.length > 60 ? name.slice(0, 57) + '…' : name,
    e.section && 'in ' + e.section,
    e.panel && '(' + e.panel + ')',
  ]
    .filter(Boolean)
    .join(' ')
}

// Popups for reports the Lab answered or has a question about. They stay
// until the person opens the report or dismisses them.
function FeedbackUpdates() {
  const { v, dialog } = useRoom()
  const updates = v.feedback?.updates ?? []
  if (!updates.length) return null
  const shown = updates.slice(0, 2)
  const dismiss = (ids?: number[]) => void call('feedbackSeen', ids ? { ids } : {}).catch(() => {})
  return (
    <div className="fb-updates" aria-live="polite">
      {shown.map((u) => (
        <article key={u.id} className="fb-update">
          <div className="flex">
            <FlaskConical size={15} />
            <strong className="grow">
              {u.status === 'needs_info' ? 'Vector Lab needs you' : 'Vector Lab replied'} ·{' '}
              {kindLabel(u.kind)} {ref(u.id)}
            </strong>
            <IconBtn title="Dismiss" onClick={() => dismiss([u.id])}>
              <X size={14} />
            </IconBtn>
          </div>
          <p className="cut">{u.title}</p>
          {u.outcome && (
            <span className="fb-outcome" data-outcome={u.outcome}>
              {u.outcome}
            </span>
          )}
          <button className="secondary" onClick={() => dialog('feedback', String(u.id))}>
            View
          </button>
        </article>
      ))}
      {updates.length > 2 && (
        <div className="fb-update-more flex">
          <span className="grow">
            {updates.length - 2} more update{updates.length === 3 ? '' : 's'}
          </span>
          <button onClick={() => dialog('feedback')}>Open</button>
          <button onClick={() => dismiss()}>Dismiss all</button>
        </div>
      )}
    </div>
  )
}

type Filter = 'open' | 'closed' | 'all'
const closed = new Set<FeedbackStatus>(['resolved', 'declined'])

// "Your reports": every report, its status, the Lab's thread and a reply box.
export function YourReports({ focus }: { focus?: number }) {
  const { v, select, go } = useRoom()
  const [data, setData] = useState<{ items: FeedbackItem[]; lab: { id: string; watch: boolean } | null }>()
  const [filter, setFilter] = useState<Filter>('open')
  const [q, setQ] = useState('')
  const [chosen, choose] = useState<number | undefined>(focus)
  const [error, setError] = useState('')
  const [pending, setPending] = useState('')
  const load = () =>
    call('feedbackList')
      .then(setData)
      .catch((err) => setError(errorText(err)))
  // The view changes whenever a report or Lab thread changes.
  useEffect(() => {
    void load()
  }, [v])
  const items = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return (data?.items ?? []).filter(
      (i) =>
        (filter === 'all' || (filter === 'closed') === closed.has(i.status)) &&
        words.every((w) => ('#' + i.id + ' ' + i.message).toLowerCase().includes(w)),
    )
  }, [data, filter, q])
  const item = data?.items.find((i) => i.id === chosen) ?? items[0]
  useEffect(() => {
    if (item && !item.seen) void call('feedbackSeen', { ids: [item.id] }).catch(() => {})
  }, [item?.id, item?.seen])

  async function act(name: string, work: () => Promise<unknown>) {
    if (pending) return
    setPending(name)
    setError('')
    try {
      await work()
      await load()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setPending('')
    }
  }
  const openThread = async (i: FeedbackItem) => {
    if (!i.lab || !i.thread) return
    await select(i.lab)
    go('Threads', i.thread)
  }

  if (!data) return error ? <ErrorNote>{error}</ErrorNote> : <p className="desc">Loading…</p>
  return (
    <div className="fb-reports">
      {!data.lab && (
        <div className="fb-lab-setup">
          <FlaskConical size={18} />
          <p className="grow">
            Vector Lab investigates your reports in its own project. It needs a copy of Vector's source code
            (the folder with VECTOR-LAB.md).
          </p>
          {desktop && (
            <button
              className="primary"
              disabled={!!pending}
              onClick={() => act('setup', () => call('labSetup'))}
            >
              {pending === 'setup' && <LoaderCircle size={14} className="loader" />}
              Set up Vector Lab…
            </button>
          )}
        </div>
      )}
      <div className="fb-filters">
        <div className="fb-seg" role="radiogroup" aria-label="Show">
          {(['open', 'closed', 'all'] as Filter[]).map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={filter === f}
              onClick={() => setFilter(f)}
            >
              {f[0].toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
        <input
          className="grow"
          type="search"
          aria-label="Search reports"
          placeholder="Search by number or words"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!items.length ? (
        <EmptyState
          icon={MessageSquareText}
          title={
            data.items.length
              ? 'No reports match.'
              : 'Nothing reported yet. Use the Feedback tab on the right edge.'
          }
        />
      ) : (
        <div className="fb-split">
          <ul className="fb-list" aria-label="Reports">
            {items.map((i) => (
              <li key={i.id}>
                <button aria-current={item?.id === i.id} onClick={() => choose(i.id)}>
                  <span className="flex">
                    <span className="fb-ref">{ref(i.id)}</span>
                    <span className="cut grow">{feedbackTitle(i)}</span>
                    {!i.seen && <span className="fb-dot" aria-label="Updated" />}
                  </span>
                  <small className="flex">
                    {kindLabel(i.kind)}
                    {i.blocking && <span className="fb-blocking-tag">Blocking</span>}
                    <span className="grow" />
                    <Status s={i.status} />
                  </small>
                </button>
              </li>
            ))}
          </ul>
          {item && (
            <ReportDetail
              key={item.id}
              item={item}
              lab={data.lab}
              pending={pending}
              act={act}
              openThread={() => openThread(item)}
            />
          )}
        </div>
      )}
    </div>
  )
}

function Status({ s }: { s: FeedbackStatus }) {
  return (
    <span className="fb-status" data-status={s}>
      {statusLabel[s]}
    </span>
  )
}

function ReportDetail({
  item,
  lab,
  pending,
  act,
  openThread,
}: {
  item: FeedbackItem
  lab: { id: string; watch: boolean } | null
  pending: string
  act: (name: string, work: () => Promise<unknown>) => Promise<void>
  openThread: () => void
}) {
  const { v } = useRoom()
  const [reply, setReply] = useState('')
  const [images, setImages] = useState<string[]>([])
  useEffect(() => {
    let live = true
    Promise.all(
      Array.from({ length: item.images }, (_, n) =>
        call('feedbackImage', { id: item.id, n }).catch(() => ''),
      ),
    ).then((list) => live && setImages(list.filter(Boolean)))
    return () => {
      live = false
    }
  }, [item.id, item.images])
  const labThread =
    v.project?.id === item.lab ? v.project?.threads.find((t) => t.id === item.thread) : undefined
  const answer = labThread?.messages.findLast((m) => m.role === 'agent')?.text
  const isClosed = closed.has(item.status)
  const c = item.context
  return (
    <article className="fb-detail">
      <div className="flex">
        <h3 className="grow">
          {kindLabel(item.kind)} {ref(item.id)}
        </h3>
        <Status s={item.status} />
      </div>
      <small className="muted">
        {when(item.created)} · {priorityLabel[item.priority]} priority{item.blocking ? ' · blocking' : ''}
        {item.outcome ? ' · Lab says: ' + item.outcome : ''}
      </small>
      <p className="fb-message">{item.message}</p>
      {c.element && (
        <p className="fb-meta">
          <MousePointerClick size={13} /> {elementSummary(c.element)}
        </p>
      )}
      {(c.tab || c.panel || c.dialog) && (
        <p className="fb-meta">
          Sent from{' '}
          {[
            c.dialog && 'the ' + c.dialog + ' dialog',
            c.panel && 'the ' + c.panel + ' panel',
            c.tab && 'the ' + c.tab + ' tab',
          ]
            .filter(Boolean)
            .join(', ')}
          {c.version ? ' · Vector ' + c.version : ''}
        </p>
      )}
      {images.length > 0 && (
        <div className="fb-shots">
          {images.map((src, i) => (
            <a key={i} href={src} target="_blank" rel="noreferrer">
              <img src={src} alt={'Screenshot ' + (i + 1)} />
            </a>
          ))}
        </div>
      )}
      {answer && (
        <div className="fb-answer">
          <strong>
            <FlaskConical size={13} /> Vector Lab
          </strong>
          <p>{answer.length > 1200 ? answer.slice(0, 1200) + '…' : answer}</p>
        </div>
      )}
      <div className="actions fb-actions">
        {item.thread && (
          <button className="secondary" onClick={openThread}>
            Open investigation
          </button>
        )}
        {lab && !item.thread && !isClosed && (
          <button
            className="primary"
            disabled={!!pending}
            onClick={() => act('investigate', () => call('feedbackInvestigate', { id: item.id }))}
          >
            {pending === 'investigate' && <LoaderCircle size={14} className="loader" />}
            Investigate now
          </button>
        )}
        {!isClosed ? (
          <>
            <button
              className="secondary"
              disabled={!!pending}
              onClick={() =>
                act('resolve', () => call('feedbackStatus', { id: item.id, status: 'resolved' }))
              }
            >
              Mark resolved
            </button>
            <button
              className="secondary"
              disabled={!!pending}
              onClick={() =>
                act('decline', () => call('feedbackStatus', { id: item.id, status: 'declined' }))
              }
            >
              Dismiss
            </button>
          </>
        ) : (
          <button
            className="secondary"
            disabled={!!pending}
            onClick={() => act('reopen', () => call('feedbackStatus', { id: item.id, status: 'new' }))}
          >
            Reopen
          </button>
        )}
      </div>
      {item.thread && item.lab && !isClosed && item.status !== 'investigating' && (
        <form
          className="fb-reply"
          onSubmit={(e) => {
            e.preventDefault()
            if (!reply.trim()) return
            void act('reply', () =>
              call('send', { project: item.lab, thread: item.thread, text: reply.trim() }).then(() =>
                setReply(''),
              ),
            )
          }}
        >
          <textarea
            aria-label="Reply to Vector Lab"
            rows={2}
            placeholder={item.status === 'needs_info' ? 'Answer the Lab’s question…' : 'Reply to the Lab…'}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
          />
          <button className="primary" disabled={!!pending || !reply.trim()}>
            {pending === 'reply' && <LoaderCircle size={14} className="loader" />}
            Reply
          </button>
        </form>
      )}
    </article>
  )
}
