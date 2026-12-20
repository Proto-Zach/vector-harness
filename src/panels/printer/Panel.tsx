// Printer panel: one network printer's live status, camera, and controls, plus
// a form to add a printer. Talks to src/services/printer.ts.
import { useEffect, useRef, useState } from 'react'
import {
  Camera,
  CameraOff,
  Lightbulb,
  LightbulbOff,
  Pause,
  Play,
  RefreshCw,
  Send,
  Square,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react'
import type { PanelProps } from '../contract.js'
import type { PrinterState } from './index.js'
import type { PrinterStatus } from '../../printer/printers.js'
import { errorText, IconBtn } from '../../ui-base.js'
import './printer.css'

type FileItem = { file: string; size: number; modified: number }

const STATE_LABEL: Record<string, string> = {
  IDLE: 'Idle',
  PREPARE: 'Preparing',
  RUNNING: 'Printing',
  PAUSE: 'Paused',
  FINISH: 'Finished',
  FAILED: 'Failed',
  SLICING: 'Slicing',
  UNKNOWN: 'Waiting for status',
}
export const stateLabel = (s: string) => STATE_LABEL[s] ?? s

export function duration(minutes?: number) {
  if (minutes === undefined) return ''
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return h ? `${h} h ${m} min` : `${m} min`
}
const size = (n: number) => (n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' kB')

// The status as text, for agents.
export function describe(s: PrinterStatus) {
  const lines = [`${s.name} (${s.model}, ${s.host}): ${s.connected ? 'connected' : 'not connected'}`]
  if (s.error) lines.push('Problem: ' + s.error)
  const m = s.summary
  if (m) {
    let line = 'State: ' + stateLabel(m.state)
    if (m.stage) line += ` (${m.stage})`
    if (m.file) line += `, file ${m.file}`
    lines.push(line)
    if (['RUNNING', 'PAUSE', 'PREPARE'].includes(m.state))
      lines.push(
        `Progress: ${m.percent ?? 0}%, layer ${m.layer ?? '?'} of ${m.layers ?? '?'}, ${duration(m.remainingMinutes)} left`,
      )
    const t = [
      m.nozzle && `nozzle ${m.nozzle.now}/${m.nozzle.target} °C`,
      m.bed && `bed ${m.bed.now}/${m.bed.target} °C`,
      m.chamber !== undefined && `chamber ${m.chamber} °C`,
    ].filter(Boolean)
    if (t.length) lines.push('Temperatures: ' + t.join(', '))
    if (m.speed) lines.push('Speed: ' + m.speed)
    if (m.light !== undefined) lines.push('Light: ' + (m.light ? 'on' : 'off'))
    for (const unit of m.ams ?? [])
      lines.push(
        `AMS ${unit.id}: ` +
          unit.trays.map((t) => `slot ${t.slot} ${t.type || 'empty'}${t.color ? ' ' + t.color : ''}`).join(', '),
      )
    if (m.errors.length) lines.push('Errors: ' + m.errors.join(', '))
  }
  const j = s.job
  if (j)
    lines.push(
      `Last send: ${j.file} -> ${j.remote}, ${j.stage}${j.error ? ': ' + j.error : ''}${j.note ? ' (' + j.note + ')' : ''}`,
    )
  return lines.join('\n')
}

function Setup({ host, onAdded, cancel }: { host: PanelProps['host']; onAdded: (s: PrinterStatus) => void; cancel?: () => void }) {
  const [form, setForm] = useState({ name: '', host: '', serial: '', accessCode: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const field = (key: keyof typeof form, label: string, hint: string, secret = false) => (
    <label className="printer-field">
      <span>{label}</span>
      <input
        type={secret ? 'password' : 'text'}
        value={form[key]}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        placeholder={hint}
      />
    </label>
  )
  return (
    <form
      className="printer-setup"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        setError('')
        try {
          onAdded(await host.service('add', form))
        } catch (err) {
          setError(errorText(err))
        } finally {
          setBusy(false)
        }
      }}
    >
      <h3>Add a printer</h3>
      <p className="printer-help">
        Vector talks to Bambu Lab printers directly over your network. On the printer, open Settings and turn on{' '}
        <b>LAN Only</b> and <b>Developer Mode</b> (needed since the 2025 firmware for Vector to start prints). The
        IP address and access code are under Settings &gt; WLAN, the serial number under Settings &gt; Device.
      </p>
      {field('name', 'Name', 'P1S (optional)')}
      {field('host', 'IP address', '192.168.1.50')}
      {field('serial', 'Serial number', '01P00A000000000')}
      {field('accessCode', 'Access code', '8 characters', true)}
      {error && <p className="panel-error">{error}</p>}
      <div className="printer-row">
        {cancel && (
          <button type="button" className="secondary" onClick={cancel}>
            Cancel
          </button>
        )}
        <button type="submit" disabled={busy || !form.host || !form.serial || !form.accessCode}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>
      </div>
      <p className="printer-help small">
        The access code is kept on this PC only, encrypted with Windows' data protection. It is never stored in a
        project.
      </p>
    </form>
  )
}

export default function PrinterPanel({ project, state, setState, setTitle, visible, host }: PanelProps<PrinterState>) {
  const [printers, setPrinters] = useState<PrinterStatus[] | undefined>()
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [frame, setFrame] = useState('')
  const [cameraError, setCameraError] = useState('')
  const [files, setFiles] = useState<FileItem[]>([])
  const [pick, setPick] = useState('')
  const [confirmStop, setConfirmStop] = useState(false)
  const [sending, setSending] = useState(false)
  const current = printers?.find((p) => p.serial === state.serial) ?? printers?.[0]
  const serial = current?.serial
  const latest = useRef({ serial, setState })
  latest.current = { serial, setState }

  const refresh = async () => {
    try {
      const r = await host.service('list')
      setPrinters(r.printers)
      setError('')
    } catch (e) {
      setError(errorText(e))
    }
  }
  const loadFiles = async () => {
    try {
      const list: FileItem[] = await host.service('printable')
      setFiles(list)
      setPick((p) => (p && list.some((f) => f.file === p) ? p : (list[0]?.file ?? '')))
    } catch {}
  }

  useEffect(() => {
    void loadFiles()
  }, [project.id])
  useEffect(() => {
    if (!visible) return
    void refresh()
    const t = setInterval(refresh, 1500)
    return () => clearInterval(t)
  }, [visible])
  useEffect(() => {
    setTitle(current ? current.name : 'Printer')
  }, [current?.name])

  const cameraOn = state.camera !== false
  useEffect(() => {
    if (!visible || !cameraOn || !serial || !current?.connected) return
    let stop = false
    const tick = async () => {
      while (!stop) {
        try {
          const r = await host.service('frame', { serial })
          if (!stop) setFrame(r.image), setCameraError('')
        } catch (e) {
          if (!stop) setCameraError(errorText(e))
          await new Promise((r) => setTimeout(r, 5000))
        }
        await new Promise((r) => setTimeout(r, 1000))
      }
    }
    void tick()
    return () => {
      stop = true
    }
  }, [visible, cameraOn, serial, current?.connected])

  const control = async (action: string, value?: unknown) => {
    try {
      setError('')
      await host.service('control', { serial, action, value })
      await refresh()
    } catch (e) {
      setError(errorText(e))
    }
  }
  const send = async (start: boolean) => {
    if (!pick) return
    setSending(true)
    setError('')
    try {
      await host.service('send', { serial, file: pick, start })
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSending(false)
      void refresh()
    }
  }

  // Agent commands (declared on the kind in index.tsx).
  useEffect(
    () =>
      host.onCommand(async (name, args) => {
        const target = args.serial || latest.current.serial
        const status = async () => describe(await host.service('status', { serial: target }))
        switch (name) {
          case 'status':
            return status()
          case 'files': {
            const list: FileItem[] = await host.service('printable')
            return list.length
              ? list.map((f) => `${f.file} (${size(f.size)}, ${new Date(f.modified).toLocaleString()})`).join('\n')
              : 'No .gcode or .gcode.3mf files in the project. Slice a model in Vector Slicer first.'
          }
          case 'print':
          case 'upload': {
            setPick(args.file)
            const job = await host.service('send', {
              serial: target,
              file: args.file,
              start: name === 'print',
              plate: args.plate,
              useAms: args.use_ams,
              amsMapping: args.ams_mapping,
              timelapse: args.timelapse,
              bedLeveling: args.bed_leveling,
            })
            void refresh()
            return (
              (name === 'print' ? `Printing ${job.remote}.` : `Uploaded ${job.remote} to the SD card.`) +
              (job.note ? ' Note: ' + job.note : '')
            )
          }
          case 'pause':
          case 'resume':
          case 'stop':
            await host.service('control', { serial: target, action: name })
            return status()
          case 'light':
            await host.service('control', { serial: target, action: 'light', value: args.on })
            return `Light ${args.on ? 'on' : 'off'}.`
          case 'speed':
            await host.service('control', { serial: target, action: 'speed', value: args.level })
            return `Speed set to ${args.level}.`
          case 'snapshot': {
            const r = await host.service('frame', { serial: target })
            return { text: describe(await host.service('status', { serial: target })), image: r.image }
          }
        }
        throw Error('Unknown command ' + name)
      }),
    [host],
  )

  if (!printers) return <div className="panel-note">{error || 'Loading printers…'}</div>
  if (!current || adding)
    return (
      <div className="printer-panel">
        <Setup
          host={host}
          cancel={current ? () => setAdding(false) : undefined}
          onAdded={(s) => {
            setAdding(false)
            setState({ ...state, serial: s.serial })
            void refresh()
          }}
        />
      </div>
    )

  const m = current.summary
  const active = !!m && ['RUNNING', 'PAUSE', 'PREPARE'].includes(m.state)
  const job = current.job
  const busyJob = job && ['packaging', 'uploading', 'starting'].includes(job.stage)
  return (
    <div className="printer-panel">
      <div className="subhead">
        {current.connected ? <Wifi size={15} className="ok" /> : <WifiOff size={15} className="bad" />}
        {printers.length > 1 ? (
          <select
            className="grow"
            value={current.serial}
            onChange={(e) => setState({ ...state, serial: e.target.value })}
          >
            {printers.map((p) => (
              <option key={p.serial} value={p.serial}>
                {p.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="cut grow">
            {current.name}{' '}
            <span className="muted">
              · {current.name === current.model ? '' : current.model + ' · '}
              {current.host}
            </span>
          </span>
        )}
        <IconBtn title={cameraOn ? 'Hide camera' : 'Show camera'} onClick={() => setState({ ...state, camera: !cameraOn })}>
          {cameraOn ? <Camera size={15} /> : <CameraOff size={15} />}
        </IconBtn>
        <IconBtn title="Refresh status" onClick={() => control('refresh')}>
          <RefreshCw size={15} />
        </IconBtn>
        <IconBtn title="Add another printer" onClick={() => setAdding(true)}>
          <span className="printer-plus">+</span>
        </IconBtn>
        <IconBtn
          title="Remove this printer from Vector"
          onClick={async () => {
            await host.service('remove', { serial: current.serial })
            setState({ ...state, serial: undefined })
            void refresh()
          }}
        >
          <Trash2 size={15} />
        </IconBtn>
      </div>
      <div className="printer-body">
        {current.error && <p className="panel-error">{current.error}</p>}
        {error && <p className="panel-error">{error}</p>}
        {cameraOn && (
          <div className="printer-camera">
            {frame ? <img src={frame} alt="Printer camera" /> : <span>{cameraError || 'Connecting to the camera…'}</span>}
          </div>
        )}
        <section className="printer-card">
          <div className="printer-state">
            <b>{m ? stateLabel(m.state) : current.connected ? 'Waiting for status' : 'Connecting…'}</b>
            {m?.stage && <span className="muted"> · {m.stage}</span>}
          </div>
          {m?.file && <div className="cut muted">{m.file}</div>}
          {active && (
            <>
              <div className="printer-progress">
                <div style={{ width: `${m!.percent ?? 0}%` }} />
              </div>
              <div className="printer-row muted">
                <span>{m!.percent ?? 0}%</span>
                <span>
                  Layer {m!.layer ?? '?'} / {m!.layers ?? '?'}
                </span>
                <span>{duration(m!.remainingMinutes)} left</span>
              </div>
            </>
          )}
          {m && (
            <div className="printer-temps">
              {m.nozzle && (
                <span title="Nozzle">
                  Nozzle <b>{m.nozzle.now}°</b>
                  {m.nozzle.target > 0 && <span className="muted"> / {m.nozzle.target}°</span>}
                </span>
              )}
              {m.bed && (
                <span title="Bed">
                  Bed <b>{m.bed.now}°</b>
                  {m.bed.target > 0 && <span className="muted"> / {m.bed.target}°</span>}
                </span>
              )}
              {m.chamber !== undefined && m.chamber > 0 && (
                <span title="Chamber">
                  Chamber <b>{m.chamber}°</b>
                </span>
              )}
            </div>
          )}
          {m?.ams?.map((unit) => (
            <div key={unit.id} className="printer-ams" title={`AMS ${unit.id}`}>
              {unit.trays.map((t) => (
                <span key={t.slot} className="printer-tray" title={`Slot ${t.slot + 1}: ${t.type || 'empty'}`}>
                  <i style={{ background: t.color || 'transparent' }} />
                  {t.type || '—'}
                </span>
              ))}
            </div>
          ))}
          {m && m.errors.length > 0 && <p className="panel-error">{m.errors.join('\n')}</p>}
          <div className="printer-row printer-controls">
            {m?.state === 'PAUSE' ? (
              <button className="secondary" onClick={() => control('resume')}>
                <Play size={14} /> Resume
              </button>
            ) : (
              <button className="secondary" disabled={!active} onClick={() => control('pause')}>
                <Pause size={14} /> Pause
              </button>
            )}
            {confirmStop ? (
              <>
                <button
                  className="danger"
                  onClick={() => {
                    setConfirmStop(false)
                    void control('stop')
                  }}
                >
                  Stop print
                </button>
                <button className="secondary" onClick={() => setConfirmStop(false)}>
                  Keep printing
                </button>
              </>
            ) : (
              <button className="secondary" disabled={!active} onClick={() => setConfirmStop(true)}>
                <Square size={14} /> Stop
              </button>
            )}
            <span className="grow" />
            <select
              title="Print speed"
              value={m?.speed ?? ''}
              disabled={!active}
              onChange={(e) => control('speed', e.target.value)}
            >
              {!m?.speed && <option value="">Speed</option>}
              {['silent', 'standard', 'sport', 'ludicrous'].map((s) => (
                <option key={s} value={s}>
                  {s[0].toUpperCase() + s.slice(1)}
                </option>
              ))}
            </select>
            <IconBtn title={m?.light ? 'Light off' : 'Light on'} onClick={() => control('light', !m?.light)}>
              {m?.light ? <Lightbulb size={16} /> : <LightbulbOff size={16} />}
            </IconBtn>
          </div>
        </section>
        <section className="printer-card">
          <div className="printer-state">
            <b>Send a file</b>
            <IconBtn title="Look for new files" onClick={loadFiles}>
              <RefreshCw size={13} />
            </IconBtn>
          </div>
          {files.length ? (
            <select value={pick} onChange={(e) => setPick(e.target.value)}>
              {files.map((f) => (
                <option key={f.file} value={f.file}>
                  {f.file} ({size(f.size)})
                </option>
              ))}
            </select>
          ) : (
            <p className="muted">No G-code in this project yet. Slice a model in Vector Slicer with a Bambu Lab P1S profile.</p>
          )}
          {job && (
            <div className={'printer-job ' + job.stage}>
              {job.stage === 'uploading' && job.total
                ? `Uploading ${job.remote}: ${Math.round((100 * job.bytes) / job.total)}%`
                : job.stage === 'failed'
                  ? `Couldn't send ${job.remote}: ${job.error}`
                  : `${job.remote}: ${job.stage}`}
              {job.note && <div className="muted">{job.note}</div>}
            </div>
          )}
          <div className="printer-row">
            <button className="secondary" disabled={!pick || sending || !!busyJob} onClick={() => send(false)}>
              Upload only
            </button>
            <button disabled={!pick || sending || !!busyJob || active || !current.connected} onClick={() => send(true)}>
              <Send size={14} /> {sending ? 'Sending…' : 'Print'}
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
