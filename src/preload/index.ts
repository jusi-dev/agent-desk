import { contextBridge, ipcRenderer } from 'electron'
import type { WindowStyle } from '@shared/protocol'

const api = {
  bridge: (): Promise<{ port: number; token: string; version: string; theme: 'classic' | 'glass'; glass: 'native' | 'vibrancy' | 'none'; popouts: string[] }> =>
    ipcRenderer.invoke('bridge'),
  /** Saves the design; on macOS the main process then rebuilds the window (recreate: true). */
  setTheme: (theme: 'classic' | 'glass'): Promise<{ recreate: boolean }> => ipcRenderer.invoke('set-theme', theme),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('pickFolder'),
  /** Where the browser panel sits in window coordinates, or null when hidden. */
  browserBounds: (b: { x: number; y: number; width: number; height: number } | null): void => ipcRenderer.send('browser-bounds', b),
  onOpenSession: (cb: (id: string) => void): void => {
    ipcRenderer.on('open-session', (_e, id: string) => cb(id))
  },
  /** Shows a chat in a window of its own (or focuses that window). */
  popout: (sessionId: string): Promise<void> => ipcRenderer.invoke('popout', sessionId),
  /** From a pop-out window: show the chat in the main window again and close this one. */
  popin: (sessionId: string): void => ipcRenderer.send('popin', sessionId),
  /** Sessions that currently have a window of their own. */
  onPopouts: (cb: (ids: string[]) => void): void => {
    ipcRenderer.on('popouts', (_e, ids: string[]) => cb(ids))
  },
  /** Window parts outside the page (background, glass tint, window buttons) from the own design. */
  setWindowStyle: (style: WindowStyle): void => ipcRenderer.send('window-style', style)
}

contextBridge.exposeInMainWorld('agentDesk', api)
export type AgentDeskApi = typeof api
