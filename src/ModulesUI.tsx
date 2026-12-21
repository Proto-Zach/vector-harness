// The first-run setup wizard and Settings > Modules.
//
// Modules are the optional tools (catalog.ts). The wizard asks which ones to
// turn on and which engines to download now; Settings > Modules turns them on
// or off later and downloads or deletes engines.

import { useEffect, useState } from 'react'
import { Check, CircleAlert, Download, LoaderCircle, Mic, Puzzle, Trash2 } from 'lucide-react'
import { panelKind } from './panels/registry.js'
import { type ModuleId, type ModuleInfo, type ModuleState } from './modules/catalog.js'
import { availableModules, changeModules, megabytes, useModules } from './modules/client.js'
import { errorText, Logo } from './ui-base.js'
import { APP_NAME } from './brand.js'
import './modules.css'

function ModuleIcon({ m }: { m: ModuleInfo }) {
  const Icon = m.id === 'dictation' ? Mic : (panelKind(m.panels[0])?.icon ?? Puzzle)
  return (
    <span className="module-icon">
      <Icon size={18} />
    </span>
  )
}

function EngineLine({ m, s, onError }: { m: ModuleInfo; s?: ModuleState; onError: (e: string) => void }) {
  const e = s?.engine
  if (!m.engine || !e) return null
  const act = (op: string) => changeModules(op, { module: m.id }).catch((x) => onError(errorText(x)))
  return (
    <div className="module-engine">
      <div className="flex">
        <span className="grow">
          {m.engine.label} · about {megabytes(m.engine.megabytes)}
        </span>
        {e.busy ? (
          <span className="module-status">
            <LoaderCircle size={14} className="spin" />
            {e.progress !== undefined ? Math.round(e.progress * 100) + '%' : 'Installing'}
          </span>
        ) : e.installed && e.external ? (
          <span className="module-status ok">
            <Check size={14} />
            Found on this PC
          </span>
        ) : e.installed ? (
          <>
            <span className="module-status ok">
              <Check size={14} />
              Installed
            </span>
            <button
              className="secondary small"
              title="Delete the downloaded engine"
              onClick={() => {
                if (window.confirm(`Delete the ${m.engine!.label}? You can download it again later.`))
                  void act('uninstall')
              }}
            >
              <Trash2 size={14} />
              Remove
            </button>
          </>
        ) : (
          <button className="secondary small" onClick={() => void act('install')}>
            <Download size={14} />
            Download
          </button>
        )}
      </div>
      {e.progress !== undefined && e.busy && (
        <div className="module-bar">
          <span style={{ width: Math.round(e.progress * 100) + '%' }} />
        </div>
      )}
      {e.detail && <div className="module-detail">{e.detail}</div>}
      {e.error && !e.busy && (
        <div className="module-error">
          <CircleAlert size={14} />
          <span>{e.error.split('\n').slice(0, 4).join('\n')}</span>
        </div>
      )}
      {m.engine.note && !e.installed && !e.busy && <div className="module-detail">{m.engine.note}</div>}
    </div>
  )
}

// Settings > Modules. In the paired web client it is read-only.
export function ModulesManager({ readOnly = false }: { readOnly?: boolean }) {
  const view = useModules(true)
  const [error, setError] = useState('')
  if (!view) return <p className="desc">Loading…</p>
  const state = new Map(view.modules.map((m) => [m.id, m]))
  return (
    <div className="modules">
      <p className="desc">
        Turn tools on or off. Large engines download only when you ask and can be removed to free space.
        Turning a module off keeps its engine and your files.
      </p>
      {availableModules().map((m) => {
        const s = state.get(m.id)
        return (
          <div key={m.id} className={'module-row' + (s?.enabled ? ' on' : '')}>
            <div className="flex">
              <ModuleIcon m={m} />
              <div className="grow">
                <div className="module-title">{m.title}</div>
                <div className="module-desc">{m.description}</div>
              </div>
              <label className="switch" title={s?.enabled ? 'Turn off' : 'Turn on'}>
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={!!s?.enabled}
                  onChange={(e) =>
                    void changeModules('enable', { module: m.id, on: e.target.checked }).catch((x) =>
                      setError(errorText(x)),
                    )
                  }
                />
                <span />
              </label>
            </div>
            {!readOnly && <EngineLine m={m} s={s} onError={setError} />}
          </div>
        )
      })}
      {error && <p className="panel-error">{error}</p>}
      <UpdateLine version={view.version} packaged={view.packaged} readOnly={readOnly} />
    </div>
  )
}

