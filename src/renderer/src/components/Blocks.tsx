import { memo, useRef, useState, type ReactNode } from 'react'
import { Bot, Check, ChevronDown, ChevronRight, Copy, FileText, Globe, HelpCircle, ListChecks, Paperclip, Pencil, RotateCcw, Search, ShieldAlert, Square, Terminal, Wrench, X } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Block } from '@shared/protocol'
import { useStore } from '../lib/store'

/** Fenced code block with copy and "send to terminal" actions. */
function CodePre(props: React.ComponentPropsWithoutRef<'pre'>) {
  const ref = useRef<HTMLPreElement>(null)
  const [copied, setCopied] = useState(false)
  const text = () => (ref.current?.textContent ?? '').replace(/\n$/, '')
  const copy = () => {
    void navigator.clipboard.writeText(text()).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    })
  }
  const toTerminal = () => {
    const st = useStore.getState()
    const sessionId = st.activeId
    if (!sessionId) return
    st.setSidePanel('terminal')
    // The terminal opens its PTY when it becomes visible; give it a moment before typing.
    setTimeout(() => useStore.getState().client?.send({ t: 'term.input', sessionId, data: text() }), 500)
  }
  return (
    <div className="codeblock">
      <div className="code-actions">
        <button className="code-btn" onClick={copy} title="Kopieren">
          {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Kopiert' : 'Kopieren'}
        </button>
        <button className="code-btn" onClick={toTerminal} title="In das Terminal der Session einfügen (ohne Enter)">
          <Terminal size={12} /> Ins Terminal
        </button>
      </div>
      <pre ref={ref} {...props} />
    </div>
  )
}

/** Normal click → agent browser tab; Cmd/Ctrl/middle click → system browser. */
export function onLinkClick(e: React.MouseEvent): void {
  const a = (e.target as HTMLElement).closest('a')
  if (!a?.href || !/^https?:/i.test(a.href)) return
  e.preventDefault()
  e.stopPropagation()
  const external = e.metaKey || e.ctrlKey || e.button === 1
  const st = useStore.getState()
  if (st.isDesktop || !external) st.client?.send({ t: 'link.open', url: a.href, external })
  else window.open(a.href, '_blank', 'noopener')
}

export const BlockView = memo(function BlockView({ block, sessionId }: { block: Block; sessionId: string }) {
  switch (block.kind) {
    case 'user':
      return <UserBlock block={block} sessionId={sessionId} />
    case 'assistant':
      return (
        <div className="msg assistant">
          <div className="md" onClickCapture={onLinkClick} onAuxClickCapture={onLinkClick}>
            <Markdown remarkPlugins={[remarkGfm]} components={{ pre: CodePre }}>
              {block.text}
            </Markdown>
            {block.streaming && <span className="cursor" />}
          </div>
        </div>
      )
    case 'thinking':
      return <Collapsible label="Denkt nach…" body={block.text} muted streaming={block.streaming} />
    case 'tool':
      return <ToolBlock block={block} sessionId={sessionId} />
    case 'approval':
      return <ApprovalBlock block={block} sessionId={sessionId} />
    case 'question':
      return <QuestionBlock block={block} sessionId={sessionId} />
    case 'result':
      return (
        <div className={`result ${block.ok ? '' : 'err'}`}>
          {block.ok ? 'Fertig' : `Fehler: ${block.text ?? ''}`}
          {block.durationMs != null && ` · ${(block.durationMs / 1000).toFixed(1)}s`}
          {block.costUsd != null && block.costUsd > 0 && ` · $${block.costUsd.toFixed(3)}`}
        </div>
      )
    case 'system':
      return <div className={`sys ${block.level}`}>{block.text}</div>
    default:
      return null
  }
})

function Attachments({ items }: { items: NonNullable<Extract<Block, { kind: 'user' }>['attachments']> }) {
  const { httpUrl, token } = useStore()
  if (!items.length) return null
  return (
    <div className="attachments">
      {items.map((a) => {
        const rel = a.path.split('/attachments/')[1]
        const url = rel ? `${httpUrl}/attachments/${rel}?token=${encodeURIComponent(token)}` : ''
        return a.isImage && url ? (
          <a key={a.id} href={url} target="_blank" rel="noreferrer" className="attach-img">
            <img src={url} alt={a.name} />
          </a>
        ) : (
          <a key={a.id} href={url || undefined} target="_blank" rel="noreferrer" className="attach-file" title={a.path}>
            <Paperclip size={12} /> {a.name}
          </a>
        )
      })}
    </div>
  )
}

