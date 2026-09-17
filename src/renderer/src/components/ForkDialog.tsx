import { useState } from 'react'
import type { Provider, Session } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ProviderLogo } from './icons'

export function ForkDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const client = useStore((s) => s.client)
  const [provider, setProvider] = useState<Provider>(session.provider)
  const [title, setTitle] = useState(`${session.title} (Fork)`)
  const [useWorktree, setUseWorktree] = useState(false)
  const [busy, setBusy] = useState(false)
  const same = provider === session.provider

  const submit = () => {
    if (!client) return
    setBusy(true)
    client.send({ t: 'session.fork', req: Math.random().toString(36).slice(2), input: { id: session.id, provider, title, useWorktree } })
    setTimeout(onClose, 300)
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Session forken</h2>
        <p className="dim small">Erstellt eine Kopie des Verlaufs als neue Session. Die Originalsession bleibt unverändert.</p>
        <label className="field">
          <span>Agent für den Fork</span>
          <div className="seg">
            {(['claude', 'codex'] as const).map((p) => (
              <button key={p} className={provider === p ? 'active' : ''} onClick={() => setProvider(p)}>
                <ProviderLogo provider={p} size={13} tone="mono" /> {p === 'claude' ? 'Claude Code' : 'Codex'}
              </button>
            ))}
          </div>
          <span className="small dim">
            {same
              ? 'Gleicher Agent: die Unterhaltung wird beim Anbieter geforkt, der Kontext bleibt vollständig erhalten.'
              : 'Anderer Agent: der bisherige Verlauf wird als Text an den ersten Prompt angehängt.'}
          </span>
        </label>
        <label className="field">
          <span>Titel</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field check">
          <input type="checkbox" checked={useWorktree} onChange={(e) => setUseWorktree(e.target.checked)} />
          <span>Neuer Git-Worktree für den Fork (sonst gleiches Verzeichnis: {session.cwd.replace(/^\/Users\/[^/]+/, '~')})</span>
        </label>
        <div className="modal-actions">
          <button className="ghost" onClick={onClose}>
            Abbrechen
          </button>
          <button className="primary" onClick={submit} disabled={busy || !title.trim()}>
            Forken
          </button>
        </div>
      </div>
    </div>
  )
}
