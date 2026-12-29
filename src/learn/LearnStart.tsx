// The start view: what do you want to understand?
import { useState, useSyncExternalStore } from 'react'
import { ChevronDown, Globe, LoaderCircle } from 'lucide-react'
import { ModelSelect } from '../ui-base.js'
import { ErrorNote } from '../ui-kit.js'
import { MaterialQuote, useModel } from './LearnParts.js'
import { AddPdf, PdfCard, pagesProblem, type PdfChoice } from './LearnPdf.js'
import { canResearch } from './research.js'
import { useAction, type LearnState } from './state.js'
import { dropMaterial, pendingMaterial, watchMaterial } from './teach.js'
import { maxMaterial } from './types.js'

const NEW = 'new'
const WEB_KEY = 'vector.learn.web'

const empty = { goal: '', background: '', subject: '', name: '' }
// Kept while the window is open, so looking at another lesson loses nothing.
let saved = empty
let savedPdf: PdfChoice | undefined

export function LearnStart({ learn, compact }: { learn: LearnState; compact: boolean }) {
  const [form, setForm] = useState(saved)
  const [more, setMore] = useState(!!saved.background)
  const [chosen, setChosen] = useState(savedPdf)
  const { model, choose, remember } = useModel()
  const material = useSyncExternalStore(watchMaterial, pendingMaterial)
  // Text sent here from Work takes the PDF's place until it is removed.
  const pdf = material ? undefined : chosen
  const choosePdf = (next: PdfChoice | undefined) => {
    if (chosen && next?.pdf !== chosen.pdf) chosen.pdf.close()
    setChosen((savedPdf = next))
  }
  const [web, setWeb] = useState(() => localStorage.getItem(WEB_KEY) === 'on')
  // A PDF or a text from Work is its own source.
  const searchable = !material && !pdf && !!model && canResearch(model)
  const [read, setRead] = useState(0)
  const { busy, error, run } = useAction()
  const change = (part: Partial<typeof form>) => setForm((saved = { ...form, ...part }))
  const demo = model?.provider === 'demo'
  const subjects = learn.list?.subjects || []
  const subject = subjects.some((s) => s.id === form.subject) || form.subject === NEW ? form.subject : ''
  const goal =
    form.goal.trim() ||
    (material
      ? 'Understand this: ' + material.label
      : pdf
        ? `Understand ${pdf.pdf.name}${pdf.pdf.count > 1 ? `, pages ${pdf.from} to ${pdf.to}` : ''}`
        : '')
  const ready = !!goal && !!model && !(pdf && pagesProblem(pdf))
  const start = () =>
    ready &&
    model &&
    run('start', async () => {
      setRead(0)
      const pages = pdf && (await pdf.pdf.read(Number(pdf.from), Number(pdf.to), setRead))
      const background = more && form.background.trim()
      await learn.create('learnCreate', {
        goal,
        model: model.id,
        ...(background && { background }),
        ...(searchable && web && { research: true }),
        ...(material && { material: material.text }),
        ...(pdf && { pdf: { name: pdf.pdf.name, pages } }),
        ...(subject === NEW ? form.name.trim() && { subjectName: form.name.trim() } : subject && { subject }),
      })
      remember()
      saved = empty
      if (pdf) choosePdf(undefined)
      // Unless something else was sent here meanwhile.
      if (pendingMaterial() === material) dropMaterial()
    })
  return (
    <div className="y-scroll">
      <div
        className="learn-start"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            void start()
          }
        }}
      >
        <h1 id="learn-goal">What do you want to understand?</h1>
        <p>
          The tutor finds what you already know, maps the ideas between there and your goal, then teaches them
          one at a time.
        </p>
        {material && (
          <MaterialQuote
            key={material.text}
            title={material.label}
            text={material.text}
            note={
              material.trimmed
                ? `This was too long, so only the first ${maxMaterial.toLocaleString('en-US')} characters are used.`
                : undefined
            }
            onRemove={dropMaterial}
          />
        )}
        {pdf && <PdfCard choice={pdf} onChange={choosePdf} onRemove={() => choosePdf(undefined)} />}
        <textarea
          aria-labelledby="learn-goal"
          // On a phone this would open the keyboard over the page.
          autoFocus={!compact}
          rows={4}
          placeholder={
            material
              ? 'What about this do you want to understand? Leave it empty for all of it.'
              : pdf
                ? 'What in these pages do you want to understand? Leave it empty for all of it.'
                : 'For example: why a wing makes lift, well enough to explain it to a friend'
          }
          value={form.goal}
          onChange={(e) => change({ goal: e.target.value })}
        />
        {!material && !pdf && <AddPdf onAdd={choosePdf} />}
        {searchable && (
          <label className="learn-web-choice">
            <input
              type="checkbox"
              checked={web}
              onChange={(e) => {
                localStorage.setItem(WEB_KEY, e.target.checked ? 'on' : 'off')
                setWeb(e.target.checked)
              }}
            />
            <span>
              <Globe size={14} /> Look it up on the web
              <small>
                Searches for your goal while you answer the first questions. The tutor names its sources.
              </small>
            </span>
          </label>
        )}
        <div>
          <button className="learn-quiet" aria-expanded={more} onClick={() => setMore(!more)}>
            <ChevronDown size={14} className={more ? undefined : 'closed'} />
            What do you already know?
          </button>
          {more && (
            <textarea
              aria-label="What do you already know?"
              rows={3}
              placeholder="Optional. Courses, projects, or the point where it stops making sense."
              value={form.background}
              onChange={(e) => change({ background: e.target.value })}
            />
          )}
        </div>
        <div className="learn-pair">
          <label className="learn-field">
            Subject
            <select value={subject} onChange={(e) => change({ subject: e.target.value })}>
              <option value="">No subject</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
              <option value={NEW}>New subject</option>
            </select>
          </label>
          <label className="learn-field">
            Model
            <ModelSelect value={model?.id || ''} onChange={choose} />
          </label>
        </div>
        {subject === NEW && (
          <input
            aria-label="New subject name"
            maxLength={100}
            placeholder="Subject name"
            value={form.name}
            onChange={(e) => change({ name: e.target.value })}
          />
        )}
        {demo && <small>The demo model gives an offline sample lesson, whatever you ask.</small>}
        {(error || learn.error) && <ErrorNote>{error || learn.error}</ErrorNote>}
        <div className="learn-actions">
          <button className="primary" disabled={!ready || !!busy} title="Ctrl+Enter" onClick={start}>
            {busy && <LoaderCircle className="loader" size={15} />}
            {busy && pdf && read < Number(pdf.to) - Number(pdf.from) + 1
              ? `Reading page ${Number(pdf.from) + read}…`
              : 'Start lesson'}
          </button>
        </div>
      </div>
    </div>
  )
}
