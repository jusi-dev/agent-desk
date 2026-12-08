import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { BROWSER_GUIDE, type PluginAction, type PluginEntry, type PluginsState, type Attachment, type Block, type ImportCandidate, type ModelOption, type ProviderStatus, type ProviderUsage, type Session, type SlashCommandInfo, type TaskInfo, type McpServerEntry } from '@shared/protocol'
import { type AgentProvider, type McpSpec, type SessionSink, newId } from './types'
import { findBin } from '../env'
import { loadConfig, saveConfig } from '../config'

// Minimal hand-written subset of the Codex app-server v2 protocol
// (generated with `codex app-server generate-ts`, codex-cli 0.154).
type ThreadItem =
  | { type: 'userMessage'; id: string; content: { type: string; text?: string }[] }
  | { type: 'agentMessage'; id: string; text: string; phase: string | null }
  | { type: 'reasoning'; id: string; summary: string[]; content: string[] }
  | { type: 'plan'; id: string; text: string }
  | {
      type: 'commandExecution'
      id: string
      command: string
      cwd: string
      status: 'inProgress' | 'completed' | 'failed' | 'declined'
      aggregatedOutput: string | null
      exitCode: number | null
    }
  | {
      type: 'fileChange'
      id: string
      changes: { path: string; kind: { type: 'add' | 'delete' | 'update' }; diff: string }[]
      status: 'inProgress' | 'completed' | 'failed' | 'declined'
    }
  | { type: 'mcpToolCall'; id: string; server: string; tool: string; status: string; arguments: unknown; result: unknown; error: unknown }
  | { type: 'webSearch'; id: string; query?: string }
  | { type: 'contextCompaction'; id: string }
  | { type: string; id: string }

interface Turn {
  id: string
  status: 'completed' | 'interrupted' | 'failed' | 'inProgress'
  error: { message: string } | null
  durationMs: number | null
}

interface RpcRequest { id: number; method: string; params?: unknown }
interface RpcResponse { id: number; result?: unknown; error?: { code: number; message: string } }
interface RpcNotification { method: string; params?: unknown }

interface ThreadState {
  tasks: Map<string, TaskInfo>
  sessionId: string
  sink: SessionSink
  turnId: string | null
  blocks: Map<string, Block>
  textById: Map<string, string>
  resolveTurn: (() => void) | null
}

const CODEX_HOME = process.env.CODEX_HOME ?? join(homedir(), '.codex')

/** Map Agent Desk permission mode ids to Codex approval policy + sandbox mode. */
function codexPolicy(mode?: string): { approvalPolicy: string; sandbox: string } {
  switch (mode) {
    case 'read-only':
      return { approvalPolicy: 'on-request', sandbox: 'read-only' }
    case 'auto':
      return { approvalPolicy: 'never', sandbox: 'workspace-write' }
    case 'full-access':
      return { approvalPolicy: 'never', sandbox: 'danger-full-access' }
    default:
      return { approvalPolicy: 'on-request', sandbox: 'workspace-write' }
  }
}

