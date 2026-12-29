import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import {
  ArrowUp,
  Box as BoxIcon,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleHelp,
  CircleAlert,
  GraduationCap,
  ShieldCheck,
  LoaderCircle,
  MessageCircle,
  Mic,
  Network,
  Play,
  Plus,
  Square,
  Navigation,
  Users,
  X,
} from 'lucide-react'
import { selectionLabel, selectionText, useCadSelection } from './panels/cad/selection.js'
import {
  modeLabels,
  modes,
  modeHelp,
  resumePoint,
  type Approval,
  type Thread,
  type Message,
} from './shared.js'
import { effectiveMode, permitted, authorizedFolder } from './permissions.js'
import { call, errorText, FileCard, IconBtn, ModelIcon, useRoom, when } from './ui-base.js'
import { ErrorNote } from './ui-kit.js'
import { useDictation } from './dictation/useDictation.js'
import { insertAt } from './dictation/state.js'
import { teachThis } from './learn/teach.js'

// Allow or deny a request where it was raised: on the thread card in the
// coordinator chat and at the bottom of the waiting thread.
function ApprovalActions({ approval, detail = false }: { approval: Approval; detail?: boolean }) {
  const { notice } = useRoom()
  const [busy, setBusy] = useState('')
  const decide = async (decision: string) => {
    setBusy(decision)
    try {
      await call('approve', { id: approval.id, decision })
    } catch {
      notice('Could not send your decision. Try again.')
    } finally {
      setBusy('')
    }
  }
  return (
    <div className="approval">
      {detail && (
        <>
          <strong>{approval.title}</strong>
          {approval.detail && <pre className="mono">{approval.detail}</pre>}
        </>
      )}
      <div className="approval-actions">
        {['deny', ...(approval.save ? ['save'] : []), 'allow'].map((decision) => (
          <button
            key={decision}
            className={decision === 'allow' ? 'primary' : 'secondary'}
            disabled={!!busy}
            onClick={() => decide(decision)}
          >
            {decision === 'deny' ? 'Deny' : decision === 'save' ? approval.save : 'Allow once'}
          </button>
        ))}
      </div>
    </div>
  )
}

// A running command's output: a short box that follows the newest lines.
// Only the end is kept, so a noisy command can't flood the chat.
function CommandOutput({ text }: { text: string }) {
  const box = useRef<HTMLPreElement>(null)
  const start = text.length - 8000,
    cut = start > 0 ? text.indexOf('\n', start) : -1
  const shown = start > 0 ? '…\n' + text.slice(cut < 0 ? start : cut + 1) : text
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [shown])
  return (
    <div className="command-live">
      <small className="dim">Command output</small>
      <pre ref={box} className="mono">
        {shown}
      </pre>
    </div>
  )
}

function ThreadCard({ thread }: { thread: Thread }) {
  const { v, go } = useRoom()
  const approval = v.approvals.find((a) => a.thread === thread.id)
  const question = thread.state === 'Needs reply'
  const status = approval ? 'Needs approval' : thread.state === 'Idle' ? 'Done' : thread.state
  const Icon = approval
    ? ShieldCheck
    : question
      ? CircleHelp
      : status === 'Working'
        ? LoaderCircle
        : status === 'Done'
          ? CheckCircle2
          : CircleAlert
  const model = v.models.find((m) => m.id === thread.model)
  const preview =
    approval?.title ||
    (thread.question ? 'Asking the coordinator: ' + thread.question : undefined) ||
    (question || status === 'Paused' ? thread.messages.at(-1)?.text : undefined) ||
    (status === 'Working' ? thread.note : undefined)
  return (
    <div className="thread-card" data-status={status}>
      <div className="thread-info" role="status" aria-atomic="true">
        <div className="flex">
          <ModelIcon m={model} />
          <strong>{thread.title}</strong>
        </div>
        <div className="thread-meta">
          <span>
            <Icon size={13} className={status === 'Working' ? 'loader' : ''} />
            {status}
          </span>
          {model?.label || thread.model}
        </div>
      </div>
      {preview && <div className="thread-preview">{preview}</div>}
      {approval?.detail && <pre className="mono approval-detail">{approval.detail}</pre>}
      {approval && <ApprovalActions approval={approval} />}
      <div className="thread-links">
        <button aria-label={'Open thread · ' + thread.title} onClick={() => go('Threads', thread.id)}>
          {question ? 'Reply' : 'Open thread'}
          <ChevronRight size={14} />
        </button>
      </div>
    </div>
  )
}

