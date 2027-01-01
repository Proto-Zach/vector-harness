// The self-care site's menu, shown under Work and Learn when they are opened there. An installed
// web app has no back button, so without it there is no way out. It is the same bar as the
// site's own (app/life/nav.tsx in its repo): change the areas and their order in both. The desktop
// app shows it under everything once it is connected to the site (AreaBar).
import { Briefcase, Dumbbell, GraduationCap, Sun, Users, Utensils, type LucideIcon } from 'lucide-react'
import { useEffect, useState, type CSSProperties, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { applyLook, type SiteArea } from './look.js'
import { goEvent, siteArea, spaceEvent } from './site.js'
import './site-bar.css'

const links: { href: string; area: SiteArea; title: string; icon: LucideIcon; tone: string }[] = [
  { href: '/', area: 'today', title: 'Today', icon: Sun, tone: '#f0b860' },
  { href: '/workouts', area: 'workouts', title: 'Workouts', icon: Dumbbell, tone: '#ee6a63' },
  { href: '/life/diet', area: 'food', title: 'Food', icon: Utensils, tone: '#63dca0' },
  { href: '/life/social', area: 'social', title: 'Social', icon: Users, tone: '#ee6fcb' },
  { href: '/learn', area: 'learn', title: 'Learn', icon: GraduationCap, tone: '#b27cf0' },
  { href: '/work', area: 'work', title: 'Work', icon: Briefcase, tone: '#62abf0' },
]

export function AreaBar({
  here,
  hidden,
  onGo,
}: {
  here: SiteArea
  hidden?: boolean
  onGo: (event: MouseEvent, area: SiteArea, href: string) => void
}) {
  return (
    <nav className="site-bar" aria-label="Main" hidden={hidden}>
      {links.map(({ href, area, title, icon: Icon, tone }) => (
        <a
          key={href}
          href={href}
          draggable={false}
          aria-current={here === area ? 'page' : undefined}
          onClick={(event) => onGo(event, area, href)}
          style={
            { '--tone': `var(--${area}, ${tone})`, '--on-tone': `var(--on-${area}, #000)` } as CSSProperties
          }
        >
          <span>
            <Icon size={21} aria-hidden="true" />
          </span>
          {title}
        </a>
      ))}
    </nav>
  )
}

function SiteBar() {
  const [here, setHere] = useState<SiteArea>(siteArea)
  const [typing, setTyping] = useState(false)
  useEffect(() => {
    const follow = () => {
      setHere(siteArea())
      applyLook(siteArea())
    }
    follow()
    window.addEventListener(spaceEvent, follow)
    window.addEventListener('popstate', follow)
    window.addEventListener('storage', follow)
    return () => {
      window.removeEventListener(spaceEvent, follow)
      window.removeEventListener('popstate', follow)
      window.removeEventListener('storage', follow)
    }
  }, [])
  // The on-screen keyboard leaves little room, so the bar makes way for it.
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const measure = () => {
      if (viewport.scale === 1) setTyping(viewport.height < window.innerHeight - 150)
    }
    viewport.addEventListener('resize', measure)
    return () => viewport.removeEventListener('resize', measure)
  }, [])
  useEffect(() => {
    document.documentElement.classList.toggle('with-site-bar', !typing)
  }, [typing])
  // Between Work and Learn nothing has to load again, once Vector is up to take the request.
  const go = (event: MouseEvent, area: string) => {
    if (area !== 'work' && area !== 'learn') return
    if (event.metaKey || event.ctrlKey || event.shiftKey) return
    const request = new CustomEvent(goEvent, { detail: area, cancelable: true })
    if (!window.dispatchEvent(request)) event.preventDefault()
  }
  return <AreaBar here={here} hidden={typing} onGo={go} />
}

export function mountSiteBar() {
  const place = document.createElement('div')
  document.body.append(place)
  createRoot(place).render(<SiteBar />)
}
