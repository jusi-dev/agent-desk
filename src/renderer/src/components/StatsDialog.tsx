import { useEffect } from 'react'
import { useStore } from '../lib/store'
import { ProviderLogo } from './icons'

const usd = (n: number) => (n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`)
const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}k` : String(n))

export function StatsDialog() {
  const { client, setDialog, stats, select } = useStore()
  useEffect(() => {
    client?.send({ t: 'stats.get' })
  }, [client])
  const maxDay = Math.max(1, ...(stats?.perDay.map((d) => d.turns) ?? [1]))
  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <h2>Nutzung und Kosten</h2>
        {!stats && <div className="dim">Lade…</div>}
        {stats && (
          <>
            <div className="stat-tiles">
              {(['claude', 'codex'] as const).map((p) => {
                const v = stats.perProvider[p]
                return (
                  <div key={p} className="stat-tile">
                    <div className="row">
                      <ProviderLogo provider={p} size={14} /> <strong>{p === 'claude' ? 'Claude' : 'Codex'}</strong>
                    </div>
                    <div className="stat-big">{v.turns} Turns</div>
                    <div className="dim small">
                      {k(v.inputTokens)} in · {k(v.outputTokens)} out · {(v.durationMs / 60000).toFixed(0)} min
                    </div>
                    <div className="dim small">{p === 'claude' ? `${usd(v.costUsd)} Listenpreis-Äquivalent (Abo)` : 'Abo, keine Kosten pro Turn'}</div>
                  </div>
                )
              })}
            </div>
            <div className="pop-title">Turns pro Tag (letzte {stats.perDay.length} Tage)</div>
            <div className="bars">
              {stats.perDay.map((d) => (
                <div key={d.day} className="bar-col" title={`${d.day}: ${d.turns} Turns (Claude ${d.claude}, Codex ${d.codex}) · ${usd(d.costUsd)}`}>
                  <div className="bar-stack" style={{ height: `${(d.turns / maxDay) * 100}%` }}>
                    <div className="seg claude" style={{ flex: d.claude }} />
                    <div className="seg codex" style={{ flex: d.codex }} />
                  </div>
                  <span className="bar-label">{d.day.slice(8)}</span>
                </div>
              ))}
              {stats.perDay.length === 0 && <div className="dim small">Noch keine Daten.</div>}
            </div>
            <div className="pop-title">Sessions</div>
            <div className="stat-list">
              {stats.perSession.slice(0, 40).map((s) => (
                <button key={s.id} className="stat-row" onClick={() => (select(s.id), setDialog('none'))}>
                  <ProviderLogo provider={s.provider} size={12} />
                  <span className="grow t">{s.title}</span>
                  <span className="dim small nowrap">
                    {s.turns} Turns · {k(s.tokens)} Tokens{s.provider === 'claude' ? ` · ${usd(s.costUsd)}` : ''}
                  </span>
                </button>
              ))}
            </div>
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
