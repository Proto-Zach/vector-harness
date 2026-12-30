import { isMode, modeLabels, type Mode, type Project, type Thread } from './shared.js'
import type { Action } from './actions.js'

const rank: Record<Mode, number> = { plan: 0, manual: 1, auto: 2, full: 3 }

// A worker keeps its own selection even after the parent stops. Tightening the
// parent limits the worker immediately, including after a restart.
export function parentThread(p: Project, t: Thread) {
  return t.parentId ? p.threads.find((item) => item.id === t.parentId) : undefined
}
export function ceiling(p: Project, t: Thread): Mode {
  if (!t.parentId) return 'full'
  const parent = parentThread(p, t)
  return parent === p.threads[0] && parent !== t ? (parent.mode ?? 'auto') : 'plan'
}
export function permitted(p: Project, t: Thread, mode: Mode) {
  return rank[mode] <= rank[ceiling(p, t)]
}
export function effectiveMode(p: Project, t: Thread): Mode {
  const mode = t.mode ?? 'auto'
  return isMode(mode) && permitted(p, t, mode) ? mode : ceiling(p, t)
}
export function authorizedFolder(p: Project, t: Thread): boolean {
  const parent = parentThread(p, t)
  return (
    p.trusted ||
    effectiveMode(p, t) === 'full' ||
    (parent && parent === p.threads[0] && parent !== t ? authorizedFolder(p, parent) : !!t.folderAccess)
  )
}

export function policy(p: Project, t: Thread, action: Action, saved = false): 'allow' | 'ask' | 'deny' {
  const mode = effectiveMode(p, t)
  if (action === 'delegate') return 'allow' // The child inherits the ceiling.
  // Talking within the team changes nothing outside Vector.
  if (action === 'team' || action === 'ask_lead' || action === 'progress') return 'allow'
  // The board applies its own Plan-mode rules per action (Board.tool).
  if (action === 'board') return 'allow'
  // Reads the user's own notes. Nothing can be changed there from here.
  if (action === 'notepad') return 'allow'
  if (action === 'list' || action === 'read' || action === 'search')
    return authorizedFolder(p, t) ? 'allow' : 'ask'
  // Opening and arranging panels changes only the screen. Panel commands that
  // edit files or run processes are checked against write in perform.
  if (action === 'panel') return 'allow'
  if (mode === 'plan') return 'deny'
  if (action === 'write' || action === 'edit')
    return mode !== 'manual' && authorizedFolder(p, t) ? 'allow' : 'ask'
  // Full Access runs commands without asking. A worker only reaches full when
  // its coordinator is in Full Access, because effectiveMode caps it.
  if (action === 'command' && (mode === 'full' || (saved && mode !== 'manual'))) return 'allow'
  return 'ask'
}

export function capability(p: Project, t: Thread, tools: boolean) {
  if (!tools) return 'This model cannot run Vector tools. Answer with text only.'
  const mode = effectiveMode(p, t)
  return [
    'Current Vector mode: ' + modeLabels[mode] + '. Only the user can change it.',
    'Provider-native tool restrictions apply to the provider process. Vector independently handles structured requests in the selected project. Do not use native tools, bypass restrictions or infer project permissions from the provider sandbox. Report only actual denials. Never tell workers they are read-only based on provider sandbox metadata.',
    mode === 'plan'
      ? 'Plan only. You can list and read project files and delegate planning. Propose changes without writing, commands, memory updates, browsing or desktop actions.'
      : 'Request authorized workspace changes with Vector edit or write. ' +
        (policy(p, t, 'write') === 'allow'
          ? 'Project edits are authorized.'
          : 'Vector will ask before writing.') +
        ' Vector handles approvals for commands and sensitive operations. Do not ask again in prose or claim success until a tool returns a result.',
  ].join(' ')
}
