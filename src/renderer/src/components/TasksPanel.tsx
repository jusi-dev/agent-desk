import { Bot, Check, Loader2, Square, Terminal, X } from 'lucide-react'
import type { Session, TaskInfo } from '@shared/protocol'
import { useStore } from '../lib/store'

function elapsed(t: TaskInfo): string {
  const ms = (t.endedAt ?? Date.now()) - t.startedAt
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}

export function runningTasks(session: Session): TaskInfo[] {
  return Object.values(session.tasks ?? {}).filter((t) => t.status === 'running')
}

/** Side panel listing background commands and sub-agents of the session, like Claude Code's task list. */
export function TasksPanel({ session }: { session: Session }) {
  const client = useStore((s) => s.client)
  const tasks = Object.values(session.tasks ?? {}).sort((a, b) => b.startedAt - a.startedAt)
  if (tasks.length === 0) return <div className="dim pad center">Keine Hintergrund-Tasks oder Sub-Agents in dieser Session.</div>
  return (
    <div className="tasks">
      {tasks.map((t) => (
        <div key={t.id} className={`task ${t.status}`}>
          <span className="task-icon">{t.kind === 'subagent' ? <Bot size={15} /> : <Terminal size={15} />}</span>
          <div className="task-main">
            <div className="task-title">{t.description}</div>
            <div className="dim small">
              {t.kind === 'subagent' ? 'Sub-Agent' : 'Hintergrund-Befehl'} · {elapsed(t)}
              {t.lastTool ? ` · zuletzt: ${t.lastTool}` : ''}
              {t.toolUses ? ` · ${t.toolUses} Tool-Aufrufe` : ''}
              {t.tokens ? ` · ${Math.round(t.tokens / 1000)}k Tokens` : ''}
            </div>
            {t.summary && <div className="task-summary">{t.summary}</div>}
          </div>
          <span className={`task-status ${t.status}`}>
            {t.status === 'running' ? <Loader2 size={14} className="spin" /> : t.status === 'completed' ? <Check size={14} /> : <X size={14} />}
          </span>
          {t.status === 'running' && (
            <button className="icon tiny" title="Abbrechen" onClick={() => client?.send({ t: 'task.stop', sessionId: session.id, taskId: t.id })}>
              <Square size={12} fill="currentColor" />
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
