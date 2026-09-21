import { useEffect, useState } from 'react'
import { Download, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import type { Automation, Provider } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ProviderLogo } from './icons'

const PRESETS: { label: string; cron: string }[] = [
  { label: 'Werktags 09:00', cron: '0 9 * * 1-5' },
  { label: 'Täglich 18:00', cron: '0 18 * * *' },
  { label: 'Stündlich', cron: '0 * * * *' },
  { label: 'Montags 08:00', cron: '0 8 * * 1' }
]

const fmt = (ts?: number) => (ts ? new Date(ts).toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' }) : '–')

export function AutomationsDialog() {
  const { client, setDialog, automations, sessions, projects, select, isDesktop, externalAutomations } = useStore()
  const [edit, setEdit] = useState<Partial<Automation> | null>(null)
  const [showImport, setShowImport] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  useEffect(() => {
    client?.send({ t: 'automations.list' })
    client?.send({ t: 'projects.list' })
  }, [client])
  const save = () => {
    if (!edit?.name?.trim() || !edit.cron?.trim() || !edit.cwd?.trim() || !edit.prompt?.trim()) return
    client?.send({ t: 'automations.save', automation: { ...edit, name: edit.name.trim(), cron: edit.cron.trim(), provider: (edit.provider ?? 'claude') as Provider, cwd: edit.cwd.trim(), prompt: edit.prompt } })
    setEdit(null)
  }
  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 className="grow">Automationen</h2>
          <button className="small with-icon" onClick={() => (setShowImport(!showImport), client?.send({ t: 'automations.scanExternal' }))}>
            <Download size={13} /> Aus Codex
          </button>
          <button className="small with-icon" onClick={() => setEdit({ name: '', cron: '0 9 * * 1-5', provider: 'claude', cwd: projects.recent[0] ?? '', prompt: '', mode: 'new', enabled: true })}>
            <Plus size={13} /> Neu
          </button>
        </div>
        <p className="dim small">Läuft nach Zeitplan, solange Agent Desk offen ist. Jeder Lauf startet eine neue Session oder hängt an eine bestehende an.</p>
        {showImport && (
          <div className="prompt-edit">
            <strong>Codex-Automationen (~/.codex/automations)</strong>
            {!externalAutomations && <span className="dim small">Lese…</span>}
            {externalAutomations?.length === 0 && <span className="dim small">Keine gefunden.</span>}
            {externalAutomations?.map((a) => (
              <label key={a.id} className={`import-row ${a.alreadyImported ? 'done' : ''}`}>
                <input type="checkbox" disabled={a.alreadyImported} checked={picked.has(a.id)} onChange={(e) => setPicked((p) => { const n = new Set(p); e.target.checked ? n.add(a.id) : n.delete(a.id); return n })} />
                <span className="import-title">
                  <span className="t">
                    {a.name} <code className="small">{a.cron}</code> {!a.active && <span className="dim small">(pausiert)</span>}
                  </span>
                  <span className="p">
                    {a.cwd?.replace(/^\/Users\/[^/]+/, '~') ?? 'Ordner unbekannt'} · {a.sessionId ? 'hängt an importierte Session' : 'Ziel-Thread wird importiert'}
                    {a.cronNote ? ` · ${a.cronNote}` : ''}
                  </span>
                </span>
                <span className="dim small nowrap">{a.alreadyImported ? 'importiert' : ''}</span>
              </label>
            ))}
            <div className="row">
              <button className="primary small" disabled={picked.size === 0} onClick={() => (client?.send({ t: 'automations.import', ids: [...picked] }), setPicked(new Set()), setShowImport(false))}>
                {picked.size} importieren
              </button>
              <button className="ghost small" onClick={() => setShowImport(false)}>
                Schliessen
              </button>
            </div>
          </div>
        )}
        {edit && (
          <div className="prompt-edit">
            <div className="row wrap">
              <input className="input grow" placeholder="Name" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus />
              <div className="seg">
                {(['claude', 'codex'] as const).map((p) => (
                  <button key={p} className={edit.provider === p ? 'active' : ''} onClick={() => setEdit({ ...edit, provider: p })}>
                    <ProviderLogo provider={p} size={12} tone="mono" /> {p === 'claude' ? 'Claude' : 'Codex'}
                  </button>
                ))}
              </div>
            </div>
            <div className="row wrap">
              <input className="input" style={{ width: 150 }} placeholder="Cron (m h d M w)" value={edit.cron ?? ''} onChange={(e) => setEdit({ ...edit, cron: e.target.value })} />
              <div className="chips">
                {PRESETS.map((p) => (
                  <button key={p.cron} className={`chip ${edit.cron === p.cron ? 'active' : ''}`} onClick={() => setEdit({ ...edit, cron: p.cron })}>
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="row">
              <input className="input grow" placeholder="Projektordner" value={edit.cwd ?? ''} onChange={(e) => setEdit({ ...edit, cwd: e.target.value })} />
              {isDesktop && (
                <button
                  onClick={async () => {
                    const p = await window.agentDesk?.pickFolder()
                    if (p) setEdit({ ...edit, cwd: p })
                  }}
                >
                  Wählen…
                </button>
              )}
            </div>
            <div className="row wrap">
              <div className="seg">
                <button className={edit.mode !== 'session' ? 'active' : ''} onClick={() => setEdit({ ...edit, mode: 'new' })}>
                  Neue Session je Lauf
                </button>
                <button className={edit.mode === 'session' ? 'active' : ''} onClick={() => setEdit({ ...edit, mode: 'session' })}>
                  Bestehende Session
                </button>
              </div>
              {edit.mode === 'session' && (
                <select className="input auto" value={edit.sessionId ?? ''} onChange={(e) => setEdit({ ...edit, sessionId: e.target.value })}>
                  <option value="">Session wählen…</option>
                  {sessions.filter((s) => !s.archived && s.provider === edit.provider).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </select>
              )}
              {edit.mode !== 'session' && (
                <label className="small check-inline">
                  <input type="checkbox" checked={!!edit.useWorktree} onChange={(e) => setEdit({ ...edit, useWorktree: e.target.checked })} /> eigener Worktree
                </label>
              )}
            </div>
            <textarea className="input" rows={5} placeholder="Prompt" value={edit.prompt ?? ''} onChange={(e) => setEdit({ ...edit, prompt: e.target.value })} />
            <div className="row">
              <button className="primary small" onClick={save}>
                Speichern
              </button>
              <button className="ghost small" onClick={() => setEdit(null)}>
                Abbrechen
              </button>
            </div>
          </div>
        )}
        <div className="stat-list">
          {automations.length === 0 && !edit && <div className="dim pad center">Noch keine Automationen.</div>}
          {automations.map((a) => (
            <div key={a.id} className="prompt-row col">
              <div className="row">
                <label className="check-inline" title={a.enabled ? 'Aktiv' : 'Pausiert'}>
                  <input type="checkbox" checked={a.enabled} onChange={(e) => client?.send({ t: 'automations.save', automation: { ...a, enabled: e.target.checked } })} />
                </label>
                <ProviderLogo provider={a.provider} size={13} />
                <div className="grow">
                  <div className="t">
                    {a.name} <code className="small">{a.cron}</code>
                  </div>
                  <div className="dim small">
                    Nächster Lauf: {fmt(a.nextRun)} · Letzter: {fmt(a.lastRun)} · {a.cwd.replace(/^\/Users\/[^/]+/, '~')}
                  </div>
                </div>
                <button className="icon tiny" title="Jetzt ausführen" onClick={() => client?.send({ t: 'automations.run', id: a.id })}>
                  <Play size={13} />
                </button>
                <button className="icon tiny" onClick={() => setEdit(a)}>
                  <Pencil size={13} />
                </button>
                <button className="icon tiny" onClick={() => window.confirm(`„${a.name}“ löschen?`) && client?.send({ t: 'automations.delete', id: a.id })}>
                  <Trash2 size={13} />
                </button>
              </div>
              {a.history.length > 0 && (
                <div className="history">
                  {a.history.slice(0, 3).map((h) => (
                    <button key={h.at} className={`history-row ${h.ok ? '' : 'err'}`} disabled={!h.sessionId} onClick={() => h.sessionId && (select(h.sessionId), setDialog('none'))}>
                      <span className="nowrap">{fmt(h.at)}</span> <span className="grow clamp">{h.summary}</span>
                    </button>
                  ))}
                </div>
              )}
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
