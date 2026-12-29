import type { DatabaseSync } from 'node:sqlite'
import { learnOps } from './learn/types.js'
import { lifeDesktopOps, lifeOps } from './life/types.js'

export type Incident = {
  id: number
  area: string
  kind: string
  source: string
  count: number
  last: number
}
type Area = 'agent' | 'desktop' | 'browser' | 'renderer'
const areas = new Set<string>(['agent', 'desktop', 'browser', 'renderer'])

// Anything outside this vocabulary may be a user-supplied file, host, message or URL.
const sources = new Set<string>([
  ...learnOps,
  'learn',
  ...lifeOps,
  ...lifeDesktopOps,
  'life',
  'run',
  'work',
  'list',
  'read',
  'search',
  'edit',
  'write',
  'memory',
  'command',
  'browse',
  'desktop',
  'delegate',
  'view',
  'refresh',
  'guide',
  'attach',
  'choose',
  'stop',
  'approve',
  'windows',
  'sharedWindow',
  'shareWindow',
  'select',
  'reveal',
  'settings',
  'newThread',
  'model',
  'send',
  'steer',
  'history',
  'version',
  'host',
  'revoke',
  'cancelTool',
  'terminal',
  'browser',
  'scheduleCreate',
  'scheduleToggle',
  'scheduleList',
  'scheduleDelete',
  'scheduleRun',
  'boardList',
  'boardCreate',
  'boardUpdate',
  'boardMove',
  'boardDelete',
  'boardStart',
  'boardScrum',
  'boardAuto',
  'environmentList',
  'environmentPreview',
  'environmentCreate',
  'environmentFiles',
  'environmentReview',
  'environmentApply',
  'error',
  'unhandledrejection',
  'render-process-gone',
  'unresponsive',
  'did-fail-load',
  'panel',
  'feedbackSubmit',
  'feedbackList',
  'feedbackImage',
  'feedbackStatus',
  'feedbackSeen',
  'feedbackCapture',
  'labSetup',
])

function classify(area: Area, source: string, error: unknown): string | undefined {
  // Never stringify an object or inspect stack, cause, request data or custom properties.
  let message = ''
  try {
    if (typeof error === 'string') message = error
    else if (error instanceof Error) {
      if (error.name === 'AbortError') return
      if (error.name === 'TimeoutError') message = 'timeout'
      else if (typeof error.message === 'string') message = error.message
    } else if (error && typeof error === 'object') {
      const value = Object.getOwnPropertyDescriptor(error, 'message')?.value
      if (typeof value === 'string') message = value
    }
  } catch {
    // A renderer payload can have an unreadable message. Only classify its area.
  }
  const text = message.slice(0, 2048)
  if (
    /\b(?:auth(?:entication|orization)?|unauthori[sz]ed|unauthenticated|forbidden|login|log in|sign[ -]?in|password|passkey|pairing|invalid (?:api key|token)|401|403)\b/i.test(
      text,
    ) &&
    !/^Provider exited before finishing\./i.test(text)
  )
    return
  if (
    /cancel(?:led|ed)?\b|stopped by you|user (?:refused|declined|denied|stopped)|(?:permission|access|approval) (?:was )?(?:denied|revoked|declined|expired)|approval required|closing vector|untrusted sender|EACCES|EPERM/i.test(
      text,
    )
  )
    return
  // Learn mode's own refusals (src/learn/service.ts): the person can act on them.
  if (
    source.startsWith('learn') &&
    /^(?:Write (?:what you want|a message|a title|an answer)|Choose one of the options first|You have already answered this question|This question is no longer open|The tutor is still working on this lesson|This (?:lesson|subject) no longer exists|This lesson has already started|The plan isn’t ready yet|There is nothing to (?:skip here|try again|practice)|There is no open problem|There are no more hints|This idea is no longer on your map|Choose between 1 and)|is too long\. Keep it under/i.test(
      text,
    )
  )
    return
  // Connecting fails on a mistyped address or key, or in the site's own words.
  if (
    source === 'lifeConnect' ||
    source === 'lifePair' ||
    (source.startsWith('life') && /^(?:Dis)?connect your site/i.test(text))
  )
    return
  if (/timed? ?out|timeout|ETIMEDOUT/i.test(text))
    return area === 'agent' && ['run', 'learn', 'life', 'work', 'send', 'unknown'].includes(source)
      ? 'Provider request timed out'
      : 'Operation timed out'
  if (/abort(?:ed|error)?\b/i.test(text)) return
  if (
    /restricted (?:project )?path|project-relative path|directory traversal|invalid project path|links and path aliases|file name is required/i.test(
      text,
    )
  )
    return 'Project path rejected'
  if (
    /ENOENT|(?:file|folder|directory|path) (?:not found|does not exist|is missing)|no such file/i.test(text)
  )
    return 'File or folder missing'
  if (/changed since|concurrent edit|changed after preview/i.test(text)) return 'File changed during edit'
  if (
    /tutor’s reply could not be read|invalid handoff|invalid (?:tool|action)|malformed (?:tool|action)|tool (?:reply|result|response).*invalid|invalid arguments for tool|MCP error -32602/i.test(
      text,
    )
  )
    return 'Invalid tool reply or handoff'
  if (
    /blocked|model.*(?:unsupported|not supported|cannot run|does not accept)|native tools enabled|external tools enabled|configuration prevents|did not accept the read-only sandbox/i.test(
      text,
    )
  )
    return 'Model or tool configuration blocked'
  if (
    /ECONNREFUSED|ENOTFOUND|fetch failed|provider (?:exited|unavailable)|unavailable.*model|model is unavailable|no response from|empty response|no response returned|unexpected response from provider|stopped unexpectedly|response was interrupted|(?:codex|claude|ollama|provider).*(?:unavailable|offline|not running)/i.test(
      text,
    )
  )
    return 'Provider unavailable or missing response'
  if (area === 'renderer') return 'Renderer exception'
  return 'Unclassified error'
}

