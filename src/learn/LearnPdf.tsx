// Adding a PDF to a new lesson and choosing its pages.
import { useRef, useState } from 'react'
import { FileText, LoaderCircle, X } from 'lucide-react'
import { IconBtn } from '../ui-base.js'
import { ErrorNote } from '../ui-kit.js'
import type { Pdf } from './pdf.js'
import { useAction } from './state.js'
import { maxPages } from './types.js'

// from and to are what was typed, so a field can be empty for a moment.
export type PdfChoice = { pdf: Pdf; from: string; to: string }

export function pagesProblem({ pdf, from, to }: PdfChoice): string {
  const [first, last] = [Number(from), Number(to)]
  const inside = (n: number) => Number.isInteger(n) && n >= 1 && n <= pdf.count
  if (!inside(first) || !inside(last)) return `Choose pages between 1 and ${pdf.count}.`
  if (last < first) return 'The last page comes before the first.'
  if (last - first >= maxPages)
    return `A lesson covers at most ${maxPages} pages. Choose a chapter or a smaller part.`
  return ''
}

export function AddPdf({ onAdd }: { onAdd: (choice: PdfChoice) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const { busy, error, run } = useAction()
  const [over, setOver] = useState(false)
  const add = (file: File | undefined) =>
    file &&
    void run('open', async () => {
      const { openPdf } = await import('./pdf.js')
      const pdf = await openPdf(file)
      onAdd({ pdf, from: '1', to: String(Math.min(pdf.count, maxPages)) })
    })
  return (
    <div
      className="learn-add-pdf"
      data-over={over || undefined}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        add(e.dataTransfer.files[0])
      }}
    >
      <button className="learn-quiet" disabled={!!busy} onClick={() => input.current!.click()}>
        {busy ? <LoaderCircle className="loader" size={14} /> : <FileText size={14} />}
        {busy ? 'Opening the PDF…' : 'Learn from a PDF'}
      </button>
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        aria-label="Choose a PDF"
        hidden
        onChange={(e) => {
          add(e.target.files?.[0])
          // So the same file can be chosen again.
          e.target.value = ''
        }}
      />
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  )
}

export function PdfCard({
  choice,
  onChange,
  onRemove,
}: {
  choice: PdfChoice
  onChange: (choice: PdfChoice) => void
  onRemove: () => void
}) {
  const { pdf, from, to } = choice
  const part = pdf.chapters.findIndex((c) => String(c.from) === from && String(c.to) === to)
  const problem = pagesProblem(choice)
  const field = (key: 'from' | 'to', label: string) => (
    <label className="learn-field">
      {label}
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={pdf.count}
        value={choice[key]}
        onChange={(e) => onChange({ ...choice, [key]: e.target.value })}
      />
    </label>
  )
  return (
    <section className="learn-quote learn-pdf" aria-label={pdf.name}>
      <div className="learn-quote-head">
        <FileText size={14} />
        <strong className="cut grow" title={pdf.name}>
          {pdf.name}
        </strong>
        <small>{pdf.count === 1 ? '1 page' : `${pdf.count} pages`}</small>
        <IconBtn title="Remove this PDF" onClick={onRemove}>
          <X size={15} />
        </IconBtn>
      </div>
      {pdf.count > 1 && (
        <div className="learn-pdf-pages">
          {pdf.chapters.length > 1 && (
            <label className="learn-field learn-pdf-part">
              Part
              <select
                value={part < 0 ? '' : part}
                onChange={(e) => {
                  const c = pdf.chapters[Number(e.target.value)]
                  if (e.target.value && c) onChange({ pdf, from: String(c.from), to: String(c.to) })
                }}
              >
                <option value="">Pages I choose</option>
                {pdf.chapters.map((c, i) => (
                  <option key={i} value={i}>
                    {'\u2003'.repeat(c.level) + c.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {field('from', 'First page')}
          {field('to', 'Last page')}
        </div>
      )}
      {problem ? (
        <small className="learn-pdf-problem" role="alert">
          {problem}
        </small>
      ) : (
        <small>
          {pdf.count > 1 && 'Page 1 is the first page of the file. '}The tutor reads the text, but can’t see
          pictures or figures.
        </small>
      )}
    </section>
  )
}
