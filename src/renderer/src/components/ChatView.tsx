import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, ListPlus, Paperclip, Square, X } from 'lucide-react'
import type { Block, Session } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ModSlot } from '../lib/mods'
import { BlockView } from './Blocks'
import { ComposerBar } from './ComposerBar'

export function ChatView({ session }: { session: Session }) {
  const { client, blocks, drafts, setDraft, commands } = useStore()
  const [files, setFiles] = useState<{ name: string; mime: string; data: string; preview?: string }[]>([])
  const [dragOver, setDragOver] = useState(false)
  const [slashIdx, setSlashIdx] = useState(0)
  const fileInput = useRef<HTMLInputElement>(null)

  const addFiles = (list: FileList | File[]) => {
    for (const f of Array.from(list).slice(0, 10)) {
      if (f.size > 20 * 1024 * 1024) continue
      const reader = new FileReader()
      reader.onload = () => {
        const url = String(reader.result)
        const data = url.slice(url.indexOf(',') + 1)
        const mime = f.type || 'application/octet-stream'
        setFiles((prev) => [...prev, { name: f.name || `bild-${Date.now()}.png`, mime, data, preview: mime.startsWith('image/') ? url : undefined }])
      }
      reader.readAsDataURL(f)
    }
  }
  const onPaste = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData.items).filter((i) => i.kind === 'file')
    if (items.length === 0) return
    e.preventDefault()
    addFiles(items.map((i) => i.getAsFile()!).filter(Boolean))
  }
  const all = blocks[session.id]
  // Queued messages wait pinned above the input instead of ending up between the running turn's output.
  const list = useMemo(() => all?.filter((b) => !(b.kind === 'user' && b.queued)), [all])
  const queued = useMemo(() => (all ?? []).filter((b): b is Extract<Block, { kind: 'user' }> => b.kind === 'user' && !!b.queued), [all])
  // Drafts live in the store (and localStorage) so switching sessions keeps unsent text.
  const text = drafts[session.id] ?? ''
  const setText = (v: string) => setDraft(session.id, v)
  const [limit, setLimit] = useState(120)
  const [height, setHeight] = useState<number>(() => Number(localStorage.getItem('agentDesk.composerH')) || 96)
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
    if ((!t && files.length === 0) || !client) return
    client.send({ t: 'prompt', sessionId: session.id, text: t, attachments: files.map(({ name, mime, data }) => ({ name, mime, data })) })
    setText('')
    setFiles([])
    stick.current = true
  }

  // Slash-command popover: "/" at the start, no whitespace yet.
  const slashMatch = text.match(/^\/([\w.:-]*)$/)
  const cmdList = commands[session.id]
  useEffect(() => {
    if (slashMatch && !cmdList) client?.send({ t: 'commands.list', sessionId: session.id })
  }, [slashMatch ? 1 : 0, cmdList, client, session.id])
  // Plugin commands are namespaced ("elixir-ash-zway:ash-plan"): match the full name, the part after the
  // colon, or anywhere, and rank in that order so "/ash-plan" and "/xray" find their plugin commands.
  const slashHits = useMemo(() => {
    if (!slashMatch) return []
    const q = slashMatch[1].toLowerCase()
    const rank = (name: string): number => {
      const n = name.toLowerCase()
      const short = n.slice(n.indexOf(':') + 1)
      return n.startsWith(q) ? 0 : short.startsWith(q) ? 1 : n.includes(q) ? 2 : -1
    }
    return (cmdList ?? [])
      .map((c) => ({ c, r: rank(c.name) }))
      .filter((x) => x.r >= 0)
      .sort((a, b) => a.r - b.r || a.c.name.localeCompare(b.c.name))
      .slice(0, 40)
      .map((x) => x.c)
  }, [slashMatch?.[1], cmdList])
  useEffect(() => setSlashIdx(0), [slashMatch?.[1]])
  const pickSlash = (name: string) => setText(`/${name} `)

  const busy = session.status === 'running' || session.status === 'waiting'

  return (
    <div
      className={`chat ${dragOver ? 'drag-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        if (!dragOver) setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragOver(false)
        if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files)
      }}
    >
      {dragOver && <div className="drop-hint">Dateien oder Bilder hier ablegen</div>}
      <ModSlot name="chat-top" ctx={{ session }} />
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
      {queued.length > 0 && (
        <div className="queue-tray">
          <div className="queue-title">
            {queued.length === 1 ? 'Wartet, bis der Agent fertig ist' : `${queued.length} Nachrichten warten, bis der Agent fertig ist`}
          </div>
          {queued.map((b) => (
            <BlockView key={b.id} block={b} sessionId={session.id} />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="attach-row">
          {files.map((f, i) => (
            <span key={i} className="attach-chip" title={f.name}>
              {f.preview ? <img src={f.preview} alt="" /> : <Paperclip size={12} />}
              <span className="attach-name">{f.name}</span>
              <button className="icon tiny" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      {slashHits.length > 0 && (
        <div className="slash-pop">
          {slashHits.map((c, i) => (
            <button key={c.name} className={`slash-row ${i === slashIdx ? 'active' : ''}`} onMouseEnter={() => setSlashIdx(i)} onClick={() => pickSlash(c.name)}>
              <span className="slash-name">
                /{c.name.slice(c.name.indexOf(':') + 1)}
                {c.name.includes(':') && <span className="slash-ns">{c.name.slice(0, c.name.indexOf(':'))}</span>}
              </span>
              {c.hint && <span className="dim small">{c.hint}</span>}
              {/* Claude prefixes plugin descriptions with "(plugin)", which the namespace already shows. */}
              <span className="slash-desc">{c.name.includes(':') ? c.description.replace(`(${c.name.slice(0, c.name.indexOf(':'))}) `, '') : c.description}</span>
            </button>
          ))}
        </div>
      )}
      {slashMatch && cmdList && cmdList.length === 0 && <div className="slash-pop dim small pad-s">Keine Befehle oder Skills gefunden.</div>}
      <div className="composer">
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => e.target.files && (addFiles(e.target.files), (e.target.value = ''))} />
        <button className="icon attach-btn" title="Datei anhängen" onClick={() => fileInput.current?.click()}>
          <Paperclip size={16} />
        </button>
        <textarea
          onPaste={onPaste}
          value={text}
          style={{ height }}
          onMouseUp={(e) => {
            const h = (e.target as HTMLTextAreaElement).offsetHeight
            if (h !== height) {
              setHeight(h)
              localStorage.setItem('agentDesk.composerH', String(h))
            }
          }}
          onChange={(e) => setText(e.target.value)}
          placeholder={busy ? 'Nachricht in die Warteschlange stellen…' : 'Was soll der Agent tun?'}
          onKeyDown={(e) => {
            if (slashHits.length > 0) {
              if (e.key === 'ArrowDown') return (e.preventDefault(), setSlashIdx((slashIdx + 1) % slashHits.length))
              if (e.key === 'ArrowUp') return (e.preventDefault(), setSlashIdx((slashIdx - 1 + slashHits.length) % slashHits.length))
              if (e.key === 'Tab' || e.key === 'Enter') return (e.preventDefault(), pickSlash(slashHits[slashIdx].name))
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        {busy && (text.trim() || files.length) ? (
          <button className="primary send" onClick={send} title="In Warteschlange (Enter)">
            <ListPlus size={17} />
          </button>
        ) : busy ? (
          <button className="stop" onClick={() => client?.send({ t: 'interrupt', sessionId: session.id })} title="Stop">
            <Square size={14} fill="currentColor" />
          </button>
        ) : (
          <button className="primary send" onClick={send} disabled={!text.trim() && files.length === 0} title="Senden (Enter)">
            <ArrowUp size={17} />
          </button>
        )}
      </div>
      <ComposerBar session={session} />
      </div>
    </div>
  )
}
