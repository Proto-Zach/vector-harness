// Life mode's data in the window: the state kept by the main process, and the
// requests that change it. The rules for events are in types.ts.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { call, errorText } from '../ui-base.js'
import type { LifeOp, LifeState } from './types.js'

export type LifeView = 'today' | 'setup'
export type LifeData = {
  state?: LifeState
  // Why the state could not be loaded from the main process.
  error: string
  view: LifeView
  show: (view: LifeView) => void
  // Runs a request, then loads the result. Throws on failure.
  act: (op: LifeOp, data?: Record<string, unknown>) => Promise<void>
}

export function useLife(active: boolean): LifeData {
  const [state, setState] = useState<LifeState>()
  const [error, setError] = useState('')
  const [view, show] = useState<LifeView>('today')
  const now = useRef({ active, seq: 0, shown: 0 }).current
  now.active = active

  const load = useCallback(async () => {
    const seq = ++now.seq
    try {
      const next: LifeState = await call('lifeState')
      if (seq < now.shown) return
      now.shown = seq
      setState(next)
      setError('')
    } catch (err) {
      if (seq === now.seq) setError(errorText(err))
    }
  }, [])
  const act = useCallback(
    async (op: LifeOp, data: Record<string, unknown> = {}) => {
      await call(op, data)
      await load()
    },
    [load],
  )

  // The desktop window shows the site's menu in every space once it is connected.
  useEffect(() => void load(), [load])
  // What is saved shows at once; the site's answer follows as an event.
  useEffect(() => {
    if (!active) return
    const refresh = () => {
      // Loading again when it fails also moves the age of the data along.
      if (!document.hidden) void act('lifeRefresh').catch((err) => setError(errorText(err)))
    }
    void load()
    refresh()
    const timer = setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [active, act, load])
  useEffect(() => {
    // Events come in bursts; one fetch answers all of them.
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = window.room.subscribe((event) => {
      if (now.active && (!event || event.thread === 'life'))
        timer ??= setTimeout(() => ((timer = undefined), void load()), 60)
    })
    return () => {
      stop()
      clearTimeout(timer)
    }
  }, [load])

  return useMemo(() => ({ state, error, view, show, act }), [state, error, view, act])
}
