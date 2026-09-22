import { useEffect, useState } from 'react'
import { Check, LogIn, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { useStore } from '../lib/store'
import { UsageBars } from './UsageDialog'

/** Manage Claude logins: each account is its own CLAUDE_CONFIG_DIR with its own subscription. */
export function AccountsDialog() {
  const { client, setDialog, accounts, accountUsage, activeId, sessions } = useStore()
  const [label, setLabel] = useState('')
  const active = sessions.find((s) => s.id === activeId)
  const refresh = () => {
    client?.send({ t: 'accounts.list' })
    client?.send({ t: 'usage.get' })
  }
  // Login runs in the terminal; poll so the state flips to "angemeldet" without a manual refresh.
  useEffect(() => {
    refresh()
    const id = setInterval(() => client?.send({ t: 'accounts.list' }), 4000)
    return () => clearInterval(id)
  }, [client])
  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 className="grow">Claude-Konten</h2>
          <button className="icon" title="Aktualisieren" onClick={refresh}>
            <RefreshCw size={15} />
          </button>
        </div>
        <p className="dim small">
          Jedes Konto ist ein eigener Claude-Code-Ordner mit eigenem Login und eigenem Kontingent. Beim Wechsel innerhalb einer Session startet
          eine neue Unterhaltung beim anderen Konto, der bisherige Verlauf wird als Kontext übergeben.
        </p>
        <div className="accounts">
          {accounts.map((a) => (
            <div key={a.id} className={`account ${a.loggedIn ? 'ok' : ''}`}>
              <div className="account-main">
                <div className="row">
                  <strong>{a.label}</strong>
                  {a.subscription && <span className="chip">{a.subscription}</span>}
                  <span className={`dim small ${a.loggedIn ? '' : 'warn'}`}>{a.loggedIn ? a.email ?? 'angemeldet' : 'nicht angemeldet'}</span>
                </div>
                <div className="dim small mono">{a.configDir.replace(/^\/Users\/[^/]+/, '~')}</div>
                {accountUsage[a.id] && a.loggedIn && <UsageBars u={accountUsage[a.id]} />}
              </div>
              <div className="account-actions">
                {a.loggedIn ? (
                  <Check size={16} className="ok" />
                ) : (
                  <button
                    className="primary small with-icon"
                    disabled={!active}
                    title={active ? 'Login im Terminal dieser Session starten' : 'Zuerst eine Session öffnen (der Login läuft in deren Terminal)'}
                    onClick={() => active && client?.send({ t: 'accounts.login', id: a.id, sessionId: active.id })}
                  >
                    <LogIn size={13} /> Anmelden
                  </button>
                )}
                {!a.isDefault && (
                  <button className="icon" title="Konto entfernen" onClick={() => window.confirm(`Konto „${a.label}“ entfernen? Die lokalen Login-Daten dieses Kontos werden gelöscht.`) && client?.send({ t: 'accounts.remove', id: a.id })}>
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        <form
          className="row gap"
          onSubmit={(e) => {
            e.preventDefault()
            if (!label.trim()) return
            client?.send({ t: 'accounts.add', label })
            setLabel('')
          }}
        >
          <input className="input grow" placeholder="Neues Konto, z. B. „Firma“ oder „Privat“" value={label} onChange={(e) => setLabel(e.target.value)} />
          <button className="small with-icon" type="submit" disabled={!label.trim()}>
            <Plus size={13} /> Hinzufügen
          </button>
        </form>
        <p className="dim small">
          Nach „Anmelden“ öffnet sich das Terminal der aktuellen Session mit <code>claude auth login</code>; der Browser-Login läuft wie in der CLI.
          Danach hier aktualisieren.
        </p>
        <div className="modal-actions">
          <button className="primary with-icon" onClick={() => setDialog('none')}>
            <X size={13} /> Schliessen
          </button>
        </div>
      </div>
    </div>
  )
}
