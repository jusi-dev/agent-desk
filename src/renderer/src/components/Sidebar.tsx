import { useStore } from '../lib/store'
import type { Session } from '@shared/protocol'

function StatusDot({ s }: { s: Session['status'] }) {
  return <span className={`dot ${s}`} title={s} />
}

export function Sidebar() {
  const { sessions, activeId, select, setDialog, isDesktop, version, connection } = useStore()

  const groups = new Map<string, Session[]>()
  for (const s of sessions) {
    const key = s.projectPath
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(s)
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        {isDesktop && <div className="traffic-space" />}
        <button className="primary block" onClick={() => setDialog('new')}>
          + Neue Session
        </button>
      </div>
      <div className="sidebar-list">
        {[...groups.entries()].map(([project, list]) => (
          <div key={project} className="group">
            <div className="group-title" title={project}>
              {project.split('/').pop()}
            </div>
            {list.map((s) => (
              <button key={s.id} className={`session-item ${s.id === activeId ? 'active' : ''}`} onClick={() => select(s.id)}>
                <span className={`badge ${s.provider}`}>{s.provider === 'claude' ? 'C' : 'X'}</span>
                <span className="session-title">
                  <span className="t">{s.title}</span>
                  <span className="p">{s.worktree ? s.worktree.branch : s.lastPreview ?? ''}</span>
                </span>
                <StatusDot s={s.status} />
              </button>
            ))}
          </div>
        ))}
        {sessions.length === 0 && <div className="dim pad">Noch keine Sessions.</div>}
      </div>
      <div className="sidebar-foot">
        <button className="ghost" onClick={() => setDialog('remote')}>
          📱 Remote
        </button>
        <span className="dim small">
          {connection === 'open' ? '● ' : '○ '}v{version || '…'}
        </span>
      </div>
    </aside>
  )
}
