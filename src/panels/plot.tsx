// Plot panel: renders a Vega-Lite spec. Agents write specs as JSON, which is
// declarative data rather than code, so a chart can't run scripts. The page's
// content security policy forbids eval, so Vega uses its AST interpreter.
import { useEffect, useRef, useState } from 'react'
import embed, { type Result } from 'vega-embed'
import { expressionInterpreter } from 'vega-interpreter'
import { RefreshCw } from 'lucide-react'
import type { PanelProps } from './contract.js'
import { errorText, IconBtn } from '../ui-base.js'

type PlotState = { spec?: Record<string, any>; file?: string }

// Vega's CSV reader compiles a parser with new Function, which the page's
// security policy blocks. Read CSV and TSV files here and inline the rows.
export function parseDelimited(text: string, sep: string) {
  const rows: string[][] = []
  let row: string[] = [],
    cell = '',
    quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"' && cell === '') quoted = true
    else if (c === sep) row.push(cell), (cell = '')
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell), rows.push(row), (row = []), (cell = '')
    } else cell += c
  }
  if (cell !== '' || row.length) row.push(cell), rows.push(row)
  const [head = [], ...body] = rows.filter((r) => r.some((x) => x !== ''))
  const value = (x: string) => (x.trim() !== '' && !isNaN(Number(x)) ? Number(x) : x)
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, value(r[i] ?? '')])))
}
async function prepare(spec: any, read: (file: string) => Promise<string>): Promise<any> {
  const walk = async (node: any): Promise<any> => {
    if (Array.isArray(node)) return Promise.all(node.map(walk))
    if (!node || typeof node !== 'object') return node
    const out: any = {}
    for (const [k, v] of Object.entries(node)) out[k] = await walk(v)
    const url = typeof out.url === 'string' ? out.url : ''
    const type = out.format?.type ?? (/\.tsv$/i.test(url) ? 'tsv' : /\.csv$/i.test(url) ? 'csv' : '')
    if (url && (type === 'csv' || type === 'tsv')) {
      if (/^[a-z]+:/i.test(url)) throw Error('Plots read data from project files only.')
      const { url: _, format, ...rest } = out
      return { ...rest, values: parseDelimited(await read(url), type === 'tsv' ? '\t' : (format?.delimiter ?? ',')) }
    }
    return out
  }
  const ready = await walk(spec)
  // Fill the panel unless the spec sets a size or composes several views.
  const composed = ['hconcat', 'vconcat', 'concat', 'facet', 'repeat'].some((k) => k in ready)
  if (!composed) {
    ready.width ??= 'container'
    ready.height ??= 'container'
  }
  return ready
}

export default function PlotPanel({ project, state, setState, setTitle, host }: PanelProps<PlotState>) {
  const box = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const [version, bump] = useState(0)
  useEffect(() => {
    return host.onCommand(async (name, args: PlotState) => {
      if (name !== 'show') throw Error('Unknown command')
      if (!args.spec && !args.file) throw Error('Give spec or file.')
      setState(args.spec ? { spec: args.spec } : { file: args.file })
      return 'Chart updated.'
    })
  }, [host])
  useEffect(() => {
    let result: Result | undefined
    let stale = false
    const read = async (file: string) => (await host.call('read', { project: project.id, file })).text as string
    void (async () => {
      try {
        setError('')
        const raw = state.spec ?? (state.file ? JSON.parse(await read(state.file)) : undefined)
        if (!raw || stale || !box.current) return
        const spec = await prepare(raw, read)
        if (typeof spec.title === 'string') setTitle(spec.title)
        else if (state.file) setTitle(state.file.split('/').pop()!)
        result = await embed(box.current, spec, {
          ast: true,
          expr: expressionInterpreter,
          theme: 'dark',
          renderer: 'svg',
          actions: { export: true, source: false, compiled: false, editor: false, fullscreen: false },
          config: { background: 'transparent', autosize: { type: 'fit', contains: 'padding' } },
          // Data URLs resolve to project files. Nothing is fetched from the network.
          loader: {
            sanitize: async (uri: string) => ({ href: uri }),
            load: async (uri: string) => {
              if (/^[a-z]+:/i.test(uri)) throw Error('Plots read data from project files only.')
              return read(uri)
            },
          } as any,
        })
        if (stale) result.finalize()
      } catch (e) {
        if (!stale) setError(errorText(e))
      }
    })()
    return () => {
      stale = true
      result?.finalize()
    }
  }, [JSON.stringify(state), version])
  // Fit the chart to the panel when it is resized.
  useEffect(() => {
    if (!box.current) return
    const observer = new ResizeObserver(() => window.dispatchEvent(new Event('resize')))
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [])
  const empty = !state.spec && !state.file
  return (
    <div className="plot-panel">
      {state.file && (
        <div className="subhead">
          <span className="cut grow">{state.file}</span>
          <IconBtn title="Reload" onClick={() => bump((n) => n + 1)}>
            <RefreshCw size={15} />
          </IconBtn>
        </div>
      )}
      {error && <p className="panel-error">{error}</p>}
      {empty && (
        <div className="panel-note">
          No chart yet. Ask an agent to plot something, or open a .vl.json file from the project.
        </div>
      )}
      <div ref={box} className="plot-canvas" />
    </div>
  )
}
