// Learn mode's data in the window: the lesson list, the open lesson, the reply
// being written and the requests that change them. The rules for events are in
// types.ts.
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { call, errorText } from '../ui-base.js'
import { pendingMaterial, teachEvent } from './teach.js'
import type { Card, KnowledgeMap, Lesson, LearnList, LearnOp } from './types.js'

const OPEN_KEY = 'vector.learn.lesson'

// What `open` takes besides a lesson's id and '' (the start view).
export const views = ['practice', 'cards', 'map']

export type LearnState = {
  list?: LearnList
  // Every concept learned so far.
  map?: KnowledgeMap
  // Every flashcard.
  cards?: Card[]
  // Why the list or the open lesson could not be loaded.
  error: string
  // The open lesson's id, a view's name, or '' for the start view.
  selected: string
  lesson?: Lesson
  // The tutor's reply so far, while it is being written.
  partial: string
  // The Markdown renderer, once it has loaded.
  Prose?: ComponentType<{ text: string }>
  open: (id: string) => void
  // Runs a request on the open lesson, then loads the result. Throws on failure.
  act: (op: LearnOp, data?: Record<string, unknown>) => Promise<void>
  // The same for any request; resolves to its result.
  request: (op: LearnOp, data: Record<string, unknown>) => Promise<any>
  // Creates a lesson or practice session and opens it.
  create: (op: 'learnCreate' | 'learnPractice', data: Record<string, unknown>) => Promise<void>
  refresh: () => Promise<void>
}

// `ended`: the lesson changed, so the text is dropped once the lesson that
// replaces it has loaded. Dropping it at once would make the page jump.
type Reply = { text: string; ended: boolean }

