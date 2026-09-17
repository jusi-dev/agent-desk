import { useEffect, useRef, useState } from 'react'
import { ArrowUp, ListPlus, Square } from 'lucide-react'
import type { Session } from '@shared/protocol'
import { useStore } from '../lib/store'
import { BlockView } from './Blocks'
import { ComposerBar } from './ComposerBar'

export function ChatView({ session }: { session: Session }) {
  const { client, blocks, drafts, setDraft } = useStore()
  const list = blocks[session.id]
  const [text, setText] = useState(drafts[session.id] ?? '')
  const [limit, setLimit] = useState(120)
  const draft = drafts[session.id]
  useEffect(() => {
    if (draft !== undefined) {
      setText(draft)
      setDraft(session.id, undefined as unknown as string)
    }
  }, [draft, session.id, setDraft])
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [list])

  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  }

  const send = () => {
    const t = text.trim()
    if (!t || !client) return
    client.send({ t: 'prompt', sessionId: session.id, text: t })
    setText('')
    stick.current = true
  }

  const busy = session.status === 'running' || session.status === 'waiting'

  return (
    <div className="chat">
      <div className="chat-scroll" ref={scroller} onScroll={onScroll}>
        {!list && <div className="dim pad">Lade…</div>}
        {list?.length === 0 && (
          <div className="dim pad center">
            Neue {session.provider === 'claude' ? 'Claude Code' : 'Codex'}-Session in <code>{session.cwd}</code>.
            <br />
            Beschreibe, was gemacht werden soll.
          </div>
        )}
        {list && list.length > limit && (
          <button className="ghost small load-more" onClick={() => setLimit(limit + 200)}>
            {list.length - limit} ältere Nachrichten anzeigen
          </button>
        )}
        {list?.slice(-limit).map((b) => <BlockView key={b.id} block={b} sessionId={session.id} />)}
      </div>
      <div className="composer-wrap">
      <div className="composer">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={busy ? 'Nachricht in die Warteschlange stellen…' : 'Was soll der Agent tun?'}
          rows={Math.min(8, Math.max(1, text.split('\n').length))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        {busy && text.trim() ? (
          <button className="primary send" onClick={send} title="In Warteschlange (Enter)">
            <ListPlus size={17} />
          </button>
        ) : busy ? (
          <button className="stop" onClick={() => client?.send({ t: 'interrupt', sessionId: session.id })} title="Stop">
            <Square size={14} fill="currentColor" />
          </button>
        ) : (
          <button className="primary send" onClick={send} disabled={!text.trim()} title="Senden (Enter)">
            <ArrowUp size={17} />
          </button>
        )}
      </div>
      <ComposerBar session={session} />
      </div>
    </div>
  )
}
