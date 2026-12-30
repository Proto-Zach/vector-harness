import { onSite, siteArea, spaceEvent } from './site.js'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Project, View, Model } from './shared.js'
import {
  Aperture,
  Blocks,
  Bot,
  Box,
  Briefcase,
  ChevronDown,
  Files,
  GraduationCap,
  HeartPulse,
  Leaf,
  Orbit,
  PanelsTopLeft,
  Play,
  Sun,
  Terminal,
  X,
} from 'lucide-react'
export const icons = [Box, Orbit, Leaf, PanelsTopLeft, Blocks, Terminal, Files]
export const colors = ['#b3a0ff', '#78b5fc', '#5ecfa3', '#e38da5', '#eeb878', '#a9cbe0', '#e69475']
export function ProjectIcon({ id, box = false }: { id: string; box?: boolean }) {
  const i = (parseInt(id.slice(0, 5), 16) || 0) % colors.length,
    Icon = icons[i]
  return (
    <span
      className={box ? 'project-icon' : 'flex'}
      style={{ color: colors[i], backgroundColor: box ? colors[i] + '15' : '' }}
    >
      <Icon size={box ? 19 : 17} />
    </span>
  )
}
export function ModelIcon({ m }: { m?: Model }) {
  const Icon =
    m?.provider === 'claude' ? Sun : m?.provider === 'codex' ? Aperture : m?.provider === 'demo' ? Play : Bot
  return (
    <Icon
      size={16}
      color={
        m?.provider === 'claude'
          ? '#e69978'
          : m?.provider === 'codex'
            ? '#a5c4ff'
            : m?.provider === 'demo'
              ? '#b09cea'
              : '#72cfaf'
      }
    />
  )
}
export type Tab =
  | 'Threads'
  | 'Context'
  | 'Browser'
  | 'Terminal'
  | 'Servers'
  | 'Scheduled'
  | 'Board'
  | 'Desktop'
  | 'Environments'
  | 'Custom view'
export type Modal =
  | 'font'
  | 'search'
  | 'settings'
  | 'team'
  | 'create'
  | 'import'
  | 'newThread'
  | 'models'
  | 'connections'
  | 'approval'
  | 'files'
  | 'library'
  | 'projects'
  | 'editor'
  | 'notes'
  | 'addFile'
  | 'modules'
  | 'feedback'
  | ''
export const Ctx = createContext<{
  v: View
  p: Project
  dialog: (name: Modal, id?: string) => void
  go: (tab: Tab, id?: string) => void
  select: (id: string) => void
  notice: (s: string) => void
  stream: Record<string, string>
}>(null!)
export const useRoom = () => useContext(Ctx)
export const call = (op: string, data: Record<string, unknown> = {}) => window.room.call(op, data)
export function when(at: number) {
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}
export function errorText(err: any) {
  return String(err?.message || err)
    .replace(/^Error invoking remote method .*?: (Error: )?/, '')
    .slice(0, 1000)
}
export function IconBtn({
  title,
  children,
  onClick,
  disabled = false,
  selected = false,
}: {
  title: string
  children: ReactNode
  onClick: () => void
  disabled?: boolean
  selected?: boolean
}) {
  return (
    <button
      className={'ico' + (selected ? ' chosen' : '')}
      aria-label={title}
      title={title}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  )
}
export function ModalBox({
  title,
  children,
  wide = false,
  dirty = false,
}: {
  title: string
  children: ReactNode
  wide?: boolean
  dirty?: boolean
}) {
  const { dialog } = useRoom()
  const close = () => {
    if (!dirty || window.confirm('Discard your unsaved changes?')) dialog('')
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  return (
    <div
      className="sheet"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section
        role="dialog"
        aria-label={title}
        aria-modal="true"
        className={'dialog' + (wide ? ' wide' : '')}
      >
        <div className="flex">
          <h2 className="grow">{title}</h2>
          <IconBtn title="Close" onClick={close}>
            <X size={18} />
          </IconBtn>
        </div>
        {children}
      </section>
    </div>
  )
}
export function ModelSelect({ value, onChange }: { value: string; onChange: (m: string) => void }) {
  const { v } = useRoom()
  return (
    <select aria-label="Model" value={value} onChange={(e) => onChange(e.target.value)}>
      {v.models.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
    </select>
  )
}
export function FileCard({ file }: { file: string }) {
  const { dialog } = useRoom()
  return (
    <button className="filecard" title={file} onClick={() => dialog('editor', file)}>
      <span className="tag">{(file.split('.').at(-1) || 'file').slice(0, 6).toUpperCase()}</span>
      <span className="filename">{file.split('/').at(-1)}</span>
    </button>
  )
}
export function Group({ title, children }: { title: string; children: ReactNode }) {
  const [open, set] = useState(true)
  return (
    <>
      <button className="sidegroup" aria-expanded={open} onClick={() => set(!open)}>
        {title}
        <ChevronDown size={13} style={{ transform: open ? '' : 'rotate(-90deg)' }} />
      </button>
      {open && children}
    </>
  )
}

// Vector's spaces: Work (projects and agents), Learn (lessons) and Life
// (self-care). To add one, list it here and give it a sidebar and a main view in
// ui.tsx.
export const spaces = [
  { id: 'work', title: 'Work', icon: Briefcase },
  { id: 'learn', title: 'Learn', icon: GraduationCap },
  { id: 'life', title: 'Life', icon: HeartPulse },
] as const
export type Space = (typeof spaces)[number]['id']
const SPACE_KEY = 'vector.space'
// The space open last time. Work for a new user, or after a space is removed.
export function savedSpace(): Space {
  // The site has an address for each.
  if (onSite) return siteArea()
  const saved = localStorage.getItem(SPACE_KEY)
  return spaces.find((s) => s.id === saved)?.id ?? 'work'
}
export function saveSpace(space: Space) {
  if (onSite) {
    // An entry of its own, so going back returns to the space before.
    if (location.pathname !== '/' + space) history.pushState(null, '', '/' + space)
    window.dispatchEvent(new Event(spaceEvent))
    return
  }
  localStorage.setItem(SPACE_KEY, space)
}
export function SpaceSwitch({ space, onChange }: { space: Space; onChange: (s: Space) => void }) {
  return (
    <div role="group" aria-label="Space" className="space-switch">
      {spaces.map(({ id, title, icon: Icon }) => (
        <button key={id} aria-pressed={space === id} onClick={() => onChange(id)}>
          <Icon size={15} />
          {title}
        </button>
      ))}
    </div>
  )
}

export function Logo({ size = 19 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path fill="currentColor" d="M2 8.5 30 2 18 30l-4-12L2 8.5Z" />
      <path stroke="#202020" strokeWidth="2" d="m13 19 16-16" />
    </svg>
  )
}