type UpdateState = {
  enabled: boolean
  status: 'idle' | 'checking' | 'downloading' | 'ready' | 'current' | 'error'
  version?: string
  progress?: number
  error?: string
}

// Version and GitHub update status (src/updater.ts), under the module list.
function UpdateLine({
  version,
  packaged,
  readOnly,
}: {
  version: string
  packaged: boolean
  readOnly: boolean
}) {
  const [u, setU] = useState<UpdateState>()
  useEffect(() => {
    let live = true
    const load = () =>
      window.room
        .call('update', { op: 'state' })
        .then((s: UpdateState) => live && setU(s))
        .catch(() => {})
    void load()
    const timer = setInterval(load, 1500)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [])
  const text = !packaged
    ? 'development checkout, updates off'
    : !u
      ? ''
      : u.status === 'checking'
        ? 'checking for updates…'
        : u.status === 'downloading'
          ? `downloading ${u.version ?? 'update'}${u.progress !== undefined ? ' · ' + Math.round(u.progress * 100) + '%' : ''}`
          : u.status === 'ready'
            ? `${u.version} is ready to install`
            : u.status === 'current'
              ? 'up to date'
              : u.status === 'error'
                ? 'update check failed: ' + u.error
                : ''
  return (
    <div className="module-foot flex">
      <span className="grow">
        {APP_NAME} {version}
        {text && ' · ' + text}
      </span>
      {packaged && !readOnly && u?.status === 'ready' && (
        <button
          className="secondary small"
          onClick={() => void window.room.call('update', { op: 'install' })}
        >
          Restart to update
        </button>
      )}
      {packaged && !readOnly && u && u.status !== 'ready' && u.status !== 'downloading' && (
        <button
          className="secondary small"
          disabled={u.status === 'checking'}
          onClick={() => void window.room.call('update', { op: 'check' }).then(setU)}
        >
          Check for updates
        </button>
      )}
    </div>
  )
}

// Shown on first start. Writes the choice with `finish`, then starts the
// chosen downloads and shows their progress. Downloads keep going after the
// wizard closes.
export function SetupWizard({ onDone }: { onDone: () => void }) {
  const view = useModules()
  const modules = availableModules()
  const [step, setStep] = useState<'welcome' | 'pick' | 'install'>('welcome')
  const [picked, setPicked] = useState<Set<ModuleId> | undefined>()
  const [download, setDownload] = useState<Set<ModuleId>>(new Set())
  const [error, setError] = useState('')
  if (!view) return null
  const chosen = picked ?? new Set(view.modules.filter((m) => m.enabled).map((m) => m.id))
  const state = new Map(view.modules.map((m) => [m.id, m]))
  // Engines that this build can install and that are not there yet.
  const needs = (m: ModuleInfo) =>
    !!m.engine && !!state.get(m.id)?.engine && !state.get(m.id)!.engine!.installed
  const wanted = modules.filter((m) => chosen.has(m.id) && needs(m) && download.has(m.id))
  const total = wanted.reduce((n, m) => n + m.engine!.megabytes, 0)
  const toggle = (id: ModuleId) => {
    const next = new Set(chosen)
    if (next.has(id)) next.delete(id)
    else {
      next.add(id)
      setDownload(new Set(download).add(id))
    }
    setPicked(next)
  }
  const finish = async () => {
    try {
      await changeModules('finish', { enabled: [...chosen] })
      for (const m of wanted) await changeModules('install', { module: m.id })
      if (wanted.length) setStep('install')
      else onDone()
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <div className="wizard">
      <section className="wizard-card" role="dialog" aria-label="Set up Vector" aria-modal="true">
        {step === 'welcome' && (
          <div className="wizard-welcome">
            <span className="wizard-logo">
              <Logo size={44} />
            </span>
            <h1>Welcome to {APP_NAME}</h1>
            <p className="desc">
              {APP_NAME} runs your Claude and Codex agents side by side, with the tools they work in: plots, a
              web browser, 3D CAD, PCB design, a slicer, printer control and more. Pick the tools you want.
              You can add or remove them any time in Settings &gt; Modules.
            </p>
            <button className="primary" onClick={() => setStep('pick')}>
              Choose modules
            </button>
          </div>
        )}
        {step === 'pick' && (
          <>
            <h2>Choose your modules</h2>
            <p className="desc">Chat, threads and project files are always included.</p>
            <div className="wizard-grid">
              {modules.map((m) => {
                const on = chosen.has(m.id)
                return (
                  <div key={m.id} className={'wizard-module' + (on ? ' on' : '')}>
                    <label className="flex">
                      <input type="checkbox" checked={on} onChange={() => toggle(m.id)} />
                      <ModuleIcon m={m} />
                      <span className="grow">
                        <span className="module-title">{m.title}</span>
                        <span className="module-desc">{m.description}</span>
                      </span>
                    </label>
                    {on && m.engine && needs(m) && (
                      <label className="wizard-download flex">
                        <input
                          type="checkbox"
                          checked={download.has(m.id)}
                          onChange={(e) => {
                            const next = new Set(download)
                            if (e.target.checked) next.add(m.id)
                            else next.delete(m.id)
                            setDownload(next)
                          }}
                        />
                        <span>
                          Download the {m.engine.label} now ({megabytes(m.engine.megabytes)})
                          {!download.has(m.id) && ' · or later from Settings > Modules'}
                        </span>
                      </label>
                    )}
                    {on && m.engine && state.get(m.id)?.engine?.installed && (
                      <div className="wizard-download module-status ok">
                        <Check size={14} />
                        {state.get(m.id)?.engine?.external
                          ? state.get(m.id)?.engine?.detail
                          : m.engine.label + ' already installed'}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            {error && <p className="panel-error">{error}</p>}
            <div className="flex wizard-actions">
              <span className="grow desc">
                {total ? `About ${megabytes(total)} to download.` : 'Nothing to download.'}
              </span>
              <button className="secondary" onClick={() => setStep('welcome')}>
                Back
              </button>
              <button className="primary" onClick={() => void finish()}>
                {total ? 'Install' : 'Finish'}
              </button>
            </div>
          </>
        )}
        {step === 'install' && (
          <>
            <h2>Downloading engines</h2>
            <p className="desc">
              You can start using {APP_NAME} now. Downloads continue in the background, and Settings &gt;
              Modules shows their progress.
            </p>
            <div className="modules">
              {wantedOrStarted(modules, state, download, chosen).map((m) => (
                <div key={m.id} className="module-row on">
                  <div className="flex">
                    <ModuleIcon m={m} />
                    <div className="grow module-title">{m.title}</div>
                  </div>
                  <EngineLine m={m} s={state.get(m.id)} onError={setError} />
                </div>
              ))}
            </div>
            {error && <p className="panel-error">{error}</p>}
            <div className="flex wizard-actions">
              <span className="grow" />
              <button className="primary" onClick={onDone}>
                {view.modules.some((m) => m.engine?.busy) ? 'Continue in the background' : 'Open ' + APP_NAME}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  )
}

function wantedOrStarted(
  modules: ModuleInfo[],
  state: Map<ModuleId, ModuleState>,
  download: Set<ModuleId>,
  chosen: Set<ModuleId>,
) {
  return modules.filter(
    (m) => m.engine && chosen.has(m.id) && (download.has(m.id) || state.get(m.id)?.engine?.busy),
  )
}
