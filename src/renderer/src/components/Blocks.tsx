import { useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Block } from '@shared/protocol'
import { useStore } from '../lib/store'

export function BlockView({ block, sessionId }: { block: Block; sessionId: string }) {
  switch (block.kind) {
    case 'user':
      return (
        <div className="msg user">
          <div className="bubble">{block.text}</div>
        </div>
      )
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
}

function Collapsible({ label, body, muted, streaming }: { label: string; body: string; muted?: boolean; streaming?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`collapsible ${muted ? 'muted' : ''}`}>
      <button className="collapsible-head" onClick={() => setOpen(!open)}>
        <span className="chev">{open ? '▾' : '▸'}</span> {label}
        {streaming && <span className="cursor" />}
      </button>
      {open && <pre className="collapsible-body">{body}</pre>}
    </div>
  )
}

const ICONS: Record<string, string> = {
  Bash: '$',
  Read: '📄',
  Write: '✎',
  Edit: '✎',
  MultiEdit: '✎',
  Glob: '🔍',
  Grep: '🔍',
  WebFetch: '🌐',
  WebSearch: '🌐',
  Agent: '🤖',
  Task: '🤖',
  Plan: '📋'
}

function ToolBlock({ block }: { block: Extract<Block, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`tool ${block.status}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-icon">{ICONS[block.name] ?? '⚙'}</span>
        <span className="tool-name">{block.name}</span>
        <span className="tool-title">{block.title}</span>
        <span className={`tool-status ${block.status}`}>{block.status === 'running' ? '…' : block.status === 'error' ? '✕' : '✓'}</span>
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
      <div className="approval-title">🔐 {block.title}</div>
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
