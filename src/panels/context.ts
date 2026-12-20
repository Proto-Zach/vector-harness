import { createContext, useContext } from 'react'
import type { Thread } from '../shared.js'

export const desktop = typeof location !== 'undefined' && location.protocol === 'file:'

// What the thread list panel needs from the app: the open thread and a way
// back to the list.
export const WorkspaceCtx = createContext<{
  thread?: Thread
  back: () => void
  newThread: () => void
}>(null!)
export const useWorkspace = () => useContext(WorkspaceCtx)