function codexSandboxPolicy(session: Session): unknown {
  switch (codexPolicy(session.permissionMode).sandbox) {
    case 'read-only':
      return { type: 'readOnly', networkAccess: false }
    case 'danger-full-access':
      return { type: 'dangerFullAccess' }
    default:
      return { type: 'workspaceWrite', writableRoots: [session.cwd], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
  }
}

/**
 * Codex via `codex app-server` (JSON-RPC 2.0 over stdio). One server process
 * is shared by all Codex sessions; each session maps to a Codex thread.
 */
export class CodexProvider implements AgentProvider {
  readonly id = 'codex' as const
  private proc: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private threads = new Map<string, ThreadState>() // threadId -> state
  private bySession = new Map<string, string>() // sessionId -> threadId
  private starting: Promise<void> | null = null

  private get codexBin(): string {
    return findBin('codex', process.env.AGENT_DESK_CODEX_BIN) ?? 'codex'
  }

  // ---------------------------------------------------------------- process
  private async ensureServer(): Promise<void> {
    if (this.proc) return
    if (this.starting) return this.starting
    this.starting = new Promise<void>((resolve, reject) => {
      // Plugins built for the Codex desktop app are switched off for this server only (config.toml stays as is).
      const off = this.offInAgentDesk().filter((id) => /^[\w@-]+$/.test(id)).flatMap((id) => ['-c', `plugins.${id}.enabled=false`])
      const proc = spawn(this.codexBin, ['app-server', '--listen', 'stdio://', ...off], {
        env: { ...process.env, RUST_LOG: process.env.RUST_LOG ?? 'error' },
        stdio: ['pipe', 'pipe', 'pipe']
      })
      proc.on('error', (e) => {
        this.proc = null
        this.starting = null
        reject(new Error(`codex konnte nicht gestartet werden: ${e.message}`))
      })
      proc.stderr.on('data', (d) => console.error('[codex]', String(d).trimEnd()))
      proc.on('exit', (code) => {
        console.warn('[codex] app-server exited', code)
        this.proc = null
        this.starting = null
        for (const p of this.pending.values()) p.reject(new Error('codex app-server beendet'))
        this.pending.clear()
        for (const t of this.threads.values()) t.resolveTurn?.()
        this.threads.clear()
        this.bySession.clear()
      })
      const rl = createInterface({ input: proc.stdout })
      rl.on('line', (line) => this.onLine(line))
      this.proc = proc
      this.request('initialize', {
        clientInfo: { name: 'agent-desk', title: 'Agent Desk', version: '0.1.0' },
        capabilities: { experimentalApi: true, requestAttestation: false }
      })
        .then(() => {
          this.notify('initialized', {})
          resolve()
        })
        .catch(reject)
    })
    try {
      await this.starting
    } finally {
      this.starting = null
    }
  }

  private send(obj: unknown): void {
    this.proc?.stdin.write(JSON.stringify(obj) + '\n')
  }

  private request<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.send({ jsonrpc: '2.0', id, method, params } satisfies RpcRequest & { jsonrpc: string })
    })
  }

  private notify(method: string, params: unknown): void {
    this.send({ jsonrpc: '2.0', method, params })
  }

  private respond(id: number, result: unknown): void {
    this.send({ jsonrpc: '2.0', id, result })
  }

  private onLine(line: string): void {
    if (!line.trim()) return
    let msg: RpcResponse | RpcNotification | RpcRequest
    try {
      msg = JSON.parse(line)
    } catch {
      console.warn('[codex] non-json line', line.slice(0, 200))
      return
    }
    if ('id' in msg && !('method' in msg)) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message))
      else p.resolve(msg.result)
      return
    }
    if ('id' in msg && 'method' in msg) {
      void this.onServerRequest(msg as RpcRequest)
      return
    }
    this.onNotification(msg as RpcNotification)
  }

  // ------------------------------------------------------- server -> client
  private async onServerRequest(req: RpcRequest): Promise<void> {
    const p = (req.params ?? {}) as Record<string, unknown>
    const threadId = String(p.threadId ?? '')
    const t = this.threads.get(threadId)
    if (!t) {
      // Unknown thread: decline safely.
      this.respond(req.id, { decision: 'decline' })
      return
    }
    const ask = async (title: string, detail: string) => {
      t.sink.patch({ status: 'waiting' })
      const d = await t.sink.askApproval({ requestId: newId(), title, detail, canAllowSession: true })
      t.sink.patch({ status: 'running' })
      return d
    }
    try {
      switch (req.method) {
        case 'item/commandExecution/requestApproval': {
          const cmd = typeof p.command === 'string' ? p.command : JSON.stringify(p.command ?? '')
          const reason = p.reason ? `\n${p.reason}` : ''
          const d = await ask('Befehl ausführen?', `${cmd}${reason}`)
          this.respond(req.id, {
            decision: d === 'allow' ? 'accept' : d === 'allow_session' ? 'acceptForSession' : 'decline'
          })
          break
        }
        case 'item/fileChange/requestApproval': {
          const item = t.blocks.get(String(p.itemId))
          const detail = item && item.kind === 'tool' ? item.title : 'Dateiänderungen anwenden'
          const d = await ask('Dateiänderungen anwenden?', `${detail}${p.reason ? `\n${p.reason}` : ''}`)
          this.respond(req.id, {
            decision: d === 'allow' ? 'accept' : d === 'allow_session' ? 'acceptForSession' : 'decline'
          })
          break
        }
        case 'item/permissions/requestApproval': {
          const perms = JSON.stringify(p.permissions ?? {}, null, 1)
          const d = await ask('Zusätzliche Rechte gewähren?', `${p.reason ?? ''}\n${perms}`)
          if (d === 'deny') this.respond(req.id, { permissions: {}, scope: 'turn' })
          else this.respond(req.id, { permissions: p.permissions, scope: d === 'allow_session' ? 'session' : 'turn' })
          break
        }
        case 'item/tool/call': {
          // Tools the Codex desktop app provides itself; Agent Desk has no such host.
          this.respond(req.id, {
            success: false,
            contentItems: [{ type: 'inputText', text: `Das Werkzeug "${String(p.tool ?? '')}" stellt nur die Codex-Desktop-App bereit und ist in Agent Desk nicht verfügbar. Nutze andere Werkzeuge, für Browser-Aufgaben das MCP agent_desk_browser.` }]
          })
          break
        }
        case 'item/tool/requestUserInput': {
          // Not supported in v1: answer empty so the agent continues.
          this.respond(req.id, { answers: {} })
          break
        }
        default:
          this.respond(req.id, { decision: 'decline' })
      }
    } catch (e) {
      this.respond(req.id, { decision: 'cancel' })
      console.error('[codex] approval error', e)
    }
  }

  private toolBlockFromItem(item: ThreadItem, ts: number): Block | null {
    switch (item.type) {
      case 'commandExecution': {
        const i = item as Extract<ThreadItem, { type: 'commandExecution' }>
        return {
          kind: 'tool',
          id: i.id,
          ts,
          name: 'Bash',
          title: i.command,
          input: { command: i.command, cwd: i.cwd, exitCode: i.exitCode },
          output: i.aggregatedOutput ?? undefined,
          status: i.status === 'inProgress' ? 'running' : i.status === 'completed' ? 'done' : 'error'
        }
      }
      case 'fileChange': {
        const i = item as Extract<ThreadItem, { type: 'fileChange' }>
        const files = i.changes.map((c) => `${c.kind.type === 'add' ? '+' : c.kind.type === 'delete' ? '-' : '~'} ${c.path}`)
        return {
          kind: 'tool',
          id: i.id,
          ts,
          name: 'Edit',
          title: files.join(', '),
          input: { changes: i.changes.map((c) => ({ path: c.path, kind: c.kind.type })) },
          output: i.changes.map((c) => c.diff).join('\n'),
          status: i.status === 'inProgress' ? 'running' : i.status === 'completed' ? 'done' : 'error'
        }
      }
      case 'mcpToolCall': {
        const i = item as Extract<ThreadItem, { type: 'mcpToolCall' }>
        return {
          kind: 'tool',
          id: i.id,
          ts,
          name: `${i.server}/${i.tool}`,
          title: JSON.stringify(i.arguments).slice(0, 160),
          input: i.arguments,
          output: i.result ? JSON.stringify(i.result).slice(0, 20000) : i.error ? JSON.stringify(i.error) : undefined,
          status: i.status === 'inProgress' ? 'running' : i.error ? 'error' : 'done'
        }
      }
      case 'webSearch': {
        const i = item as Extract<ThreadItem, { type: 'webSearch' }>
        return { kind: 'tool', id: i.id, ts, name: 'WebSearch', title: i.query ?? '', status: 'done' }
      }
      case 'plan': {
        const i = item as Extract<ThreadItem, { type: 'plan' }>
        return { kind: 'tool', id: i.id, ts, name: 'Plan', title: 'Plan', output: i.text, status: 'done' }
      }
      default:
        return null
    }
  }

  private onNotification(n: RpcNotification): void {
    const p = (n.params ?? {}) as Record<string, unknown>
    if (n.method === 'account/rateLimits/updated' && p.rateLimits) {
      this.lastUsage = this.snapshotToUsage(p.rateLimits as Parameters<CodexProvider['snapshotToUsage']>[0])
      this.onUsage(this.lastUsage)
      return
    }
    const threadId = String(p.threadId ?? '')
    const t = this.threads.get(threadId)
    if (!t) return
    const ts = Date.now()
    switch (n.method) {
      case 'turn/started': {
        t.turnId = (p.turn as Turn).id
        t.sink.markTurn(t.turnId)
        break
      }
      case 'item/started': {
        const item = p.item as ThreadItem
        if (item.type === 'collabAgentToolCall') {
          const i = item as unknown as { id: string; tool: string; prompt: string | null; status: string }
          t.tasks.set(i.id, { id: i.id, description: i.prompt?.slice(0, 120) || `Sub-Agent (${i.tool})`, kind: 'subagent', status: 'running', startedAt: ts, blockId: i.id })
          t.sink.patch({ tasks: Object.fromEntries(t.tasks) })
          const b: Block = { kind: 'tool', id: i.id, ts, name: 'Agent', title: i.prompt?.slice(0, 160) || i.tool, status: 'running', background: true }
          t.blocks.set(i.id, b)
          t.sink.upsert(b)
          break
        }
        if (item.type === 'agentMessage') {
          const b: Block = { kind: 'assistant', id: item.id, ts, text: '', streaming: true }
          t.blocks.set(item.id, b)
          t.textById.set(item.id, '')
          t.sink.upsert(b)
        } else if (item.type === 'reasoning') {
          const b: Block = { kind: 'thinking', id: item.id, ts, text: '', streaming: true }
          t.blocks.set(item.id, b)
          t.textById.set(item.id, '')
          t.sink.upsert(b)
        } else {
          const b = this.toolBlockFromItem(item, ts)
          if (b) {
            t.blocks.set(item.id, b)
            t.sink.upsert(b)
          }
        }
        break
      }
      case 'item/agentMessage/delta':
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        const id = String(p.itemId)
        const delta = String(p.delta ?? '')
        if (!t.blocks.has(id)) {
          const kind = n.method === 'item/agentMessage/delta' ? 'assistant' : 'thinking'
          const b: Block = { kind, id, ts, text: '', streaming: true }
          t.blocks.set(id, b)
          t.textById.set(id, '')
          t.sink.upsert(b)
        }
        t.textById.set(id, (t.textById.get(id) ?? '') + delta)
        t.sink.delta(id, delta)
        break
      }
      case 'item/commandExecution/outputDelta': {
        const id = String(p.itemId)
        const b = t.blocks.get(id)
        if (b && b.kind === 'tool') {
          const out = (b.output ?? '') + String(p.delta ?? '')
          const nb: Block = { ...b, output: out.length > 20000 ? `… (Anfang gekürzt)\n${out.slice(-20000)}` : out }
          t.blocks.set(id, nb)
          t.sink.upsert(nb)
        }
        break
      }
      case 'item/completed': {
        const item = p.item as ThreadItem
        if (item.type === 'collabAgentToolCall') {
          const i = item as unknown as { id: string; status: string }
          const task = t.tasks.get(i.id)
          if (task) {
            task.status = /fail|error/i.test(i.status) ? 'failed' : 'completed'
            task.endedAt = ts
            t.sink.patch({ tasks: Object.fromEntries(t.tasks) })
          }
          const b = t.blocks.get(i.id)
          if (b && b.kind === 'tool') t.sink.upsert({ ...b, status: task?.status === 'failed' ? 'error' : 'done', background: false })
          break
        }
        if (item.type === 'agentMessage') {
          const i = item as Extract<ThreadItem, { type: 'agentMessage' }>
          const b: Block = { kind: 'assistant', id: i.id, ts, text: i.text, streaming: false }
          t.blocks.set(i.id, b)
          t.sink.upsert(b)
        } else if (item.type === 'reasoning') {
          const i = item as Extract<ThreadItem, { type: 'reasoning' }>
          const text = [...i.summary, ...i.content].join('\n') || t.textById.get(i.id) || ''
          // A reasoning step without visible text only stood for "Denkt nach…" while it ran.
          if (!text.trim()) {
            t.blocks.delete(i.id)
            t.sink.remove(i.id)
            break
          }
          const b: Block = { kind: 'thinking', id: i.id, ts, text, streaming: false }
          t.blocks.set(i.id, b)
          t.sink.upsert(b)
        } else {
          const b = this.toolBlockFromItem(item, ts)
          if (b) {
            t.blocks.set(item.id, b)
            t.sink.upsert(b)
          }
        }
        break
      }
      case 'turn/completed': {
        const turn = p.turn as Turn
        // Reasoning steps that never completed (e.g. interrupted): keep the ones with text, drop the rest.
        for (const [id, b] of t.blocks) {
          if (b.kind !== 'thinking' || !b.streaming) continue
          const text = t.textById.get(id) ?? b.text
          if (text.trim()) t.sink.upsert({ ...b, text, streaming: false })
          else t.sink.remove(id)
          t.blocks.delete(id)
        }
        t.sink.upsert({
          kind: 'result',
          id: newId(),
          ts,
          ok: turn.status === 'completed',
          text: turn.status === 'completed' ? undefined : turn.error?.message ?? turn.status,
          durationMs: turn.durationMs ?? undefined
        })
        t.turnId = null
        t.resolveTurn?.()
        t.resolveTurn = null
        if (this.restartPending) this.restartWhenIdle()
        break
      }
      case 'error': {
        const err = p.error as { message: string } | undefined
        t.sink.upsert({
          kind: 'system',
          id: newId(),
          ts,
          level: p.willRetry ? 'warn' : 'error',
          text: `Codex: ${err?.message ?? 'Fehler'}${p.willRetry ? ' (wird erneut versucht)' : ''}`
        })
        break
      }
      case 'thread/tokenUsage/updated': {
        const u = p.tokenUsage as { last: { inputTokens: number; cachedInputTokens: number; outputTokens: number }; modelContextWindow: number | null }
        if (u?.last) {
          t.sink.patch({ context: { used: u.last.inputTokens + u.last.outputTokens, window: u.modelContextWindow ?? 0, updatedAt: ts } })
        }
        break
      }
      case 'thread/status/changed':
      case 'turn/diff/updated':
      case 'item/plan/delta':
      default:
        break
    }
  }

  // ------------------------------------------------------------ public API
  async status(): Promise<ProviderStatus> {
    const hasAuth = existsSync(join(CODEX_HOME, 'auth.json')) || !!process.env.OPENAI_API_KEY
    let available = true
    try {
      await this.ensureServer()
    } catch {
      available = false
    }
    return {
      provider: 'codex',
      available,
      loggedIn: hasAuth ? true : null,
      detail: !available
        ? 'codex CLI nicht gefunden: npm install -g @openai/codex'
        : hasAuth
          ? 'Angemeldet (codex login)'
          : 'Nicht angemeldet: im Terminal `codex login` ausführen'
    }
  }

  private async ensureThread(session: Session, sink: SessionSink): Promise<ThreadState> {
    await this.ensureServer()
    await this.syncExtraMcp(session)
    const existingId = this.bySession.get(session.id)
    if (existingId && this.threads.has(existingId)) {
      const st = this.threads.get(existingId)!
      st.sink = sink
      return st
    }
    const scoped = this.scopedMcp ? await this.scopedMcp(session) : {}
    const config = Object.fromEntries(Object.entries(scoped).map(([name, spec]) => [`mcp_servers.${name}`, { command: spec.command, args: spec.args, env: spec.env }]))
    const common = { cwd: session.cwd, ...codexPolicy(session.permissionMode), model: session.model || null, developerInstructions: this.browserGuide, ...(Object.keys(config).length ? { config } : {}) }
    let threadId: string
    if (session.providerSessionId) {
      try {
        const r = await this.request<{ thread: { id: string } }>('thread/resume', {
          threadId: session.providerSessionId,
          ...common,
          excludeTurns: true
        })
        threadId = r.thread.id
      } catch (e) {
        sink.upsert({ kind: 'system', id: newId(), ts: Date.now(), level: 'warn', text: `Thread konnte nicht fortgesetzt werden, starte neu (${(e as Error).message})` })
        const r = await this.request<{ thread: { id: string }; model: string }>('thread/start', common)
        threadId = r.thread.id
        sink.patch({ model: r.model })
      }
    } else {
      const r = await this.request<{ thread: { id: string }; model: string }>('thread/start', common)
      threadId = r.thread.id
      sink.patch({ model: r.model })
    }
    sink.patch({ providerSessionId: threadId })
    const st: ThreadState = { tasks: new Map(), sessionId: session.id, sink, turnId: null, blocks: new Map(), textById: new Map(), resolveTurn: null }
    this.threads.set(threadId, st)
    this.bySession.set(session.id, threadId)
    return st
  }

  private skillCache = new Map<string, SlashCommandInfo[]>()

  // ------------------------------------------------------------- plugins
  /** Built for the Codex desktop app: their tools come from the app itself (evidence: plugin files). */
  static readonly DESKTOP_ONLY = [
    'browser@openai-bundled',
    'chrome@openai-bundled',
    'codex-app-tools@openai-bundled',
    'unified-computer-use@openai-bundled',
    'visualize@openai-bundled'
  ]
  private restartPending = false

  private offInAgentDesk(): string[] {
    return loadConfig().codexPluginsOff ?? CodexProvider.DESKTOP_ONLY
  }

  /** Restart the app-server so spawn-time overrides apply, once no Codex turn is running. Threads resume on the next prompt. */
  private restartWhenIdle(): void {
    if ([...this.threads.values()].some((t) => t.turnId)) {
      this.restartPending = true
      return
    }
    this.restartPending = false
    this.proc?.kill()
  }

  /** Reload skills after plugin changes and forget every session's cached list. */
  async reloadSkills(): Promise<void> {
    this.skillCache.clear()
    if (!this.proc) return
    await this.request('skills/list', { forceReload: true }).catch(() => undefined)
  }

  async pluginsState(refresh = false): Promise<PluginsState> {
    await this.ensureServer()
    type Summary = {
      id: string
      name: string
      version: string | null
      localVersion: string | null
      installed: boolean
      enabled: boolean
      installPolicy: string
      availability: string
      disabledReason: string | null
      interface: { displayName: string | null; shortDescription: string | null } | null
    }
    const r = await this.request<{ marketplaces: Array<{ name: string; path: string | null; interface: { displayName: string | null } | null; plugins: Summary[] }>; marketplaceLoadErrors: unknown[] }>(
      'plugin/list',
      { forceRefetch: refresh }
    )
    const off = new Set(this.offInAgentDesk())
    // Plugins switched off here report disabled; the user's own setting lives in the "user" config layer.
    let userPlugins: Record<string, { enabled?: boolean }> = {}
    try {
      const c = await this.request<{ layers: Array<{ name: { type: string }; config: { plugins?: Record<string, { enabled?: boolean }> } }> | null }>('config/read', { includeLayers: true })
      userPlugins = c.layers?.find((l) => l.name?.type === 'user')?.config?.plugins ?? {}
    } catch {
      /* older app-server: fall back to the reported state */
    }
    const reasons: Record<string, string> = { disabled_by_admin: 'Vom Admin gesperrt', plan_not_eligible: 'Nicht in deinem Plan', required_app_unavailable: 'Benötigte App fehlt' }
    const plugins: PluginEntry[] = []
    for (const m of r.marketplaces ?? []) {
      for (const pl of m.plugins) {
        if (!pl.installed && pl.installPolicy === 'NOT_AVAILABLE') continue
        plugins.push({
          provider: 'codex',
          id: pl.id,
          name: pl.interface?.displayName || pl.name,
          marketplace: m.interface?.displayName || m.name,
          description: pl.interface?.shortDescription ?? undefined,
          version: pl.localVersion ?? pl.version ?? undefined,
          installed: pl.installed,
          enabled: off.has(pl.id) ? pl.installed && userPlugins[pl.id]?.enabled !== false : pl.enabled,
          desktopOnly: CodexProvider.DESKTOP_ONLY.includes(pl.id),
          offInAgentDesk: off.has(pl.id),
          note: pl.disabledReason ? (reasons[pl.disabledReason] ?? pl.disabledReason) : undefined
        })
      }
    }
    plugins.sort((a, b) => Number(b.installed) - Number(a.installed) || a.name.localeCompare(b.name))
    const errors = (r.marketplaceLoadErrors ?? []).map((e) => `Marktplatz: ${typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : JSON.stringify(e)}`)
    return {
      provider: 'codex',
      plugins,
      marketplaces: (r.marketplaces ?? []).map((m) => ({ name: m.name, source: m.path ?? 'remote' })),
      errors,
      loadedAt: Date.now()
    }
  }

  async pluginAction(action: PluginAction, id: string): Promise<{ ok: boolean; message: string; appsNeedingAuth?: { name: string; installUrl: string | null }[] }> {
    await this.ensureServer()
    if (action === 'useInAgentDesk' || action === 'offInAgentDesk') {
      const cfg = loadConfig()
      const off = new Set(cfg.codexPluginsOff ?? CodexProvider.DESKTOP_ONLY)
      if (action === 'useInAgentDesk') off.delete(id)
      else off.add(id)
      cfg.codexPluginsOff = [...off]
      saveConfig(cfg)
      this.restartWhenIdle()
      return { ok: true, message: `${id} ist in Agent Desk ${action === 'useInAgentDesk' ? 'wieder aktiv' : 'ausgeschaltet'}. Die Codex-App ist davon nicht betroffen.` }
    }
    if (action === 'enable' || action === 'disable') {
      await this.request('config/value/write', { keyPath: `plugins."${id}".enabled`, value: action === 'enable', mergeStrategy: 'replace' })
      await this.reloadSkills()
      return { ok: true, message: `${id} ${action === 'enable' ? 'aktiviert' : 'deaktiviert'} (gilt auch für die Codex-App).` }
    }
    if (action === 'uninstall') {
      await this.request('plugin/uninstall', { pluginId: id })
      await this.reloadSkills()
      return { ok: true, message: `${id} entfernt.` }
    }
    if (action === 'install') {
      const r = await this.request<{ marketplaces: Array<{ name: string; path: string | null; plugins: Array<{ id: string; name: string }> }> }>('plugin/list', {})
      const m = r.marketplaces.find((x) => x.plugins.some((p) => p.id === id))
      const pl = m?.plugins.find((p) => p.id === id)
      if (!m || !pl) return { ok: false, message: `${id} wurde in keinem Marktplatz gefunden.` }
      const res = await this.request<{ appsNeedingAuth: Array<{ name: string; installUrl: string | null }> }>(
        'plugin/install',
        m.path ? { marketplacePath: m.path, pluginName: pl.name } : { remoteMarketplaceName: m.name, pluginName: pl.name }
      )
      await this.reloadSkills()
      const apps = res.appsNeedingAuth ?? []
      return { ok: true, message: apps.length ? `${id} installiert. Noch anmelden bei: ${apps.map((a) => a.name).join(', ')}` : `${id} installiert.`, appsNeedingAuth: apps }
    }
    return { ok: false, message: 'Updates kommen bei Codex über den Marktplatz (Aktualisieren).' }
  }

  async marketplaceAction(action: 'add' | 'remove' | 'update', target?: string): Promise<{ ok: boolean; message: string }> {
    await this.ensureServer()
    if (action === 'add') {
      const r = await this.request<{ marketplaceName: string; alreadyAdded: boolean }>('marketplace/add', { source: target })
      return { ok: true, message: r.alreadyAdded ? `Marktplatz ${r.marketplaceName} war schon vorhanden.` : `Marktplatz ${r.marketplaceName} hinzugefügt.` }
    }
    if (action === 'remove') {
      await this.request('marketplace/remove', { marketplaceName: target })
      await this.reloadSkills()
      return { ok: true, message: `Marktplatz ${target} entfernt.` }
    }
    await this.request('marketplace/upgrade', { marketplaceName: target ?? null })
    await this.reloadSkills()
    return { ok: true, message: target ? `Marktplatz ${target} aktualisiert.` : 'Marktplätze aktualisiert.' }
  }

  async commands(session: Session): Promise<SlashCommandInfo[]> {
    await this.ensureServer()
    const r = await this.request<{ data: Array<{ cwd?: string; skills?: Array<{ name: string; description: string; shortDescription: string | null; path: string | null; enabled: boolean }> }> }>('skills/list', { cwds: [session.cwd] })
    const out: SlashCommandInfo[] = []
    for (const entry of r.data ?? []) {
      for (const sk of entry.skills ?? []) {
        if (sk.enabled === false) continue
        out.push({ name: sk.name, description: sk.shortDescription || sk.description, path: sk.path ?? undefined })
      }
    }
    this.skillCache.set(session.id, out)
    return out
  }

  async prompt(session: Session, text: string, sink: SessionSink, attachments: Attachment[] = []): Promise<void> {
    const st = await this.ensureThread(session, sink)
    const threadId = this.bySession.get(session.id)!
    const done = new Promise<void>((resolve) => {
      st.resolveTurn = resolve
    })
    const input: unknown[] = []
    // "/skill-name rest" → skill input + text, when the name matches a known Codex skill.
    // Plugin skills are namespaced ("commit-convention:commit"), so the name may contain a colon.
    const m = text.match(/^\/([\w.:-]+)\s*([\s\S]*)$/)
    if (m && !this.skillCache.has(session.id)) await this.commands(session).catch(() => [])
    const skill = m ? this.skillCache.get(session.id)?.find((c) => c.name === m[1]) : undefined
    let body = text
    if (skill?.path) {
      input.push({ type: 'skill', name: skill.name, path: skill.path })
      body = m![2]
    }
    const files = attachments.filter((a) => !a.isImage)
    const images = attachments.filter((a) => a.isImage)
    if (files.length) body += `\n\nAngehängte Dateien (lokal lesbar):\n${files.map((f) => `- ${f.path}`).join('\n')}`
    // The model sees the images (localImage below); the paths let it use the files too (e.g. copy one into a design).
    if (images.length) body += `\n\nAngehängte Bilder, auch als Datei vorhanden:\n${images.map((f) => `- ${f.path}`).join('\n')}`
    if (body.trim()) input.push({ type: 'text', text: body, text_elements: [] })
    for (const a of attachments.filter((x) => x.isImage)) input.push({ type: 'localImage', path: a.path })
    try {
      await this.request('turn/start', {
        threadId,
        input,
        model: session.model || null,
        effort: session.effort || null,
        approvalPolicy: codexPolicy(session.permissionMode).approvalPolicy,
        sandboxPolicy: codexSandboxPolicy(session)
      })
    } catch (e) {
      st.resolveTurn = null
      sink.upsert({ kind: 'system', id: newId(), ts: Date.now(), level: 'error', text: `Codex-Fehler: ${(e as Error).message}` })
      return
    }
    await done
  }

  private modelCache: ModelOption[] | null = null
  private modelCacheAt = 0
  extraMcp?: (session: Session) => Promise<Record<string, McpSpec>>
  /** Passed as thread config, so they stay with that thread (unlike extraMcp, which goes to config.toml). */
  scopedMcp?: (session: Session) => Promise<Record<string, McpSpec>>

  /** The shared browser is registered globally in config.toml and reloaded (scopedMcp uses the thread's own config). */
  private browserGuide: string | null = null

  private async syncExtraMcp(session: Session): Promise<void> {
    if (!this.extraMcp) return
    const extra = await this.extraMcp(session)
    this.browserGuide = Object.keys(extra).length ? BROWSER_GUIDE : null
    for (const [name, spec] of Object.entries(extra)) {
      await this.request('config/value/write', { keyPath: `mcp_servers.${name}`, value: { command: spec.command, args: spec.args, env: spec.env, enabled: true }, mergeStrategy: 'replace' }).catch((e) => console.warn('[codex] mcp write failed', (e as Error).message))
    }
    if (Object.keys(extra).length) await this.request('config/mcpServer/reload', {}).catch(() => {})
  }
  private lastUsage: ProviderUsage | null = null
  onUsage: (u: ProviderUsage) => void = () => {}

  private snapshotToUsage(snap: { planType?: string | null; primary?: { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null } | null; secondary?: { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null } | null }): ProviderUsage {
    const win = (w: { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null } | null | undefined, fallback: string) =>
      w
        ? {
            label: w.windowDurationMins ? (w.windowDurationMins >= 1440 ? `${Math.round(w.windowDurationMins / 1440)}-Tage-Fenster` : `${Math.round(w.windowDurationMins / 60)}-Stunden-Fenster`) : fallback,
            usedPercent: Math.round(w.usedPercent),
            resetsAt: w.resetsAt ? w.resetsAt * 1000 : undefined,
            status: (w.usedPercent >= 100 ? 'rejected' : w.usedPercent >= 80 ? 'warning' : 'ok') as 'ok' | 'warning' | 'rejected'
          }
        : null
    const windows = [win(snap.primary, 'Kurzes Fenster'), win(snap.secondary, 'Langes Fenster')].filter((x): x is NonNullable<typeof x> => !!x)
    return { provider: 'codex', plan: snap.planType ?? undefined, windows, updatedAt: Date.now() }
  }

  async usage(): Promise<ProviderUsage> {
    await this.ensureServer()
    try {
      const r = await this.request<{ rateLimits: Parameters<CodexProvider['snapshotToUsage']>[0] }>('account/rateLimits/read', {})
      this.lastUsage = this.snapshotToUsage(r.rateLimits)
    } catch (e) {
      if (!this.lastUsage) return { provider: 'codex', windows: [], updatedAt: Date.now(), note: (e as Error).message }
    }
    return this.lastUsage!
  }

  async models(force = false): Promise<ModelOption[]> {
    if (!force && this.modelCache && Date.now() - this.modelCacheAt < 10 * 60_000) return this.modelCache
    this.modelCacheAt = Date.now()
    await this.ensureServer()
    const r: { data: Array<{ id: string; model: string; displayName: string; description: string; hidden: boolean; isDefault: boolean; supportedReasoningEfforts: { reasoningEffort: string }[]; defaultReasoningEffort: string }> } =
      await this.request('model/list', { limit: 100 })
    this.modelCache = [
      { id: '', label: 'Standard (Codex Einstellung)', efforts: [], isDefault: true },
      ...r.data
        .filter((m) => !m.hidden)
        .map((m) => ({
          id: m.model,
          label: m.displayName || m.model,
          description: m.description,
          efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
          defaultEffort: m.defaultReasoningEffort
        }))
    ]
    return this.modelCache
  }

  // ----------------------------------------------------------- history
  /** Threads recorded by Codex itself (CLI, VS Code, desktop app). */
  async listThreads(importedIds: Set<string>): Promise<ImportCandidate[]> {
    await this.ensureServer()
    const out: ImportCandidate[] = []
    let cursor: string | null = null
    for (let page = 0; page < 20; page++) {
      const r: { data: Array<{ id: string; name: string | null; preview: string; cwd: string; updatedAt: number; createdAt: number }>; nextCursor: string | null } =
        await this.request('thread/list', { limit: 100, cursor, useStateDbOnly: true })
      for (const t of r.data) {
        out.push({
          provider: 'codex',
          providerSessionId: t.id,
          title: t.name || t.preview.slice(0, 80) || t.id.slice(0, 8),
          cwd: t.cwd,
          updatedAt: (t.updatedAt || t.createdAt) * 1000,
          messageCount: 0,
          alreadyImported: importedIds.has(t.id)
        })
      }
      cursor = r.nextCursor
      if (!cursor) break
    }
    return out
  }

  /** Full transcript of a Codex thread converted to blocks. */
  async readThread(threadId: string): Promise<{ blocks: Block[]; cwd: string; title: string; model?: string }> {
    await this.ensureServer()
    const r: { thread: { cwd: string; name: string | null; preview: string; model: string | null; turns: Array<{ id: string; items: ThreadItem[]; startedAt: number | null }> } } =
      await this.request('thread/read', { threadId, includeTurns: true })
    const blocks: Block[] = []
    for (const turn of r.thread.turns) {
      const ts = (turn.startedAt ?? 0) * 1000 || Date.now()
      for (const item of turn.items) {
        if (item.type === 'userMessage') {
          const i = item as Extract<ThreadItem, { type: 'userMessage' }>
          const text = i.content.map((c) => c.text ?? '').join('\n')
          if (text.trim()) blocks.push({ kind: 'user', id: i.id, ts, text, rewindTo: turn.id })
        } else if (item.type === 'agentMessage') {
          const i = item as Extract<ThreadItem, { type: 'agentMessage' }>
          if (i.text.trim()) blocks.push({ kind: 'assistant', id: i.id, ts, text: i.text })
        } else if (item.type === 'reasoning') {
          const i = item as Extract<ThreadItem, { type: 'reasoning' }>
          const text = [...i.summary, ...i.content].join('\n')
          if (text.trim()) blocks.push({ kind: 'thinking', id: i.id, ts, text })
        } else {
          const b = this.toolBlockFromItem(item, ts)
          if (b) blocks.push(b)
        }
      }
    }
    return { blocks, cwd: r.thread.cwd, title: r.thread.name || r.thread.preview.slice(0, 80), model: r.thread.model ?? undefined }
  }

  async fork(session: Session): Promise<string | null> {
    if (!session.providerSessionId) return null
    await this.ensureServer()
    const r = await this.request<{ thread: { id: string } }>('thread/fork', {
      threadId: session.providerSessionId,
      cwd: session.cwd,
      ...codexPolicy(session.permissionMode),
      excludeTurns: true
    })
    return r.thread.id
  }

  async mcpServers(): Promise<McpServerEntry[]> {
    await this.ensureServer()
    const r = await this.request<{ data: Array<{ name: string; runtimeStatus: string | null; serverInfo: { name?: string; version?: string } | null; tools: Record<string, unknown>; toolsError: string | null; authStatus: string }> }>('mcpServerStatus/list', { cursor: null, limit: 100 })
    return r.data.map((m) => {
      const rs = m.runtimeStatus ?? ''
      const status: McpServerEntry['status'] =
        rs === 'connected' ? 'connected' : rs === 'failed' || rs === 'cancelled' || m.toolsError ? 'failed' : rs === 'disabled' ? 'disabled' : rs === 'authenticationRequired' || m.authStatus === 'notLoggedIn' ? 'needs-auth' : rs === 'starting' || rs === 'notStarted' ? 'pending' : 'unknown'
      return { provider: 'codex', name: m.name, status, source: '~/.codex/config.toml', tools: Object.keys(m.tools ?? {}).length, detail: m.toolsError ?? (m.serverInfo?.name ? `${m.serverInfo.name} ${m.serverInfo.version ?? ''}`.trim() : m.runtimeStatus ?? undefined) }
    })
  }

  async mcpAction(name: string, action: 'reconnect' | 'enable' | 'disable' | 'reload'): Promise<void> {
    await this.ensureServer()
    if (action === 'enable' || action === 'disable') {
      await this.request('config/value/write', { keyPath: `mcp_servers.${name}.enabled`, value: action === 'enable', mergeStrategy: 'replace' })
    }
    await this.request('config/mcpServer/reload', {})
  }

  async stopTask(): Promise<void> {
    /* Codex runs commands inside the turn; use interrupt instead. */
  }

  /** `thread/revert` drops the turn with this id and everything after it. */
  async rewind(session: Session, rewindTo: string | undefined, droppedUserTurns: number): Promise<boolean> {
    if (!session.providerSessionId) return true
    const dummySink: SessionSink = { upsert: () => {}, delta: () => {}, patch: () => {}, remove: () => {}, askApproval: async () => 'deny', markTurn: () => {}, askQuestion: async () => null }
    await this.ensureThread(session, dummySink)
    const threadId = this.bySession.get(session.id)!
    const errors: string[] = []
    // 1. Marker from the user message (turn id).
    if (rewindTo) {
      try {
        await this.request('thread/revert', { threadId, beforeTurnId: rewindTo })
        return true
      } catch (e) {
        errors.push(`revert: ${(e as Error).message}`)
      }
    }
    // 2. Count-based: the N-th user message from the end is the N-th turn from the end.
    try {
      const r = await this.request<{ data: Array<{ id: string }> }>('thread/turns/list', { threadId, sortDirection: 'desc', limit: Math.max(1, droppedUserTurns) })
      const id = r.data[r.data.length - 1]?.id
      if (id) {
        await this.request('thread/revert', { threadId, beforeTurnId: id })
        return true
      }
      errors.push('turns/list: keine Turns')
    } catch (e) {
      errors.push(`turns/list: ${(e as Error).message}`)
    }
    // 3. Legacy rollback.
    try {
      await this.request('thread/rollback', { threadId, numTurns: Math.max(1, droppedUserTurns) })
      return true
    } catch (e) {
      errors.push(`rollback: ${(e as Error).message}`)
    }
    throw new Error(errors.join(' · '))
  }

  async interrupt(sessionId: string): Promise<void> {
    const threadId = this.bySession.get(sessionId)
    const st = threadId ? this.threads.get(threadId) : undefined
    if (!threadId || !st?.turnId) return
    try {
      await this.request('turn/interrupt', { threadId, turnId: st.turnId })
    } catch (e) {
      console.warn('[codex] interrupt failed', e)
    }
  }

  dispose(sessionId: string): void {
    const threadId = this.bySession.get(sessionId)
    if (!threadId) return
    this.threads.get(threadId)?.resolveTurn?.()
    this.threads.delete(threadId)
    this.bySession.delete(sessionId)
  }

  async shutdown(): Promise<void> {
    this.proc?.kill()
    this.proc = null
  }
}
