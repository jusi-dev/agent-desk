import { useEffect } from 'react'
import { useStore } from './lib/store'
import { Client, resolveConnection } from './lib/ws'
import { Sidebar } from './components/Sidebar'
import { SessionView } from './components/SessionView'
import { NewSessionDialog } from './components/NewSessionDialog'
import { RemoteDialog } from './components/RemoteDialog'
import { TokenPrompt } from './components/TokenPrompt'

export function App() {
  const { client, connection, activeId, sessions, dialog, lastError, clearError, sidebarOpen, setSidebar } = useStore()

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
      useStore.getState().setClient(c, conn.isDesktop)
      c.connect()
    })
    return () => c?.close()
  }, [])

  if (connection === 'unauthorized') return <TokenPrompt />

  const active = sessions.find((s) => s.id === activeId) ?? null

  return (
    <div className={`app ${sidebarOpen ? 'sidebar-open' : ''}`}>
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
            <div className="empty-logo">◆</div>
            <h2>Agent Desk</h2>
            <p>Claude Code und Codex in einer Oberfläche. Starte eine neue Session, um loszulegen.</p>
            <button className="primary" onClick={() => useStore.getState().setDialog('new')}>
              Neue Session
            </button>
          </div>
        )}
      </main>
      {dialog === 'new' && <NewSessionDialog />}
      {dialog === 'remote' && <RemoteDialog />}
    </div>
  )
}
