import { useEffect } from 'react'
import { Power, RefreshCw } from 'lucide-react'
import { useStore } from '../lib/store'
import { ProviderLogo } from './icons'

const LABEL: Record<string, string> = { connected: 'verbunden', failed: 'fehlgeschlagen', 'needs-auth': 'Anmeldung nötig', pending: 'startet', disabled: 'deaktiviert', unknown: 'unbekannt' }

export function McpDialog() {
  const { client, setDialog, mcp, activeId } = useStore()
  const load = () => client?.send({ t: 'mcp.list', sessionId: activeId ?? undefined })
  useEffect(load, [client, activeId])
  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 className="grow">MCP-Server</h2>
          <button className="icon" title="Aktualisieren" onClick={load}>
            <RefreshCw size={15} />
          </button>
        </div>
        <p className="dim small">
          Claude liest die Konfiguration aus ~/.claude.json und den Settings; der Live-Status kommt aus einer laufenden Claude-Session. Codex meldet
          Status und Tools über den App-Server.
        </p>
        {!mcp && <div className="dim">Lade…</div>}
        {mcp?.errors.map((e) => (
          <div key={e} className="sys warn">
            {e}
          </div>
        ))}
        {mcp && mcp.servers.length === 0 && <div className="dim pad center">Keine MCP-Server konfiguriert.</div>}
        <div className="stat-list">
          {mcp?.servers.map((m) => (
            <div key={`${m.provider}:${m.name}`} className="prompt-row">
              <ProviderLogo provider={m.provider} size={13} />
              <div className="grow">
                <div className="t">
                  {m.name} <span className={`mcp-status ${m.status}`}>{LABEL[m.status]}</span>
                  {m.tools != null && <span className="dim small"> · {m.tools} Tools</span>}
                </div>
                <div className="dim small clamp">{m.detail ?? m.command ?? m.source}</div>
              </div>
              <button className="icon tiny" title="Neu verbinden" onClick={() => client?.send({ t: 'mcp.action', provider: m.provider, name: m.name, action: 'reconnect', sessionId: activeId ?? undefined })}>
                <RefreshCw size={13} />
              </button>
              <button
                className={`icon tiny ${m.status === 'disabled' ? '' : 'danger-text'}`}
                title={m.status === 'disabled' ? 'Aktivieren' : 'Deaktivieren'}
                onClick={() => client?.send({ t: 'mcp.action', provider: m.provider, name: m.name, action: m.status === 'disabled' ? 'enable' : 'disable', sessionId: activeId ?? undefined })}
              >
                <Power size={13} />
              </button>
            </div>
          ))}
        </div>
        <div className="modal-actions">
          <button className="primary" onClick={() => setDialog('none')}>
            Schliessen
          </button>
        </div>
      </div>
    </div>
  )
}