function UserBlock({ block, sessionId }: { block: Extract<Block, { kind: 'user' }>; sessionId: string }) {
  const client = useStore((s) => s.client)
  const [confirm, setConfirm] = useState(false)
  const [restoreFiles, setRestoreFiles] = useState(true)
  if (block.queued) {
    return (
      <div className="msg user queued">
        <button className="icon tiny" title="Aus Warteschlange entfernen" onClick={() => client?.send({ t: 'queue.remove', sessionId, blockId: block.id })}>
          <X size={13} />
        </button>
        <div className="bubble">
          <span className="queued-label">In Warteschlange</span>
          {block.text}
          {block.attachments && <Attachments items={block.attachments} />}
        </div>
      </div>
    )
  }
  return (
    <div className="msg user">
      <div className="user-actions">
        {confirm ? (
          <span className="rewind-confirm">
            <span className="small">Hierher zurückspringen? Spätere Nachrichten werden verworfen.</span>
            <label className="small check-inline" title={block.snapshot ? 'Arbeitsverzeichnis auf den Stand vor dieser Nachricht zurücksetzen' : 'Für diese Nachricht wurde kein Snapshot angelegt'}>
              <input type="checkbox" disabled={!block.snapshot} checked={restoreFiles && !!block.snapshot} onChange={(e) => setRestoreFiles(e.target.checked)} />
              Dateiänderungen zurücksetzen
            </label>
            <button
              className="small primary"
              onClick={() => (client?.send({ t: 'session.rewind', sessionId, blockId: block.id, restoreFiles: restoreFiles && !!block.snapshot }), setConfirm(false))}
            >
              Zurückspringen
            </button>
            <button className="small ghost" onClick={() => setConfirm(false)}>
              Abbrechen
            </button>
          </span>
        ) : (
          <button className="icon tiny rewind" title="Zu dieser Nachricht zurückspringen" onClick={() => setConfirm(true)}>
            <RotateCcw size={13} />
          </button>
        )}
      </div>
      <div className="bubble">
        {block.text}
        {block.attachments && <Attachments items={block.attachments} />}
      </div>
    </div>
  )
}

function Collapsible({ label, body, muted, streaming }: { label: string; body: string; muted?: boolean; streaming?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`collapsible ${muted ? 'muted' : ''}`}>
      <button className="collapsible-head" onClick={() => setOpen(!open)}>
        <span className="chev">{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span> {label}
        {streaming && <span className="cursor" />}
      </button>
      {open && <pre className="collapsible-body">{body}</pre>}
    </div>
  )
}

const ICONS: Record<string, ReactNode> = {
  Bash: <Terminal size={14} />,
  Read: <FileText size={14} />,
  Write: <Pencil size={14} />,
  Edit: <Pencil size={14} />,
  MultiEdit: <Pencil size={14} />,
  Glob: <Search size={14} />,
  Grep: <Search size={14} />,
  WebFetch: <Globe size={14} />,
  WebSearch: <Globe size={14} />,
  Agent: <Bot size={14} />,
  Task: <Bot size={14} />,
  Plan: <ListChecks size={14} />
}

