// What a browser panel may load. Pure, so it can be tested without Electron.
//
// Web pages (http, https) load from anywhere. Local files (file:) load only
// when the user asked: typed in the address bar, opened by Vector itself (the
// guide) or followed from a link on a local page. Agents' navigate command and
// web pages never reach the file system this way.
import { pathToFileURL } from 'node:url'

export type Source = 'user' | 'agent'

const scheme = (url: string) => {
  try {
    return new URL(url).protocol
  } catch {
    return ''
  }
}
export const isWeb = (url: string) => ['http:', 'https:'].includes(scheme(url))
export const isFile = (url: string) => scheme(url) === 'file:'

// Turn what was typed into a URL. Windows paths (C:\x, "C:\x", \\server\x)
// become file: URLs; bare names become https.
export function normalize(raw: string): string {
  let s = raw.trim()
  if (/^".*"$/.test(s)) s = s.slice(1, -1).trim()
  if (/^[a-z]:[\\/]/i.test(s) || /^\\\\[^\\]/.test(s)) return pathToFileURL(s).href
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^:/]+:\d+(\/|$)/.test(s)) return s
  return 'https://' + s
}

// The URL to load, or an error explaining why it can't.
export function resolveLoad(raw: string, source: Source): { url: string } | { error: string } {
  const url = normalize(raw)
  if (isWeb(url)) return { url }
  if (isFile(url)) {
    if (source === 'user') return { url }
    return { error: 'Agents can only open http and https pages in a browser panel. Use the read tool for files.' }
  }
  return { error: 'Only web addresses and local files open in a browser panel.' }
}

// A file: URL on this machine. A host (file://server/share) would make
// Windows sign in to that server, which can leak the user's credentials.
const onDisk = (url: string) => isFile(url) && ['', 'localhost'].includes(new URL(url).hostname)

// Link clicks in the page. Local pages may link to other files on this
// machine; web pages may not reach local files. Pop-ups and redirects use
// isWeb alone, since the panel can't tell which frame started them.
export const mayNavigate = (from: string, to: string) => isWeb(to) || (onDisk(to) && isFile(from))

// Sharing a local page's text with an agent would bypass the read tool's
// project boundary and restricted-file rules.
export const mayShareText = (current: string) => !isFile(current)
