import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppWindow, Archive, ArchiveRestore, Columns2, FolderOpen, Globe, TerminalSquare, GitBranch, GitFork, Menu, MoreHorizontal, Pencil, SquareArrowDownLeft, Trash2, X } from 'lucide-react'
import type { Session } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ChatView } from './ChatView'
import { DiffView } from './DiffView'
import { TerminalView } from './TerminalView'
import { TasksPanel, runningTasks } from './TasksPanel'
import { GitHubPanel } from './GitHubPanel'
import { ProviderBadge } from './icons'
import { ForkDialog } from './ForkDialog'
import { ModSlot } from '../lib/mods'

/** One chat with its header and tabs; in split view each side is one of these. */
export function SessionView({ session, split = false }: { session: Session; split?: boolean }) {
  const { setTab, client, setSidebar, sidebarOpen, sidePanel, setSidePanel, terminalSlot, popout, activeId, select, closePane } = useStore()
  const tab = useStore((s) => s.tabs[session.id] ?? 'chat')
  const focused = activeId === session.id
  const canPopout = !!window.agentDesk && !popout
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(session.title)
  const [menu, setMenu] = useState(false)
  const [fork, setFork] = useState(false)
  const [cwdEdit, setCwdEdit] = useState<string | null>(null)
  const isDesktop = useStore((s) => s.isDesktop)
  const commitCwd = () => {
    if (cwdEdit && cwdEdit.trim() && cwdEdit.trim() !== session.cwd) client?.send({ t: 'session.setCwd', id: session.id, cwd: cwdEdit.trim() })
    setCwdEdit(null)
  }

  useEffect(() => setTitle(session.title), [session.title])

  const rename = () => {
    setEditing(false)
    if (title.trim() && title !== session.title) client?.send({ t: 'session.rename', id: session.id, title: title.trim() })
  }

  return (
    <div
      className={`session ${split ? 'split-pane' : ''} ${split && focused ? 'focused' : ''}`}
      data-provider={session.provider}
      data-status={session.status}
      onClick={() => menu && setMenu(false)}
      // Split view: whatever the user touches decides which chat the terminal, menus and shortcuts act on.
      onMouseDownCapture={() => split && !focused && select(session.id)}
    >
      <header className="session-head">
        <div className="head-row">
          {!popout && (
            <button className="icon sidebar-toggle" onClick={() => setSidebar(!sidebarOpen)} title="Sidebar">
              <Menu size={17} />
            </button>
          )}
          <ProviderBadge provider={session.provider} size={24} />
          {editing ? (
            <input className="input title-input" value={title} autoFocus onChange={(e) => setTitle(e.target.value)} onBlur={rename} onKeyDown={(e) => e.key === 'Enter' && rename()} />
          ) : (
            <h1 className="title" onDoubleClick={() => setEditing(true)} title="Doppelklick zum Umbenennen">
              {session.title}
            </h1>
          )}
          <span className="dim path clickable" title={`${session.cwd} (klicken zum Ändern)`} onClick={() => setCwdEdit(session.cwd)}>
            {session.worktree ? (
              <>
                <GitBranch size={12} /> {session.worktree.branch}
              </>
            ) : (
              session.cwd.replace(/^\/Users\/[^/]+/, '~')
            )}
          </span>
          <ModSlot name="session-head" ctx={{ session, focused }} />
          <span className={`status ${session.status}`}>{statusLabel(session.status)}</span>
          <button className={`icon ${sidePanel === 'terminal' ? 'on' : ''}`} title="Terminal rechts öffnen" onClick={() => setSidePanel(sidePanel === 'terminal' ? null : 'terminal')}>
            <TerminalSquare size={17} />
          </button>
          <button className={`icon ${sidePanel === 'browser' ? 'on' : ''}`} title="Browser rechts öffnen" onClick={() => setSidePanel(sidePanel === 'browser' ? null : 'browser')}>
            <Globe size={17} />
          </button>
          {popout && (
            <button className="icon" title="Zurück ins Hauptfenster" onClick={() => window.agentDesk?.popin(session.id)}>
              <SquareArrowDownLeft size={17} />
            </button>
          )}
          <div className="head-menu-wrap">
            <button className="icon" title="Mehr" onClick={(e) => (e.stopPropagation(), setMenu(!menu))}>
              <MoreHorizontal size={17} />
            </button>
            {menu && (
              <div className="menu right" onClick={(e) => e.stopPropagation()}>
                <button onClick={() => (setEditing(true), setMenu(false))}>
                  <Pencil size={13} /> Umbenennen
                </button>
                <button onClick={() => (setCwdEdit(session.cwd), setMenu(false))}>
                  <FolderOpen size={13} /> Arbeitsverzeichnis…
                </button>
                <button onClick={() => (setFork(true), setMenu(false))}>
                  <GitFork size={13} /> Forken…
                </button>
                {canPopout && (
                  <button onClick={() => (void window.agentDesk?.popout(session.id), setMenu(false))}>
                    <AppWindow size={13} /> In eigenem Fenster öffnen
                  </button>
                )}
                <button onClick={() => (client?.send({ t: 'session.archive', id: session.id, archived: !session.archived }), setMenu(false))}>
                  {session.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />} {session.archived ? 'Wiederherstellen' : 'Archivieren'}
                </button>
                <button className="danger-text" onClick={() => (setConfirmDelete(true), setMenu(false))}>
                  <Trash2 size={13} /> Löschen…
                </button>
              </div>
            )}
          </div>
          {split && (
            <button className="icon" title="Diese Seite schliessen" onClick={() => closePane(session.id)}>
              <X size={16} />
            </button>
          )}
        </div>
        <div className="head-row second">
          <nav className="tabs">
            {(['chat', 'diff', 'tasks', 'github'] as const).map((t) => (
              <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(session.id, t)}>
                {t === 'chat' ? 'Chat' : t === 'diff' ? 'Diff' : t === 'tasks' ? 'Tasks' : 'GitHub'}
                {t === 'tasks' && runningTasks(session).length > 0 && <span className="tab-badge">{runningTasks(session).length}</span>}
              </button>
            ))}
          </nav>
          {session.forkOf && <span className="dim small">Fork</span>}
          {session.pairId && (
            <button className="ghost small with-icon" onClick={() => useStore.getState().setDialog('compare')} title="Parallel-Sessions vergleichen">
              <Columns2 size={13} /> Vergleich
            </button>
          )}
        </div>
      </header>
      {cwdEdit !== null && (
        <div className="confirm cwd-edit">
          <FolderOpen size={14} />
          <input className="input grow" value={cwdEdit} autoFocus onChange={(e) => setCwdEdit(e.target.value)} onKeyDown={(e) => (e.key === 'Enter' ? commitCwd() : e.key === 'Escape' ? setCwdEdit(null) : null)} placeholder="/Pfad/zum/Ordner" />
          {isDesktop && (
            <button
              onClick={async () => {
                const p = await window.agentDesk?.pickFolder()
                if (p) setCwdEdit(p)
              }}
            >
              Wählen…
            </button>
          )}
          <button className="primary" onClick={commitCwd}>
            Übernehmen
          </button>
          <button className="ghost" onClick={() => setCwdEdit(null)}>
            Abbrechen
          </button>
        </div>
      )}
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
        {tab === 'tasks' && <TasksPanel session={session} />}
        {tab === 'github' && <GitHubPanel session={session} />}
        {/* The terminal lives in the right-hand panel and follows the focused chat. */}
        {sidePanel === 'terminal' && terminalSlot && focused && createPortal(<TerminalView session={session} visible={true} />, terminalSlot)}
      </div>
      {fork && <ForkDialog session={session} onClose={() => setFork(false)} />}
    </div>
  )
}

function statusLabel(s: Session['status']): string {
  return s === 'running' ? 'arbeitet' : s === 'waiting' ? 'wartet auf dich' : s === 'error' ? 'Fehler' : 'bereit'
}
