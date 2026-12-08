import { useCallback, useEffect, useState } from 'react'
import { usePointerDrag } from '../lib/dnd'
import { UsageMini } from './UsageDialog'
import { AppWindow, Archive, ArchiveRestore, BarChart3, BookMarked, CalendarClock, ChevronDown, ChevronRight, Columns2, Download, FolderPlus, Gauge, LayoutGrid, Palette, Plug, Search, MoreHorizontal, Pencil, Plus, Puzzle, Smartphone, Trash2, X } from 'lucide-react'
import { useStore } from '../lib/store'
import type { Group, Provider, Session } from '@shared/protocol'
import { ProviderBadge, ProviderLogo } from './icons'
import { ModSlot, useModStatus } from '../lib/mods'
import { ModSwitches } from './ModSwitches'

export function Sidebar() {
  const { sessions, groups, activeId, panes, popouts, select, openBeside, setDialog, isDesktop, version, connection, client, theme, setTheme, look } = useStore()
  const mods = useModStatus()
  const onDropSession = useCallback((id: string, groupId: string | null) => client?.send({ t: 'session.move', id, groupId }), [client])
  const { dragging, over: dragOver, onPointerDown } = usePointerDrag(onDropSession)
  useEffect(() => {
    document.body.classList.toggle('dragging', !!dragging)
  }, [dragging])
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renamingSession, setRenamingSession] = useState<string | null>(null)
  const [sessionName, setSessionName] = useState('')
  const commitSessionRename = () => {
    if (renamingSession && sessionName.trim()) client?.send({ t: 'session.rename', id: renamingSession, title: sessionName.trim() })
    setRenamingSession(null)
  }
  const [newGroup, setNewGroup] = useState<string | null>(null)
  const [showArchive, setShowArchive] = useState(false)
  const [tools, setTools] = useState(false)
  const archived = sessions.filter((s) => s.archived)

  /** Opens the chat that restyles Agent Desk (theme.css in the design folder). */
  const designWith = (provider: Provider) => {
    client?.send({ t: 'look.session', req: Math.random().toString(36).slice(2), provider })
    setTools(false)
  }

  const createGroup = () => {
    if (newGroup?.trim()) client?.send({ t: 'group.create', name: newGroup })
    setNewGroup(null)
  }

  const grouped = new Map<string, Session[]>()
  const ungrouped: Session[] = []
  for (const s of sessions) {
    if (s.archived) continue
    if (s.groupId && groups.some((g) => g.id === s.groupId)) {
      if (!grouped.has(s.groupId)) grouped.set(s.groupId, [])
      grouped.get(s.groupId)!.push(s)
    } else ungrouped.push(s)
  }
  const byProject = new Map<string, Session[]>()
  for (const s of ungrouped) {
    if (!byProject.has(s.projectPath)) byProject.set(s.projectPath, [])
    byProject.get(s.projectPath)!.push(s)
  }


  const startRename = (g: Group) => {
    setRenaming(g.id)
    setRenameValue(g.name)
    setMenuFor(null)
  }
  const commitRename = () => {
    if (renaming) client?.send({ t: 'group.rename', id: renaming, name: renameValue })
    setRenaming(null)
  }

  const renderSession = (s: Session) => (
    <div
      key={s.id}
      className={`session-item ${s.id === activeId ? 'active' : panes.includes(s.id) ? 'open' : ''}`}
      data-provider={s.provider}
      data-status={s.status}
      onPointerDown={onPointerDown(s.id, s.title)}
      // ⌘/Ctrl-click opens the chat beside the current one (split view).
      onClick={(e) => (e.metaKey || e.ctrlKey ? openBeside(s.id) : select(s.id))}
      title={popouts.includes(s.id) ? 'Auch in eigenem Fenster offen' : undefined}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenuFor(menuFor === s.id ? null : s.id)
      }}
    >
      <ProviderBadge provider={s.provider} />
      <span className="session-title" onDoubleClick={() => (setRenamingSession(s.id), setSessionName(s.title))}>
        {renamingSession === s.id ? (
          <input
            className="input inline"
            value={sessionName}
            autoFocus
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => setSessionName(e.target.value)}
            onBlur={commitSessionRename}
            onKeyDown={(e) => (e.key === 'Enter' ? commitSessionRename() : e.key === 'Escape' ? setRenamingSession(null) : null)}
          />
        ) : (
          <span className="t">{s.title}</span>
        )}
        <span className="p">{s.worktree ? s.worktree.branch : s.lastPreview ?? ''}</span>
      </span>
      {popouts.includes(s.id) && (
        <span className="popout-mark" title="In eigenem Fenster offen">
          <AppWindow size={13} />
        </span>
      )}
      <ModSlot name="session-item" ctx={{ session: s }} />
      <span className={`dot ${s.status}`} />
      <button
        className="icon tiny menu-btn"
        onClick={(e) => {
          e.stopPropagation()
          setMenuFor(menuFor === s.id ? null : s.id)
        }}
      >
        <MoreHorizontal size={14} />
      </button>
      {menuFor === s.id && (
        <div className="menu" onClick={(e) => e.stopPropagation()}>
          <button disabled={s.id === activeId && panes.length === 1} onClick={() => (openBeside(s.id), setMenuFor(null))} title="Auch mit ⌘-Klick">
            <Columns2 size={13} /> Daneben öffnen
          </button>
          {isDesktop && (
            <button onClick={() => (void window.agentDesk?.popout(s.id), setMenuFor(null))}>
              <AppWindow size={13} /> In eigenem Fenster öffnen
            </button>
          )}
          <div className="menu-sep" />
          <div className="menu-title">Verschieben nach</div>
          {groups.map((g) => (
            <button key={g.id} disabled={g.id === s.groupId} onClick={() => (client?.send({ t: 'session.move', id: s.id, groupId: g.id }), setMenuFor(null))}>
              {g.name}
            </button>
          ))}
          <button disabled={!s.groupId} onClick={() => (client?.send({ t: 'session.move', id: s.id, groupId: null }), setMenuFor(null))}>
            Keine Gruppe
          </button>
          <div className="menu-sep" />
          <button onClick={() => (setRenamingSession(s.id), setSessionName(s.title), setMenuFor(null))}>
            <Pencil size={13} /> Umbenennen
          </button>
          <button onClick={() => (client?.send({ t: 'session.archive', id: s.id, archived: !s.archived }), setMenuFor(null))}>
            {s.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />} {s.archived ? 'Wiederherstellen' : 'Archivieren'}
          </button>
          <button
            className="danger-text"
            onClick={() => {
              if (window.confirm(`Session „${s.title}“ endgültig löschen?${s.worktree ? ' Der Worktree bleibt erhalten.' : ''}`))
                client?.send({ t: 'session.delete', id: s.id, removeWorktree: false })
              setMenuFor(null)
            }}
          >
            <Trash2 size={13} /> Löschen
          </button>
          <button
            onClick={() => {
              setNewGroup('')
              setMenuFor(null)
            }}
          >
            <FolderPlus size={13} /> Neue Gruppe…
          </button>
        </div>
      )}
    </div>
  )

  return (
    <aside className="sidebar" onClick={() => (menuFor && setMenuFor(null), tools && setTools(false))}>
      <div className="sidebar-head">
        {isDesktop && <div className="traffic-space" />}
        <button className="primary block with-icon" onClick={() => setDialog('new')}>
          <Plus size={15} /> Neue Session
        </button>
        <ModSlot name="sidebar-top" />
      </div>
      <div className="sidebar-list">
        {newGroup !== null && (
          <div className="new-group">
            <FolderPlus size={14} />
            <input
              className="input inline grow"
              placeholder="Name der Gruppe"
              value={newGroup}
              autoFocus
              onChange={(e) => setNewGroup(e.target.value)}
              onKeyDown={(e) => (e.key === 'Enter' ? createGroup() : e.key === 'Escape' ? setNewGroup(null) : null)}
            />
            <button className="primary small" onClick={createGroup} disabled={!newGroup.trim()}>
              OK
            </button>
            <button className="icon tiny" onClick={() => setNewGroup(null)}>
              <X size={13} />
            </button>
          </div>
        )}
        {groups.map((g) => {
          const list = grouped.get(g.id) ?? []
          return (
            <div key={g.id} className={`group ${dragOver === g.id ? 'drag-over' : ''}`} data-drop={g.id}>
              <div className="group-head">
                <button className="group-toggle" onClick={() => client?.send({ t: 'group.toggle', id: g.id, collapsed: !g.collapsed })}>
                  {g.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  {renaming === g.id ? (
                    <input
                      className="input inline"
                      value={renameValue}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(e) => (e.key === 'Enter' ? commitRename() : e.key === 'Escape' ? setRenaming(null) : null)}
                    />
                  ) : (
                    <span className="group-name">{g.name}</span>
                  )}
                  <span className="count">{list.length}</span>
                </button>
                <button className="icon tiny" title="Umbenennen" onClick={() => startRename(g)}>
                  <Pencil size={12} />
                </button>
                <button
                  className="icon tiny"
                  title="Gruppe löschen (Sessions bleiben erhalten)"
                  onClick={() => window.confirm(`Gruppe „${g.name}“ löschen? Die Sessions bleiben erhalten.`) && client?.send({ t: 'group.delete', id: g.id })}
                >
                  <Trash2 size={12} />
                </button>
              </div>
              {!g.collapsed && list.map(renderSession)}
              {!g.collapsed && list.length === 0 && <div className="dim small pad-s">Sessions hierher ziehen</div>}
            </div>
          )
        })}
        <div className={`ungrouped ${dragOver === '__none__' ? 'drag-over' : ''}`} data-drop="__none__">
          {[...byProject.entries()].map(([project, list]) => (
            <div key={project} className="group">
              <div className="group-title" title={project}>
                {project.split('/').pop()}
              </div>
              {list.map(renderSession)}
            </div>
          ))}
          {sessions.length === 0 && <div className="dim pad">Noch keine Sessions.</div>}
        </div>
        {archived.length > 0 && (
          <div className="group archive">
            <div className="group-head">
              <button className="group-toggle" onClick={() => setShowArchive(!showArchive)}>
                {showArchive ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <Archive size={12} />
                <span className="group-name">Archiv</span>
                <span className="count">{archived.length}</span>
              </button>
            </div>
            {showArchive && archived.map(renderSession)}
          </div>
        )}
      </div>
      {dragging && (
        <div className="drag-ghost" style={{ left: dragging.x + 12, top: dragging.y + 8 }}>
          {dragging.label}
        </div>
      )}
      <ModSlot name="sidebar-foot" />
      <UsageMini />
      <div className="sidebar-foot">
        <button className="ghost with-icon" title="Suche (⌘K)" onClick={() => setDialog('search')}>
          <Search size={15} />
        </button>
        <button className="ghost with-icon" title="Neue Gruppe" onClick={() => setNewGroup('')}>
          <FolderPlus size={15} />
        </button>
        <button className="ghost with-icon" title="Sessions importieren" onClick={() => setDialog('import')}>
          <Download size={15} />
        </button>
        <span className="tools-wrap">
          <button className="ghost with-icon" title="Werkzeuge" onClick={(e) => (e.stopPropagation(), setTools(!tools))}>
            <LayoutGrid size={15} />
          </button>
          {tools && (
            <div className="menu up" onClick={(e) => e.stopPropagation()}>
              <button onClick={() => (setDialog('stats'), setTools(false))}>
                <BarChart3 size={13} /> Nutzung und Kosten
              </button>
              <button onClick={() => (setDialog('prompts'), setTools(false))}>
                <BookMarked size={13} /> Prompt-Bibliothek
              </button>
              <button onClick={() => (setDialog('mcp'), setTools(false))}>
                <Plug size={13} /> MCP-Server
              </button>
              <button onClick={() => (setDialog('automations'), setTools(false))}>
                <CalendarClock size={13} /> Automationen
              </button>
              <button onClick={() => (setDialog('plugins'), setTools(false))}>
                <Puzzle size={13} /> Plugins
              </button>
              <div className="menu-sep" />
              <div className="menu-title">Design</div>
              <div className="theme-switch">
                <button className={theme === 'classic' ? 'active' : ''} onClick={() => setTheme('classic')}>
                  <span className="theme-swatch classic" /> Classic
                </button>
                <button className={theme === 'glass' ? 'active' : ''} onClick={() => setTheme('glass')}>
                  <span className="theme-swatch glass" /> Liquid Glass
                </button>
                {theme === 'glass' && (
                  <div className="dim small theme-note">
                    {document.documentElement.dataset.glass === 'native'
                      ? 'Natives macOS Liquid Glass'
                      : document.documentElement.dataset.glass === 'vibrancy'
                        ? 'macOS-Vibrancy (Liquid Glass ab macOS 26)'
                        : 'Nachbildung im Browser'}
                  </div>
                )}
              </div>
              <div className="menu-sep" />
              <div className="menu-title">Eigenes Design</div>
              {look?.active && (
                <label className="menu-check" title="Eigenes Design ein- und ausschalten, auch mit ⌘⇧L">
                  <input type="checkbox" checked={look.enabled} onChange={(e) => client?.send({ t: 'look.set', enabled: e.target.checked })} />
                  <span className="grow ellipsis">{look.designs.find((d) => d.slug === look.active)?.name ?? 'Eingeschaltet'}</span>
                  <span className="dim small">⌘⇧L</span>
                </label>
              )}
              {look?.active && (look.designs.find((d) => d.slug === look.active)?.mods.length ?? 0) > 0 && (
                <>
                  <label className="menu-check" title="Alle Mods dieses Designs ein- und ausschalten">
                    <input type="checkbox" checked={look.modsEnabled} disabled={!look.enabled} onChange={(e) => client?.send({ t: 'look.set', mods: e.target.checked })} />
                    <span className="grow">Mods</span>
                    {mods.errors.length > 0 && <span className="small danger-text">{mods.errors.length} Fehler</span>}
                  </label>
                  {look.enabled && look.modsEnabled && <ModSwitches design={look.active} className="sub" />}
                </>
              )}
              <button onClick={() => (setDialog('designs'), setTools(false))} title="Designs wechseln, duplizieren, umbenennen, löschen">
                <Palette size={13} /> Designs{look?.designs.length ? ` (${look.designs.length})` : ''}…
              </button>
              <button onClick={() => designWith('claude')} title="Ein Agent gestaltet das aktive Design, jede Änderung erscheint sofort">
                <ProviderLogo provider="claude" size={13} /> Mit Claude gestalten
              </button>
              <button onClick={() => designWith('codex')} title="Ein Agent gestaltet das aktive Design, jede Änderung erscheint sofort">
                <ProviderLogo provider="codex" size={13} /> Mit Codex gestalten
              </button>
            </div>
          )}
        </span>
        <button className="ghost with-icon" title="Vom Handy steuern" onClick={() => setDialog('remote')}>
          <Smartphone size={15} />
        </button>
        <span className="dim small grow right version" title={connection === 'open' ? 'Verbunden' : 'Getrennt'}>
          <span className={`conn ${connection}`} />v{version || '…'}
        </span>
      </div>
    </aside>
  )
}
