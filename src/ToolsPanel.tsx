import { desktop } from './panels/context.js'
import { useEffect, useState } from 'react'
import {
  Globe,
  MonitorPause,
  RefreshCw,
  Play,
  Square,
  Terminal,
  Server,
  Trash2,
  X,
  ArrowRight,
} from 'lucide-react'
import type { Project, View } from './shared.js'
import { SchedulePanel } from './SchedulePanel.js'
import { BoardPanel } from './BoardPanel.js'
import { Environments } from './EnvironmentPanel.js'
import { call, errorText } from './ui-base.js'
import './tools.css'

type Props = {
  project: Project
  view: View
  tab: 'Browser' | 'Terminal' | 'Servers' | 'Scheduled' | 'Desktop' | 'Environments' | 'Board'
}
type Output = { text: string; image?: string; busy?: boolean; error?: boolean }
const cache = new Map<string, Output>()
const watches = new Set<() => void>()
function update(key: string, next: Output) {
  cache.set(key, next)
  watches.forEach((w) => w())
}
const lastURL = new Map<string, string>()
export function ToolsPanel(props: Props) {
  if (props.tab === 'Environments') return <Environments project={props.project} view={props.view} />
  if (props.tab === 'Desktop') return <Windows key={props.project.id} project={props.project} />
  if (props.tab === 'Scheduled') return <SchedulePanel project={props.project} view={props.view} />
  if (props.tab === 'Board') return <BoardPanel project={props.project} view={props.view} />
  return <Session key={props.project.id + props.tab} {...props} />
}
function Windows({ project }: { project: Project }) {
  type Target = { title: string; id: string; app: string }
  const [list, update] = useState<Target[]>([])
  const [chosen, set] = useState<Target>()
  const [err, setErr] = useState('')
  const refresh = async () => {
    setErr('')
    try {
      set(await call('sharedWindow', { project: project.id }))
      if (desktop) update(await call('windows', { project: project.id }))
    } catch (e) {
      setErr(errorText(e))
    }
  }
  useEffect(() => {
    void refresh()
  }, [project.id])
  const share = async (id: string) => {
    await call('shareWindow', { project: project.id, id })
    await refresh()
  }
  return (
    <section className="vector-tools">
      <h2>
        <MonitorPause />
        Desktop
      </h2>
      <p>
        Choose a window for this project. Vector can read accessible text, press buttons, and replace editable
        fields when Windows exposes those controls. You review each snapshot and action first.
      </p>
      <p>Sharing one window replaces the previous selection. Sharing ends when Vector closes.</p>
      {chosen && (
        <div className="boxed">
          <h3>{chosen.title}</h3>
          {desktop && (
            <button className="secondary" onClick={() => share('')}>
              Stop sharing
            </button>
          )}
        </div>
      )}
      {!desktop ? (
        <p>Choose a window or stop sharing on the desktop PC.</p>
      ) : (
        <>
          <h3>Available windows</h3>
          <p>
            Open Notepad, Calculator, Paint, or WordPad and refresh. Minimized or packaged apps may expose
            fewer controls.
          </p>
          <button className="secondary" onClick={refresh}>
            <RefreshCw size={15} />
            Refresh windows
          </button>
          {err && <p className="vt-err">{err}</p>}
          {list.map((w) => (
            <div key={w.id} className="vt-grant">
              <button onClick={() => share(w.id)} disabled={w.id === chosen?.id}>
                {w.title}
              </button>
              <small>{w.id === chosen?.id ? 'Shared' : 'Select'}</small>
            </div>
          ))}
        </>
      )}
    </section>
  )
}
function Session({ project: p, view, tab }: Props) {
  const ssh = tab === 'Servers',
    web = tab === 'Browser'
  const key = p.id + tab
  const [chosen, setHost] = useState(p.hosts[0] || '')
  const host = ssh && p.hosts.includes(chosen) ? chosen : ssh ? p.hosts[0] || '' : ''
  const [value, set] = useState(web ? lastURL.get(key) || '' : '')
  const [remember, save] = useState(false)
  const [error, warn] = useState('')
  const [, render] = useState(0)
  useEffect(() => {
    const tick = () => render((n) => n + 1)
    watches.add(tick)
    return () => {
      watches.delete(tick)
    }
  }, [])
  const result = cache.get(key)
  const invoke = async (op: string, d: Record<string, unknown>) => {
    try {
      warn('')
      await call(op, { project: p.id, ...d })
    } catch (e) {
      warn(errorText(e))
    }
  }
  const run = async (action = 'open') => {
    if (result?.busy) return
    const cmd = value.trim()
    if (!web && (!cmd || (ssh && !host))) return
    const prefix = web ? '' : (host || 'PS') + ' › ' + cmd + '\n'
    update(key, { text: prefix, busy: true })
    const stop = window.room.subscribe((e) => {
      if (e?.thread === 'tool:' + p.id && !web)
        update(key, { text: (cache.get(key)?.text || '') + e.text, busy: true })
    })
    try {
      if (web) {
        const url = /^https?:\/\//i.test(cmd) ? cmd : 'https://' + cmd
        const answer = await call('browser', { project: p.id, action, value: url })
        if (action === 'open') lastURL.set(key, url)
        update(key, answer)
      } else {
        const text = await call('terminal', { project: p.id, cmd, host, remember })
        update(key, { text: prefix + text })
        save(false)
      }
    } catch (e) {
      update(key, { text: prefix + errorText(e), error: true })
    } finally {
      stop()
    }
  }
  const available = [...new Set([...view.hosts, ...p.hosts])]
  const grants = p.grants.filter((g) => g.host === host && (!ssh || host))
  return (
    <section className="vector-tools">
      <h2>
        {web ? <Globe /> : ssh ? <Server /> : <Terminal />}
        {tab}
      </h2>
      <p>
        {web
          ? 'This project has its own browser window and saved sign-ins. Take control before entering private information.'
          : ssh
            ? 'Each run opens a new SSH connection with your existing keys. Only enable trusted hosts with verified host keys.'
            : 'Run a PowerShell command in the project folder. Each run starts a new session under your Windows account.'}
      </p>
      {ssh && (
        <div className="vt-hosts">
          <h3>Enabled for this project</h3>
          {!available.length ? (
            <p>Add named hosts to your OpenSSH config to get started.</p>
          ) : (
            available.map((h) => (
              <label key={h}>
                <input
                  type="checkbox"
                  checked={p.hosts.includes(h)}
                  onChange={(e) => void invoke('host', { host: h, enabled: e.target.checked })}
                />
                {h}
                {!view.hosts.includes(h) && ' (missing)'}
              </label>
            ))
          )}
          {!!p.hosts.length && (
            <select
              value={host}
              aria-label="Target host"
              onChange={(e) => {
                setHost(e.target.value)
                set('')
                save(false)
              }}
            >
              {p.hosts.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {!web && !ssh && <code>{p.root}</code>}
      {error && <p className="vt-err">{error}</p>}
      {(!ssh || host) && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void run()
            }}
          >
            <input
              aria-label={web ? 'Address' : 'Command'}
              value={value}
              placeholder={web ? 'https://example.org' : ssh ? 'Command on ' + host : 'Get-ChildItem'}
              disabled={result?.busy}
              onChange={(e) => set(e.target.value)}
            />
            {result?.busy ? (
              <button type="button" onClick={() => void invoke('cancelTool', {})}>
                <Square size={14} />
                Stop
              </button>
            ) : (
              <button type="submit" disabled={!value.trim()}>
                {web ? (
                  <>
                    <ArrowRight size={16} />
                    Open
                  </>
                ) : (
                  <>
                    <Play size={14} />
                    Run
                  </>
                )}
              </button>
            )}
          </form>
          {web ? (
            <div className="vt-browser">
              <button onClick={() => run('snapshot')}>
                <RefreshCw size={14} />
                Snapshot
              </button>
              <button onClick={() => run('pause')}>
                <MonitorPause size={15} />
                Take control
              </button>
              <button onClick={() => run('resume')}>
                <Play size={14} />
                Resume
              </button>
              <button onClick={() => run('close')}>
                <X size={16} />
                Close browser
              </button>
            </div>
          ) : (
            <label>
              <input type="checkbox" checked={remember} onChange={(e) => save(e.target.checked)} />
              Save for agents to run without asking
            </label>
          )}
          {result?.image && <img src={result.image} alt="Browser snapshot" />}
          {result && (
            <pre className={result.error ? 'vt-err' : ''}>
              {result.text}
              {result.busy && ' ▌'}
            </pre>
          )}
          {!web && !!grants.length && (
            <>
              <h3>Saved commands</h3>
              {grants.map((g) => (
                <div key={g.cmd} className="vt-grant">
                  <button onClick={() => set(g.cmd)}>{g.cmd}</button>
                  <small>
                    {g.providers.length
                      ? 'Output shared with ' + g.providers.join(', ')
                      : 'Ask before sharing'}
                  </small>
                  <button title="Revoke permission" onClick={() => void invoke('revoke', g)}>
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
            </>
          )}
        </>
      )}
    </section>
  )
}
