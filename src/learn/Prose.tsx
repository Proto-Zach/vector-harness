// Tutor text: Markdown with math. Loaded on demand (state.tsx), so KaTeX costs
// nothing until Learn mode opens. KaTeX writes MathML, which the browser draws
// itself: no fonts or stylesheet to ship.
import { memo, useContext, useMemo, type ReactElement } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import math from 'remark-math'
import katex from 'rehype-katex'
import { LoaderCircle } from 'lucide-react'
import { useRoom } from '../ui-base.js'
import { Drawing } from './LearnDrawing.js'
import { settle, type Block } from './drawing.js'
import { Sources } from './LearnSources.js'
import { cite } from './research.js'
import type { Source } from './types.js'

// Many models write \( \) and \[ \] whatever they are told; remark-math only
// knows dollars. A formula alone on its line gets the block form, so it is drawn
// large on its own line. Code is left alone.
export function dollars(text: string) {
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(
              /^([ \t]*)(?:\\\[([\s\S]+?)\\\]|\$\$([^$\n]+)\$\$)[ \t]*$/gm,
              (_, indent: string, a?: string, b?: string) =>
                ['$$', (a ?? b ?? '').trim(), '$$'].map((line) => indent + line).join('\n'),
            )
            .replace(/\\\[([\s\S]+?)\\\]/g, (_, tex: string) => `$$${tex}$$`)
            .replace(/\\\((.+?)\\\)/g, (_, tex: string) => `$${tex.trim()}$`),
    )
    .join('')
}

// Turns [s2] into a small link to the second source. A number without a source
// is dropped.
function citations(text: string, sources: Source[]) {
  if (!sources.length) return text
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : cite(part, (numbers) =>
            numbers
              .filter((n) => sources[n - 1])
              .map(
                (n) => `[${n}](<${sources[n - 1].url.replace(/[<>]/g, encodeURIComponent)}> "source ${n}")`,
              )
              .join(''),
          ),
    )
    .join('')
}

export const Prose = memo(function Prose({ text }: { text: string }) {
  const { notice } = useRoom()
  const sources = useContext(Sources)
  const shown = useMemo(() => settle(text), [text])
  const copyLink = async (href: string) => {
    await navigator.clipboard.writeText(href)
    notice('Link copied')
  }
  return (
    <div className="prose learn-prose">
      <Markdown
        remarkPlugins={[gfm, math]}
        rehypePlugins={[[katex, { output: 'mathml', throwOnError: false, errorColor: 'var(--muted)' }]]}
        components={{
          a: ({ href, title, children }) => (
            <a
              className={title?.startsWith('source ') ? 'learn-cite' : undefined}
              aria-label={title?.startsWith('source ') ? title : undefined}
              role="button"
              tabIndex={0}
              title={`Copy link · ${title?.startsWith('source ') ? sources[Number(title.slice(7)) - 1]?.title + ' · ' : ''}${href}`}
              onClick={() => href && copyLink(href)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && href) void copyLink(href)
              }}
            >
              {children}
            </a>
          ),
          pre: ({ children }) => {
            const code = (children as ReactElement<{ className?: string; children?: unknown }>)?.props
            const kind = /\blanguage-(svg|graph|demo)\b/i.exec(code?.className ?? '')?.[1].toLowerCase()
            return kind ? (
              <Drawing kind={kind as Block['kind']} source={String(code.children ?? '')} />
            ) : (
              <pre>{children}</pre>
            )
          },
          img: ({ alt }) => <i>{alt || 'Image'}</i>,
        }}
      >
        {citations(dollars(shown.text), sources)}
      </Markdown>
      {shown.drawing && (
        <div className="learn-sketching">
          <LoaderCircle className="loader" size={15} />
          Drawing…
        </div>
      )}
    </div>
  )
})