function ToolBlock({ block, sessionId }: { block: Extract<Block, { kind: 'tool' }>; sessionId: string }) {
  const [open, setOpen] = useState(false)
  const client = useStore((s) => s.client)
  return (
    <div className={`tool ${block.status} ${block.background ? 'bg' : ''}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-icon">{ICONS[block.name] ?? <Wrench size={14} />}</span>
        <span className="tool-name">{block.name}</span>
        <span className="tool-title">{block.title}</span>
        {block.background && block.status === 'running' && <span className="tool-bg">Hintergrund</span>}
        {block.activity && block.activity.length > 0 && block.status === 'running' && <span className="tool-bg">{block.activity.length} Schritte</span>}
        {block.taskId && block.status === 'running' && (
          <span
            className="tool-stop"
            title="Task abbrechen"
            onClick={(e) => {
              e.stopPropagation()
              client?.send({ t: 'task.stop', sessionId, taskId: block.taskId! })
            }}
          >
            <Square size={11} fill="currentColor" />
          </span>
        )}
        <span className={`tool-status ${block.status}`}>
          {block.status === 'running' ? <span className="spinner" /> : block.status === 'error' ? <X size={13} /> : <Check size={13} />}
        </span>
      </button>
      {open && (
        <div className="tool-body">
          {block.activity && block.activity.length > 0 && (
            <div className="activity">
              {block.activity.map((a, i) => (
                <div key={i} className="activity-row">
                  <span className="dim small">{new Date(a.ts).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span> {a.text}
                </div>
              ))}
            </div>
          )}
          {block.input != null && block.name !== 'Bash' && <pre className="small">{JSON.stringify(block.input, null, 2)}</pre>}
          {block.output ? <pre>{block.output}</pre> : <span className="dim small">Keine Ausgabe</span>}
        </div>
      )}
    </div>
  )
}

function QuestionBlock({ block, sessionId }: { block: Extract<Block, { kind: 'question' }>; sessionId: string }) {
  const client = useStore((s) => s.client)
  const [answers, setAnswers] = useState<Record<string, string[]>>({})
  const [other, setOther] = useState<Record<string, string>>({})
  const pending = block.status === 'pending'
  const pick = (q: string, label: string, multi?: boolean) =>
    setAnswers((a) => {
      const cur = a[q] ?? []
      if (multi) return { ...a, [q]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] }
      return { ...a, [q]: [label] }
    })
  const complete = block.questions.every((q) => (answers[q.question]?.length ?? 0) > 0 || other[q.question]?.trim())
  const submit = () => {
    const out: Record<string, string> = {}
    for (const q of block.questions) {
      const o = other[q.question]?.trim()
      const chosen = answers[q.question] ?? []
      out[q.question] = [...chosen, ...(o ? [o] : [])].join(', ')
    }
    client?.send({ t: 'question.answer', sessionId, requestId: block.requestId, answers: out })
  }
  return (
    <div className={`question ${block.status}`}>
      {block.questions.map((q) => (
        <div key={q.question} className="q">
          <div className="q-head">
            <HelpCircle size={14} /> <span className="chip">{q.header}</span> <span className="q-text">{q.question}</span>
          </div>
          {pending ? (
            <>
              <div className="q-options">
                {q.options.map((o) => (
                  <button key={o.label} className={`q-option ${(answers[q.question] ?? []).includes(o.label) ? 'active' : ''}`} onClick={() => pick(q.question, o.label, q.multiSelect)}>
                    <span className="pop-main">{o.label}</span>
                    {o.description && <span className="pop-desc">{o.description}</span>}
                  </button>
                ))}
              </div>
              <input className="input small" placeholder="Andere Antwort…" value={other[q.question] ?? ''} onChange={(e) => setOther({ ...other, [q.question]: e.target.value })} />
            </>
          ) : (
            <div className="dim small">Antwort: {block.answers?.[q.question] ?? '–'}</div>
          )}
        </div>
      ))}
      {pending && (
        <div className="approval-actions">
          <button className="primary" disabled={!complete} onClick={submit}>
            Antworten
          </button>
          <button className="ghost" onClick={() => client?.send({ t: 'question.answer', sessionId, requestId: block.requestId, answers: {} })}>
            Überspringen
          </button>
        </div>
      )}
    </div>
  )
}

function ApprovalBlock({ block, sessionId }: { block: Extract<Block, { kind: 'approval' }>; sessionId: string }) {
  const client = useStore((s) => s.client)
  const respond = (decision: 'allow' | 'allow_session' | 'deny') =>
    client?.send({ t: 'approval.respond', sessionId, requestId: block.requestId, decision })
  const label =
    block.status === 'allowed' ? 'Erlaubt' : block.status === 'allowed_session' ? 'Für diese Session erlaubt' : block.status === 'denied' ? 'Abgelehnt' : block.status === 'cancelled' ? 'Abgebrochen' : null
  return (
    <div className={`approval ${block.status}`}>
      <div className="approval-title">
        <ShieldAlert size={15} /> {block.title}
      </div>
      <pre className="approval-detail">{block.detail}</pre>
      {block.status === 'pending' ? (
        <div className="approval-actions">
          <button className="primary" onClick={() => respond('allow')}>
            Erlauben
          </button>
          {block.canAllowSession && <button onClick={() => respond('allow_session')}>Immer in dieser Session</button>}
          <button className="danger" onClick={() => respond('deny')}>
            Ablehnen
          </button>
        </div>
      ) : (
        <div className="dim small">{label}</div>
      )}
    </div>
  )
}
