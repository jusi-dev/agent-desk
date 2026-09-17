import { useEffect, useMemo, useState } from 'react'
import { Check, Loader2, Search } from 'lucide-react'
import type { ImportCandidate } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ProviderLogo } from './icons'

function fmtDate(ts: number): string {
  const d = new Date(ts)
  return d.toLocaleDateString('de-CH', { day: '2-digit', month: '2-digit', year: '2-digit' }) + ' ' + d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' })
}

export function ImportDialog() {
  const { client, setDialog, importCandidates, importErrors, importResult, groups } = useStore()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState('')
  const [provider, setProvider] = useState<'all' | 'claude' | 'codex'>('all')
  const [groupId, setGroupId] = useState<string>('')
  const [running, setRunning] = useState(false)

  useEffect(() => {
    client?.send({ t: 'import.scan' })
  }, [client])

  useEffect(() => {
    if (importResult) setRunning(false)
  }, [importResult])

  const list = useMemo(() => {
    const q = filter.toLowerCase()
    return (importCandidates ?? []).filter(
      (c) => (provider === 'all' || c.provider === provider) && (!q || c.title.toLowerCase().includes(q) || c.cwd.toLowerCase().includes(q))
    )
  }, [importCandidates, filter, provider])

  const key = (c: ImportCandidate) => `${c.provider}:${c.providerSessionId}`
  const toggle = (c: ImportCandidate) => {
    const next = new Set(selected)
    next.has(key(c)) ? next.delete(key(c)) : next.add(key(c))
    setSelected(next)
  }
  const selectable = list.filter((c) => !c.alreadyImported)

  const run = () => {
    if (!client || selected.size === 0) return
    setRunning(true)
    const items = (importCandidates ?? []).filter((c) => selected.has(key(c))).map((c) => ({ provider: c.provider, providerSessionId: c.providerSessionId }))
    client.send({ t: 'import.run', items, groupId: groupId || null })
  }

  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <h2>Sessions importieren</h2>
        <p className="dim small">
          Bestehende Unterhaltungen aus Claude Code (~/.claude/projects) und Codex (~/.codex) übernehmen. Importierte Sessions lassen sich hier
          direkt fortsetzen.
        </p>
        {importResult ? (
          <div className="import-result">
            <Check size={18} /> {importResult.imported} Session(s) importiert.
            {importResult.errors.map((e) => (
              <div key={e} className="sys error">
                {e}
              </div>
            ))}
          </div>
        ) : (
          <>
            <div className="row wrap">
              <div className="seg">
                {(['all', 'claude', 'codex'] as const).map((p) => (
                  <button key={p} className={provider === p ? 'active' : ''} onClick={() => setProvider(p)}>
                    {p === 'all' ? 'Alle' : p === 'claude' ? 'Claude Code' : 'Codex'}
                  </button>
                ))}
              </div>
              <div className="search grow">
                <Search size={14} />
                <input className="input" placeholder="Suchen…" value={filter} onChange={(e) => setFilter(e.target.value)} />
              </div>
            </div>
            <div className="import-list">
              {!importCandidates && (
                <div className="dim pad center">
                  <Loader2 className="spin" size={16} /> Durchsuche Verläufe…
                </div>
              )}
              {importCandidates && list.length === 0 && <div className="dim pad center">Nichts gefunden.</div>}
              {list.map((c) => (
                <label key={key(c)} className={`import-row ${c.alreadyImported ? 'done' : ''}`}>
                  <input type="checkbox" disabled={c.alreadyImported} checked={selected.has(key(c))} onChange={() => toggle(c)} />
                  <ProviderLogo provider={c.provider} size={14} />
                  <span className="import-title">
                    <span className="t">{c.title}</span>
                    <span className="p">
                      {c.cwd.replace(/^\/Users\/[^/]+/, '~')}
                      {c.messageCount ? ` · ${c.messageCount} Nachrichten` : ''}
                    </span>
                  </span>
                  <span className="dim small nowrap">{c.alreadyImported ? 'importiert' : fmtDate(c.updatedAt)}</span>
                </label>
              ))}
            </div>
            {importErrors.length > 0 && (
              <details className="small warn">
                <summary>{importErrors.length} Warnung(en)</summary>
                {importErrors.map((e) => (
                  <div key={e}>{e}</div>
                ))}
              </details>
            )}
            <div className="row wrap gap">
              <button className="ghost small" onClick={() => setSelected(new Set(selectable.map(key)))}>
                Alle sichtbaren auswählen
              </button>
              <button className="ghost small" onClick={() => setSelected(new Set())}>
                Auswahl löschen
              </button>
              {groups.length > 0 && (
                <select className="input auto" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                  <option value="">Keine Gruppe</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      In Gruppe: {g.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </>
        )}
        <div className="modal-actions">
          <button className="ghost" onClick={() => setDialog('none')}>
            {importResult ? 'Schliessen' : 'Abbrechen'}
          </button>
          {!importResult && (
            <button className="primary" disabled={selected.size === 0 || running} onClick={run}>
              {running ? 'Importiere…' : `${selected.size} importieren`}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
