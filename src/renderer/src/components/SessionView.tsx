import { useEffect, useState } from 'react'
import { Archive, ArchiveRestore, GitBranch, GitFork, Menu, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import type { Session } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ChatView } from './ChatView'
import { DiffView } from './DiffView'
import { TerminalView } from './TerminalView'
import { ProviderBadge } from './icons'
import { ModelPicker } from './ModelPicker'
import { PermissionPicker } from './PermissionPicker'
import { ForkDialog } from './ForkDialog'

export function SessionView({ session }: { session: Session }) {
  const { tab, setTab, client, setSidebar, sidebarOpen } = useStore()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(session.title)
  const [menu, setMenu] = useState(false)
  const [fork, setFork] = useState(false)

  useEffect(() => setTitle(session.title), [session.title])

  const rename = () => {
    setEditing(false)
    if (title.trim() && title !== session.title) client?.send({ t: 'session.rename', id: session.id, title: title.trim() })
  }
  const settings = (p: { model?: string; effort?: string; permissionMode?: string }) =>
    client?.send({ t: 'session.settings', id: session.id, model: p.model ?? undefined, effort: p.effort ?? undefined, permissionMode: p.permissionMode ?? undefined })

  return (
    <div className="session" onClick={() => menu && setMenu(false)}>
      <header className="session-head">
        <div className="head-row">
          <button className="icon" onClick={() => setSidebar(!sidebarOpen)} title="Sidebar">
            <Menu size={17} />
          </button>
          <ProviderBadge provider={session.provider} size={24} />
          {editing ? (
            <input className="input title-input" value={title} autoFocus onChange={(e) => setTitle(e.target.value)} onBlur={rename} onKeyDown={(e) => e.key === 'Enter' && rename()} />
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
          <div className="head-menu-wrap">
            <button className="icon" title="Mehr" onClick={(e) => (e.stopPropagation(), setMenu(!menu))}>
              <MoreHorizontal size={17} />
            </button>
            {menu && (
              <div className="menu right" onClick={(e) => e.stopPropagation()}>
                <div className="menu-title">Modell</div>
                <div className="menu-pickers">
                  <ModelPicker provider={session.provider} model={session.model} effort={session.effort} onChange={settings} />
                </div>
                <div className="menu-title">Berechtigungen</div>
                <div className="menu-pickers">
                  <PermissionPicker provider={session.provider} value={session.permissionMode} onChange={(permissionMode) => settings({ permissionMode })} />
                </div>
                <div className="menu-sep" />
                <button onClick={() => (setEditing(true), setMenu(false))}>
                  <Pencil size={13} /> Umbenennen
                </button>
                <button onClick={() => (setFork(true), setMenu(false))}>
                  <GitFork size={13} /> Forken…
                </button>
                <button onClick={() => (client?.send({ t: 'session.archive', id: session.id, archived: !session.archived }), setMenu(false))}>
                  {session.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />} {session.archived ? 'Wiederherstellen' : 'Archivieren'}
                </button>
                <button className="danger-text" onClick={() => (setConfirmDelete(true), setMenu(false))}>
                  <Trash2 size={13} /> Löschen…
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="head-row second">
          <nav className="tabs">
            {(['chat', 'diff', 'terminal'] as const).map((t) => (
              <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
                {t === 'chat' ? 'Chat' : t === 'diff' ? 'Diff' : 'Terminal'}
              </button>
            ))}
          </nav>
          <span className="head-pickers">
            <ModelPicker provider={session.provider} model={session.model} effort={session.effort} onChange={settings} compact />
            <PermissionPicker provider={session.provider} value={session.permissionMode} onChange={(permissionMode) => settings({ permissionMode })} compact />
          </span>
        </div>
      </header>
      {confirmDelete && (
        <div className="confirm">
          <span>Session „{session.title}“ löschen?</span>
          {session.worktree && (
            <button className="danger" onClick={() => client?.send({ t: 'session.delete', id: session.id, removeWorktree: true })}>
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
      {fork && <ForkDialog session={session} onClose={() => setFork(false)} />}
    </div>
  )
}

function statusLabel(s: Session['status']): string {
  return s === 'running' ? 'arbeitet' : s === 'waiting' ? 'wartet auf dich' : s === 'error' ? 'Fehler' : 'bereit'
}
