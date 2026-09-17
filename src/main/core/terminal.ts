import * as pty from 'node-pty'
import { existsSync } from 'node:fs'

export interface TerminalHandle {
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
}

/**
 * One PTY per session, shared by all connected clients.
 * Output is fanned out through the `onData` callback; the last few KB are
 * kept as scrollback so a client that opens the terminal later sees context.
 */
export class TerminalManager {
  private terms = new Map<string, { p: pty.IPty; scrollback: string }>()

  constructor(
    private onData: (sessionId: string, data: string) => void,
    private onExit: (sessionId: string) => void
  ) {}

  open(sessionId: string, cwd: string, cols: number, rows: number): string {
    const existing = this.terms.get(sessionId)
    if (existing) {
      existing.p.resize(Math.max(cols, 10), Math.max(rows, 4))
      return existing.scrollback
    }
    const shell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh'
    const p = pty.spawn(shell, ['-l'], {
      name: 'xterm-256color',
      cols: Math.max(cols, 10),
      rows: Math.max(rows, 4),
      cwd,
      env: { ...process.env, TERM: 'xterm-256color', AGENT_DESK: '1' } as Record<string, string>
    })
    const entry = { p, scrollback: '' }
    this.terms.set(sessionId, entry)
    p.onData((d) => {
      entry.scrollback = (entry.scrollback + d).slice(-64 * 1024)
      this.onData(sessionId, d)
    })
    p.onExit(() => {
      this.terms.delete(sessionId)
      this.onExit(sessionId)
    })
    return ''
  }

  write(sessionId: string, data: string): void {
    this.terms.get(sessionId)?.p.write(data)
  }

  resize(sessionId: string, cols: number, rows: number): void {
    this.terms.get(sessionId)?.p.resize(Math.max(cols, 10), Math.max(rows, 4))
  }

  kill(sessionId: string): void {
    const t = this.terms.get(sessionId)
    if (!t) return
    t.p.kill()
    this.terms.delete(sessionId)
  }

  killAll(): void {
    for (const id of [...this.terms.keys()]) this.kill(id)
  }
}
