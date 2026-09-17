import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Session } from '@shared/protocol'
import { useStore } from '../lib/store'

export function DiffView({ session }: { session: Session }) {
  const { client, diffs } = useStore()
  const d = diffs[session.id]
  const [selected, setSelected] = useState<string | null>(null)

  useEffect(() => {
    client?.send({ t: 'diff.get', sessionId: session.id })
  }, [client, session.id, session.status])

  const files = d?.files ?? []
  const file = files.find((f) => f.path === selected) ?? files[0]

  return (
    <div className="diff">
      <div className="diff-files">
        <div className="diff-toolbar">
          <span className="dim small">{files.length} Datei(en)</span>
          <button className="ghost small" onClick={() => client?.send({ t: 'diff.get', sessionId: session.id })}>
            <RefreshCw size={13} />
          </button>
        </div>
        {d?.error && <div className="sys error">{d.error}</div>}
        {!d && <div className="dim pad">Lade…</div>}
        {d && files.length === 0 && <div className="dim pad">Keine Änderungen gegenüber HEAD.</div>}
        {files.map((f) => (
          <button key={f.path} className={`diff-file ${file?.path === f.path ? 'active' : ''}`} onClick={() => setSelected(f.path)}>
            <span className={`fstat ${f.status}`}>{f.status[0].toUpperCase()}</span>
            <span className="fpath">{f.path}</span>
            <span className="fcount">
              <span className="add">+{f.additions}</span> <span className="del">−{f.deletions}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="diff-body">
        {file ? (
          <pre className="udiff">
            {file.diff.split('\n').map((line, i) => (
              <div
                key={i}
                className={
                  line.startsWith('+++') || line.startsWith('---')
                    ? 'hdr'
                    : line.startsWith('@@')
                      ? 'hunk'
                      : line.startsWith('+')
                        ? 'add'
                        : line.startsWith('-')
                          ? 'del'
                          : ''
                }
              >
                {line || ' '}
              </div>
            ))}
          </pre>
        ) : (
          <div className="dim pad">Wähle eine Datei.</div>
        )}
      </div>
    </div>
  )
}
