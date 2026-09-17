import { memo, useState, type ReactNode } from 'react'
import { Bot, Check, ChevronDown, ChevronRight, FileText, Globe, ListChecks, Pencil, RotateCcw, Search, ShieldAlert, Terminal, Wrench, X } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Block } from '@shared/protocol'
import { useStore } from '../lib/store'

export const BlockView = memo(function BlockView({ block, sessionId }: { block: Block; sessionId: string }) {
  switch (block.kind) {
    case 'user':
      return <UserBlock block={block} sessionId={sessionId} />
    case 'assistant':
      return (
        <div className="msg assistant">
          <div className="md">
            <Markdown remarkPlugins={[remarkGfm]}>{block.text}</Markdown>
            {block.streaming && <span className="cursor" />}
          </div>
        </div>
      )
    case 'thinking':
      return <Collapsible label="Denkt nach…" body={block.text} muted streaming={block.streaming} />
    case 'tool':
      return <ToolBlock block={block} />
    case 'approval':
      return <ApprovalBlock block={block} sessionId={sessionId} />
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
      <div className="bubble">{block.text}</div>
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

function ToolBlock({ block }: { block: Extract<Block, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`tool ${block.status}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-icon">{ICONS[block.name] ?? <Wrench size={14} />}</span>
        <span className="tool-name">{block.name}</span>
        <span className="tool-title">{block.title}</span>
        <span className={`tool-status ${block.status}`}>
          {block.status === 'running' ? <span className="spinner" /> : block.status === 'error' ? <X size={13} /> : <Check size={13} />}
        </span>
      </button>
      {open && (
        <div className="tool-body">
          {block.input != null && block.name !== 'Bash' && <pre className="small">{JSON.stringify(block.input, null, 2)}</pre>}
          {block.output ? <pre>{block.output}</pre> : <span className="dim small">Keine Ausgabe</span>}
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
