// The live version of each open part, kept in the main process. The CAD panel
// and every agent send their edits here, so there is one current version, a
// shared history with undo for each author, and no save that silently erases
// somebody else's change. The file on disk stays the lasting copy: every edit
// is written to it, and a file changed by another program or the write tool is
// picked up as an edit of its own.

import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { parsePart, stringify, type Part } from './doc.js'
import { applyOps, describeDiff, diffParts, isEmpty, replay, touched, type CadOp, type Diff } from './ops.js'

// A person in the panel, an agent's chat, or something that changed the file.
export type Author = { id: string; name: string; kind: 'person' | 'agent' | 'file' }
export const person: Author = { id: 'you', name: 'You', kind: 'person' }
const outside: Author = { id: 'file', name: 'File', kind: 'file' }

type Entry = {
  rev: number
  at: number
  author: Author
  label: string
  diff: Diff
  undone?: boolean
  // The person who accepted an agent's proposal; they can undo it as their own.
  accepted?: string
}
// Who last touched an item, for conflict checks.
type Stamp = { rev: number; author: Author; label: string }
export type Proposal = {
  id: string
  author: Author
  title: string
  ops: CadOp[]
  at: number
  // The approval request in chat this stands for; accepting answers that.
  approval?: string
}
// What a person has selected in the panel, for agents to read.
export type Picked = {
  body: string
  kind: 'face' | 'edge' | 'vertex' | 'body'
  // The lasting name, such as "plate.top" or "plate.top|bore.side".
  name?: string
  point?: [number, number, number]
}
// Something an agent points at in the panel.
export type Highlight = { items: Picked[]; note?: string; author: Author; at: number }
export type SessionState = {
  epoch: string
  rev: number
  // Changes with selection, proposals and highlights too, not only edits.
  tick: number
  text: string
  problem?: string
  history: { rev: number; at: number; author: Author; label: string; undone?: boolean }[]
  undo?: string
  redo?: string
  proposals: Proposal[]
  selection: Picked[]
  highlight?: Highlight
}
export type Applied = { rev: number; text: string; label: string }

const keep = 200

export class CadSession {
  readonly epoch = randomUUID()
  rev = 1
  tick = 1
  text = ''
  part: Part | undefined
  problem: string | undefined
  selection: Picked[] = []
  highlight: Highlight | undefined
  proposals: Proposal[] = []
  private entries: Entry[] = []
  private stamps = new Map<string, Stamp>()
  // Everything that happened, undo included, for telling agents what is new.
  private log: Stamp[] = []
  // The version each agent last saw, so its next edit can be checked against
  // what changed in between.
  private seen = new Map<string, number>()
  private queue: Promise<unknown> = Promise.resolve()
  private waiters = new Set<() => void>()

  constructor(readonly path: string) {}

