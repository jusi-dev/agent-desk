import { useEffect, useState } from 'react'
import type { Provider } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ModelPicker } from './ModelPicker'
import { PermissionPicker } from './PermissionPicker'

export function NewSessionDialog() {
  const { client, setDialog, isDesktop, projects, fsList, providers } = useStore()
  const [provider, setProvider] = useState<Provider>('claude')
  const [path, setPath] = useState(projects.recent[0] ?? '')
  const [useWorktree, setUseWorktree] = useState(true)
  const [title, setTitle] = useState('')
  const [model, setModel] = useState('')
  const [effort, setEffort] = useState('')
  const [permissionMode, setPermissionMode] = useState('')
  const [browse, setBrowse] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    client?.send({ t: 'projects.list' })
    client?.send({ t: 'providers.status' })
  }, [client])

  useEffect(() => {
    if (!path && projects.recent[0]) setPath(projects.recent[0])
  }, [projects, path])

  useEffect(() => {
    if (browse) client?.send({ t: 'fs.list', path: path || projects.home || '~' })
  }, [browse, path, client, projects.home])

  const submit = () => {
    if (!path.trim() || !client) return
    setSubmitting(true)
    client.send({
      t: 'session.create',
      req: Math.random().toString(36).slice(2),
      input: { provider, projectPath: path.trim(), useWorktree, title: title.trim() || undefined, model: model || undefined, effort: effort || undefined, permissionMode: permissionMode || undefined }
    })
    // The store closes the dialog on success and shows an error banner otherwise.
    setTimeout(() => setSubmitting(false), 4000)
  }

  const pStatus = providers.find((p) => p.provider === provider)
  const wtDisabled = fsList && fsList.path === path && !fsList.isGitRepo

  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Neue Session</h2>
        <label className="field">
          <span>Agent</span>
          <div className="seg">
            {(['claude', 'codex'] as const).map((p) => (
              <button key={p} className={provider === p ? 'active' : ''} onClick={() => setProvider(p)}>
                {p === 'claude' ? 'Claude Code' : 'Codex'}
              </button>
            ))}
          </div>
          {pStatus && <span className={`small ${pStatus.available && pStatus.loggedIn ? 'dim' : 'warn'}`}>{pStatus.detail}</span>}
        </label>
        <label className="field">
          <span>Projektordner</span>
          <div className="row">
            <input className="input grow" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/…/mein-projekt" />
            {isDesktop ? (
              <button
                onClick={async () => {
                  const p = await window.agentDesk?.pickFolder()
                  if (p) setPath(p)
                }}
              >
                Wählen…
              </button>
            ) : (
              <button onClick={() => setBrowse(!browse)}>{browse ? 'Schliessen' : 'Durchsuchen'}</button>
            )}
          </div>
          {projects.recent.length > 0 && (
            <div className="chips">
              {projects.recent.slice(0, 6).map((p) => (
                <button key={p} className={`chip ${p === path ? 'active' : ''}`} onClick={() => setPath(p)} title={p}>
                  {p.split('/').pop()}
                </button>
              ))}
            </div>
          )}
          {browse && fsList && (
            <div className="browser">
              <button className="chip" onClick={() => setPath(fsList.path.replace(/\/[^/]+\/?$/, '') || '/')}>
                ↑ ..
              </button>
              {fsList.dirs.map((d) => (
                <button key={d} className="chip" onClick={() => setPath(`${fsList.path.replace(/\/$/, '')}/${d}`)}>
                  {d}
                </button>
              ))}
              {fsList.error && <span className="warn small">{fsList.error}</span>}
            </div>
          )}
        </label>
        <label className="field check">
          <input type="checkbox" checked={useWorktree && !wtDisabled} disabled={!!wtDisabled} onChange={(e) => setUseWorktree(e.target.checked)} />
          <span>
            Eigener Git-Worktree + Branch für diese Session
            {wtDisabled && <span className="dim"> (kein Git-Repository)</span>}
          </span>
        </label>
        <label className="field">
          <span>Modell</span>
          <ModelPicker
            provider={provider}
            model={model}
            effort={effort}
            onChange={(p) => {
              if (p.model !== undefined) setModel(p.model)
              if (p.effort !== undefined) setEffort(p.effort)
            }}
          />
        </label>
        <label className="field">
          <span>Berechtigungen</span>
          <PermissionPicker provider={provider} value={permissionMode} onChange={setPermissionMode} />
        </label>
        <label className="field">
          <span>Titel (optional)</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="z. B. Login-Bug fixen" />
        </label>
        <div className="modal-actions">
          <button className="ghost" onClick={() => setDialog('none')}>
            Abbrechen
          </button>
          <button className="primary" onClick={submit} disabled={!path.trim() || submitting}>
            {submitting ? 'Erstelle…' : 'Session starten'}
          </button>
        </div>
      </div>
    </div>
  )
}
