import type { UsageWindow } from './usage.js'
import type { Incident } from './incidents.js'
export type Provider = 'codex' | 'claude' | 'ollama' | 'demo'
export type SubscriptionUsage = Partial<
  Record<
    'codex' | 'claude',
    {
      windows?: UsageWindow[]
      checkedAt?: number
      models: { label: string; inputTokens: number; outputTokens: number }[]
      startedAt?: number
    }
  >
>
export type Model = {
  id: string
  provider: Provider
  label: string
  model: string
  vision: boolean
  tools: boolean
}
export type Message = {
  id: string
  role: 'user' | 'agent' | 'tool' | 'notice' | 'handoff'
  text: string
  model?: string
  at: number
  file?: string
  thread?: string
  image?: string
  privateTo?: string
}
export type Thread = {
  imported?: { key: string; provider: 'claude' | 'codex'; continued?: boolean }
  incident?: number
  id: string
  title: string
  model: string
  messages: Message[]
  state: 'Idle' | 'Working' | 'Waiting on you' | 'Interrupted' | 'Needs reply'
  tasks: string[]
  sensitive?: boolean
}
export type Grant = { host: string; cmd: string; providers: Provider[] }
export type Project = {
  importKeys?: string[]
  importedDocs?: string[]
  lab?: boolean
  watch?: boolean
  id: string
  name: string
  root: string
  pinned: boolean
  updated: number
  instructions: string
  memory: string
  threads: Thread[]
  team: string[]
  auto: boolean
  trusted: boolean
  hosts: string[]
  grants: Grant[]
  artifacts: string[]
  notes: string[]
}
export type Summary = Pick<Project, 'id' | 'name' | 'root' | 'pinned' | 'updated'> & { waiting: number }
export type Approval = {
  id: string
  project: string
  thread: string
  title: string
  detail: string
  save?: string
}
export type View = {
  incidents?: Incident[]
  usage?: SubscriptionUsage
  projects: Summary[]
  project?: Project
  models: Model[]
  status: Record<string, string>
  hosts: string[]
  approvals: Approval[]
  active: string[]
}
export type Live = { thread: string; text: string; replace?: boolean }
export type Bridge = {
  call: (op: string, data?: Record<string, unknown>) => Promise<any>
  subscribe: (callback: (event: Live | null) => void) => () => void
}
declare global {
  interface Window {
    room: Bridge
  }
}
export const defaults: Model[] = [
  { id: 'codex', provider: 'codex', label: 'Codex · Default', model: '', tools: true, vision: true },
  { id: 'claude', provider: 'claude', label: 'Claude · Default', model: '', tools: true, vision: true },
  ...['sonnet', 'opus', 'haiku'].map((model) => ({
    id: 'claude:' + model,
    provider: 'claude' as const,
    label: 'Claude · ' + model[0].toUpperCase() + model.slice(1),
    model,
    tools: true,
    vision: true,
  })),
  { id: 'demo', provider: 'demo', label: 'Demo · Offline', model: '', tools: false, vision: false },
]
