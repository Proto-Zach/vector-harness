import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from './shared.js'
const room: Bridge = {
  call: (op, data = {}) => ipcRenderer.invoke('room', op, data),
  subscribe: (callback) => {
    const receive = (_: unknown, event: Parameters<typeof callback>[0]) => callback(event)
    ipcRenderer.on('activity', receive)
    return () => ipcRenderer.off('activity', receive)
  },
}
contextBridge.exposeInMainWorld('room', room)
