import { useEffect } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Provider, ProviderUsage } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ProviderLogo } from './icons'

function until(ts?: number): string {
  if (!ts) return ''
  const diff = ts - Date.now()
  if (diff <= 0) return 'setzt gleich zurück'
  const h = Math.floor(diff / 3600000)
  const m = Math.floor((diff % 3600000) / 60000)
  if (h >= 48) return `Reset in ${Math.round(h / 24)} Tagen`
  return `Reset in ${h}h ${m}min`
}

export function UsageBars({ u }: { u: ProviderUsage }) {
  if (u.windows.length === 0) return <div className="dim small">{u.note ?? 'Keine Daten'}</div>
  return (
    <div className="usage-bars">
      {u.windows.map((w) => (
        <div key={w.label} className="usage-row">
          <div className="usage-label">
            <span>{w.label}</span>
            <span className={`dim small ${w.status}`}>
              {w.usedPercent}% · {until(w.resetsAt)}
            </span>
          </div>
          <div className="bar">
            <div className={`fill ${w.status ?? 'ok'}`} style={{ width: `${Math.min(100, w.usedPercent)}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

/** Compact gauges in the sidebar; refreshes every 5 minutes and on provider events. */
export function UsageMini() {
  const { client, usage, accountUsage, sessions, activeId, setDialog, connection } = useStore()
  // Claude: the account of the open chat (Codex chats show the default account).
  const active = sessions.find((s) => s.id === activeId)
  const claudeAccount = active?.provider === 'claude' ? (active.accountId ?? 'default') : 'default'
  const claude = accountUsage[claudeAccount] ?? (claudeAccount === 'default' ? usage.claude : undefined)
  const claudeLabel = claudeAccount !== 'default' || Object.keys(accountUsage).length > 1 ? (accountUsage[claudeAccount]?.accountLabel ?? '') : ''
  useEffect(() => {
    if (connection !== 'open') return
    client?.send({ t: 'usage.get' })
    const id = setInterval(() => client?.send({ t: 'usage.get' }), 5 * 60_000)
    return () => clearInterval(id)
  }, [client, connection])
  // Opened a chat on an account without numbers yet: fetch now instead of waiting for the next round.
  const known = !!accountUsage[claudeAccount] || Object.keys(accountUsage).length === 0
  useEffect(() => {
    if (connection === 'open' && !known) client?.send({ t: 'usage.get' })
  }, [client, connection, claudeAccount, known])
  const rows: { p: Provider; u?: ProviderUsage; label: string }[] = [
    { p: 'claude', u: claude, label: claudeLabel },
    { p: 'codex', u: usage.codex, label: '' }
  ]
  return (
    <div className="usage-mini" onClick={() => setDialog('usage')} title="Kontingent anzeigen">
      {rows.map(({ p, u, label }) => {
        const worst = u?.windows.reduce<ProviderUsage['windows'][number] | null>((a, w) => (!a || w.usedPercent > a.usedPercent ? w : a), null)
        return (
          <div key={p} className="um-row" title={label ? `Claude-Konto „${label}“ (Konto der offenen Session)` : undefined}>
            <ProviderLogo provider={p} size={12} />
            {label && <span className="um-label">{label}</span>}
            <div className="bar">
              <div className={`fill ${worst?.status ?? 'ok'}`} style={{ width: `${Math.min(100, worst?.usedPercent ?? 0)}%` }} />
            </div>
            <span>{worst ? `${worst.usedPercent}%` : '–'}</span>
          </div>
        )
      })}
    </div>
  )
}

export function UsageDialog() {
  const { client, setDialog, usage, accountUsage, setDialog: openDialog } = useStore()
  useEffect(() => {
    client?.send({ t: 'usage.get' })
    const id = setInterval(() => client?.send({ t: 'usage.get' }), 60_000)
    return () => clearInterval(id)
  }, [client])
  const providers: Provider[] = ['claude', 'codex']
  const extraClaude = Object.values(accountUsage).filter((u) => u.accountId && u.accountId !== 'default')
  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 className="grow">Kontingent</h2>
          <button className="icon" title="Aktualisieren" onClick={() => client?.send({ t: 'usage.get' })}>
            <RefreshCw size={15} />
          </button>
        </div>
        {providers.map((p) => {
          const u = usage[p]
          return (
            <section key={p} className="usage-section">
              <div className="row">
                <ProviderLogo provider={p} size={16} />
                <strong>{p === 'codex' ? 'Codex' : extraClaude.length && u?.accountLabel ? `Claude · ${u.accountLabel}` : 'Claude'}</strong>
                {u?.plan && <span className="chip">{u.plan}</span>}
                <span className="dim small grow right">{u ? new Date(u.updatedAt).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' }) : '…'}</span>
              </div>
              {u ? <UsageBars u={u} /> : <div className="dim small">Lade…</div>}
            </section>
          )
        })}
        {extraClaude.map((u) => (
          <section key={u.accountId} className="usage-section">
            <div className="row">
              <ProviderLogo provider="claude" size={16} />
              <strong>Claude · {u.accountLabel}</strong>
              {u.plan && <span className="chip">{u.plan}</span>}
              <span className="dim small grow right">{new Date(u.updatedAt).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            <UsageBars u={u} />
          </section>
        ))}
        <div className="modal-actions">
          <button className="ghost" onClick={() => openDialog('accounts')}>
            Konten verwalten
          </button>
          <button className="primary" onClick={() => setDialog('none')}>
            Schliessen
          </button>
        </div>
      </div>
    </div>
  )
}
