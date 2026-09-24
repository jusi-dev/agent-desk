import { useEffect } from 'react'
import { useStore } from './lib/store'
import { Client, resolveConnection } from './lib/ws'
import { Sidebar } from './components/Sidebar'
import { SessionView } from './components/SessionView'
import { NewSessionDialog } from './components/NewSessionDialog'
import { RemoteDialog } from './components/RemoteDialog'
import { TokenPrompt } from './components/TokenPrompt'
import { ImportDialog } from './components/ImportDialog'
import { UsageDialog } from './components/UsageDialog'
import { StatsDialog } from './components/StatsDialog'
import { PromptsDialog } from './components/PromptsDialog'
import { McpDialog } from './components/McpDialog'
import { AutomationsDialog } from './components/AutomationsDialog'
import { CompareDialog } from './components/CompareDialog'
import { BrowserPanel } from './components/BrowserPanel'
import { SearchDialog } from './components/SearchDialog'
import { AccountsDialog } from './components/AccountsDialog'
import { PluginsDialog } from './components/PluginsDialog'
import { AppMark } from './components/icons'
import { Plus } from 'lucide-react'

export function App() {
  const { client, connection, activeId, sessions, dialog, lastError, clearError, sidebarOpen, setSidebar, isDesktop } = useStore()

  useEffect(() => {
    let c: Client | null = null
    void resolveConnection().then((conn) => {
      if (!conn.token) {
        useStore.getState().setConnection('unauthorized')
        return
      }
      c = new Client(conn.wsUrl, conn.token)
      c.onStatus = (s) => useStore.getState().setConnection(s)
      c.on((m) => useStore.getState().handle(m))
      useStore.getState().setClient(c, conn.isDesktop, conn.httpUrl, conn.token)
      c.connect()
      window.agentDesk?.onOpenSession((id) => useStore.getState().select(id))
      if (!conn.isDesktop && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        const ask = () => {
          void Notification.requestPermission()
          window.removeEventListener('pointerdown', ask)
        }
        window.addEventListener('pointerdown', ask)
      }
    })
    return () => c?.close()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        useStore.getState().setDialog('search')
      }
      if (e.key === 'Escape' && useStore.getState().dialog !== 'none') useStore.getState().setDialog('none')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (connection === 'unauthorized') return <TokenPrompt />

  const active = sessions.find((s) => s.id === activeId) ?? null

  return (
    <div className={`app ${sidebarOpen ? 'sidebar-open' : ''} ${isDesktop ? 'desktop' : ''}`}>
      <Sidebar />
      {sidebarOpen && window.innerWidth <= 800 && <div className="backdrop" onClick={() => setSidebar(false)} />}
      <main className="main">
        {connection !== 'open' && (
          <div className="banner">{connection === 'connecting' ? 'Verbinde…' : 'Verbindung getrennt, versuche erneut…'}</div>
        )}
        {lastError && (
          <div className="banner error" onClick={clearError}>
            {lastError} <span className="dim">(klicken zum Schliessen)</span>
          </div>
        )}
        {active && client ? (
          <SessionView key={active.id} session={active} />
        ) : (
          <div className="empty">
            <AppMark size={48} />
            <h2>Agent Desk</h2>
            <p>Claude Code und Codex in einer Oberfläche. Starte eine neue Session, um loszulegen.</p>
            <button className="primary with-icon" onClick={() => useStore.getState().setDialog('new')}>
              <Plus size={15} /> Neue Session
            </button>
          </div>
        )}
      </main>
      <BrowserPanel />
      {dialog === 'new' && <NewSessionDialog />}
      {dialog === 'remote' && <RemoteDialog />}
      {dialog === 'import' && <ImportDialog />}
      {dialog === 'usage' && <UsageDialog />}
      {dialog === 'stats' && <StatsDialog />}
      {dialog === 'prompts' && <PromptsDialog />}
      {dialog === 'mcp' && <McpDialog />}
      {dialog === 'automations' && <AutomationsDialog />}
      {dialog === 'compare' && <CompareDialog />}
      {dialog === 'search' && <SearchDialog />}
      {dialog === 'accounts' && <AccountsDialog />}
      {dialog === 'plugins' && <PluginsDialog />}
    </div>
  )
}
