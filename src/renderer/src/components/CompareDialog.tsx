import { useEffect } from 'react'
import { useStore } from '../lib/store'
import { ProviderLogo } from './icons'

/** Side-by-side file changes of the sessions that share a pairId. */
export function CompareDialog() {
  const { client, setDialog, sessions, activeId, diffs, select } = useStore()
  const me = sessions.find((s) => s.id === activeId)
  const pair = me?.pairId ? sessions.filter((s) => s.pairId === me.pairId) : me ? [me] : []
  useEffect(() => {
    for (const s of pair) client?.send({ t: 'diff.get', sessionId: s.id })
  }, [client, pair.map((s) => s.id).join(',')])
  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <h2>Vergleich</h2>
        <div className="compare">
          {pair.map((s) => {
            const d = diffs[s.id]
            const last = [...(useStore.getState().blocks[s.id] ?? [])].reverse().find((b) => b.kind === 'assistant')
            return (
              <div key={s.id} className="compare-col">
                <button className="compare-head" onClick={() => (select(s.id), setDialog('none'))}>
                  <ProviderLogo provider={s.provider} size={14} /> <strong className="grow t">{s.title}</strong>
                  <span className={`status ${s.status}`}>{s.status}</span>
                </button>
                <div className="dim small">
                  {d ? `${d.files.length} Datei(en) · +${d.files.reduce((a, f) => a + f.additions, 0)} −${d.files.reduce((a, f) => a + f.deletions, 0)}` : 'Lade…'}
                </div>
                <div className="compare-files">
                  {d?.files.map((f) => (
                    <div key={f.path} className="diff-file">
                      <span className={`fstat ${f.status}`}>{f.status[0].toUpperCase()}</span>
                      <span className="fpath">{f.path}</span>
                      <span className="fcount">
                        <span className="add">+{f.additions}</span> <span className="del">−{f.deletions}</span>
                      </span>
                    </div>
                  ))}
                </div>
                {last?.kind === 'assistant' && <div className="dim small clamp3">{last.text}</div>}
              </div>
            )
          })}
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
