import { contextBridge, ipcRenderer } from 'electron'

const api = {
  bridge: (): Promise<{ port: number; token: string; version: string }> => ipcRenderer.invoke('bridge'),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('pickFolder')
}

contextBridge.exposeInMainWorld('agentDesk', api)
export type AgentDeskApi = typeof api
