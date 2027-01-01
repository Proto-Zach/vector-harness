// The site's pages in the desktop window. The page is an Electron view owned by the desktop process
// (site-view.ts); this keeps it over a placeholder, like the browser panel does, and follows it.
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, LoaderCircle, RotateCw } from 'lucide-react'
import { applyLook, blend, keepLook, type SiteArea } from '../look.js'
import { areaOf } from '../site-link.js'
import type { SiteStatus } from '../site-view.js'
import { call, IconBtn } from '../ui-base.js'
import { browser } from '../ui-dialogs.js'
import type { LifeState } from './types.js'

export type Site = {
  // Whether this window shows the site's pages. Otherwise it has Life's own Today.
  on: boolean
  path: string
  area: SiteArea
  status?: SiteStatus
  open: (path: string) => void
}
const act = (action: string, data: Record<string, unknown> = {}) => call('siteView', { action, ...data })

/** `space` is the open one. `onSpace` is called when the page asks for Work or Learn. */
export function useSite(
  state: LifeState | undefined,
  space: 'work' | 'learn' | 'life',
  onSpace: (space: 'work' | 'learn') => void,
): Site {
  // Its pages have their own sign-in, so they also work when this PC's key doesn't.
  const on = !browser && !!state && state.link !== 'none'
  const [status, setStatus] = useState<SiteStatus>()
  const [path, setPath] = useState('/')
  const [look, setLook] = useState(0)
  const area = space === 'life' ? areaOf(path) : space
  const latest = useRef(onSpace)
  latest.current = onSpace

  // Started before it is asked for, so that Today is there at once.
  useEffect(() => {
    if (on) void act('open', { path: '/', first: true }).catch(() => {})
    else setStatus(undefined)
  }, [on, state?.site])
  useEffect(
    () =>
      window.room.subscribe((event) => {
        if (event?.thread !== 'browser:site') return
        const next: SiteStatus = JSON.parse(event.text)
        if (next.space) latest.current(next.space)
        setStatus(next)
        if (!next.loading && next.url) setPath(new URL(next.url).pathname)
      }),
    [],
  )

  // The theme picked on the Themes page here is this PC's, for Work and Learn as well. The page can't
  // tell when it changes, so it is asked while that page is open.
  const picking = on && space === 'life' && path === '/look'
  useEffect(() => {
    if (!on) return
    const read = async () => {
      const saved = await act('look').catch(() => null)
      if (typeof saved === 'string' && keepLook(saved)) setLook((n) => n + 1)
    }
    void read()
    if (!picking) return
    const timer = setInterval(() => void read(), 700)
    return () => clearInterval(timer)
  }, [on, picking, status?.url, status?.loading])
  useEffect(() => {
    if (browser || !state) return
    if (state.link === 'none') keepLook(null)
    const vars = applyLook(area)
    const known = vars['--accent'] && vars['--bg']
    const bar = known ? blend(vars['--accent'], vars['--bg'], 0.24) : '#191919'
    document.documentElement.style.setProperty('--area-bar', bar)
    void call('titleBar', { color: bar, symbol: known ? vars['--text'] : '#eeeeee' }).catch(() => {})
  }, [area, look, state?.link])

  return {
    on,
    path,
    area,
    status,
    open: (next) => {
      setPath(next)
      void act('open', { path: next }).catch(() => {})
    },
  }
}

/** Back and reload, for the top bar. */
export function SiteButtons({ site }: { site: Site }) {
  return (
    <>
      <IconBtn title="Back" disabled={!site.status?.back} onClick={() => void act('back')}>
        <ArrowLeft size={17} />
      </IconBtn>
      <IconBtn title="Reload" onClick={() => void act('reload')}>
        <RotateCw size={15} />
      </IconBtn>
    </>
  )
}

/** Where the page goes. It is drawn above everything, so `covered` hides it for a dialog or a menu. */
export function SitePage({ site, covered }: { site: Site; covered: boolean }) {
  const slot = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let last = ''
    const sync = () => {
      if (!slot.current) return
      const { x, y, width, height } = slot.current.getBoundingClientRect()
      const place = { rect: { x, y, width, height }, visible: !covered }
      const sign = JSON.stringify(place)
      if (sign === last) return
      last = sign
      void act('bounds', place).catch(() => {})
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(slot.current!)
    window.addEventListener('resize', sync)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', sync)
      void act('bounds', { rect: { x: 0, y: 0, width: 0, height: 0 }, visible: false }).catch(() => {})
    }
  }, [covered])
  return (
    <div ref={slot} className="site-page">
      {!site.status?.url && <LoaderCircle className="loader" size={22} aria-label="Loading" />}
    </div>
  )
}