  // One operation at a time per part.
  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => {})
    return next
  }
  touch() {
    this.tick++
    for (const wake of [...this.waiters]) wake()
  }

  // Takes in a file that changed on disk. Returns after the first load.
  private async sync() {
    const text = await fs.readFile(this.path, 'utf8')
    if (text === this.text) return
    let next: Part | undefined
    let problem: string | undefined
    try {
      next = parsePart(text)
    } catch (e) {
      problem = (e as Error).message
    }
    const before = this.part
    this.text = text
    this.problem = problem
    // A broken file keeps the last good part for the next comparison.
    if (next) {
      if (before) {
        const diff = diffParts(before, next)
        if (!isEmpty(diff)) this.record(outside, 'Edited outside the panel: ' + describeDiff(diff), diff)
      }
      this.part = next
    }
    if (!before || problem) this.rev++
    this.touch()
  }
  private record(author: Author, label: string, diff: Diff) {
    this.rev++
    this.stamp(author, label, diff)
    const entry: Entry = { rev: this.rev, at: Date.now(), author, label, diff }
    this.entries.push(entry)
    if (this.entries.length > keep) this.entries.shift()
    return entry
  }
  private stamp(author: Author, label: string, diff: Diff) {
    const s = { rev: this.rev, author, label }
    for (const key of touched(diff)) this.stamps.set(key, s)
    this.log = [...this.log.slice(-keep), s]
  }
  private owns(e: Entry, author: Author) {
    return e.author.id === author.id || e.accepted === author.id
  }
  private current() {
    if (!this.part || this.problem) throw Error('This file has a problem: ' + (this.problem ?? 'not loaded'))
    return this.part
  }
  private async save(next: Part) {
    const text = stringify(next)
    await fs.writeFile(this.path, text)
    this.part = next
    this.text = text
  }

  load() {
    return this.exclusive(() => this.sync())
  }
  // Marks the current version as read by an author.
  look(author: Author) {
    this.seen.set(author.id, this.rev)
  }
  // Edits other people made since an author last looked.
  news(author: Author) {
    const since = this.seen.get(author.id)
    if (since === undefined) return []
    return this.log
      .filter((e) => e.rev > since && e.author.id !== author.id)
      .slice(-12)
      .map((e) => `${e.author.name}: ${e.label}`)
  }

  // Applies an edit. base is the version the author was looking at; an item
  // somebody else changed after it is a conflict.
  edit(
    ops: CadOp[],
    author: Author,
    options: { base?: number; label?: string; accepted?: string } = {},
  ): Promise<Applied> {
    return this.exclusive(async () => {
      await this.sync()
      return this.commit(ops, author, options)
    })
  }
  private async commit(
    ops: CadOp[],
    author: Author,
    options: { base?: number; label?: string; accepted?: string },
  ) {
    // Replacing the whole part repairs a broken file.
    const whole = ops[0]?.op === 'replace'
    const part = this.problem && whole ? (this.part ?? parsePart('{}')) : this.current()
    const base = options.base ?? this.seen.get(author.id)
    if (whole && base === undefined && part.features.length)
      throw Error('Read the part with get before replacing it, so nobody else’s work is lost.')
    const next = applyOps(part, ops)
    const diff = diffParts(part, next)
    if (base !== undefined) this.refuseConflicts(diff, author, base)
    if (isEmpty(diff) && !this.problem) {
      this.look(author)
      return { rev: this.rev, text: this.text, label: 'No change' }
    }
    await this.save(next)
    this.problem = undefined
    const entry = this.record(author, options.label?.slice(0, 200) || describeDiff(diff), diff)
    if (options.accepted) entry.accepted = options.accepted
    // A new edit ends this author's redo chain.
    this.entries = this.entries.filter((e) => !(e.undone && this.owns(e, author)))
    this.look(author)
    this.touch()
    return { rev: this.rev, text: this.text, label: entry.label }
  }
  private refuseConflicts(diff: Diff, author: Author, base: number) {
    const clash = touched(diff)
      .map((k) => this.stamps.get(k))
      .filter((s) => s && s.rev > base && s.author.id !== author.id)
    if (!clash.length) return
    this.look(author)
    throw Error(
      'Someone changed the same thing after you last looked: ' +
        [...new Set(clash.map((s) => `${s!.author.name}: ${s!.label}`))].join('; ') +
        '. Read the part again, then decide whether your change still applies.',
    )
  }

  // Undoes an author's latest edit, or the edit with a given version number.
  undo(author: Author, rev?: number): Promise<Applied> {
    return this.exclusive(async () => {
      await this.sync()
      const entry =
        rev === undefined ? this.lastUndoable(author) : this.entries.find((e) => e.rev === rev && !e.undone)
      if (!entry) throw Error('Nothing to undo.')
      await this.save(replay(this.current(), entry.diff, true))
      entry.undone = true
      return this.after(author, 'Undid: ' + entry.label, entry.diff)
    })
  }
  redo(author: Author, rev?: number): Promise<Applied> {
    return this.exclusive(async () => {
      await this.sync()
      const entry =
        rev === undefined ? this.nextRedo(author) : this.entries.find((e) => e.rev === rev && e.undone)
      if (!entry) throw Error('Nothing to redo.')
      await this.save(replay(this.current(), entry.diff, false))
      entry.undone = false
      return this.after(author, 'Redid: ' + entry.label, entry.diff)
    })
  }
  private after(author: Author, label: string, diff: Diff): Applied {
    this.rev++
    this.stamp(author, label, diff)
    this.look(author)
    this.touch()
    return { rev: this.rev, text: this.text, label }
  }
  private lastUndoable(author: Author) {
    return this.entries.filter((e) => this.owns(e, author) && !e.undone).at(-1)
  }
  private nextRedo(author: Author) {
    return this.entries.find((e) => this.owns(e, author) && e.undone)
  }

  propose(ops: CadOp[], author: Author, title: string): Promise<Proposal> {
    return this.exclusive(async () => {
      await this.sync()
      const part = this.current()
      const diff = diffParts(part, applyOps(part, ops))
      if (isEmpty(diff)) throw Error('This proposal changes nothing.')
      const proposal: Proposal = {
        id: randomUUID().slice(0, 8),
        author,
        title: (title || describeDiff(diff)).slice(0, 200),
        ops,
        at: Date.now(),
      }
      this.proposals = [...this.proposals.slice(-19), proposal]
      this.look(author)
      this.touch()
      return proposal
    })
  }
  proposal(id: string) {
    const p = this.proposals.find((x) => x.id === id)
    if (!p) throw Error('That proposal is no longer open.')
    return p
  }
  preview(id: string): Part {
    return applyOps(this.current(), this.proposal(id).ops)
  }
  // Accepts a proposal, optionally with operations the person adjusted.
  accept(id: string, ops?: CadOp[]): Promise<Applied> {
    return this.exclusive(async () => {
      await this.sync()
      const p = this.proposal(id)
      const done = await this.commit(ops ?? p.ops, p.author, {
        base: this.rev,
        label: p.title,
        accepted: person.id,
      })
      this.close(id)
      return done
    })
  }
  close(id: string) {
    this.proposals = this.proposals.filter((x) => x.id !== id)
    this.touch()
  }

  state(author = person): SessionState {
    return {
      epoch: this.epoch,
      rev: this.rev,
      tick: this.tick,
      text: this.text,
      problem: this.problem,
      history: this.entries
        .map(({ rev, at, author: by, label, undone }) => ({ rev, at, author: by, label, undone }))
        .reverse(),
      undo: this.lastUndoable(author)?.label,
      redo: this.nextRedo(author)?.label,
      proposals: this.proposals,
      selection: this.selection,
      highlight: this.highlight,
    }
  }
  // Resolves when something changed after tick, or after ms.
  async watch(epoch: string | undefined, tick: number | undefined, ms: number): Promise<SessionState> {
    await this.load()
    const until = Date.now() + ms
    while (epoch === this.epoch && tick === this.tick && Date.now() < until) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          this.waiters.delete(wake)
          resolve()
        }
        // Also look at the disk now and then, for edits outside Vector.
        const timer = setTimeout(wake, Math.min(1000, Math.max(1, until - Date.now())))
        this.waiters.add(wake)
      })
      await this.load()
    }
    return this.state()
  }
}

export class CadSessions {
  private open = new Map<string, CadSession>()
  async get(path: string) {
    let s = this.open.get(path)
    if (!s) this.open.set(path, (s = new CadSession(path)))
    try {
      await s.load()
    } catch (e) {
      this.open.delete(path)
      throw (e as NodeJS.ErrnoException).code === 'ENOENT' ? Error('No such part file.') : e
    }
    return s
  }
}
