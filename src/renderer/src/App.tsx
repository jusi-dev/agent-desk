import { useEffect, useRef, useState } from 'react'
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
import { DesignsDialog } from './components/DesignsDialog'
import { AppMark } from './components/icons'
import { useCustomLook } from './lib/look'
import { ModSlot, useMods } from './lib/mods'
import { usePreview } from './lib/preview'
import { Plus } from 'lucide-react'
import type { Session } from '@shared/protocol'

export function App() {
  const { client, connection, sessions, panes, dialog, lastError, clearError, sidebarOpen, setSidebar, isDesktop, popout, toast } = useStore()
  useCustomLook()
  useMods()
  usePreview()
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => useStore.setState({ toast: null }), 3500)
    return () => clearTimeout(t)
  }, [toast])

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
      window.agentDesk?.onPopouts((popouts) => useStore.setState({ popouts }))
      void window.agentDesk?.bridge().then((b) => useStore.setState({ popouts: b.popouts ?? [] }))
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
      // Escape hatch for the own design (e.g. when it hides the menu that switches it off).
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'l') {
        const { look, client } = useStore.getState()
        if (!look?.active) return
        e.preventDefault()
        client?.send({ t: 'look.set', enabled: !look.enabled })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const shown = panes.map((id) => sessions.find((s) => s.id === id)).filter((s): s is NonNullable<typeof s> => !!s)
  const popoutTitle = popout ? sessions.find((s) => s.id === popout)?.title : undefined
  useEffect(() => {
    if (popoutTitle) document.title = `${popoutTitle} · Agent Desk`
  }, [popoutTitle])

  if (connection === 'unauthorized') return <TokenPrompt />

  return (
    <div className={`app ${sidebarOpen && !popout ? 'sidebar-open' : ''} ${isDesktop ? 'desktop' : ''} ${popout ? 'popout' : ''}`}>
      {!popout && <Sidebar />}
      {!popout && sidebarOpen && window.innerWidth <= 800 && <div className="backdrop" onClick={() => setSidebar(false)} />}
      <main className="main">
        {connection !== 'open' && (
          <div className="banner">{connection === 'connecting' ? 'Verbinde…' : 'Verbindung getrennt, versuche erneut…'}</div>
        )}
        {lastError && (
          <div className="banner error" onClick={clearError}>
            {lastError} <span className="dim">(klicken zum Schliessen)</span>
          </div>
        )}
        {shown.length && client ? (
          <Panes shown={shown} />
        ) : popout ? (
          <div className="empty">
            <p>{connection === 'open' ? 'Diese Session gibt es nicht mehr.' : 'Verbinde…'}</p>
          </div>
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
      {dialog === 'designs' && <DesignsDialog />}
      {toast && (
        <div className="toast" key={toast.id}>
          {toast.text}
        </div>
      )}
      <ModSlot name="app" className="mod-layer" />
    </div>
  )
}

/** One chat, or two side by side with a draggable divider (split view). */
function Panes({ shown }: { shown: Session[] }) {
  const { splitRatio, setSplitRatio } = useStore()
  const box = useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = useState<number | null>(null)
  const r = ratio ?? splitRatio
  if (shown.length < 2) {
    return (
      <div className="panes">
        <div className="pane">
          <SessionView key={shown[0].id} session={shown[0]} />
        </div>
      </div>
    )
  }
  // Each side keeps at least 280 px (and a quarter of the room).
  const at = (x: number) => {
    const b = box.current?.getBoundingClientRect()
    if (!b) return r
    const min = Math.max(0.25, 280 / b.width)
    return Math.min(1 - min, Math.max(min, (x - b.left) / b.width))
  }
  return (
    <div className="panes two" ref={box}>
      <div className="pane" style={{ flex: `${r} 1 0` }}>
        <SessionView key={shown[0].id} session={shown[0]} split />
      </div>
      <div
        className={`pane-divider ${ratio !== null ? 'active' : ''}`}
        title="Ziehen zum Anpassen · Doppelklick: halb und halb"
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          document.body.classList.add('resizing')
          setRatio(at(e.clientX))
        }}
        onPointerMove={(e) => ratio !== null && setRatio(at(e.clientX))}
        onPointerUp={() => {
          if (ratio !== null) setSplitRatio(ratio)
          setRatio(null)
          document.body.classList.remove('resizing')
        }}
        onLostPointerCapture={() => {
          setRatio(null)
          document.body.classList.remove('resizing')
        }}
        onDoubleClick={() => setSplitRatio(0.5)}
      />
      <div className="pane" style={{ flex: `${1 - r} 1 0` }}>
        <SessionView key={shown[1].id} session={shown[1]} split />
      </div>
    </div>
  )
}
