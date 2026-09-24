import { contextBridge, ipcRenderer } from 'electron'

const api = {
  bridge: (): Promise<{ port: number; token: string; version: string; theme: 'classic' | 'glass'; glass: 'native' | 'vibrancy' | 'none' }> =>
    ipcRenderer.invoke('bridge'),
  /** Saves the design; on macOS the main process then rebuilds the window (recreate: true). */
  setTheme: (theme: 'classic' | 'glass'): Promise<{ recreate: boolean }> => ipcRenderer.invoke('set-theme', theme),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('pickFolder'),
  /** Where the browser panel sits in window coordinates, or null when hidden. */
  browserBounds: (b: { x: number; y: number; width: number; height: number } | null): void => ipcRenderer.send('browser-bounds', b),
  onOpenSession: (cb: (id: string) => void): void => {
    ipcRenderer.on('open-session', (_e, id: string) => cb(id))
  }
}

contextBridge.exposeInMainWorld('agentDesk', api)
export type AgentDeskApi = typeof api
