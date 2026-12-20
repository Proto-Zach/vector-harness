/// <reference types="vite/client" />
import { useId, useState } from 'react'
import { Bug, ChevronDown, LoaderCircle, Search } from 'lucide-react'
import { call, errorText, useRoom, when } from './ui-base.js'
import './lab.css'

export function Lab() {
  const { v, p, notice, dialog } = useRoom()
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState<string>()
  const body = useId()
  const incidents = v.incidents
  if (!incidents) return null

  async function run(action: 'investigate' | 'resolveIncident' | 'settings', id?: number) {
    if (pending) return
    setPending(action + (id ?? ''))
    try {
      if (action === 'settings') {
        await call('settings', { project: p.id, patch: { watch: !p.watch } })
      } else {
        await call(action, { project: p.id, id })
      }
    } catch (error) {
      notice(errorText(error))
    } finally {
      setPending(undefined)
    }
  }

  return (
    <section className="lab" aria-label="Bug inbox">
      <button
        className="lab-heading"
        aria-controls={body}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Bug size={15} />
        Bug inbox
        <span className="lab-count">{incidents.length + (v.feedback?.queued ?? 0)}</span>
        <span className="lab-status" data-active={!!p.watch}>
          {p.watch ? 'Auto on' : 'Auto paused'}
        </span>
        <ChevronDown size={14} />
      </button>
      <div className="lab-body" id={body} hidden={!open}>
        <button
          className="lab-switch"
          role="switch"
          aria-checked={!!p.watch}
          aria-describedby={body + '-help'}
          disabled={!!pending}
          onClick={() => run('settings')}
        >
          Auto-investigate
          <span aria-hidden="true" />
        </button>
        <p id={body + '-help'}>
          Uses your plan to open one thread per new issue. The report shares only the error category and
          excludes private chats. Normal project approvals apply.
        </p>
        {!!v.feedback?.open && (
          <article>
            <div className="lab-label">
              <strong>Reports from you</strong>
              <span>×{v.feedback.open.toLocaleString()}</span>
            </div>
            <small>
              {v.feedback.queued
                ? v.feedback.queued + ' waiting · reports go before captured errors'
                : 'All picked up'}
            </small>
            <div className="lab-actions">
              <button onClick={() => dialog('feedback')}>Your reports</button>
            </div>
          </article>
        )}
        {!incidents.length && <div className="lab-empty">Listening for errors</div>}
        {incidents.map((incident) => (
          <article key={incident.id}>
            <div className="lab-label">
              <strong>{incident.kind}</strong>
              <span>×{incident.count.toLocaleString()}</span>
            </div>
            <small>
              {incident.area} · {incident.source} · {when(incident.last)}
            </small>
            <div className="lab-actions">
              <button disabled={!!pending} onClick={() => run('investigate', incident.id)}>
                {pending === 'investigate' + incident.id ? (
                  <LoaderCircle size={14} className="loader" />
                ) : (
                  <Search size={14} />
                )}
                Investigate
              </button>
              <button disabled={!!pending} onClick={() => run('resolveIncident', incident.id)}>
                Dismiss
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}
