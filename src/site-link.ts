// Where a page of the self-care site shown in the desktop window may go (site-view.ts). Pure, so it can
// be tested without Electron.
//
//   here      load it in the window
//   work      Vector's own Work or Learn, which the window already has
//   outside   the person's own browser
//   no        nothing else, such as a file or an app's own address
import type { SiteArea } from './look.js'

export type Going = 'here' | 'work' | 'learn' | 'outside' | 'no'

const parse = (url: string) => {
  try {
    return new URL(url)
  } catch {
    return undefined
  }
}
// This PC's own address is for tests and a site under development.
const isWeb = (url: URL) =>
  url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))

/** `homes` are the site's addresses, `from` is the page it starts on. */
export function going(to: string, from: string, homes: ReadonlySet<string>): Going {
  const url = parse(to)
  if (!url || !isWeb(url)) return 'no'
  if (homes.has(url.origin)) {
    if (url.pathname === '/work') return 'work'
    return url.pathname === '/learn' ? 'learn' : 'here'
  }
  // The site sends people to another service only to connect it, such as Kroger. Its sign-in has to
  // stay here, because the cookie that finishes it does.
  return homes.has(parse(from)?.origin ?? '') ? 'outside' : 'here'
}

/** A path of the site, or nothing when it could lead off it. */
export function sitePath(path: unknown): string | undefined {
  if (typeof path !== 'string' || !/^\/(?![/\\]|api\/|auth\/|pc\/)[\w\-/?=&.#%]{0,300}$/.test(path)) return
  return path
}

/** The area of the site an address belongs to, as in `areaOf` of lib/look/look.ts there. */
export function areaOf(path: string): SiteArea {
  if (path.startsWith('/workouts')) return 'workouts'
  if (path.startsWith('/life/diet')) return 'food'
  if (path.startsWith('/life/social')) return 'social'
  return path === '/work' ? 'work' : path === '/learn' ? 'learn' : 'today'
}
