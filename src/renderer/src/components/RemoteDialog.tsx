import { useEffect } from 'react'
import { Check, Loader2, Play, Square } from 'lucide-react'
import type { TunnelKind } from '@shared/protocol'
import { useStore } from '../lib/store'

const NAMES: Record<TunnelKind, string> = { tailscale: 'Tailscale Serve', cloudflare: 'Cloudflare Tunnel', ngrok: 'ngrok' }

export function RemoteDialog() {
  const { client, remote, setDialog, isDesktop } = useStore()
  useEffect(() => {
    client?.send({ t: 'remote.info' })
  }, [client])

  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Vom Handy steuern</h2>
        {!remote && <div className="dim">Lade…</div>}
        {remote && (
          <>
            {remote.qrDataUrl && (
              <div className="qr">
                <img src={remote.qrDataUrl} alt="QR" />
              </div>
            )}
            <p className="dim small center">
              {remote.bestUrl?.includes('ts.net') || remote.bestUrl?.includes('trycloudflare') || remote.bestUrl?.includes('ngrok')
                ? 'QR-Code zeigt die Tunnel-URL. Sie funktioniert von überall.'
                : 'QR-Code zeigt die lokale Adresse. Sie funktioniert nur im selben WLAN oder im Tailnet. Für unterwegs unten einen Tunnel starten.'}
            </p>
            <ul className="urls">
              {remote.urls.map((u) => (
                <li key={u}>
                  <code>{u.replace(/#token=.*/, '')}</code>
                </li>
              ))}
            </ul>
            <div className="field">
              <span>Tunnel (kein Port-Forwarding nötig)</span>
              <div className="tunnels">
                {remote.tunnels.map((t) => (
                  <div key={t.kind} className={`tunnel ${t.status}`}>
                    <div className="tunnel-main">
                      <strong>{NAMES[t.kind]}</strong>
                      <span className="dim small">
                        {t.status === 'running' && t.url ? t.url : t.detail ?? (t.available ? 'bereit' : 'nicht installiert')}
                      </span>
                      {t.actionUrl && (
                        <a className="small" href={t.actionUrl} target="_blank" rel="noreferrer">
                          {t.actionUrl}
                        </a>
                      )}
                    </div>
                    {t.status === 'running' ? (
                      <button className="small" onClick={() => client?.send({ t: 'tunnel.stop', kind: t.kind })}>
                        <Square size={12} /> Stopp
                      </button>
                    ) : t.status === 'starting' ? (
                      <Loader2 size={14} className="spin" />
                    ) : (
                      <button className="primary small" disabled={!t.available} onClick={() => client?.send({ t: 'tunnel.start', kind: t.kind })}>
                        <Play size={12} /> Start
                      </button>
                    )}
                    {t.status === 'running' && <Check size={14} className="ok" />}
                  </div>
                ))}
              </div>
              <span className="dim small">
                Tailscale: HTTPS im Tailnet, Handy braucht die Tailscale-App. Cloudflare/ngrok: öffentliche HTTPS-URL, der Zugriff bleibt
                durch das Token geschützt. HTTPS ist Voraussetzung für Benachrichtigungen und „Zum Home-Bildschirm“ auf iOS.
              </span>
            </div>
            <label className="field">
              <span>Zugriffs-Token</span>
              <input className="input" readOnly value={remote.token} onFocus={(e) => e.target.select()} />
            </label>
            {!isDesktop && <p className="warn small">Du bist bereits remote verbunden.</p>}
          </>
        )}
        <div className="modal-actions">
          <button className="primary" onClick={() => setDialog('none')}>
            Schliessen
          </button>
        </div>
      </div>
    </div>
  )
}
