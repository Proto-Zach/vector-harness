// The pages of a PDF a lesson is about: which of them a step needs, and how
// they are written into the tutor's prompt.
import type { Page } from './types.js'

const maxIdeaPages = 8

// "3-5, 8" as page numbers, without any that are outside the document.
export function readPages(text: string, from: number, to: number): number[] {
  const found = new Set<number>()
  for (const [, first, last] of text.matchAll(/(\d+)(?:\s*(?:-|–|—|to)\s*(?:p{1,2}\.?\s*)?(\d+))?/gi)) {
    const start = Math.max(from, Number(first))
    const end = Math.min(to, Number(last ?? first))
    for (let n = start; n <= end && found.size < maxIdeaPages; n++) found.add(n)
  }
  return [...found].sort((a, b) => a - b)
}

// [3, 4, 5, 8] as "3 to 5, 8".
export function pageRanges(pages: number[]): string {
  const runs: [number, number][] = []
  for (const n of pages) {
    const last = runs.at(-1)
    if (last && n === last[1] + 1) last[1] = n
    else runs.push([n, n])
  }
  return runs.map(([a, b]) => (a === b ? `${a}` : b === a + 1 ? `${a}, ${b}` : `${a} to ${b}`)).join(', ')
}

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])

// The pages that share the most telling words with the text, best first.
export function closest(pages: Page[], text: string, count: number): number[] {
  const wanted = words(text)
  const has = pages.map((p) => ({ n: p.n, words: words(p.text) }))
  const score = new Map<number, number>()
  for (const word of wanted) {
    const holders = has.filter((p) => p.words.has(word))
    // A word on every page says nothing about where to look.
    for (const p of holders) score.set(p.n, (score.get(p.n) ?? 0) + Math.log(pages.length / holders.length))
  }
  return [...score]
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, count)
    .map(([n]) => n)
}

const cutMark = ' [rest of this page left out]'
const label = (n: number) => `[Page ${n}]\n`

// Whole pages if they fit. Otherwise every page keeps its start: short pages
// stay whole and the long ones share what is left.
export function writePages(pages: Page[], space: number): string {
  const room = space - pages.reduce((sum, p) => sum + label(p.n).length + 2, 0)
  let cap = Infinity
  if (pages.reduce((sum, p) => sum + p.text.length, 0) > room) {
    let left = room
    const sizes = pages.map((p) => p.text.length).sort((a, b) => a - b)
    for (const [i, size] of sizes.entries()) {
      cap = Math.max(0, Math.floor(left / (sizes.length - i)))
      if (size > cap) break
      left -= size
    }
  }
  const write = (text: string) =>
    text.length <= cap ? text : cap <= cutMark.length ? '' : text.slice(0, cap - cutMark.length) + cutMark
  return pages.map((p) => label(p.n) + write(p.text)).join('\n\n')
}

// Everything if it fits, else the wanted pages. Without any, every page's start.
export function choosePages(pages: Page[], wanted: number[], space: number): Page[] {
  const all = pages.reduce((sum, p) => sum + p.text.length + label(p.n).length + 2, 0)
  if (all <= space || !wanted.length) return pages
  return pages.filter((p) => wanted.includes(p.n))
}
