import { useEffect, useState } from 'react'
import { ArrowUpCircle, Loader2, Plus, Power, RefreshCw, Search, ShieldAlert, Trash2 } from 'lucide-react'
import type { PluginAction, PluginEntry, Provider } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ProviderLogo } from './icons'

const newReq = (): string => Math.random().toString(36).slice(2)

function componentSummary(p: PluginEntry): string {
  const c = p.components
  if (!c) return ''
  const parts = [
    c.skills ? `${c.skills} ${c.skills === 1 ? 'Skill' : 'Skills'}` : '',
    c.agents ? `${c.agents} ${c.agents === 1 ? 'Agent' : 'Agents'}` : '',
    c.commands ? `${c.commands} ${c.commands === 1 ? 'Befehl' : 'Befehle'}` : '',
    c.hooks ? 'Hooks' : '',
    c.mcp ? `${c.mcp} MCP-Server` : ''
  ].filter(Boolean)
  return parts.join(' · ')
}

const installs = (n?: number): string => (n ? `${new Intl.NumberFormat('de-CH', { notation: n >= 1e6 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(n)} Installationen` : '')

/** Install, remove, enable and update Claude Code and Codex plugins, and manage their marketplaces. */
export function PluginsDialog() {
  const { client, setDialog, plugins, pluginResults, accounts, sessions, activeId } = useStore()
  const active = sessions.find((s) => s.id === activeId)
  const [provider, setProvider] = useState<Provider>(active?.provider ?? 'claude')
  const [accountId, setAccountId] = useState<string>(active?.provider === 'claude' ? active.accountId ?? 'default' : 'default')
  const [allAccounts, setAllAccounts] = useState(false)
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('')
  const [pending, setPending] = useState<Record<string, string>>({})
  const [lastReq, setLastReq] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)

  const state = plugins[provider]
  const stale = !state || (provider === 'claude' && (state.accountId ?? 'default') !== accountId)
  const load = (refresh = false): void => client?.send({ t: 'plugins.list', provider, accountId: provider === 'claude' ? accountId : undefined, refresh })

  useEffect(() => {
    if (accounts.length === 0) client?.send({ t: 'accounts.list' })
  }, [client])
  useEffect(() => load(), [client, provider, accountId])
  // Drop finished requests from the busy set.
  useEffect(() => {
    const done = Object.keys(pending).filter((r) => pluginResults[r])
    if (done.length)
      setPending((p) => {
        const n = { ...p }
        for (const r of done) delete n[r]
        return n
      })
  }, [pluginResults])

  const send = (label: string, msg: Parameters<NonNullable<typeof client>['send']>[0] & { req: string }): void => {
    setPending((p) => ({ ...p, [msg.req]: label }))
    setLastReq(msg.req)
    client?.send(msg)
  }
  const act = (action: PluginAction, id: string, acceptCommand?: string): void => {
    setConfirmRemove(null)
    send(id, {
      t: 'plugins.action',
      req: newReq(),
      provider,
      action,
      id,
      accountId: provider === 'claude' ? accountId : undefined,
      allAccounts: provider === 'claude' && allAccounts && (action === 'install' || action === 'uninstall' || action === 'update'),
      acceptCommand
    })
  }
  const market = (action: 'add' | 'remove' | 'update', target?: string): void => {
    send(`market:${target ?? '*'}`, {
      t: 'plugins.marketplace',
      req: newReq(),
      provider,
      action,
      source: action === 'add' ? target : undefined,
      name: action === 'add' ? undefined : target,
      accountId: provider === 'claude' ? accountId : undefined,
      allAccounts: provider === 'claude' && allAccounts
    })
    if (action === 'add') setSource('')
  }
  const reload = (): void => {
    send('*reload', { t: 'plugins.reload', req: newReq() })
    load(true)
  }

  const busy = new Set(Object.values(pending))
  const result = lastReq ? pluginResults[lastReq] : undefined
  const q = query.trim().toLowerCase()
  const match = (p: PluginEntry): boolean => !q || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || (p.description ?? '').toLowerCase().includes(q)
  const installed = (state?.plugins ?? []).filter((p) => p.installed && match(p))
  const availableAll = (state?.plugins ?? []).filter((p) => !p.installed && match(p))
  const available = availableAll.slice(0, q ? 150 : 40)

  const actions = (p: PluginEntry) => {
    if (busy.has(p.id)) return <Loader2 size={15} className="spin" />
    if (provider === 'claude' && p.scope && p.scope !== 'user') return <span className="dim small" title={p.projectPath}>Projekt-Plugin</span>
    return (
      <>
        {p.desktopOnly && (
          <button className="small" title="Nur für Agent Desk; die Codex-App bleibt unverändert" onClick={() => act(p.offInAgentDesk ? 'useInAgentDesk' : 'offInAgentDesk', p.id)}>
            {p.offInAgentDesk ? 'In Agent Desk nutzen' : 'In Agent Desk aus'}
          </button>
        )}
        <button className="icon tiny" title={p.enabled ? 'Deaktivieren' : 'Aktivieren'} onClick={() => act(p.enabled ? 'disable' : 'enable', p.id)}>
          <Power size={14} className={p.enabled ? 'ok' : 'dim'} />
        </button>
        {provider === 'claude' && (
          <button className="icon tiny" title="Aktualisieren" onClick={() => act('update', p.id)}>
            <ArrowUpCircle size={14} />
          </button>
        )}
        {confirmRemove === p.id ? (
          <>
            <button className="small danger" onClick={() => act('uninstall', p.id)}>
              Entfernen
            </button>
            <button className="small ghost" onClick={() => setConfirmRemove(null)}>
              Abbrechen
            </button>
          </>
        ) : (
          <button className="icon tiny" title="Entfernen" onClick={() => setConfirmRemove(p.id)}>
            <Trash2 size={14} />
          </button>
        )}
      </>
    )
  }

  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal wide plugins-modal" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 className="grow">Plugins</h2>
          <button className="icon" title="Neu laden: Listen aktualisieren und Plugins in laufenden Sessions neu laden" onClick={reload}>
            <RefreshCw size={15} className={busy.has('*reload') ? 'spin' : ''} />
          </button>
        </div>
        <div className="row wrap plugins-bar">
          <div className="seg">
            {(['claude', 'codex'] as const).map((p) => (
              <button key={p} className={provider === p ? 'active' : ''} onClick={() => (setProvider(p), setConfirmRemove(null))}>
                <ProviderLogo provider={p} size={13} tone="mono" /> {p === 'claude' ? 'Claude Code' : 'Codex'}
              </button>
            ))}
          </div>
          {provider === 'claude' && accounts.length > 1 && (
            <select className="input auto" value={accountId} onChange={(e) => setAccountId(e.target.value)} title="Claude-Konto">
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  Konto: {a.label}
                </option>
              ))}
            </select>
          )}
          <div className="search grow">
            <Search size={14} />
            <input className="input" placeholder="Plugins suchen…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
        </div>
        {provider === 'claude' && accounts.length > 1 && (
          <label className="check-inline small dim">
            <input type="checkbox" checked={allAccounts} onChange={(e) => setAllAccounts(e.target.checked)} /> Installieren, Aktualisieren und Entfernen für alle
            Claude-Konten
          </label>
        )}
        {result && !result.confirm && (
          <div className={`sys ${result.ok ? 'info' : 'error'} pre-line`}>
            {result.message}
            {result.appsNeedingAuth?.map((a) =>
              a.installUrl ? (
                <div key={a.name}>
                  <a href={a.installUrl} target="_blank" rel="noreferrer">
                    {a.name} verbinden
                  </a>
                </div>
              ) : null
            )}
          </div>
        )}
        {result?.confirm && (
          <div className="approval pending">
            <div className="approval-title">
              <ShieldAlert size={15} /> {result.confirm.id} möchte bei der Installation diesen Befehl ausführen
            </div>
            <pre className="approval-detail">{result.confirm.command}</pre>
            <div className="dim small">Nur bestätigen, wenn du dem Plugin und seinem Marktplatz vertraust.</div>
            <div className="approval-actions">
              <button className="primary" onClick={() => act(result.confirm!.action, result.confirm!.id, result.confirm!.sha256)}>
                Befehl ausführen und installieren
              </button>
              <button className="ghost" onClick={() => setLastReq(null)}>
                Abbrechen
              </button>
            </div>
          </div>
        )}
        {state?.errors.map((e) => (
          <div key={e} className="sys warn">
            {e}
          </div>
        ))}
        {stale ? (
          <div className="dim pad center">
            <Loader2 size={16} className="spin" /> Lade Plugins…
          </div>
        ) : (
          <div className="plugins-body">
            <section>
              <h3>Installiert ({installed.length})</h3>
              {installed.length === 0 && <div className="dim small">Keine installierten Plugins{q ? ' für diese Suche' : ''}.</div>}
              {installed.map((p) => (
                <div key={p.id} className={`plugin-row ${p.enabled ? '' : 'off'}`}>
                  <div className="plugin-main">
                    <div className="plugin-title">
                      {p.name}
                      <span className="chip">{p.marketplace}</span>
                      {p.version && <span className="dim small">{p.version.length > 12 ? p.version.slice(0, 7) : p.version}</span>}
                      {!p.enabled && <span className="chip">aus</span>}
                      {p.desktopOnly && (
                        <span className="chip" title="Die Werkzeuge dieses Plugins stellt die Codex-Desktop-App bereit">
                          Codex-App
                        </span>
                      )}
                    </div>
                    {p.description && <div className="plugin-desc">{p.description}</div>}
                    <div className="plugin-meta">
                      {[componentSummary(p), p.scope && p.scope !== 'user' ? `${p.scope}: ${p.projectPath ?? ''}` : '', p.offInAgentDesk ? 'in Agent Desk ausgeschaltet' : '', p.note ?? '']
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                  <div className="plugin-actions">{actions(p)}</div>
                </div>
              ))}
            </section>
            <section>
              <h3>
                Verfügbar ({availableAll.length}){availableAll.length > available.length ? ` · ${available.length} angezeigt, suchen für mehr` : ''}
              </h3>
              {available.map((p) => (
                <div key={p.id} className="plugin-row">
                  <div className="plugin-main">
                    <div className="plugin-title">
                      {p.name}
                      <span className="chip">{p.marketplace}</span>
                      {p.note && <span className="chip">{p.note}</span>}
                    </div>
                    {p.description && <div className="plugin-desc">{p.description}</div>}
                    {p.installCount ? <div className="plugin-meta">{installs(p.installCount)}</div> : null}
                  </div>
                  <div className="plugin-actions">
                    {busy.has(p.id) ? (
                      <Loader2 size={15} className="spin" />
                    ) : (
                      <button className="primary small" onClick={() => act('install', p.id)}>
                        Installieren
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </section>
            <section>
              <h3>Marktplätze</h3>
              {state!.marketplaces.map((m) => {
                const managed = provider === 'codex' && m.name.startsWith('openai-')
                return (
                  <div key={m.name} className="plugin-row">
                    <div className="plugin-main">
                      <div className="plugin-title">{m.name}</div>
                      <div className="plugin-meta">{m.source}</div>
                    </div>
                    <div className="plugin-actions">
                      {busy.has(`market:${m.name}`) ? (
                        <Loader2 size={15} className="spin" />
                      ) : (
                        <>
                          <button className="icon tiny" title="Aktualisieren" onClick={() => market('update', m.name)}>
                            <RefreshCw size={14} />
                          </button>
                          {!managed &&
                            (confirmRemove === `market:${m.name}` ? (
                              <>
                                <button className="small danger" onClick={() => (setConfirmRemove(null), market('remove', m.name))}>
                                  Entfernen
                                </button>
                                <button className="small ghost" onClick={() => setConfirmRemove(null)}>
                                  Abbrechen
                                </button>
                              </>
                            ) : (
                              <button className="icon tiny" title="Marktplatz entfernen" onClick={() => setConfirmRemove(`market:${m.name}`)}>
                                <Trash2 size={14} />
                              </button>
                            ))}
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (source.trim()) market('add', source.trim())
                }}
              >
                <input className="input grow" placeholder="GitHub-Repo wie obra/superpowers, URL oder lokaler Pfad" value={source} onChange={(e) => setSource(e.target.value)} />
                <button className="small with-icon" type="submit" disabled={!source.trim() || busy.has(`market:${source.trim()}`)}>
                  <Plus size={13} /> Marktplatz hinzufügen
                </button>
              </form>
            </section>
          </div>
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
