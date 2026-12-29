// What was looked up on the web for a lesson, and the numbers that point to it.
import { createContext, useState } from 'react'
import { ChevronDown, Globe, LoaderCircle } from 'lucide-react'
import { useRoom } from '../ui-base.js'
import { ErrorNote } from '../ui-kit.js'
import { useAction, type LearnState } from './state.js'
import type { Research, Source } from './types.js'

// The open lesson's sources, for citations in the tutor's text.
export const Sources = createContext<Source[]>([])

const site = (url: string) => new URL(url).hostname.replace(/^www\./, '')

export function LookedUp({ research, act }: { research: Research; act: LearnState['act'] }) {
  const [open, setOpen] = useState(false)
  const { busy, error, run } = useAction()
  const { notice } = useRoom()
  const { state, sources } = research
  const copy = async (url: string) => {
    await navigator.clipboard.writeText(url)
    notice('Link copied')
  }
  if (state === 'done')
    return (
      <div className="learn-web">
        <button className="learn-quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Globe size={14} />
          {sources.length} {sources.length === 1 ? 'source' : 'sources'} from the web
          <ChevronDown size={14} className={open ? undefined : 'closed'} />
        </button>
        {open && (
          <ol>
            {sources.map((s) => (
              <li key={s.url}>
                <button title={'Copy link · ' + s.url} onClick={() => void copy(s.url)}>
                  {s.title}
                </button>
                <small>{site(s.url)}</small>
                <p>{s.says}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
    )
  return (
    <div className="learn-web">
      <div className="learn-web-line" role="status">
        {state === 'working' ? <LoaderCircle className="loader" size={14} /> : <Globe size={14} />}
        <span>
          {state === 'working'
            ? 'Looking up your goal on the web…'
            : state === 'stopped'
              ? 'Web search stopped. The lesson goes on without it.'
              : `The web search didn’t work, so the lesson goes on without it. ${research.error ?? ''}`}
        </span>
        {state === 'working' && (
          <button
            className="learn-quiet"
            disabled={!!busy}
            onClick={() => void run('stop', () => act('learnNoResearch'))}
          >
            Go on without it
          </button>
        )}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  )
}