export function useLearn(active: boolean): LearnState {
  const [list, setList] = useState<LearnList>()
  const [map, setMap] = useState<KnowledgeMap>()
  const [cards, setCards] = useState<Card[]>()
  const [lesson, setLesson] = useState<Lesson>()
  const [partials, setPartials] = useState<Record<string, Reply>>({})
  const [error, setError] = useState('')
  const [Prose, setProse] = useState<ComponentType<{ text: string }>>()
  const [selected, select] = useState(() => (pendingMaterial() ? '' : localStorage.getItem(OPEN_KEY) || ''))
  const now = useRef({
    selected,
    active,
    seq: 0,
    listSeq: 0,
    mapSeq: 0,
    cardSeq: 0,
    lessonSeq: 0,
    openedAt: 0,
  }).current
  now.active = active

  const open = useCallback((id: string, loaded?: Lesson) => {
    if (id) localStorage.setItem(OPEN_KEY, id)
    else localStorage.removeItem(OPEN_KEY)
    if (now.selected === id) return
    now.selected = id
    // Responses to anything asked before this are about another lesson.
    now.openedAt = now.seq
    setError('')
    setLesson(loaded)
    select(id)
  }, [])

  const refresh = useCallback(async () => {
    if (!now.active) return
    const seq = ++now.seq,
      id = now.selected
    const loadList = async () => {
      const next: LearnList = await call('learnList')
      if (seq < now.listSeq) return
      now.listSeq = seq
      setList(next)
      // Deleted from another window. A list asked for before the lesson was
      // opened may be too old to have it.
      const lesson = now.selected && !views.includes(now.selected)
      if (lesson && seq > now.openedAt && !next.lessons.some((l) => l.id === now.selected)) open('')
    }
    const loadMap = async () => {
      const next: KnowledgeMap = await call('learnMap')
      if (seq < now.mapSeq) return
      now.mapSeq = seq
      // Most changes don't touch the map, and laying it out again takes a while.
      setMap((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
    }
    const loadCards = async () => {
      const next: Card[] = await call('learnCards')
      if (seq < now.cardSeq) return
      now.cardSeq = seq
      setCards(next)
    }
    const loadLesson = async () => {
      if (!id || views.includes(id)) return
      const next: Lesson = await call('learnGet', { lesson: id })
      if (id !== now.selected || seq < now.lessonSeq || seq <= now.openedAt) return
      now.lessonSeq = seq
      setLesson(next)
      setPartials(({ [id]: old, ...rest }) => (old && !old.ended ? { ...rest, [id]: old } : rest))
    }
    const results = await Promise.allSettled([loadList(), loadLesson(), loadMap(), loadCards()])
    if (seq !== now.seq || id !== now.selected) return
    const failed = results.find((r) => r.status === 'rejected')
    setError(failed ? errorText(failed.reason) : '')
  }, [open])

  // Text to learn about can come from Work at any time (teach.ts).
  useEffect(() => {
    const start = () => open('')
    window.addEventListener(teachEvent, start)
    return () => window.removeEventListener(teachEvent, start)
  }, [open])
  useEffect(() => {
    if (!active) return
    void refresh()
  }, [active, selected, refresh])
  useEffect(() => {
    if (active && !Prose)
      void import('./Prose.js').then(
        (m) => setProse(() => m.Prose),
        (err) => setError(errorText(err)),
      )
  }, [active, Prose])

  useEffect(() => {
    // Events come in bursts; one fetch answers all of them.
    let timer: ReturnType<typeof setTimeout> | undefined
    const soon = () => {
      if (now.active) timer ??= setTimeout(() => ((timer = undefined), void refresh()), 60)
    }
    // Text can arrive many times a frame.
    let queue: { id: string; text: string; replace?: boolean }[] = [],
      frame: ReturnType<typeof setTimeout> | undefined
    const flush = () => {
      frame = undefined
      const batch = queue
      queue = []
      setPartials((prev) => {
        const next = { ...prev }
        for (const { id, text, replace } of batch) {
          const old = next[id]
          if (replace) next[id] = text ? { text, ended: false } : { text: old?.text || '', ended: true }
          else next[id] = { text: (old && !old.ended ? old.text : '') + text, ended: false }
        }
        return next
      })
    }
    const stop = window.room.subscribe((event) => {
      if (!event) return soon()
      if (!event.thread.startsWith('learn:')) return
      const id = event.thread.slice('learn:'.length)
      queue.push({ id, text: event.text, replace: event.replace })
      // The change must be marked before the fetch it causes can finish.
      if (event.replace) {
        clearTimeout(frame)
        flush()
        soon()
      } else frame ??= setTimeout(flush, 40)
    })
    return () => {
      stop()
      clearTimeout(timer)
      clearTimeout(frame)
    }
  }, [refresh])

  const request = useCallback(
    async (op: LearnOp, data: Record<string, unknown>) => {
      const result = await call(op, data)
      await refresh()
      return result
    },
    [refresh],
  )
  // Shown from the reply: starting the tutor can keep Vector busy for seconds,
  // and asking for the lesson again would wait for that.
  const create = useCallback(
    async (op: 'learnCreate' | 'learnPractice', data: Record<string, unknown>) => {
      const lesson: Lesson = await call(op, data)
      open(lesson.id, lesson)
    },
    [open],
  )
  const act = useCallback(
    (op: LearnOp, data: Record<string, unknown> = {}) => request(op, { ...data, lesson: now.selected }),
    [request],
  )
  const partial = lesson?.working ? partials[lesson.id]?.text || '' : ''
  return useMemo(
    () => ({
      list,
      map,
      cards,
      error,
      selected,
      lesson,
      partial,
      Prose,
      open,
      act,
      request,
      create,
      refresh,
    }),
    [list, map, cards, error, selected, lesson, partial, Prose, open, act, request, create, refresh],
  )
}

// Runs an action once at a time and keeps its error to show beside the control.
export function useAction() {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const running = useRef(false)
  const run = async (name: string, action: () => Promise<unknown>) => {
    if (running.current) return false
    running.current = true
    setBusy(name)
    setError('')
    try {
      await action()
      return true
    } catch (err) {
      setError(errorText(err))
      return false
    } finally {
      running.current = false
      setBusy('')
    }
  }
  return { busy, error, run, setError }
}