function Entry({ m, title }: { m: Message; title: string }) {
  const { v, p, go, notice } = useRoom()
  const mdl = v.models.find((x) => x.id === m.model),
    thread = p.threads.find((t) => t.id === m.thread)
  const copyLink = async (href: string) => {
    await navigator.clipboard.writeText(href)
    notice('Link copied')
  }
  return (
    <div className={'entry ' + m.role} title={when(m.at)}>
      {m.image && <img src={m.image} alt="Attached" />}
      {m.role === 'tool' ? (
        <details>
          <summary className="cut" title="Show tool result">
            › &nbsp;{m.text.split('\n')[0]?.slice(0, 130) || 'Tool result'}
          </summary>
          <pre>{m.text}</pre>
        </details>
      ) : m.role === 'agent' ? (
        <>
          {m.model && (
            <div className="stamp flex">
              <ModelIcon m={mdl} />
              {mdl?.label || m.model}
            </div>
          )}
          <div className="prose">
            <Markdown
              remarkPlugins={[gfm]}
              components={{
                a: ({ href, children }) => (
                  <a
                    role="button"
                    tabIndex={0}
                    title={'Copy link · ' + href}
                    onClick={() => href && copyLink(href)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && href) void copyLink(href)
                    }}
                  >
                    {children}
                  </a>
                ),
                img: ({ alt }) => <i>{alt || 'Image'}</i>,
              }}
            >
              {m.text}
            </Markdown>
          </div>
          {m.id !== 'live' && (
            <button
              className="teach-this"
              title="Start a lesson about this reply in Learn"
              onClick={() => teachThis({ text: m.text, label: 'From ' + title })}
            >
              <GraduationCap size={14} />
              Teach me this
            </button>
          )}
        </>
      ) : m.role === 'handoff' && thread ? (
        thread === p.threads[0] ? (
          <button className="backlink" onClick={() => go('Threads', thread.id)}>
            From coordinator <ChevronRight size={14} />
          </button>
        ) : (
          <ThreadCard thread={thread} />
        )
      ) : m.role === 'notice' && m.text === 'Restricted path' ? (
        'Restricted path · Vector rejected the path in this earlier run. The project root (.) is now supported.'
      ) : m.steered ? (
        <>
          <small className="steer-stamp">
            <Navigation size={11} /> Sent while working
          </small>
          {m.text}
        </>
      ) : (
        m.text
      )}
      {m.file && (
        <div>
          <FileCard file={m.file} />
        </div>
      )}
    </div>
  )
}

