// Browser panel: a live web page in the workspace. The page itself is an
// Electron view owned by the desktop process (panel-host.ts); this component
// draws the toolbar and a placeholder, and keeps the view on top of it.
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, RotateCw, X } from 'lucide-react'
import type { PanelProps } from './contract.js'
import { errorText, IconBtn } from '../ui-base.js'

type BrowserState = { url: string }
type Status = { url: string; title: string; loading: boolean; back: boolean; forward: boolean }

export default function BrowserPanel({ id, project, state, setState, setTitle, host, visible }: PanelProps<BrowserState>) {
  const slot = useRef<HTMLDivElement>(null)
  const [address, setAddress] = useState(state.url)
  const [status, setStatus] = useState<Status>()
  const [error, setError] = useState('')
  const act = (action: string, data: Record<string, unknown> = {}) =>
    host.call('browserView', { project: project.id, id, action, ...data })
  // typed: the user entered it in the address bar, which may open local files.
  // Saved state may have come from an agent, so it loads as an agent request.
  const load = async (url: string, typed = false) => {
    setError('')
    try {
      await act('load', { url, ...(typed && { source: 'user' }) })
    } catch (e) {
      const local = !typed && /^file:/i.test(url.trim())
      setError(local ? 'Local files open only from the address bar.' : errorText(e))
    }
  }
  // Create the view and load the saved page; destroy it when the panel closes.
  useEffect(() => {
    if (state.url) void load(state.url)
    return () => void act('close').catch(() => {})
  }, [id])
  // Follow navigation in the page.
  useEffect(
    () =>
      window.room.subscribe((e) => {
        if (e?.thread !== 'browser:' + id) return
        const next: Status = JSON.parse(e.text)
        setStatus(next)
        if (!next.loading) {
          setAddress(next.url)
          if (next.url && next.url !== state.url) setState({ url: next.url })
          setTitle(next.title || 'Browser')
        }
      }),
    [id, state.url],
  )
  // Keep the view over the placeholder. Polling catches moves that don't
  // resize the panel, such as a neighbouring split being dragged.
  useEffect(() => {
    let last = ''
    const sync = () => {
      const el = slot.current
      if (!el) return
      // A panel moved to a workspace window lives in that window's document,
      // so measure there and name the window.
      const doc = el.ownerDocument
      const owner = doc.defaultView
      const r = el.getBoundingClientRect()
      const rect = { x: r.x, y: r.y, width: r.width, height: r.height }
      const shown = visible && r.width > 0 && doc.visibilityState === 'visible'
      const name = owner && owner !== window ? owner.name : ''
      const sig = JSON.stringify(rect) + shown + name
      if (sig === last) return
      last = sig
      void act('bounds', { rect, visible: shown, window: name }).catch(() => {})
    }
    sync()
    const observer = new ResizeObserver(sync)
    if (slot.current) observer.observe(slot.current)
    const timer = setInterval(sync, 250)
    window.addEventListener('resize', sync)
    return () => {
      observer.disconnect()
      clearInterval(timer)
      window.removeEventListener('resize', sync)
      void act('bounds', { rect: { x: 0, y: 0, width: 0, height: 0 }, visible: false }).catch(() => {})
    }
  }, [visible, id])
  useEffect(
    () =>
      host.onCommand(async (name, args) => {
        if (name === 'navigate') {
          await act('load', { url: args.url })
          return 'Loaded ' + args.url
        }
        if (name === 'read') return (await act('text')) || 'The page has no text.'
        throw Error('Unknown command')
      }),
    [host],
  )
  return (
    <div className="browser-panel">
      <div className="browser-bar">
        <IconBtn title="Back" disabled={!status?.back} onClick={() => void act('back')}>
          <ArrowLeft size={16} />
        </IconBtn>
        <IconBtn title="Forward" disabled={!status?.forward} onClick={() => void act('forward')}>
          <ArrowRight size={16} />
        </IconBtn>
        <IconBtn
          title={status?.loading ? 'Stop' : 'Reload'}
          onClick={() => void act(status?.loading ? 'stop' : 'reload')}
        >
          {status?.loading ? <X size={16} /> : <RotateCw size={15} />}
        </IconBtn>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (address.trim()) void load(address.trim(), true)
          }}
        >
          <input
            aria-label="Address"
            value={address}
            placeholder="Enter an address or a file path"
            spellCheck={false}
            onChange={(e) => setAddress(e.target.value)}
            onFocus={(e) => e.target.select()}
          />
        </form>
      </div>
      {error && <p className="panel-error">{error}</p>}
      <div ref={slot} className="browser-slot">
        {!state.url && !status && (
          <div className="panel-note">Enter a web address or a file path, such as C:\Docs\notes.pdf.</div>
        )}
      </div>
    </div>
  )
}
