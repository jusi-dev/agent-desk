import type { ApprovalDecision, Attachment, Block, Provider, ProviderStatus, Session, SlashCommandInfo, McpServerEntry } from '@shared/protocol'

/** Callbacks a provider uses to push updates for one session. */
export interface SessionSink {
  upsert(block: Block): void
  delta(blockId: string, delta: string): void
  /** Update session metadata (providerSessionId, model, status …). */
  patch(patch: Partial<Session>): void
  /** Drop a block again, e.g. a reasoning step that ended without any visible text. */
  remove(blockId: string): void
  /** Ask the user for an approval. Resolves with the user's decision. */
  askApproval(req: { requestId: string; title: string; detail: string; canAllowSession: boolean }): Promise<ApprovalDecision>
  /** Attach the provider's rewind marker to the user message of the current turn. */
  markTurn(rewindTo: string): void
  /** Ask the user structured questions (AskUserQuestion). Resolves with question → chosen label(s). */
  askQuestion(req: { requestId: string; questions: Extract<Block, { kind: 'question' }>['questions'] }): Promise<Record<string, string> | null>
}

export interface McpSpec {
  command: string
  args: string[]
  env: Record<string, string>
}

export interface AgentProvider {
  /** Per-session extra MCP servers (e.g. the shared browser); called when a process starts. */
  extraMcp?: (session: Session) => Promise<Record<string, McpSpec>>
  /** MCP servers only this session may see (e.g. the design tools); never written to global config. */
  scopedMcp?: (session: Session) => Promise<Record<string, McpSpec>>
  readonly id: Provider
  status(): Promise<ProviderStatus>
  /** Send a user prompt and stream events until the turn finishes. */
  prompt(session: Session, text: string, sink: SessionSink, attachments?: Attachment[]): Promise<void>
  /** Slash commands / skills the agent understands in this session's project. */
  commands(session: Session, sink: SessionSink): Promise<SlashCommandInfo[]>
  interrupt(sessionId: string): Promise<void>
  /** Provider-side fork of a conversation; returns the new provider session id (or null to fork lazily). */
  fork(session: Session): Promise<string | null>
  /** Drop provider-side history from the given marker on. Returns false when unsupported. */
  rewind(session: Session, rewindTo: string | undefined, droppedUserTurns: number): Promise<boolean>
  /** Release any resources tied to a session (thread handles, abort controllers). */
  dispose(sessionId: string): void
  /** MCP servers as the provider sees them; sessionId picks a live process for status. */
  mcpServers(sessionId?: string): Promise<McpServerEntry[]>
  mcpAction(name: string, action: 'reconnect' | 'enable' | 'disable' | 'reload', sessionId?: string): Promise<void>
  /** Stop a background task started by the agent. */
  stopTask(sessionId: string, taskId: string): Promise<void>
  shutdown(): Promise<void>
}

/** Thrown by a provider when the stored conversation cannot be resumed; the server starts over with a transcript handoff. */
export class ResumeFailedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ResumeFailedError'
  }
}

export const newId = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
