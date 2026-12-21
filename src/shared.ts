import type { UsageWindow } from './usage.js'
import type { FeedbackSummary } from './feedback-shared.js'
export type Provider = 'codex' | 'claude' | 'ollama' | 'demo'
// Most chats one project runs at once: delegated workers, scheduled tasks and
// the jobs in one delegate call. A cap on cost and load, not on permissions.
export const maxActiveChats = 10
export type SubscriptionUsage = Partial<
  Record<
    'codex' | 'claude',
    {
      windows?: UsageWindow[]
      checkedAt?: number
      models: {
        label: string
        inputTokens: number
        outputTokens: number
        cacheReadTokens?: number
        cacheWriteTokens?: number
      }[]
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
  // The context window Vector uses, in tokens, when it is known (local models).
  context?: number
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
  toolName?: string
  checkpoint?: boolean
  // Sent while the thread was working and handed to the agent mid-turn.
  steered?: boolean
}
export const modes = ['plan', 'auto', 'manual', 'full'] as const
export type Mode = (typeof modes)[number]
export const modeLabels = { plan: 'Plan', auto: 'Auto', manual: 'Manual', full: 'Full Access' }
export const modeHelp = {
  plan: 'Inspect project files and propose changes. No edits, commands or app actions.',
  auto: 'Edit authorized project files directly. Review unsaved commands and sensitive actions.',
  manual: 'Review each edit and command, including saved commands.',
  full: 'Approve everything for this chat without asking: files, commands, browser, desktop and memory. Restricted paths stay blocked.',
}
export function isMode(value: unknown): value is Mode {
  return modes.some((m) => m === value)
}
export type Thread = {
  mode?: Mode
  parentId?: string
  folderAccess?: boolean
  // Task board: a worker's latest status note and its open question to the
  // coordinator, if any.
  note?: string
  question?: string
  imported?: { key: string; provider: 'claude' | 'codex'; continued?: boolean }
  incident?: number
  // The feedback report this Lab thread investigates (feedback.ts).
  feedback?: number
  // The board card (K-<n>) this thread works on (board.ts).
  card?: number
  // Steering messages waiting for the agent's next step (Engine.steer).
  steering?: string[]
  id: string
  title: string
  model: string
  messages: Message[]
  state: 'Idle' | 'Working' | 'Waiting on you' | 'Interrupted' | 'Needs reply' | 'Paused'
  tasks: string[]
  sensitive?: boolean
}
export function resumePoint(t: Thread) {
  // A visible coordinator can end in a synthetic worker card.
  const last = t.messages.findLast((m) => m.role !== 'handoff')
  if (last?.role !== 'notice') return
  if (
    (t.state === 'Paused' && last.checkpoint) ||
    (t.state === 'Interrupted' && last.text.startsWith('Reached the 16-step limit.'))
  )
    return last.id
}
export type Grant = { host: string; cmd: string; providers: Provider[] }
export type Project = {
  importKeys?: string[]
  importedDocs?: string[]
  lab?: boolean
  // Old auto-investigate switch; still loads from stored data, now ignored.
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
  // When workers' changes get a review job. Unset means 'risky'.
  review?: 'off' | 'risky' | 'always'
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
  defaultMode?: Mode
  // Counts and unseen updates for the Feedback launcher. lab: a Vector Lab
  // project exists. queued: reports waiting for the Lab.
  feedback?: FeedbackSummary & { lab: boolean; queued: number }
  usage?: SubscriptionUsage
  projects: Summary[]
  project?: Project
  models: Model[]
  status: Record<string, string>
  hosts: string[]
  approvals: Approval[]
  active: string[]
}
// output: a running command's own output, shown apart from what the agent says.
export type Live = { thread: string; text: string; replace?: boolean; output?: boolean }
export type Bridge = {
  call: (op: string, data?: Record<string, unknown>) => Promise<any>
  subscribe: (callback: (event: Live | null) => void) => () => void
  // Desktop window only: agent requests for workspace panels.
  onPanel?: (callback: (request: import('./panels/contract.js').PanelRequest) => void) => () => void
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
