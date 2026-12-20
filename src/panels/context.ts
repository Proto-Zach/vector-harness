import { createContext, useContext } from 'react'
import type { Thread } from '../shared.js'

// The desktop window loads the app from vector://app/ (see main.ts); the paired
// web client loads it over https.
export const desktop = typeof location !== 'undefined' && location.protocol === 'vector:'

// What the thread list panel needs from the app: the open thread and a way
// back to the list.
export const WorkspaceCtx = createContext<{
  thread?: Thread
  back: () => void
  newThread: () => void
}>(null!)
export const useWorkspace = () => useContext(WorkspaceCtx)
