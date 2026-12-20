// The PDF preview: pdf.js (Apache-2.0) viewer with lazy page rendering, a
// text layer for selection, zoom, SyncTeX highlights and double-click to jump
// to the source. The scroll position and zoom survive recompiles.

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import * as pdfjs from 'pdfjs-dist'
import { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'pdfjs-dist/web/pdf_viewer.css'
import { Minus, Plus, Maximize2 } from 'lucide-react'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export type Rect = { x: number; y: number; w: number; h: number }
export type PdfHandle = {
  // Scrolls to a SyncTeX result and flashes its rectangles.
  show: (page: number, rects: Rect[]) => void
  text: (first?: number, last?: number) => Promise<{ pages: number; text: string }>
  pages: () => number
}
type Props = {
  data: Uint8Array | null
  scale: string
  onScale: (scale: string) => void
  // Double-click on a page: PDF points from the page's top-left corner.
  onInverse: (page: number, x: number, y: number) => void
}

const Pdf = forwardRef<PdfHandle, Props>(function Pdf({ data, scale, onScale, onInverse }, ref) {
  const container = useRef<HTMLDivElement>(null)
  const viewer = useRef<PDFViewer | null>(null)
  const doc = useRef<pdfjs.PDFDocumentProxy | null>(null)
  const loading = useRef<pdfjs.PDFDocumentLoadingTask | null>(null)
  const [page, setPage] = useState(1)
  const [count, setCount] = useState(0)
  const [error, setError] = useState('')
  const latest = useRef({ scale, onScale, onInverse })
  latest.current = { scale, onScale, onInverse }

  useEffect(() => {
    const bus = new EventBus()
    const links = new PDFLinkService({ eventBus: bus })
    const v = new PDFViewer({
      container: container.current!,
      eventBus: bus,
      linkService: links,
      removePageBorders: false,
      textLayerMode: 1,
      annotationMode: pdfjs.AnnotationMode.ENABLE,
    } as any)
    links.setViewer(v)
    viewer.current = v
    bus.on('pagechanging', (e: any) => setPage(e.pageNumber))
    bus.on('scalechanging', (e: any) => {
      const next = e.presetValue || String(Math.round(e.scale * 100) / 100)
      if (next !== latest.current.scale) latest.current.onScale(next)
    })
    // Keep "page-width" fitted when the panel is resized.
    const resize = new ResizeObserver(() => {
      if (v.pagesCount && /^page-/.test(String(v.currentScaleValue)))
        v.currentScaleValue = v.currentScaleValue
    })
    resize.observe(container.current!)
    return () => {
      resize.disconnect()
      v.cleanup()
      void loading.current?.destroy()
    }
  }, [])

  // Load each new PDF, keeping the scroll position of the last one.
  useEffect(() => {
    const v = viewer.current
    if (!v) return
    if (!data) {
      v.setDocument(null as any)
      setCount(0)
      return
    }
    let stale = false
    const box = container.current!
    const keep = { top: box.scrollTop, left: box.scrollLeft, had: !!doc.current }
    // pdf.js transfers the buffer to its worker, so hand it a copy.
    const task = pdfjs.getDocument({
      data: data.slice(),
      isEvalSupported: false,
      disableAutoFetch: true,
    } as any)
    task.promise.then(
      (next) => {
        if (stale) return void task.destroy()
        const old = loading.current
        doc.current = next
        loading.current = task
        setError('')
        setCount(next.numPages)
        const restore = () => {
          v.eventBus.off('pagesinit', restore)
          v.currentScaleValue = latest.current.scale || 'page-width'
          if (keep.had) {
            box.scrollTop = keep.top
            box.scrollLeft = keep.left
          }
        }
        v.eventBus.on('pagesinit', restore)
        v.setDocument(next)
        ;(v as any).linkService?.setDocument(next)
        void old?.destroy()
      },
      (e) => !stale && setError(String(e?.message || e)),
    )
    return () => {
      stale = true
    }
  }, [data])

  useEffect(() => {
    const v = viewer.current
    if (v?.pagesCount && scale && String(v.currentScaleValue) !== scale) v.currentScaleValue = scale
  }, [scale])

  useImperativeHandle(ref, () => ({
    show(pageNumber, rects) {
      const v = viewer.current
      if (!v?.pagesCount) return
      const view = v.getPageView(pageNumber - 1) as any
      if (!view) return
      const height = view.viewport.viewBox[3]
      const top = rects.length ? Math.min(...rects.map((r) => r.y)) : 0
      v.scrollPageIntoView({
        pageNumber,
        destArray: [null, { name: 'XYZ' }, null, height - top + 60, null],
      } as any)
      // Highlights are drawn once the page view exists.
      requestAnimationFrame(() => {
        const div: HTMLElement = view.div
        div.querySelectorAll('.latex-sync').forEach((n) => n.remove())
        for (const r of rects) {
          const left = view.viewport.viewBox[0]
          const [x1, y1] = view.viewport.convertToViewportPoint(left + r.x, height - r.y - r.h)
          const [x2, y2] = view.viewport.convertToViewportPoint(left + r.x + r.w, height - r.y)
          const mark = document.createElement('div')
          mark.className = 'latex-sync'
          Object.assign(mark.style, {
            left: Math.min(x1, x2) + 'px',
            top: Math.min(y1, y2) + 'px',
            width: Math.abs(x2 - x1) + 'px',
            height: Math.abs(y2 - y1) + 'px',
          })
          div.appendChild(mark)
        }
        setTimeout(() => div.querySelectorAll('.latex-sync').forEach((n) => n.remove()), 2500)
      })
    },
    async text(first = 1, last) {
      const d = doc.current
      if (!d) return { pages: 0, text: '' }
      const end = Math.min(last ?? d.numPages, d.numPages)
      const out: string[] = []
      for (let n = Math.max(1, first); n <= end; n++) {
        const content = await (await d.getPage(n)).getTextContent()
        const words = content.items.map((i: any) => (i.str ?? '') + (i.hasEOL ? '\n' : '')).join('')
        out.push(`--- page ${n} ---\n${words.trim()}`)
      }
      return { pages: d.numPages, text: out.join('\n\n') }
    },
    pages: () => doc.current?.numPages ?? 0,
  }))

  const onDoubleClick = (e: React.MouseEvent) => {
    const v = viewer.current
    const pageDiv = (e.target as HTMLElement).closest('.page') as HTMLElement | null
    if (!v || !pageDiv) return
    const n = Number(pageDiv.dataset.pageNumber)
    const view = v.getPageView(n - 1) as any
    const box = pageDiv.getBoundingClientRect()
    const [x, y] = view.viewport.convertToPdfPoint(
      e.clientX - box.left - pageDiv.clientLeft,
      e.clientY - box.top - pageDiv.clientTop,
    )
    latest.current.onInverse(n, x - view.viewport.viewBox[0], view.viewport.viewBox[3] - y)
  }

  const zoom = (factor: number) => {
    const v = viewer.current
    if (!v?.pagesCount) return
    const next = Math.max(0.25, Math.min(5, Math.round(v.currentScale * factor * 100) / 100))
    onScale(String(next))
  }

  return (
    <div className="latex-pdf">
      <div className="latex-pdf-bar">
        <span className="latex-muted">{count ? `Page ${page} of ${count}` : ''}</span>
        <span className="latex-gap" />
        <button title="Zoom out" onClick={() => zoom(1 / 1.15)}>
          <Minus size={14} />
        </button>
        <select
          value={scale === '1' ? '1' : /^[\d.]+$/.test(scale) ? 'custom' : scale}
          onChange={(e) => e.target.value !== 'custom' && onScale(e.target.value)}
          title="Zoom"
        >
          <option value="page-width">Fit width</option>
          <option value="page-fit">Fit page</option>
          <option value="1">100%</option>
          {/^[\d.]+$/.test(scale) && scale !== '1' && (
            <option value="custom">{Math.round(Number(scale) * 100)}%</option>
          )}
        </select>
        <button title="Zoom in" onClick={() => zoom(1.15)}>
          <Plus size={14} />
        </button>
        <button title="Fit width" onClick={() => onScale('page-width')}>
          <Maximize2 size={14} />
        </button>
      </div>
      <div
        className="latex-pdf-scroll"
        ref={container}
        onDoubleClick={onDoubleClick}
        title="Double-click to jump to the source"
      >
        <div className="pdfViewer" />
      </div>
      {!data && <div className="latex-pdf-empty">Compile to see the PDF here.</div>}
      {error && <div className="latex-pdf-empty">Could not show the PDF: {error}</div>}
    </div>
  )
})
export default Pdf
