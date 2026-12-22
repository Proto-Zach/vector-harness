// The panel's side of the shared CAD session: follows the live part, sends
// edits as small operations and builds the geometry to show.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { parsePart, type Part } from '../../cad/doc.js'
import type { CadOp } from '../../cad/ops.js'
import type { Picked, SessionState } from '../../cad/session.js'
import type { FeatureStatus, Stats } from '../../cad/kernel.js'
import type { RuleResult } from '../../cad/rules.js'
import { fullName } from '../../cad/selectors.js'
import type { PanelHost } from '../contract.js'
import type { Pick, WireGhost, WireMesh } from './viewer.js'

export type BuildResult = {
  status: FeatureStatus[]
  error?: string
  params?: Record<string, number>
  stats: Stats
  meshes: WireMesh[]
}
export type PreviewResult = {
  status: FeatureStatus[]
  error?: string
  added: WireGhost[]
  removed: WireGhost[]
  changes: string[]
}

export function useCadModel(host: PanelHost, file: string | null) {
  const [session, setSession] = useState<SessionState>()
  const [result, setResult] = useState<BuildResult>()
  const [rules, setRules] = useState<RuleResult[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [upTo, setUpTo] = useState<number>()
  const live = useRef<SessionState>(undefined)
  const seq = useRef(0)
  const built = useRef<{ key: string; result: BuildResult }>(undefined)
  const rev = useRef<number>(undefined)

  const take = useCallback((s: SessionState) => {
    live.current = s
    setSession(s)
  }, [])

  // Waits for changes from the main process, so edits by agents show at once.
  useEffect(() => {
    live.current = undefined
    built.current = undefined
    setSession(undefined)
    setResult(undefined)
    setRules([])
    setError('')
    setUpTo(undefined)
    if (!file) return
    let stop = false
    const follow = async () => {
      while (!stop) {
        try {
          const now: SessionState | undefined = live.current
          const s: SessionState = await host.service('watch', { file, epoch: now?.epoch, tick: now?.tick })
          if (stop) return
          if (s.epoch !== live.current?.epoch || s.tick !== live.current?.tick) take(s)
        } catch (e) {
          if (stop) return
          setError((e as Error).message)
          await new Promise((r) => setTimeout(r, 1500))
        }
      }
    }
    void follow()
    return () => {
      stop = true
    }
  }, [file, host])

  const text = session?.text ?? ''
  const part = useMemo<Part | undefined>(() => {
    if (!text || session?.problem) return
    try {
      return parsePart(text)
    } catch {
      return
    }
  }, [text, session?.problem])

  const build = useCallback(
    async (source: string, until?: number) => {
      const key = (until ?? '') + '\n' + source
      if (built.current?.key === key) return built.current.result
      const mine = ++seq.current
      setBusy(true)
      try {
        const r: BuildResult = await host.service('build', { text: source, upTo: until })
        if (mine === seq.current) {
          built.current = { key, result: r }
          setResult(r)
          setError(r.error || '')
        }
        return r
      } catch (e) {
        if (mine === seq.current) setError((e as Error).message)
        throw e
      } finally {
        if (mine === seq.current) setBusy(false)
      }
    },
    [host],
  )
  useEffect(() => {
    if (!text) return
    if (session?.problem) return setError(session.problem)
    build(text, upTo).catch(() => {})
  }, [text, session?.problem, upTo, build])
  // Shows another version of the part for a moment, such as a joint being
  // moved. Only the latest one asked for is built.
  const driven = useRef<string>(undefined)
  const driving = useRef(false)
  const drive = useCallback(
    async (source: string) => {
      driven.current = source
      if (driving.current) return
      driving.current = true
      let done: string | undefined
      while (driven.current !== undefined && driven.current !== done) {
        done = driven.current
        await build(done).catch(() => {})
      }
      driving.current = false
    },
    [build],
  )
  const settle = useCallback(() => {
    driven.current = undefined
    if (live.current && !live.current.problem) build(live.current.text, upTo).catch(() => {})
  }, [build, upTo])
  useEffect(() => {
    if (!part?.rules?.length) return setRules([])
    let stop = false
    host.service('rules', { text }).then(
      (r) => !stop && setRules(r),
      () => {},
    )
    return () => {
      stop = true
    }
  }, [text])
  rev.current = session?.rev

  // The latest part as the main process has it, built. For agents' snapshots
  // right after an edit.
  const fresh = useCallback(async () => {
    if (!file) throw Error('Open a part first.')
    const s: SessionState = await host.service('watch', { file, wait: 0 })
    take(s)
    if (s.problem) throw Error(s.problem)
    return build(s.text, upTo)
  }, [file, host, build, upTo])

  const run = useCallback(
    async (op: string, data: Record<string, unknown> = {}) => {
      if (!file) throw Error('Open or create a part first.')
      try {
        const out = await host.service(op, { file, ...data })
        setError('')
        return out
      } catch (e) {
        setError((e as Error).message)
        throw e
      }
    },
    [file, host],
  )
  // Edits report their own failure in the panel, so callers may ignore it.
  const edit = useCallback(
    (ops: CadOp[], label?: string) =>
      run('edit', { ops, label, base: rev.current }).then(
        () => true,
        () => false,
      ),
    [run],
  )
  return {
    session,
    text,
    part,
    result,
    rules,
    busy,
    error,
    setError,
    upTo,
    setUpTo,
    fresh,
    run,
    edit,
    drive,
    settle,
  }
}
export type CadModel = ReturnType<typeof useCadModel>

// Between what the viewer hits (positions in the current mesh) and what people
// and agents share (lasting names).
export function toTarget(p: Pick, meshes: WireMesh[]): Picked {
  const m = meshes.find((x) => x.id === p.body)
  const info = p.kind === 'face' ? m?.faceInfo[p.index] : p.kind === 'edge' ? m?.edgeInfo[p.index] : undefined
  return {
    body: p.body,
    kind: p.kind,
    ...(info && { name: fullName(info) }),
    ...(p.point && { point: p.point }),
  }
}
export function toPick(t: Picked, meshes: WireMesh[]): Pick | undefined {
  const m = t.body ? meshes.find((x) => x.id === t.body) : meshes.at(-1)
  if (!m) return
  if (t.kind === 'body') return { body: m.id, kind: 'body', index: 0 }
  if (t.kind === 'vertex') return t.point && { body: m.id, kind: 'vertex', index: 0, point: t.point }
  const list = t.kind === 'face' ? m.faceInfo : m.edgeInfo
  const wanted = t.kind === 'edge' ? sortEdge(t.name) : t.name
  let index = list.findIndex((e) => fullName(e) === wanted)
  if (index < 0) index = list.findIndex((e) => e.name === wanted)
  return index < 0 ? undefined : { body: m.id, kind: t.kind, index, point: t.point }
}
const sortEdge = (name = '') => {
  const [base, nth] = name.split('#')
  return base.split('|').sort().join('|') + (nth ? '#' + nth : '')
}
