import { useEffect, useState } from 'react'
import { GitBranch, Menu, Trash2 } from 'lucide-react'
import { ProviderBadge } from './icons'
import type { Session } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ChatView } from './ChatView'
import { DiffView } from './DiffView'
import { TerminalView } from './TerminalView'

export function SessionView({ session }: { session: Session }) {
  const { tab, setTab, client, setSidebar, sidebarOpen } = useStore()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(session.title)

  useEffect(() => setTitle(session.title), [session.title])

  const rename = () => {
    setEditing(false)
    if (title.trim() && title !== session.title) client?.send({ t: 'session.rename', id: session.id, title: title.trim() })
  }

  return (
    <div className="session">
      <header className="session-head">
        <button className="icon" onClick={() => setSidebar(!sidebarOpen)} title="Sidebar">
          <Menu size={17} />
        </button>
        <ProviderBadge provider={session.provider} size={24} />
        {editing ? (
          <input
            className="input title-input"
            value={title}
            autoFocus
            onChange={(e) => setTitle(e.target.value)}
            onBlur={rename}
            onKeyDown={(e) => e.key === 'Enter' && rename()}
          />
        ) : (
          <h1 className="title" onDoubleClick={() => setEditing(true)} title="Doppelklick zum Umbenennen">
            {session.title}
          </h1>
        )}
        <span className="dim path" title={session.cwd}>
          {session.worktree ? (
            <>
              <GitBranch size={12} /> {session.worktree.branch}
            </>
          ) : (
            session.cwd.replace(/^\/Users\/[^/]+/, '~')
          )}
        </span>
        <span className={`status ${session.status}`}>{statusLabel(session.status)}</span>
        <nav className="tabs">
          {(['chat', 'diff', 'terminal'] as const).map((t) => (
            <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
              {t === 'chat' ? 'Chat' : t === 'diff' ? 'Diff' : 'Terminal'}
            </button>
          ))}
        </nav>
        <button className="icon" title="Session löschen" onClick={() => setConfirmDelete(true)}>
          <Trash2 size={16} />
        </button>
      </header>
      {confirmDelete && (
        <div className="confirm">
          <span>Session „{session.title}“ löschen?</span>
          {session.worktree && (
            <button
              className="danger"
              onClick={() => client?.send({ t: 'session.delete', id: session.id, removeWorktree: true })}
            >
              Inkl. Worktree + Branch löschen
            </button>
          )}
          <button onClick={() => client?.send({ t: 'session.delete', id: session.id, removeWorktree: false })}>
            {session.worktree ? 'Nur Session löschen' : 'Löschen'}
          </button>
          <button className="ghost" onClick={() => setConfirmDelete(false)}>
            Abbrechen
          </button>
        </div>
      )}
      <div className="session-body">
        {tab === 'chat' && <ChatView session={session} />}
        {tab === 'diff' && <DiffView session={session} />}
        <TerminalView session={session} visible={tab === 'terminal'} />
      </div>
    </div>
  )
}

function statusLabel(s: Session['status']): string {
  return s === 'running' ? 'arbeitet' : s === 'waiting' ? 'wartet auf dich' : s === 'error' ? 'Fehler' : 'bereit'
}
