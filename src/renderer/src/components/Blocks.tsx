import { memo, useRef, useState, type ReactNode } from 'react'
import { Bot, Check, ChevronDown, ChevronRight, Copy, FileText, Globe, HelpCircle, ListChecks, Paperclip, Pencil, RotateCcw, Search, ShieldAlert, Square, Terminal, Wrench, X } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Block } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ModSlot } from '../lib/mods'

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
          <ModSlot name="message" ctx={{ block, sessionId }} />
        </div>
      )
    case 'thinking':
      // Older chats kept reasoning steps without any visible text: nothing to show once they are over.
      if (!block.streaming && !block.text.trim()) return null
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
        <ModSlot name="message" ctx={{ block, sessionId }} />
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

type ToolB = Extract<Block, { kind: 'tool' }>

/** Codex runs every command through a login shell ("/bin/zsh -lc 'git status'"): show the command itself. */
function unwrapShell(cmd: string): string {
  const m = cmd.match(/^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/)
  return m ? m[2] : cmd
}

const isCommand = (b: ToolB) => b.name === 'Bash'

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      className="code-btn"
      onClick={(e) => {
        e.stopPropagation()
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true)
          setTimeout(() => setDone(false), 1200)
        })
      }}
    >
      {done ? <Check size={12} /> : <Copy size={12} />} {done ? 'Kopiert' : 'Kopieren'}
    </button>
  )
}

function Field({ label, value }: { label: string; value: unknown }) {
  if (value == null || value === '' || value === false) return null
  return (
    <div className="tool-field">
      <span className="tool-field-label">{label}</span>
      <code>{typeof value === 'string' ? value : JSON.stringify(value)}</code>
    </div>
  )
}

/** Unified diff with coloured lines (Codex file changes). */
function DiffText({ text }: { text: string }) {
  return (
    <pre className="tool-output diff">
      {text.split('\n').map((l, i) => (
        <span key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}>
          {l}
          {'\n'}
        </span>
      ))}
    </pre>
  )
}

/** What the tool was asked to do, readable instead of raw JSON. */
function ToolInput({ block }: { block: ToolB }) {
  const i = (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown>
  const s = (v: unknown) => (typeof v === 'string' ? v : '')
  switch (block.name) {
    case 'Bash': {
      const cmd = s(i.command) || block.title
      return (
        <>
          {s(i.description) && <div className="tool-desc">{s(i.description)}</div>}
          <div className="tool-section-head">
            <span>Befehl</span>
            <CopyButton text={cmd} />
          </div>
          <pre className="tool-command">{cmd}</pre>
          <Field label="Ordner" value={i.cwd} />
          {typeof i.exitCode === 'number' && <Field label="Exit-Code" value={String(i.exitCode)} />}
          {i.run_in_background === true && <div className="dim small">Läuft im Hintergrund</div>}
        </>
      )
    }
    case 'Edit':
    case 'MultiEdit': {
      // Codex file changes: the diff is the output.
      if (Array.isArray(i.changes)) return <Field label="Dateien" value={(i.changes as { path: string; kind: string }[]).map((c) => `${c.kind === 'add' ? 'neu' : c.kind === 'delete' ? 'gelöscht' : 'geändert'}: ${c.path}`).join('\n')} />
      const edits = Array.isArray(i.edits) ? (i.edits as Record<string, unknown>[]) : [i]
      return (
        <>
          <Field label="Datei" value={i.file_path} />
          {edits.map((e, n) => (
            <div key={n} className="tool-edit">
              {s(e.old_string) && <pre className="tool-output diff"><span className="del">{s(e.old_string)}</span></pre>}
              {s(e.new_string) && <pre className="tool-output diff"><span className="add">{s(e.new_string)}</span></pre>}
            </div>
          ))}
        </>
      )
    }
    case 'Write':
      return (
        <>
          <Field label="Datei" value={i.file_path} />
          {s(i.content) && <pre className="tool-output">{s(i.content).slice(0, 8000)}{s(i.content).length > 8000 ? '\n…' : ''}</pre>}
        </>
      )
    case 'Read':
      return (
        <>
          <Field label="Datei" value={i.file_path ?? i.notebook_path} />
          {(i.offset != null || i.limit != null) && <Field label="Zeilen" value={`ab ${i.offset ?? 1}${i.limit != null ? `, ${i.limit} Zeilen` : ''}`} />}
        </>
      )
    case 'Grep':
    case 'Glob':
      return (
        <>
          <Field label="Muster" value={i.pattern} />
          <Field label="In" value={i.path} />
          <Field label="Dateien" value={i.glob ?? i.type} />
        </>
      )
    case 'WebFetch':
      return (
        <>
          <Field label="Adresse" value={i.url} />
          <Field label="Frage" value={i.prompt} />
        </>
      )
    case 'WebSearch':
      return <Field label="Suche" value={i.query ?? block.title} />
    case 'Agent':
    case 'Task':
      return (
        <>
          <Field label="Aufgabe" value={i.description} />
          {s(i.prompt) && <pre className="tool-output">{s(i.prompt)}</pre>}
        </>
      )
    default:
      return Object.keys(i).length ? <pre className="tool-output">{JSON.stringify(i, null, 2)}</pre> : null
  }
}

/** The last lines of a command's output, shown under it without opening the block (like Claude Code's CLI). */
function outputTail(out: string, lines = 3): string {
  const all = out.replace(/\s+$/, '').split('\n')
  const tail = all.slice(-lines).map((l) => (l.length > 220 ? `${l.slice(0, 220)}…` : l))
  return `${all.length > lines ? `… ${all.length - lines} Zeilen davor\n` : ''}${tail.join('\n')}`
}

function ToolBlock({ block, sessionId }: { block: ToolB; sessionId: string }) {
  const [open, setOpen] = useState(false)
  const client = useStore((s) => s.client)
  const command = isCommand(block)
  const title = command ? unwrapShell(block.title) : block.title
  const diff = block.name === 'Edit' && !!block.output && /^(---|diff |@@)/m.test(block.output)
  return (
    <div className={`tool ${block.status} ${block.background ? 'bg' : ''} ${command ? 'cmd' : ''}`}>
      <button className="tool-head" onClick={() => setOpen(!open)} title={block.title}>
        <span className="tool-icon">{ICONS[block.name] ?? <Wrench size={14} />}</span>
        <span className="tool-name">{block.name}</span>
        <span className="tool-title">{title}</span>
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
      {!open && command && block.output?.trim() && (
        <pre className={`tool-preview ${block.status === 'error' ? 'error' : ''}`} onClick={() => setOpen(true)} title="Klicken für die ganze Ausgabe">
          {outputTail(block.output)}
        </pre>
      )}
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
          <ToolInput block={block} />
          <div className="tool-section-head">
            <span>{diff ? 'Änderungen' : 'Ausgabe'}</span>
            {block.output && <CopyButton text={block.output} />}
          </div>
          {block.output ? diff ? <DiffText text={block.output} /> : <pre className={`tool-output ${block.status === 'error' ? 'error' : ''}`}>{block.output}</pre> : <span className="dim small">{block.status === 'running' ? 'Läuft noch…' : 'Keine Ausgabe'}</span>}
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
