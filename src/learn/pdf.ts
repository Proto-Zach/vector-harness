// Reads the text of a PDF in the window, so the file itself stays on the
// learner's device. Only loaded once someone adds a PDF.
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import type { Page } from './types.js'

export type Chapter = { title: string; from: number; to: number; level: number }
export type Pdf = {
  name: string
  count: number
  chapters: Chapter[]
  // Throws if the pages hold too little text to teach from.
  read: (from: number, to: number, onPage?: (done: number) => void) => Promise<Page[]>
  close: () => void
}

const maxBytes = 150 * 1024 * 1024

// Text arrives in pieces with their position. Lines are joined into
// paragraphs, and a word split over two lines is put back together.
async function pageText(page: PDFPageProxy): Promise<string> {
  const { items } = await page.getTextContent()
  let text = ''
  let bottom: number | undefined
  for (const item of items) {
    if (!('str' in item)) continue
    const y = item.transform[5]
    // More than a line's gap starts a new paragraph.
    if (item.str.trim() && bottom !== undefined && bottom - y > item.height * 1.8 && item.height)
      text = text.trimEnd() + '\n\n'
    if (item.str.trim()) bottom = y
    text += item.str + (item.hasEOL ? '\n' : '')
  }
  return (
    text
      // Control characters and halves of broken pairs come from odd fonts.
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f\ufffd]|\p{Cs}/gu, '')
      .replace(/(\p{Ll})-\n(?=\p{Ll})/gu, '$1')
      .replace(/(\S-)\n(?=\S)/g, '$1')
      .replace(/([^\n])\n(?!\n)/g, '$1 ')
      .replace(/[ \t\u00a0]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  )
}

// Judged by the height of a letter or A4 page. A wrong guess costs one page.
const isMidway = ([, how, , top]: any[]) =>
  how?.name === 'XYZ' && typeof top === 'number' && top > 0 && top < 640

// Bookmarks, two levels deep. Each runs until the next one of its level or above.
async function chaptersOf(doc: PDFDocumentProxy): Promise<Chapter[]> {
  type Mark = { title: string; dest: string | unknown[] | null; items: Mark[] }
  const outline = ((await doc.getOutline()) ?? []) as Mark[]
  // midway: it starts below the top of its page, which the one before shares.
  const found: (Chapter & { midway: boolean })[] = []
  const walk = async (marks: Mark[], level: number) => {
    for (const mark of marks) {
      if (found.length >= 300) return
      try {
        const dest = typeof mark.dest === 'string' ? await doc.getDestination(mark.dest) : mark.dest
        const target = dest?.[0]
        const from =
          typeof target === 'number' ? target + 1 : target ? (await doc.getPageIndex(target as any)) + 1 : 0
        const title = mark.title.replace(/\s+/g, ' ').trim().slice(0, 120)
        if (from && title) found.push({ title, from, to: doc.numPages, level, midway: isMidway(dest!) })
      } catch {
        // A bookmark that points nowhere is common, and no reason to stop.
      }
      if (level < 1) await walk(mark.items ?? [], level + 1)
    }
  }
  await walk(outline, 0)
  for (const [i, c] of found.entries()) {
    const next = found.slice(i + 1).find((other) => other.level <= c.level)
    if (next) c.to = Math.max(c.from, next.midway ? next.from : next.from - 1)
  }
  return found.map(({ midway: _midway, ...c }) => c)
}

type Lib = typeof import('pdfjs-dist')
export async function readPdf(lib: Pick<Lib, 'getDocument'>, name: string, data: Uint8Array): Promise<Pdf> {
  const task = lib.getDocument({ data, isEvalSupported: false } as any)
  let doc: PDFDocumentProxy
  try {
    doc = await task.promise
  } catch (error) {
    void task.destroy()
    if ((error as Error)?.name === 'PasswordException')
      throw Error('This PDF is locked with a password. Save a copy without the password and add that.')
    throw Error('This file could not be read as a PDF. It may be damaged, or not a PDF at all.')
  }
  const cache = new Map<number, string>()
  return {
    name,
    count: doc.numPages,
    chapters: await chaptersOf(doc).catch(() => []),
    async read(from, to, onPage) {
      const pages: Page[] = []
      for (let n = from; n <= to; n++) {
        let text = cache.get(n)
        if (text === undefined) {
          const page = await doc.getPage(n)
          text = await pageText(page)
          cache.set(n, text)
          page.cleanup()
        }
        pages.push({ n, text })
        onPage?.(pages.length)
      }
      if (pages.reduce((sum, p) => sum + p.text.length, 0) < 200)
        throw Error(
          'There is almost no text on these pages. They may be scans or pictures, which Learn can’t read yet. Try other pages, or a PDF where you can select the text.',
        )
      return pages
    },
    close: () => void task.destroy(),
  }
}

export async function openPdf(file: File): Promise<Pdf> {
  if (file.size > maxBytes) throw Error('This PDF is larger than 150 MB. Split it and add the part you need.')
  // The legacy build also runs in older phone browsers.
  const [lib, worker] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ])
  lib.GlobalWorkerOptions.workerSrc = worker.default
  return readPdf(lib, file.name, new Uint8Array(await file.arrayBuffer()))
}
