// Tutor text: Markdown with math. Loaded on demand (state.tsx), so KaTeX costs
// nothing until Learn mode opens. KaTeX writes MathML, which the browser draws
// itself: no fonts or stylesheet to ship.
import { memo } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import math from 'remark-math'
import katex from 'rehype-katex'
import { useRoom } from '../ui-base.js'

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

export const Prose = memo(function Prose({ text }: { text: string }) {
  const { notice } = useRoom()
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
          a: ({ href, children }) => (
            <a
              role="button"
              tabIndex={0}
              title={'Copy link · ' + href}
              onClick={() => href && copyLink(href)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && href) void copyLink(href)
              }}
            >
              {children}
            </a>
          ),
          img: ({ alt }) => <i>{alt || 'Image'}</i>,
        }}
      >
        {dollars(text)}
      </Markdown>
    </div>
  )
})
