// Reads a TeX log into a list of problems with file and line numbers.
//
// TeX logs are free-form. Errors come in two shapes: "file:line: message"
// when the engine runs with -file-line-error (TeX Live runs do), and
// "! message" followed by an "l.<line>" context line otherwise (Tectonic).
// Warnings name the input line in their text. The file a message belongs to
// is tracked with the parentheses TeX prints when it opens and closes files.
// Written for Vector; it shares no code with other log parsers.

export type Level = 'error' | 'warning' | 'box' | 'info'
export type Issue = {
  level: Level
  message: string
  // File as printed in the log, relative to the main file's folder when it is
  // inside it. Undefined when the log does not say.
  file?: string
  line?: number
  // The source text TeX showed where it stopped, for errors.
  context?: string
}

const FILE_LINE = /^((?:[A-Za-z]:)?[^:\n]*?\.[A-Za-z0-9]+):(\d+): (.*)$/
const OPEN_FILE = /^\(((?:[A-Za-z]:)?[^\s()"]+?\.[A-Za-z0-9]{1,8}|"[^"]+")/
const WARNING = /^((?:LaTeX|Package [\w@.-]+|Class [\w@.-]+|pdfTeX|LaTeX Font|LaTeX3?) Warning): (.*)$/
const BOX =
  /^(Over|Under)full \\[hv]box .*?(?:at lines? (\d+)(?:--\d+)?|has occurred while \\output is active|detected at line (\d+))/

export function parseLog(log: string): Issue[] {
  const lines = log.replace(/\r\n?/g, '\n').split('\n')
  const issues: Issue[] = []
  const stack: (string | null)[] = []
  const current = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]) return stack[i] as string
    return undefined
  }
  const seen = new Set<string>()
  const add = (issue: Issue) => {
    issue.message = issue.message.replace(/\s+/g, ' ').trim()
    if (issue.level === 'error') {
      // TeX's closing words after a real error add nothing; lend their line
      // to the error before them if it had none.
      if (/^==> Fatal error occurred/.test(issue.message)) return
      const prev = issues[issues.length - 1]
      if (/^Emergency stop\.?$/.test(issue.message) && prev?.level === 'error') {
        if (!prev.line && issue.line) ((prev.line = issue.line), (prev.context ??= issue.context))
        return
      }
    }
    if (issue.file) issue.file = tidy(issue.file)
    const key = [issue.level, issue.file, issue.line, issue.message].join('|')
    if (seen.has(key)) return
    seen.add(key)
    issues.push(issue)
  }

  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]

    // "./chapter.tex:12: Undefined control sequence."
    const fl = FILE_LINE.exec(text)
    if (fl && !/^\s/.test(text) && !/ Warning/.test(fl[3])) {
      const { context, line, next } = errorContext(lines, i + 1)
      add({
        level: 'error',
        file: fl[1],
        line: Number(fl[2]) || line,
        message: more(fl[3], lines, i),
        context,
      })
      i = next - 1
      continue
    }
    // "! LaTeX Error: File `foo.sty' not found."
    if (text.startsWith('! ')) {
      const { context, line, next } = errorContext(lines, i + 1)
      add({ level: 'error', file: current(), line, message: more(text.slice(2), lines, i), context })
      i = next - 1
      continue
    }
    const w = WARNING.exec(text)
    if (w) {
      // Package warnings continue on lines starting with "(package)".
      let message = w[2]
      let j = i + 1
      while (
        j < lines.length &&
        lines[j].trim() &&
        (/^\([\w@.-]+\)\s/.test(lines[j]) || /^\s{4,}/.test(lines[j]))
      )
        message += ' ' + lines[j++].replace(/^\([\w@.-]+\)\s*/, '').trim()
      // LaTeX warnings wrap without a prefix until a full stop.
      while (j < lines.length && lines[j].trim() && !/[.!?]$/.test(message.trim()) && j - i < 4)
        message += ' ' + lines[j++].trim()
      const at = /on input line (\d+)/.exec(message)
      const level: Level = /^(pdfTeX|LaTeX Font)/.test(w[1]) ? 'info' : 'warning'
      add({ level, file: current(), line: at ? Number(at[1]) : undefined, message: label(w[1]) + message })
      i = j - 1
      continue
    }
    const box = BOX.exec(text)
    if (box) {
      add({
        level: 'box',
        file: current(),
        line: Number(box[2] || box[3]) || undefined,
        message: text.replace(/\s*\[\]\s*$/, ''),
      })
      continue
    }
    if (/^No file .*\.(bbl|ind|gls|toc)\.$/.test(text)) add({ level: 'info', file: current(), message: text })
    track(text, stack)
  }
  return issues
}

function label(kind: string) {
  return kind.startsWith('Package ') || kind.startsWith('Class ') ? kind.replace(/ Warning$/, '') + ': ' : ''
}

// Error messages sometimes continue on the next line (LaTeX's help hint).
function more(message: string, lines: string[], i: number) {
  const next = lines[i + 1] ?? ''
  if (/^(See the|Type {2}H|l\.\d+|\s*$|<)/.test(next) || next.startsWith('!')) return message
  if (!/[.!?)]$/.test(message.trim()) && next.length < 120) return message + ' ' + next.trim()
  return message
}

// The "l.12 \foo" line after an error gives the line number and the text TeX
// had read; the line after it is the rest of the source line.
function errorContext(lines: string[], from: number) {
  for (let j = from; j < Math.min(lines.length, from + 12); j++) {
    const m = /^l\.(\d+) ?(.*)$/.exec(lines[j])
    if (m) {
      const rest = (lines[j + 1] ?? '').trim()
      return {
        line: Number(m[1]),
        context: (m[2] + (rest ? ' ' + rest : '')).trim() || undefined,
        next: j + 1,
      }
    }
    if (lines[j].startsWith('! ') || FILE_LINE.test(lines[j])) return { next: j }
  }
  return { next: from }
}

// Follows "(./file.tex" and ")" to know which file is being read.
function track(text: string, stack: (string | null)[]) {
  for (let k = 0; k < text.length; k++) {
    const c = text[k]
    if (c === '(') {
      const m = OPEN_FILE.exec(text.slice(k))
      if (m) {
        stack.push(m[1].replace(/^"|"$/g, ''))
        k += m[0].length - 1
      } else stack.push(null)
    } else if (c === ')' && stack.length) stack.pop()
  }
}

function tidy(file: string) {
  return file
    .replace(/\\/g, '/')
    .replace(/^"|"$/g, '')
    .replace(/^(\.\/)+/, '')
}

// Short text for agents: errors first, then warnings, then a count of the rest.
export function issueText(issues: Issue[], limit = 30) {
  const order: Level[] = ['error', 'warning', 'box', 'info']
  const sorted = [...issues].sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level))
  const shown = sorted.filter((i) => i.level === 'error' || i.level === 'warning').slice(0, limit)
  const rows = shown.map(
    (i) =>
      `- ${i.level} ${i.file ?? '?'}${i.line ? ':' + i.line : ''}: ${i.message}${i.context ? `  [at: ${i.context.slice(0, 80)}]` : ''}`,
  )
  const boxes = issues.filter((i) => i.level === 'box').length
  if (boxes) rows.push(`- ${boxes} overfull/underfull box warning(s) (layout only)`)
  const hidden = issues.filter((i) => i.level === 'error' || i.level === 'warning').length - shown.length
  if (hidden > 0) rows.push(`- ${hidden} more`)
  return rows.join('\n')
}
