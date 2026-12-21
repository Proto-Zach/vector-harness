// Windows PowerShell 5.1 turns every stderr line of a native program redirected
// with 2>&1 into an error record. The first one prints as a five-line
// "NativeCommandError" block even when the program only printed a warning, and
// git prints one line-ending warning per file it touches. A routine
// `git stash -u` can produce kilobytes of this, which then fills the chat, the
// approval card and the model's context. Tidy both, keeping the real messages.

const native =
  /^[^\r\n:]+ : ((?:.*)(?:\r?\n(?!At line:).*){0,2}?)\r?\nAt line:\d+ char:\d+\r?\n(?:\+.*\r?\n)+[ \t]+\+ CategoryInfo[^\n]*\n[ \t]+\+ FullyQualifiedErrorId : NativeCommandError\r?\n(?:[ \t]*\r?\n)?/gm

// PowerShell wraps long lines at the console width, so any space in git's
// fixed wording may be a line break instead.
const gap = String.raw`(?: |[ \t]*\r?\n)`
const words = (s: string) => s.split(' ').join(gap)
const lineEnding = new RegExp(
  String.raw`^warning: in the working copy of '[^'\r\n]*',${gap}(${words('LF will be replaced by CRLF')}|${words('CRLF will be replaced by LF')})${gap}` +
    words('the next time Git touches it') +
    String.raw`[ \t]*\r?(?:\n|$)`,
  'gm',
)
const kindOf = (s: string) => s.replace(/\s+/g, ' ')

export function tidyShellOutput(text: string): string {
  const out = text.replace(native, (_, message: string) => message.replace(/[ \t]*\r?\n/g, ' ') + '\n')
  const counts = new Map<string, number>()
  for (const m of out.matchAll(lineEnding)) counts.set(kindOf(m[1]), (counts.get(kindOf(m[1])) ?? 0) + 1)
  const shown = new Set<string>()
  return out.replace(lineEnding, (line: string, raw: string) => {
    const kind = kindOf(raw),
      count = counts.get(kind)!
    if (count < 2) return line
    if (shown.has(kind)) return ''
    shown.add(kind)
    return 'git: ' + count + ' files: "' + kind + '" (line-ending warnings, harmless)\n'
  })
}
