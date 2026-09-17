import type { AgentDeskApi } from './index'

declare global {
  interface Window {
    agentDesk?: AgentDeskApi
  }
}
export {}
