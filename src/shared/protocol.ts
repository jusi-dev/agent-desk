// Shared protocol between the core server (Electron main) and every client
// (the Electron renderer and remote browsers on phone/tablet).

export type Provider = 'claude' | 'codex'

export type SessionStatus = 'idle' | 'running' | 'waiting' | 'error'

export interface Session {
  id: string
  title: string
  provider: Provider
  /** Repository / project folder chosen by the user. */
  projectPath: string
  /** Directory the agent actually works in (worktree path or projectPath). */
  cwd: string
  worktree?: { path: string; branch: string }
  /** Provider-side conversation id (Claude session_id or Codex threadId). */
  providerSessionId?: string
  model?: string
  status: SessionStatus
  createdAt: number
  updatedAt: number
  lastPreview?: string
  /** User-defined group (like Claude Desktop's sidebar groups). */
  groupId?: string
  /** Set when the session was imported from the CLI's own history. */
  imported?: boolean
}

export interface Group {
  id: string
  name: string
  order: number
  collapsed?: boolean
}

/** A session found in Claude Code's or Codex's own history, not yet imported. */
export interface ImportCandidate {
  provider: Provider
  providerSessionId: string
  title: string
  cwd: string
  updatedAt: number
  messageCount: number
  alreadyImported: boolean
}

export type Block =
  | { kind: 'user'; id: string; ts: number; text: string }
  | { kind: 'assistant'; id: string; ts: number; text: string; streaming?: boolean }
  | { kind: 'thinking'; id: string; ts: number; text: string; streaming?: boolean }
  | {
      kind: 'tool'
      id: string
      ts: number
      name: string
      title: string
      input?: unknown
      output?: string
      status: 'running' | 'done' | 'error'
    }
  | {
      kind: 'approval'
      id: string
      ts: number
      requestId: string
      title: string
      detail: string
      canAllowSession: boolean
      status: 'pending' | 'allowed' | 'allowed_session' | 'denied' | 'cancelled'
    }
  | {
      kind: 'result'
      id: string
      ts: number
      ok: boolean
      text?: string
      durationMs?: number
      costUsd?: number
      inputTokens?: number
      outputTokens?: number
    }
  | { kind: 'system'; id: string; ts: number; text: string; level: 'info' | 'warn' | 'error' }

export type ApprovalDecision = 'allow' | 'allow_session' | 'deny'

export interface DiffFile {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked'
  additions: number
  deletions: number
  diff: string
}

export interface RemoteInfo {
  port: number
  token: string
  urls: string[]
  qrDataUrl?: string
}

export interface ProviderStatus {
  provider: Provider
  available: boolean
  loggedIn: boolean | null
  detail: string
}

export interface CreateSessionInput {
  provider: Provider
  projectPath: string
  useWorktree: boolean
  title?: string
  model?: string
}

// ---- client -> server -------------------------------------------------------
export type ClientMessage =
  | { t: 'hello' }
  | { t: 'session.create'; req: string; input: CreateSessionInput }
  | { t: 'session.delete'; id: string; removeWorktree: boolean }
  | { t: 'session.open'; id: string }
  | { t: 'session.rename'; id: string; title: string }
  | { t: 'prompt'; sessionId: string; text: string }
  | { t: 'interrupt'; sessionId: string }
  | { t: 'approval.respond'; sessionId: string; requestId: string; decision: ApprovalDecision }
  | { t: 'diff.get'; sessionId: string }
  | { t: 'term.open'; sessionId: string; cols: number; rows: number }
  | { t: 'term.input'; sessionId: string; data: string }
  | { t: 'term.resize'; sessionId: string; cols: number; rows: number }
  | { t: 'group.create'; name: string }
  | { t: 'group.rename'; id: string; name: string }
  | { t: 'group.delete'; id: string }
  | { t: 'group.toggle'; id: string; collapsed: boolean }
  | { t: 'session.move'; id: string; groupId: string | null }
  | { t: 'import.scan' }
  | { t: 'import.run'; items: { provider: Provider; providerSessionId: string }[]; groupId?: string | null }
  | { t: 'projects.list' }
  | { t: 'fs.list'; path: string }
  | { t: 'remote.info' }
  | { t: 'providers.status' }

// ---- server -> client -------------------------------------------------------
export type ServerMessage =
  | { t: 'hello'; sessions: Session[]; groups: Group[]; version: string }
  | { t: 'sessions'; sessions: Session[] }
  | { t: 'groups'; groups: Group[] }
  | { t: 'import.candidates'; candidates: ImportCandidate[]; errors: string[] }
  | { t: 'import.done'; imported: number; errors: string[] }
  | { t: 'session.update'; session: Session }
  | { t: 'session.removed'; id: string }
  | { t: 'session.created'; req: string; session?: Session; error?: string }
  | { t: 'session.blocks'; sessionId: string; blocks: Block[] }
  | { t: 'block.upsert'; sessionId: string; block: Block }
  | { t: 'block.delta'; sessionId: string; blockId: string; delta: string }
  | { t: 'diff'; sessionId: string; files: DiffFile[]; error?: string }
  | { t: 'term.data'; sessionId: string; data: string }
  | { t: 'term.exit'; sessionId: string }
  | { t: 'projects'; recent: string[]; home: string }
  | { t: 'fs.list'; path: string; dirs: string[]; isGitRepo: boolean; error?: string }
  | { t: 'remote.info'; info: RemoteInfo }
  | { t: 'providers.status'; statuses: ProviderStatus[] }
  | { t: 'error'; message: string }

export const DEFAULT_PORT = 47821
