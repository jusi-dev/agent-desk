import { useEffect } from 'react'
import { useStore } from '../lib/store'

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
            <p className="dim small">
              Öffne eine dieser Adressen auf dem Handy im selben WLAN. Für unterwegs empfiehlt sich Tailscale: dann erscheint hier
              automatisch die 100.x-Adresse deines Macs.
            </p>
            {remote.qrDataUrl && (
              <div className="qr">
                <img src={remote.qrDataUrl} alt="QR" />
              </div>
            )}
            <ul className="urls">
              {remote.urls.map((u) => (
                <li key={u}>
                  <code>{u.replace(/#token=.*/, '')}</code>
                </li>
              ))}
              {remote.urls.length === 0 && <li className="warn">Keine Netzwerkadresse gefunden.</li>}
            </ul>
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