// The Lab board card filed for an incident (lab-board.ts). filed is the
// occurrence count the card covers, so a merged or deleted card is replaced
// only when the error happens again.
export type IncidentCard = { project: string; card: number; filed: number }

export class Incidents {
  // Runs after each recorded incident; the engine files it on the Lab board.
  onRecord?: () => void
  constructor(private db: DatabaseSync) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS incidents (id INTEGER PRIMARY KEY AUTOINCREMENT, area TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, count INTEGER NOT NULL, last INTEGER NOT NULL, sequence INTEGER NOT NULL, UNIQUE(area,kind,source))',
    )
    // Older databases lack the card link; add it and keep every row.
    const columns = new Set(
      db
        .prepare('PRAGMA table_info(incidents)')
        .all()
        .map((c) => String(c.name)),
    )
    for (const [name, type] of [
      ['card_project', 'TEXT'],
      ['card', 'INTEGER'],
      ['filed', 'INTEGER'],
    ])
      if (!columns.has(name)) db.exec(`ALTER TABLE incidents ADD COLUMN ${name} ${type}`)
  }

  card(id: number): IncidentCard | undefined {
    const row = this.db.prepare('SELECT card_project,card,filed FROM incidents WHERE id=?').get(id)
    if (!row || row.card === null || row.card_project === null) return
    return { project: String(row.card_project), card: Number(row.card), filed: Number(row.filed ?? 0) }
  }
  link(id: number, link: IncidentCard) {
    this.db
      .prepare('UPDATE incidents SET card_project=?,card=?,filed=? WHERE id=?')
      .run(link.project, link.card, link.filed, id)
  }

  record(area: Area, source: string, error: unknown): void {
    if (!areas.has(area)) return
    const operation = sources.has(source) ? source : 'unknown'
    const kind = classify(area, operation, error)
    if (!kind) return
    // A separate sequence orders events arriving in the same millisecond without
    // changing their timestamps or giving an old Resolve button a new target.
    this.db
      .prepare(
        'INSERT INTO incidents(area,kind,source,count,last,sequence) VALUES(?,?,?,1,?,(SELECT coalesce(max(sequence),0)+1 FROM incidents)) ' +
          'ON CONFLICT(area,kind,source) DO UPDATE SET count=count+1,last=excluded.last,sequence=excluded.sequence',
      )
      .run(area, kind, operation, Date.now())
    // Incidents filed as cards are kept, so a recurrence finds its card instead
    // of filing a duplicate. Labels are fixed, so these rows stay few.
    this.db.exec(
      'DELETE FROM incidents WHERE card IS NULL AND id IN (SELECT id FROM incidents WHERE card IS NULL ORDER BY sequence DESC LIMIT -1 OFFSET 40)',
    )
    this.onRecord?.()
  }

  list(): Incident[] {
    return this.db
      .prepare('SELECT id,area,kind,source,count,last FROM incidents ORDER BY sequence DESC LIMIT 40')
      .all()
      .map((row) => ({ ...row }) as Incident)
  }

  resolve(id: number): void {
    if (Number.isSafeInteger(id) && id > 0) this.db.prepare('DELETE FROM incidents WHERE id=?').run(id)
  }
}