const drafts = new Map<string, { text: string; image?: string }>()
function ChatMode({ t }: { t: Thread }) {
  const { p, v } = useRoom()
  const mode = effectiveMode(p, t)
  const model = v.models.find((m) => m.id === t.model)
  const note = !model
    ? 'Model unavailable'
    : !model.tools
      ? 'No model tools'
      : mode === 'plan'
        ? 'Read only'
        : mode === 'manual'
          ? 'Review edits'
          : !authorizedFolder(p, t)
            ? 'Folder approval required'
            : mode === 'full'
              ? 'Elevated'
              : ''
  const inherited = t.mode && t.mode !== mode
  return (
    <div className="chat-mode" data-mode={mode}>
      <select
        aria-label="Chat permissions"
        value={mode}
        title={modeHelp[mode]}
        onChange={async (e) => {
          const next = e.target.value
          if (
            next === 'full' &&
            !window.confirm(
              'Enable Full Access for this chat and its delegated work? Agents can change project files, run commands as your account, use the signed-in browser and desktop, and update memory without asking. Results can be shared with the selected models. Restricted paths stay blocked.',
            )
          )
            return
          await call('chatMode', { project: p.id, thread: t.id, mode: next, confirmed: next === 'full' })
        }}
      >
        {modes.map((m) => (
          <option key={m} value={m} disabled={!permitted(p, t, m)} title={modeHelp[m]}>
            {modeLabels[m]}
          </option>
        ))}
      </select>
      {(note || inherited) && <small>{inherited ? 'Limited by coordinator' : note}</small>}
    </div>
  )
}
export function Chat({ t, lead = false }: { t: Thread; lead?: boolean }) {
  const { v, p, dialog, stream, notice } = useRoom()
  const [draft, set] = useState(drafts.get(t.id) || { text: '', image: undefined as string | undefined })
  const [submitting, busy] = useState(false)
  // What the person has selected in the CAD panel goes along with the message.
  const picked = useCadSelection(p.id)
  const [dropped, setDropped] = useState<typeof picked>()
  const selection = picked === dropped ? undefined : picked
  const words = () => draft.text.trim() + (selection ? '\n\n' + selectionText(selection) : '')
  const change = (delta: Partial<typeof draft>) => {
    const d = { ...draft, ...delta }
    drafts.set(t.id, d)
    set(d)
  }
  const input = useRef<HTMLTextAreaElement>(null),
    scroll = useRef<HTMLDivElement>(null),
    stick = useRef(true)
  // Voice dictation: desktop window only (the web client has no onPanel).
  const desktop = !!window.room.onPanel
  const dictation = useDictation(p.id, (words) => {
    // The draft may have changed while transcribing: insert into the latest.
    const latest = drafts.get(t.id) || draft
    const el = input.current
    const at = el ? [el.selectionStart, el.selectionEnd] : [latest.text.length, latest.text.length]
    const next = insertAt(latest.text, at[0], at[1], words)
    const d = { ...latest, text: next.text }
    drafts.set(t.id, d)
    set(d)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(next.caret, next.caret)
    })
  })
  const mic = dictation.state.phase
  const model = v.models.find((m) => m.id === t.model)
  const active = v.active.includes(t.id),
    live = active && stream[t.id],
    output = active && stream['out:' + t.id]
  const pending = v.approvals.filter((a) => a.thread === t.id)
  const paused = resumePoint(t)
  const activity = lead ? p.threads.map((thread) => thread.state + thread.messages.length).join() : null
  useLayoutEffect(() => {
    const s = scroll.current
    if (stick.current && s) s.scrollTop = s.scrollHeight
  }, [t.messages.length, t.state, live, output, activity, pending.length])
  useLayoutEffect(() => {
    const el = input.current
    if (el) {
      el.style.height = 'auto'
      el.style.height = el.scrollHeight + 'px'
    }
  }, [draft.text])
  // While the thread works, a message steers it instead of waiting: the agent
  // reads it after its current step.
  const steer = async () => {
    if (!draft.text.trim() || submitting) return
    busy(true)
    try {
      await call('steer', { project: p.id, thread: t.id, text: words() })
      change({ text: '', image: undefined })
    } catch (err) {
      notice(errorText(err))
    } finally {
      busy(false)
      input.current?.focus()
    }
  }
  const send = async () => {
    if (active) return steer()
    if (!draft.text.trim() || submitting) return
    const imported = !!t.imported && !t.imported.continued
    if (
      imported &&
      !window.confirm(
        'Continue with ' +
          (model?.label || t.model) +
          '? Vector will include recent messages from this imported chat and the current project instructions. The original chat stays unchanged.',
      )
    )
      return
    busy(true)
    try {
      stick.current = true
      await call('send', {
        project: p.id,
        thread: t.id,
        text: words(),
        image: draft.image,
        confirmed: imported,
      })
      change({ text: '', image: undefined })
    } finally {
      busy(false)
      input.current?.focus()
    }
  }
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void send()
    }
  }
  const attach = async () => {
    const image = await call('attach')
    if (image) change({ image })
  }
  return (
    <div className="chat">
      <div
        ref={scroll}
        className="y-scroll"
        onScroll={(e) => {
          const s = e.currentTarget
          stick.current = s.scrollHeight - s.clientHeight - s.scrollTop < 90
        }}
      >
        {!t.messages.length && !active ? (
          <div className="blank">
            {lead ? (
              <Network className="brand" size={33} strokeWidth={1.6} />
            ) : (
              <MessageCircle className="brand" size={30} />
            )}
            <h2>{lead ? (p.lab ? 'Vector Lab' : 'What are we working on?') : t.title}</h2>
            <p>
              {lead
                ? p.lab
                  ? 'Captured errors and feedback reports arrive as cards on the Board tab.'
                  : p.auto
                    ? 'Describe your goal. The coordinator can split work across the models on your team.'
                    : 'Ask your coordinator a question or set up a team to work in parallel.'
                : 'Work directly with this agent. Each thread has its own conversation.'}
            </p>
            {lead && p.lab && (
              <button className="secondary" onClick={() => dialog('notes', 'instructions')}>
                Maintenance prompt
              </button>
            )}
            {lead && !p.lab && (
              <div className="options">
                <button className="secondary" onClick={() => dialog('team')}>
                  <Users size={15} />
                  {p.auto ? 'Manage team' : 'Set up team'}
                </button>
                <button className="secondary" onClick={() => dialog('team', 'demo')}>
                  <Play size={14} />
                  Try offline demo
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="reading">
            {t.tasks.length > 0 && !t.messages.some((m) => m.role === 'handoff') && (
              <div className="taskbox">
                {t.tasks.map((s, i) => (
                  <div key={i} className="flex">
                    {t.state === 'Idle' ? <CheckCircle2 size={15} /> : <Circle size={14} />}
                    {s}
                  </div>
                ))}
              </div>
            )}
            {t.messages.map((m) => (
              <Entry key={m.id} m={m} title={t.title} />
            ))}
            {live && (
              <Entry
                m={{ role: 'agent', model: t.model, id: 'live', at: Date.now(), text: live }}
                title={t.title}
              />
            )}
            {output && <CommandOutput text={output} />}
            {pending.map((a) => (
              <ApprovalActions key={a.id} approval={a} detail />
            ))}
            {active && !pending.length && (
              <div className="flex dim">
                <LoaderCircle className="loader" size={15} />
                {t.state === 'Waiting on you' ? 'Waiting for approval' : 'Working…'}
              </div>
            )}
            {paused && !active && (
              <button
                className="secondary"
                disabled={submitting || !model}
                onClick={async () => {
                  busy(true)
                  try {
                    await call('resume', { project: p.id, thread: t.id, checkpoint: paused })
                    stick.current = true
                  } finally {
                    busy(false)
                  }
                }}
              >
                <Play size={14} />
                Continue
              </button>
            )}
            {t.state === 'Interrupted' && !paused && !active && (
              <div className="flex dim">
                Interrupted
                <button
                  className="secondary"
                  onClick={() => {
                    change({
                      text: 'Continue from the last completed step. Check current state before repeating any actions.',
                    })
                    input.current?.focus()
                  }}
                >
                  Draft follow-up
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="composer">
        {t.imported && !t.imported.continued && (
          <small className="dim">
            Imported from {t.imported.provider === 'codex' ? 'Codex' : 'Claude'} · Reply to continue in Vector
          </small>
        )}
        {draft.image && (
          <div className="attached flex">
            <img src={draft.image} alt="Image attachment" />
            <small>Image attached</small>
            <IconBtn title="Remove image" onClick={() => change({ image: undefined })}>
              <X size={14} />
            </IconBtn>
          </div>
        )}
        {selection && (
          <div className="attached flex">
            <BoxIcon size={14} />
            <small className="grow cut" title={selection.file}>
              Selected in CAD: {selectionLabel(selection)}
            </small>
            <IconBtn title="Leave the selection out" onClick={() => setDropped(picked)}>
              <X size={14} />
            </IconBtn>
          </div>
        )}
        {active && !!t.steering?.length && (
          <div className="steer-queue" role="status">
            <Navigation size={13} />
            <span className="grow">
              {t.steering.length === 1 ? 'Your message is' : t.steering.length + ' messages are'} waiting for
              the agent's next step: <q className="cut">{t.steering.at(-1)}</q>
            </span>
          </div>
        )}
        {desktop && dictation.state.phase === 'error' && <ErrorNote>{dictation.state.message}</ErrorNote>}
        {desktop && (mic === 'recording' || mic === 'transcribing') && (
          <small className="dictation-status" role="status">
            {mic === 'recording' ? 'Recording. Click the mic again to stop.' : 'Transcribing…'}
          </small>
        )}
        <div className="inputbox">
          <IconBtn
            title={model?.vision ? 'Attach an image' : 'Select a vision model to attach an image'}
            disabled={!model?.vision || submitting}
            onClick={attach}
          >
            <Plus size={19} />
          </IconBtn>
          {desktop && (
            <button
              className={'ico mic' + (mic === 'recording' ? ' recording' : '')}
              title={
                mic === 'recording'
                  ? 'Stop recording'
                  : mic === 'transcribing'
                    ? 'Transcribing…'
                    : 'Dictate a message'
              }
              aria-label={mic === 'recording' ? 'Stop recording' : 'Dictate a message'}
              aria-pressed={mic === 'recording'}
              disabled={submitting || mic === 'starting' || mic === 'transcribing'}
              onClick={dictation.press}
            >
              {mic === 'starting' || mic === 'transcribing' ? (
                <LoaderCircle size={16} className="loader" />
              ) : (
                <Mic size={16} />
              )}
            </button>
          )}
          <textarea
            aria-label={lead ? 'Coordinator message' : 'Thread message'}
            ref={input}
            rows={1}
            value={draft.text}
            onKeyDown={key}
            disabled={submitting}
            placeholder={
              active
                ? 'Steer: tell the agent something while it works…'
                : lead
                  ? 'Ask a question or start a task…'
                  : 'Reply in thread'
            }
            onChange={(e) => change({ text: e.target.value })}
          />
          {active && draft.text.trim() ? (
            <button
              title="Steer (Enter)"
              aria-label="Steer"
              className="ico send"
              onClick={steer}
              disabled={submitting || !!draft.image}
            >
              <Navigation size={16} />
            </button>
          ) : active ? (
            <button
              title="Stop"
              aria-label="Stop"
              className="ico send"
              onClick={() => call('stop', { thread: t.id })}
            >
              <Square size={13} fill="currentColor" />
            </button>
          ) : (
            <button
              title="Send"
              aria-label="Send"
              className="ico send"
              onClick={send}
              disabled={submitting || !draft.text.trim() || (!!draft.image && !model?.vision)}
            >
              <ArrowUp size={18} />
            </button>
          )}
        </div>
        <div className="flex options">
          {lead ? (
            <button onClick={() => dialog('team')}>
              <Users size={14} />
              {p.auto ? (t.model === 'demo' ? 'Demo team' : 'Team · ' + p.team.length) : 'Solo'}
            </button>
          ) : (
            <span className="grow" />
          )}
          <ChatMode t={t} />
          <button title="Change model" disabled={active} onClick={() => dialog('models', t.id)}>
            <ModelIcon m={model} />
            <span className="cut">{model?.label || t.model}</span>
            <ChevronDown size={13} />
          </button>
        </div>
      </div>
    </div>
  )
}

export function Threads() {
  const { v, p, go, dialog } = useRoom()
  return (
    <div className="y-scroll">
      <section className="view-inner">
        <div className="flex">
          <h2 className="grow">Threads</h2>
          <button className="secondary" onClick={() => dialog('newThread')}>
            <Plus size={16} />
            New thread
          </button>
        </div>
        {p.threads.length === 1 && (
          <div className="blank" style={{ minHeight: '36vh' }}>
            <MessageCircle size={25} strokeWidth={1.6} />
            <h3>No threads yet</h3>
            <p>Start a separate conversation here or let your coordinator assign work to the team.</p>
          </div>
        )}
        {['Waiting on you', 'Needs reply', 'Paused', 'Working', 'Interrupted', 'Idle'].map((state) => {
          const rows = p.threads
            .slice(1)
            .filter((t) => t.state === state)
            .reverse()
          return !rows.length ? null : (
            <details className="section" open key={state}>
              <summary>
                {state} · {rows.length}
              </summary>
              {rows.map((t) => (
                <button key={t.id} className="threadrow flex" onClick={() => go('Threads', t.id)}>
                  <ModelIcon m={v.models.find((m) => m.id === t.model)} />
                  <span className="grow cut">
                    <span>{t.title}</span>
                    {t.imported && !t.imported.continued && (
                      <span style={{ marginLeft: 8 }} className="tag">
                        Imported
                      </span>
                    )}
                    <small className="cut">
                      {t.messages.at(-1)?.text || v.models.find((m) => m.id === t.model)?.label || t.model}
                    </small>
                  </span>
                  {t.state === 'Working' ? (
                    <LoaderCircle size={16} className="loader" />
                  ) : t.state === 'Waiting on you' || t.state === 'Needs reply' ? (
                    <span className="badge">!</span>
                  ) : (
                    <small>{t.messages.length ? when(t.messages.at(-1)!.at) : ''}</small>
                  )}
                  <ChevronRight size={15} color="#999" />
                </button>
              ))}
            </details>
          )
        })}
      </section>
    </div>
  )
}
