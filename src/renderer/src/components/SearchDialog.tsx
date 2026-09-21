import { useEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { useStore } from '../lib/store'
import { ProviderLogo } from './icons'

export function SearchDialog() {
  const { client, setDialog, searchResults, select, sessions } = useStore()
  const [q, setQ] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current)
    if (q.trim().length < 2) return
    timer.current = setTimeout(() => client?.send({ t: 'search', query: q }), 150)
  }, [q, client])
  const results = searchResults?.query === q ? searchResults.results : []
  const quick = q.trim().length < 2 ? sessions.filter((s) => !s.archived).slice(0, 8) : []
  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal wide search-modal" onClick={(e) => e.stopPropagation()}>
        <div className="search">
          <Search size={15} />
          <input className="input" autoFocus placeholder="Sessions und Nachrichten durchsuchen…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="search-list">
          {quick.map((s) => (
            <button key={s.id} className="search-row" onClick={() => (select(s.id), setDialog('none'))}>
              <ProviderLogo provider={s.provider} size={13} />
              <span className="search-title">{s.title}</span>
              <span className="dim small">{s.lastPreview ?? ''}</span>
            </button>
          ))}
          {q.trim().length >= 2 && results.length === 0 && <div className="dim pad center">Keine Treffer.</div>}
          {results.map((r, i) => (
            <button key={r.sessionId + r.blockId + i} className="search-row" onClick={() => (select(r.sessionId), setDialog('none'))}>
              <ProviderLogo provider={r.provider} size={13} />
              <span className="search-title">
                {r.title} <span className="dim small">· {r.kind === 'title' ? 'Titel' : r.kind}</span>
              </span>
              <span className="search-snippet">{r.snippet}</span>
              <span className="dim small nowrap">{new Date(r.ts).toLocaleDateString('de-CH')}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
