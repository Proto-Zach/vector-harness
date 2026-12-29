// Life mode's contract between the main process (src/life/service.ts) and the
// window (src/life/LifeUI.tsx). What the site says is in contract.ts.
//
// Requests (window.room.call). All work without an open project:
//   lifeState       {}                → LifeState, from this PC only, so at once
//   lifeRefresh     {retry?}          ask the site again. Resolves when it has
//                                     answered or failed. retry: also after the
//                                     site refused the key
//   lifePair        {site}            desktop only. Asks the site to let this PC in
//   lifePairCancel  {}                desktop only
//   lifeConnect     {site, key}       desktop only
//   lifeDisconnect  {}                desktop only
//   lifeDoor        {on?}             desktop only → DoorState (door.ts). on: turn it
//                                     on or off
//   lifeChoose      {suggestion, option}
//   lifeMove        {item, startsAt}
//   lifeMark        {item, status}
//   lifeDismiss     {activity}
//   lifeSeen        {note}            put away a note about a refused change
// The four changes return once they are saved here. Sending comes after.
//
// Any change, from here or from the site, sends the event {thread: 'life'}.
import type { Today } from './contract.js'

export type LifeState = {
  // none: not connected. refused: the site no longer accepts the key, or it
  // can't be read on this PC.
  link: 'none' | 'ok' | 'refused'
  site: string
  // The last answer, with changes that are still waiting applied.
  today?: Today
  synced?: number
  // Why the last refresh failed.
  error?: string
  // Asking the site to let this PC in: the code to compare, or why it ended.
  pairing?: { site: string; code?: string; ended?: string }
  // Changes not sent yet.
  waiting: number
  // Changes the site refused, and why.
  notes: { id: number; text: string }[]
}

export const lifeOps = [
  'lifeState',
  'lifeRefresh',
  'lifeChoose',
  'lifeMove',
  'lifeMark',
  'lifeDismiss',
  'lifeSeen',
] as const
// Not offered to a paired browser (web.ts).
export const lifeDesktopOps = [
  'lifePair',
  'lifePairCancel',
  'lifeConnect',
  'lifeDisconnect',
  'lifeDoor',
] as const
export type LifeOp = (typeof lifeOps)[number] | (typeof lifeDesktopOps)[number]
