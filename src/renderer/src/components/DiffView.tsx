import { useEffect, useState } from 'react'
import { ExternalLink, MessageSquare, RefreshCw, Undo2 } from 'lucide-react'
import type { Session } from '@shared/protocol'
import { useStore } from '../lib/store'

/** Split a unified diff into preamble and hunks so single hunks can be reverted. */
function hunks(diff: string): { header?: string; text: string; lines: string[] }[] {
  const out: { header?: string; text: string; lines: string[] }[] = []
  let cur: { header?: string; text: string; lines: string[] } = { text: '', lines: [] }
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) {
      if (cur.lines.length || cur.header) out.push(cur)
      cur = { header: line, text: line + '\n', lines: [] }
    } else {
      if (cur.header) cur.text += line + '\n'
      cur.lines.push(line)
    }
  }
  if (cur.lines.length || cur.header) out.push(cur)
  return out
}

export function DiffView({ session }: { session: Session }) {
  const { client, diffs, drafts, setDraft, setTab } = useStore()
  const askAgent = (text: string) => {
    const cur = drafts[session.id] ?? ''
    setDraft(session.id, `${cur ? cur + '\n' : ''}${text}`)
    setTab(session.id, 'chat')
  }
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
          <>
          <div className="diff-actions">
            <span className="fpath-full grow">{file.path}</span>
            <button className="small" title="Im Standardprogramm öffnen" onClick={() => client?.send({ t: 'diff.open', sessionId: session.id, path: file.path })}>
              <ExternalLink size={12} /> Öffnen
            </button>
            <button className="small" title="Kommentar zu dieser Datei an den Agenten" onClick={() => askAgent(`Zu \`${file.path}\`: `)}>
              <MessageSquare size={12} /> Kommentar
            </button>
            <button
              className="small danger-text"
              title="Alle Änderungen dieser Datei verwerfen"
              onClick={() => window.confirm(`Änderungen an ${file.path} verwerfen?`) && client?.send({ t: 'diff.revert', sessionId: session.id, path: file.path })}
            >
              <Undo2 size={12} /> Datei verwerfen
            </button>
          </div>
          <pre className="udiff">
            {hunks(file.diff).map((h, hi) =>
              h.header ? (
                <div key={`h${hi}`} className="hunk-wrap">
                  <div className="hunk">
                    <span className="grow">{h.header}</span>
                    {file.status !== 'untracked' && (
                      <button className="hunk-btn" title="Diesen Hunk verwerfen" onClick={() => client?.send({ t: 'diff.revert', sessionId: session.id, path: file.path, hunk: h.text })}>
                        <Undo2 size={11} /> verwerfen
                      </button>
                    )}
                    <button className="hunk-btn" title="Kommentar zu diesem Hunk" onClick={() => askAgent(`Zu \`${file.path}\` ${h.header}: `)}>
                      <MessageSquare size={11} />
                    </button>
                  </div>
                  {h.lines.map((line, i) => (
                    <div key={i} className={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : ''}>
                      {line || ' '}
                    </div>
                  ))}
                </div>
              ) : (
                h.lines.map((line, i) => (
                  <div key={`p${hi}-${i}`} className="hdr">
                    {line || ' '}
                  </div>
                ))
              )
            )}
          </pre>
          </>
        ) : (
          <div className="dim pad">Wähle eine Datei.</div>
        )}
      </div>
    </div>
  )
}
