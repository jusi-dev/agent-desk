import { contextBridge, ipcRenderer } from 'electron'

const api = {
  bridge: (): Promise<{ port: number; token: string; version: string }> => ipcRenderer.invoke('bridge'),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('pickFolder'),
  onOpenSession: (cb: (id: string) => void): void => {
    ipcRenderer.on('open-session', (_e, id: string) => cb(id))
  }
}

contextBridge.exposeInMainWorld('agentDesk', api)
export type AgentDeskApi = typeof api
