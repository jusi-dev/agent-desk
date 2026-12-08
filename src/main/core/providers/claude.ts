import { query, type ModelInfo, type Options, type Query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { BROWSER_GUIDE, type Attachment, type Block, type ModelOption, type ProviderStatus, type ProviderUsage, type Session, type SlashCommandInfo, type TaskInfo, type UsageWindow, type McpServerEntry } from '@shared/protocol'
import { type AgentProvider, type McpSpec, type SessionSink, ResumeFailedError, newId } from './types'
import { findBin } from '../env'
import { accountLabel, configDirFor, envForAccount, readOAuth } from '../accounts'
import { neutralCwd } from '../plugins'

const exec = promisify(execFile)

interface ClaudeOAuth {
  accessToken: string
  expiresAt?: number
  subscriptionType?: string
  rateLimitTier?: string
}

/** Read-only access to the stored Claude Code login, used solely to query the user's own usage. */
async function readClaudeOAuth(accountId?: string): Promise<ClaudeOAuth | null> {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN && (!accountId || accountId === 'default')) return { accessToken: process.env.CLAUDE_CODE_OAUTH_TOKEN }
  return readOAuth(configDirFor(accountId))
}

async function hasClaudeCredentials(): Promise<boolean> {
  return !!(await readClaudeOAuth()) || !!process.env.ANTHROPIC_API_KEY
}

function summarizeToolInput(name: string, input: Record<string, unknown>): string {
  const s = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
  switch (name) {
    case 'Bash':
      return s(input.command ?? '')
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return s(input.file_path ?? input.notebook_path ?? '')
    case 'Glob':
    case 'Grep':
      return `${s(input.pattern ?? '')}${input.path ? `  in ${s(input.path)}` : ''}`
    case 'WebFetch':
      return s(input.url ?? '')
    case 'WebSearch':
      return s(input.query ?? '')
    case 'Agent':
    case 'Task':
      return s(input.description ?? input.prompt ?? '')
    case 'AskUserQuestion':
      return (input.questions as { question: string }[] | undefined)?.map((q) => q.question).join(' / ') ?? ''
    default: {
      const j = JSON.stringify(input)
      return j.length > 160 ? j.slice(0, 160) + '…' : j
    }
  }
}

/** Long tool output keeps its start and, more importantly for commands, its end (where errors land). */
function clip(text: string, max = 20000): string {
  if (text.length <= max) return text
  const head = Math.round(max * 0.25)
  return `${text.slice(0, head)}\n\n… ${(text.length - max).toLocaleString('de-CH')} Zeichen ausgelassen …\n\n${text.slice(-(max - head))}`
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : ''))
      .join('\n')
  }
  return content == null ? '' : JSON.stringify(content)
}

/** A pushable async iterable: the SDK reads user messages from it for the lifetime of the process. */
class Inbox implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = []
  private waiting: ((m: IteratorResult<SDKUserMessage>) => void) | null = null
  private closed = false
  push(m: SDKUserMessage): void {
    if (this.waiting) {
      const w = this.waiting
      this.waiting = null
      w({ value: m, done: false })
    } else this.queue.push(m)
  }
  close(): void {
    this.closed = true
    this.waiting?.({ value: undefined as unknown as SDKUserMessage, done: true })
    this.waiting = null
  }
  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () =>
        new Promise<IteratorResult<SDKUserMessage>>((resolve) => {
          if (this.queue.length) resolve({ value: this.queue.shift()!, done: false })
          else if (this.closed) resolve({ value: undefined as unknown as SDKUserMessage, done: true })
          else this.waiting = resolve
        })
    }
  }
}

/** One long-lived Claude Code process per session so background tasks and state survive between turns. */
interface Live {
  q: Query
  inbox: Inbox
  abort: AbortController
  sink: SessionSink
  /** Resolves when the current turn's result arrives. */
  turnDone: (() => void) | null
  turnActive: boolean
  textBlock: Extract<Block, { kind: 'assistant' }> | null
  thinkBlock: Extract<Block, { kind: 'thinking' }> | null
  /** Content block index of thinkBlock in the current message (to end it on content_block_stop). */
  thinkIndex: number
  tools: Map<string, Extract<Block, { kind: 'tool' }>>
  tasks: Map<string, string> // taskId -> block id
  taskInfo: Map<string, TaskInfo>
  lastAssistantUuid?: string
  pumping: Promise<void>
  /** Set when Claude Code could not resume the stored session (missing original cwd, unknown id, crash on launch). */
  resumeFailed?: string
  /** Plugins changed while a turn was running: reload once it ends. */
  reloadPending?: boolean
  /** Claude account this process runs under ('default' = ~/.claude). */
  accountId: string
}

const toCommandInfo = (c: { name: string; description: string; argumentHint?: string }): SlashCommandInfo => ({ name: c.name, description: c.description ?? '', hint: c.argumentHint || undefined })

const RESUME_FAILURE = /does not exist|No conversation found|session_crash|failed to launch|not found with session/i

export class ClaudeProvider implements AgentProvider {
  readonly id = 'claude' as const
  private live = new Map<string, Live>()
  extraMcp?: (session: Session) => Promise<Record<string, McpSpec>>
  scopedMcp?: (session: Session) => Promise<Record<string, McpSpec>>
  /** Rate-limit windows from the CLI's own events, per account: the fallback when the usage endpoint fails. */
  private usageEvents = new Map<string, { at: number; windows: Map<string, UsageWindow> }>()
  private usageCache = new Map<string, { at: number; usage: ProviderUsage }>()
  onUsage: (u: ProviderUsage) => void = () => {}

  private executable(): string | undefined {
    return findBin('claude', process.env.AGENT_DESK_CLAUDE_BIN) ?? undefined
  }

  private modelCache = new Map<string, { at: number; list: ModelOption[] }>()
  private modelLoads = new Map<string, Promise<ModelOption[]>>()

  /** Models as Claude Code offers them to this account right now (same list as its /model picker). */
  async models(force = false, accountId = 'default'): Promise<ModelOption[]> {
    const cached = this.modelCache.get(accountId)
    if (!force && cached && Date.now() - cached.at < 10 * 60_000) return cached.list
    let load = this.modelLoads.get(accountId)
    if (!load) {
      load = this.loadModels(accountId).finally(() => this.modelLoads.delete(accountId))
      this.modelLoads.set(accountId, load)
    }
    return load
  }

  /**
   * Asks a short-lived process: a running session answers with the list from when it started
   * (the SDK caches it at initialisation), and it may belong to another account.
   */
  private async loadModels(accountId: string): Promise<ModelOption[]> {
    const fallbackEfforts = ['low', 'medium', 'high', 'xhigh', 'max']
    const inbox = new Inbox()
    const abort = new AbortController()
    const q = query({
      prompt: inbox,
      options: {
        cwd: neutralCwd(),
        settingSources: ['user'],
        pathToClaudeCodeExecutable: this.executable(),
        abortController: abort,
        env: { ...envForAccount(accountId === 'default' ? undefined : accountId) }
      }
    })
    try {
      const raw = await Promise.race([q.supportedModels(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 20000))])
      const efforts = (m: ModelInfo): string[] => (m.supportsEffort === false ? [] : m.supportedEffortLevels?.length ? m.supportedEffortLevels : fallbackEfforts)
      // The default row is called "Default"; name it after the model it resolves to instead.
      const defaultName = (m: ModelInfo): string =>
        raw.find((x) => x.value !== 'default' && x.resolvedModel && x.resolvedModel === m.resolvedModel)?.displayName ?? m.resolvedModel ?? m.displayName.replace(/\s*\(recommended\)/i, '')
      const list: ModelOption[] = raw.map((m) => ({
        id: m.value === 'default' ? '' : m.value,
        label: m.value === 'default' ? `Standard (${defaultName(m)})` : m.displayName,
        description: m.value === 'default' ? undefined : m.resolvedModel && m.resolvedModel !== m.value ? m.resolvedModel : undefined,
        resolved: m.resolvedModel,
        efforts: efforts(m),
        isDefault: m.value === 'default'
      }))
      if (!list.some((m) => m.isDefault)) list.unshift({ id: '', label: 'Standard (Claude Code Einstellung)', efforts: fallbackEfforts, isDefault: true })
      this.modelCache.set(accountId, { at: Date.now(), list })
      return list
    } catch (e) {
      console.warn('[claude] supportedModels failed', (e as Error).message)
      return this.modelCache.get(accountId)?.list ?? [{ id: '', label: 'Standard (Claude Code Einstellung)', efforts: fallbackEfforts, isDefault: true }]
    } finally {
      inbox.close()
      q.close()
      abort.abort()
    }
  }

  async usage(force = false, accountId = 'default'): Promise<ProviderUsage> {
    const cached = this.usageCache.get(accountId)
    if (!force && cached && Date.now() - cached.at < 60_000) return cached.usage
    const label = accountLabel(accountId)
    const events = this.usageEvents.get(accountId)
    const fallback = (note: string): ProviderUsage => ({
      provider: 'claude',
      accountId,
      accountLabel: label,
      windows: events ? [...events.windows.values()] : [],
      updatedAt: events?.at || Date.now(),
      note: events?.windows.size ? undefined : note
    })
    const creds = await readClaudeOAuth(accountId)
    if (!creds) return fallback('Kein OAuth-Login gefunden. Nach dem ersten Prompt werden Rate-Limit-Events angezeigt.')
    if (creds.expiresAt && creds.expiresAt < Date.now()) return fallback('OAuth-Token abgelaufen; ein Prompt in Claude Code erneuert es.')
    try {
      const r = await fetch('https://api.anthropic.com/api/oauth/usage', {
        headers: { Authorization: `Bearer ${creds.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20' },
        signal: AbortSignal.timeout(8000)
      })
      if (!r.ok) return fallback(`Usage-Endpoint antwortete mit ${r.status}`)
      const j = (await r.json()) as {
        limits?: Array<{ kind: string; percent: number; severity: string; resets_at: string | null; scope: { model?: { display_name?: string | null } | null } | null }>
        five_hour?: { utilization: number; resets_at: string | null } | null
        seven_day?: { utilization: number; resets_at: string | null } | null
      }
      const status = (sev: string, pct: number): UsageWindow['status'] => (sev === 'critical' || pct >= 100 ? 'rejected' : sev === 'warning' || pct >= 80 ? 'warning' : 'ok')
      const windows: UsageWindow[] = []
      if (j.limits?.length) {
        for (const l of j.limits) {
          const scope = l.scope?.model?.display_name
          const label = l.kind === 'session' ? '5-Stunden-Fenster' : l.kind === 'weekly_all' ? 'Wöchentlich (alle Modelle)' : scope ? `Wöchentlich (${scope})` : l.kind
          windows.push({ label, usedPercent: Math.round(l.percent), resetsAt: l.resets_at ? Date.parse(l.resets_at) : undefined, status: status(l.severity, l.percent) })
        }
      } else {
        if (j.five_hour) windows.push({ label: '5-Stunden-Fenster', usedPercent: Math.round(j.five_hour.utilization), resetsAt: j.five_hour.resets_at ? Date.parse(j.five_hour.resets_at) : undefined, status: status('normal', j.five_hour.utilization) })
        if (j.seven_day) windows.push({ label: 'Wöchentlich', usedPercent: Math.round(j.seven_day.utilization), resetsAt: j.seven_day.resets_at ? Date.parse(j.seven_day.resets_at) : undefined, status: status('normal', j.seven_day.utilization) })
      }
      const usage: ProviderUsage = {
        provider: 'claude',
        accountId,
        accountLabel: label,
        plan: creds.subscriptionType ? `${creds.subscriptionType}${creds.rateLimitTier?.includes('20x') ? ' 20x' : creds.rateLimitTier?.includes('5x') ? ' 5x' : ''}` : undefined,
        windows,
        updatedAt: Date.now()
      }
      this.usageCache.set(accountId, { at: Date.now(), usage })
      return usage
    } catch (e) {
      return fallback(`Usage-Abfrage fehlgeschlagen: ${(e as Error).message}`)
    }
  }

  async status(): Promise<ProviderStatus> {
    const hasCreds = await hasClaudeCredentials()
    const bin = this.executable()
    return {
      provider: 'claude',
      available: true,
      loggedIn: hasCreds ? true : null,
      detail: !bin ? 'claude CLI nicht gefunden, nutze SDK-Binary (Login evtl. nötig)' : hasCreds ? `Angemeldet · ${bin}` : 'Nicht angemeldet: im Terminal `claude` starten und /login ausführen'
    }
  }

  // ------------------------------------------------------------- lifecycle
  private async start(session: Session, sink: SessionSink): Promise<Live> {
    const extra = this.extraMcp ? await this.extraMcp(session) : {}
    const servers = { ...extra, ...(this.scopedMcp ? await this.scopedMcp(session) : {}) }
    const abort = new AbortController()
    const inbox = new Inbox()
    const live: Live = {
      q: null as unknown as Query,
      inbox,
      abort,
      sink,
      turnDone: null,
      turnActive: false,
      textBlock: null,
      thinkBlock: null,
      thinkIndex: -1,
      tools: new Map(),
      tasks: new Map(),
      taskInfo: new Map(),
      pumping: Promise.resolve(),
      accountId: session.accountId ?? 'default'
    }
    const options: Options = {
      cwd: session.cwd,
      pathToClaudeCodeExecutable: this.executable(),
      abortController: abort,
      includePartialMessages: true,
      permissionMode: (session.permissionMode as Options['permissionMode']) || 'default',
      allowDangerouslySkipPermissions: session.permissionMode === 'bypassPermissions' ? true : undefined,
      resume: session.providerSessionId,
      // Both only work together with resume; without it the CLI exits ("--resume-session-at requires --resume").
      forkSession: session.providerSessionId && session.pendingFork ? true : undefined,
      resumeSessionAt: (session.providerSessionId && session.resumeAt) || undefined,
      model: session.model || undefined,
      effort: (session.effort as Options['effort']) || undefined,
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code', append: Object.keys(extra).length ? BROWSER_GUIDE : undefined },
      env: { ...envForAccount(session.accountId), CLAUDE_CODE_ENABLE_ASK_USER_QUESTION_TOOL: '1' },
      mcpServers: Object.keys(servers).length ? Object.fromEntries(Object.entries(servers).map(([k, v]) => [k, { type: 'stdio' as const, command: v.command, args: v.args, env: v.env }])) : undefined,
      canUseTool: async (toolName, input, { signal }) => {
        if (signal.aborted) return { behavior: 'deny', message: 'interrupted' }
        if (toolName === 'AskUserQuestion') {
          const questions = ((input.questions as Extract<Block, { kind: 'question' }>['questions']) ?? []).map((q) => ({
            question: q.question,
            header: q.header,
            multiSelect: q.multiSelect,
            options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description }))
          }))
          const answers = await live.sink.askQuestion({ requestId: newId(), questions })
          if (!answers) return { behavior: 'deny', message: 'Der Benutzer hat die Frage abgebrochen.' }
          return { behavior: 'allow', updatedInput: { ...input, answers } }
        }
        const decision = await live.sink.askApproval({ requestId: newId(), title: `${toolName} ausführen?`, detail: summarizeToolInput(toolName, input), canAllowSession: true })
        if (decision === 'deny') return { behavior: 'deny', message: 'Der Benutzer hat diese Aktion abgelehnt.' }
        if (decision === 'allow_session') {
          const rule = toolName === 'Bash' && typeof input.command === 'string' ? { toolName, ruleContent: `${String(input.command).split(' ')[0]}:*` } : { toolName }
          return { behavior: 'allow', updatedInput: input, updatedPermissions: [{ type: 'addRules', rules: [rule], behavior: 'allow', destination: 'session' }] }
        }
        return { behavior: 'allow', updatedInput: input }
      }
    }
    live.q = query({ prompt: inbox, options })
    live.pumping = this.pump(session.id, live)
    this.live.set(session.id, live)
    return live
  }

  private publishTasks(live: Live): void {
    live.sink.patch({ tasks: Object.fromEntries(live.taskInfo) })
  }

  private addActivity(live: Live, parentToolUseId: string, text: string): void {
    const parent = live.tools.get(parentToolUseId)
    if (!parent) return
    const activity = [...(parent.activity ?? []), { ts: Date.now(), text: text.slice(0, 300) }].slice(-200)
    const next = { ...parent, activity }
    live.tools.set(parentToolUseId, next)
    live.sink.upsert(next)
    const task = [...live.taskInfo.values()].find((t) => t.blockId === parentToolUseId)
    if (task) {
      task.lastTool = text.split(':')[0].slice(0, 40)
      this.publishTasks(live)
    }
  }

  private finishStreaming(live: Live): void {
    if (live.textBlock?.streaming) live.sink.upsert({ ...live.textBlock, streaming: false })
    this.finishThinking(live)
    live.textBlock = null
  }

  /**
   * Ends the current reasoning step. Claude often sends a step without text (only its signature) right before
   * the one with the text: that one shows "Denkt nach…" while it runs and is dropped afterwards.
   */
  private finishThinking(live: Live): void {
    const b = live.thinkBlock
    live.thinkBlock = null
    live.thinkIndex = -1
    if (!b) return
    if (!b.text.trim()) live.sink.remove(b.id)
    else if (b.streaming) live.sink.upsert({ ...b, streaming: false })
  }

  /** Reads the SDK stream for the whole process lifetime. */
  private async pump(sessionId: string, live: Live): Promise<void> {
    const sink = () => live.sink
    try {
      for await (const msg of live.q as AsyncIterable<SDKMessage>) {
        switch (msg.type) {
          case 'system': {
            if (msg.subtype === 'init') {
              sink().patch({ providerSessionId: msg.session_id, pendingFork: undefined, resumeAt: undefined })
            } else if (msg.subtype === 'permission_denied') {
              sink().upsert({ kind: 'system', id: newId(), ts: Date.now(), level: 'warn', text: msg.message })
            } else if (msg.subtype === 'task_started') {
              const id = live.tasks.get(msg.task_id) ?? msg.tool_use_id ?? newId()
              live.tasks.set(msg.task_id, id)
              const existing = live.tools.get(id)
              const b: Extract<Block, { kind: 'tool' }> = {
                kind: 'tool',
                id,
                ts: existing?.ts ?? Date.now(),
                name: existing?.name ?? (msg.task_type === 'shell' ? 'Bash' : 'Task'),
                title: existing?.title ?? msg.description,
                input: existing?.input,
                status: 'running',
                taskId: msg.task_id,
                background: msg.is_backgrounded ?? true
              }
              live.tools.set(id, b)
              sink().upsert(b)
              const isAgent = !!msg.subagent_type || /agent|workflow|skill/i.test(msg.task_type ?? '')
              live.taskInfo.set(msg.task_id, {
                id: msg.task_id,
                description: msg.description,
                kind: isAgent ? 'subagent' : 'background',
                status: 'running',
                startedAt: Date.now(),
                blockId: id
              })
              this.publishTasks(live)
            } else if (msg.subtype === 'task_progress') {
              const t = live.taskInfo.get(msg.task_id)
              if (t) {
                t.lastTool = msg.last_tool_name ?? t.lastTool
                t.summary = msg.summary ?? t.summary
                t.tokens = msg.usage?.total_tokens
                t.toolUses = msg.usage?.tool_uses
                if (msg.subagent_type) t.kind = 'subagent'
                this.publishTasks(live)
              }
            } else if (msg.subtype === 'task_updated') {
              const t = live.taskInfo.get(msg.task_id)
              if (t) {
                if (msg.patch.description) t.description = msg.patch.description
                if (msg.patch.status === 'completed') t.status = 'completed'
                else if (msg.patch.status === 'failed') t.status = 'failed'
                else if (msg.patch.status === 'killed') t.status = 'stopped'
                if (msg.patch.error) t.summary = msg.patch.error
                if (t.status !== 'running') t.endedAt = Date.now()
                this.publishTasks(live)
              }
            } else if (msg.subtype === 'task_notification') {
              const t = live.taskInfo.get(msg.task_id)
              if (t) {
                t.status = msg.status
                t.summary = msg.summary || t.summary
                t.endedAt = Date.now()
                this.publishTasks(live)
              }
              const id = live.tasks.get(msg.task_id) ?? msg.tool_use_id
              const b = id ? live.tools.get(id) : undefined
              if (b) {
                const done = { ...b, status: msg.status === 'completed' ? ('done' as const) : ('error' as const), output: msg.summary || b.output, background: false }
                live.tools.set(b.id, done)
                sink().upsert(done)
              } else {
                sink().upsert({ kind: 'system', id: newId(), ts: Date.now(), level: msg.status === 'completed' ? 'info' : 'warn', text: `Hintergrund-Task ${msg.status}: ${msg.summary}` })
              }
              live.tasks.delete(msg.task_id)
            }
            break
          }
          case 'stream_event': {
            if (msg.parent_tool_use_id) break // sub-agent streaming is summarised via 'assistant' below
            const ev = msg.event
            if (ev.type === 'content_block_start') {
              const cb = ev.content_block
              if (cb.type === 'text') {
                live.textBlock = { kind: 'assistant', id: newId(), ts: Date.now(), text: '', streaming: true }
                sink().upsert(live.textBlock)
              } else if (cb.type === 'thinking') {
                this.finishThinking(live)
                live.thinkBlock = { kind: 'thinking', id: newId(), ts: Date.now(), text: '', streaming: true }
                live.thinkIndex = ev.index
                sink().upsert(live.thinkBlock)
              }
            } else if (ev.type === 'content_block_delta') {
              const d = ev.delta
              if (d.type === 'text_delta' && live.textBlock) {
                live.textBlock.text += d.text
                sink().delta(live.textBlock.id, d.text)
              } else if (d.type === 'thinking_delta' && live.thinkBlock) {
                live.thinkBlock.text += d.thinking
                sink().delta(live.thinkBlock.id, d.thinking)
              }
            } else if (ev.type === 'content_block_stop' && ev.index === live.thinkIndex) {
              this.finishThinking(live)
            } else if (ev.type === 'message_stop') {
              this.finishStreaming(live)
            }
            break
          }
          case 'assistant': {
            if (msg.parent_tool_use_id) {
              for (const c of msg.message.content) {
                if (c.type === 'tool_use') this.addActivity(live, msg.parent_tool_use_id, `${c.name}: ${summarizeToolInput(c.name, (c.input ?? {}) as Record<string, unknown>)}`)
                else if (c.type === 'text' && c.text.trim()) this.addActivity(live, msg.parent_tool_use_id, `Text: ${c.text.trim().replace(/\s+/g, ' ')}`)
              }
              break
            }
            live.lastAssistantUuid = msg.uuid
            for (const c of msg.message.content) {
              if (c.type === 'tool_use') {
                const input = (c.input ?? {}) as Record<string, unknown>
                const b: Extract<Block, { kind: 'tool' }> = {
                  kind: 'tool',
                  id: c.id,
                  ts: Date.now(),
                  name: c.name,
                  title: summarizeToolInput(c.name, input),
                  input: c.input,
                  status: 'running',
                  background: c.name === 'Bash' && input.run_in_background === true
                }
                live.tools.set(c.id, b)
                sink().upsert(b)
              }
            }
            if (msg.error) sink().upsert({ kind: 'system', id: newId(), ts: Date.now(), level: 'error', text: `Claude: ${msg.error}` })
            this.finishStreaming(live)
            break
          }
          case 'user': {
            if (msg.parent_tool_use_id) break
            const content = msg.message.content
            if (Array.isArray(content)) {
              for (const c of content) {
                if (c.type === 'tool_result') {
                  const b = live.tools.get(c.tool_use_id)
                  if (b) {
                    const out = toolResultText(c.content)
                    const bg = b.background && /background|task id|läuft im hintergrund/i.test(out)
                    const done: typeof b = { ...b, output: clip(out), status: c.is_error ? 'error' : bg ? 'running' : 'done' }
                    live.tools.set(c.tool_use_id, done)
                    sink().upsert(done)
                  }
                }
              }
            }
            break
          }
          case 'rate_limit_event': {
            const info = msg.rate_limit_info
            const key = info.rateLimitType ?? 'session'
            let events = this.usageEvents.get(live.accountId)
            if (!events) this.usageEvents.set(live.accountId, (events = { at: 0, windows: new Map() }))
            events.windows.set(key, {
              label: key === 'five_hour' ? '5-Stunden-Fenster' : key === 'seven_day' ? '7-Tage-Fenster' : key,
              usedPercent: Math.round((info.utilization ?? 0) * 100),
              resetsAt: info.resetsAt ? info.resetsAt * 1000 : undefined,
              status: info.status === 'rejected' ? 'rejected' : info.status === 'allowed_warning' ? 'warning' : 'ok'
            })
            events.at = Date.now()
            // Refresh the account this process runs under (not the default one), at most every 10 s.
            if (Date.now() - (this.usageCache.get(live.accountId)?.at ?? 0) > 10_000) void this.usage(true, live.accountId).then((u) => this.onUsage(u))
            break
          }
          case 'result': {
            this.finishStreaming(live)
            const usage = msg.usage
            // result.usage sums every API call of the turn, so ask the CLI for the real context size instead.
            void live.q
              .getContextUsage({ detail: 'summary' })
              .then((c) => sink().patch({ context: { used: c.totalTokens, window: c.maxTokens, updatedAt: Date.now() } }))
              .catch(() => {
                const mu = Object.values(msg.modelUsage ?? {})[0]
                if (usage) sink().patch({ context: { used: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0), window: mu?.contextWindow ?? 200000, updatedAt: Date.now() } })
              })
            const errText = msg.subtype === 'success' ? '' : msg.errors?.join('\n') || msg.subtype
            if (msg.is_error && RESUME_FAILURE.test(errText)) live.resumeFailed = errText
            sink().upsert({
              kind: 'result',
              id: newId(),
              ts: Date.now(),
              ok: !msg.is_error,
              text: msg.subtype === 'success' ? undefined : errText,
              durationMs: msg.duration_ms,
              costUsd: msg.total_cost_usd,
              inputTokens: usage?.input_tokens,
              outputTokens: usage?.output_tokens
            })
            if (live.lastAssistantUuid) sink().patch({ providerCheckpoint: live.lastAssistantUuid })
            if (live.reloadPending) {
              live.reloadPending = false
              void live.q.reloadPlugins().then((r) => this.onCommands(sessionId, r.commands.map(toCommandInfo))).catch(() => undefined)
            }
            live.turnActive = false
            live.turnDone?.()
            live.turnDone = null
            break
          }
          default:
            break
        }
      }
    } catch (e) {
      const msg = (e as Error).message
      if (RESUME_FAILURE.test(msg)) live.resumeFailed = msg
      else if (!live.abort.signal.aborted) sink().upsert({ kind: 'system', id: newId(), ts: Date.now(), level: 'error', text: `Claude-Fehler: ${msg}` })
    } finally {
      this.finishStreaming(live)
      live.turnActive = false
      live.turnDone?.()
      live.turnDone = null
      if (this.live.get(sessionId) === live) this.live.delete(sessionId)
    }
  }

  // ---------------------------------------------------------------- public
  async prompt(session: Session, text: string, sink: SessionSink, attachments: Attachment[] = []): Promise<void> {
    let live = this.live.get(session.id)
    if (!live) live = await this.start(session, sink)
    else live.sink = sink
    live.turnActive = true
    const done = new Promise<void>((resolve) => {
      live!.turnDone = resolve
    })
    type Part = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string } }
    const parts: Part[] = []
    const files = attachments.filter((a) => !a.isImage)
    const images = attachments.filter((a) => a.isImage)
    let body = text
    if (files.length) body += `\n\nAngehängte Dateien (lokal lesbar):\n${files.map((f) => `- ${f.path}`).join('\n')}`
    // The model sees the images below; the paths let it use the files too (e.g. copy one into a design).
    if (images.length) body += `\n\nAngehängte Bilder, auch als Datei vorhanden:\n${images.map((f) => `- ${f.path}`).join('\n')}`
    if (body.trim()) parts.push({ type: 'text', text: body })
    for (const a of attachments.filter((x) => x.isImage)) {
      try {
        const data = readFileSync(a.path).toString('base64')
        const mt = (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(a.mime) ? a.mime : 'image/png') as 'image/png'
        parts.push({ type: 'image', source: { type: 'base64', media_type: mt, data } })
      } catch {
        parts.push({ type: 'text', text: `(Bild ${a.name} konnte nicht gelesen werden)` })
      }
    }
    live.inbox.push({ type: 'user', message: { role: 'user', content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts }, parent_tool_use_id: null })
    await done
    if (live.resumeFailed) {
      const reason = live.resumeFailed
      this.dispose(session.id)
      throw new ResumeFailedError(reason)
    }
  }

  /** Slash commands and skills as Claude Code reports them for this project. */
  async commands(session: Session, sink: SessionSink): Promise<SlashCommandInfo[]> {
    let live = this.live.get(session.id)
    if (!live) live = await this.start(session, sink)
    const list = await live.q.supportedCommands()
    return list.map(toCommandInfo)
  }

  /** Called with a session's fresh command list after a delayed plugin reload. */
  onCommands: (sessionId: string, commands: SlashCommandInfo[]) => void = () => {}

  /**
   * Re-reads plugins in every running session after installs or removals. Idle sessions reload
   * now and return their new command lists; busy ones reload when their turn ends.
   */
  async reloadPlugins(accountIds?: string[]): Promise<Record<string, SlashCommandInfo[]>> {
    const out: Record<string, SlashCommandInfo[]> = {}
    for (const [sessionId, live] of this.live) {
      if (accountIds && !accountIds.includes(live.accountId)) continue
      if (live.turnActive) {
        live.reloadPending = true
        continue
      }
      try {
        const r = await live.q.reloadPlugins()
        out[sessionId] = r.commands.map(toCommandInfo)
      } catch (e) {
        console.warn('[claude] reloadPlugins failed', (e as Error).message)
      }
    }
    return out
  }

  async interrupt(sessionId: string): Promise<void> {
    const live = this.live.get(sessionId)
    if (!live) return
    try {
      await live.q.interrupt()
    } catch {
      live.abort.abort()
    }
  }

  /** Configured servers from ~/.claude.json (global + per project) and <cwd>/.mcp.json, status from a live process. */
  async mcpServers(sessionId?: string): Promise<McpServerEntry[]> {
    const out = new Map<string, McpServerEntry>()
    const add = (name: string, cfg: Record<string, unknown>, source: string) => {
      const command = typeof cfg.command === 'string' ? [cfg.command, ...((cfg.args as string[]) ?? [])].join(' ') : typeof cfg.url === 'string' ? cfg.url : undefined
      out.set(name, { provider: 'claude', name, status: 'unknown', source, command })
    }
    const home = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
    try {
      const j = JSON.parse(readFileSync(join(homedir(), '.claude.json'), 'utf8')) as { mcpServers?: Record<string, Record<string, unknown>>; projects?: Record<string, { mcpServers?: Record<string, Record<string, unknown>> }> }
      for (const [n, c] of Object.entries(j.mcpServers ?? {})) add(n, c, 'global (~/.claude.json)')
      const live = sessionId ? this.live.get(sessionId) : undefined
      const cwd = live ? undefined : undefined
      void cwd
      for (const [proj, p] of Object.entries(j.projects ?? {})) for (const [n, c] of Object.entries(p.mcpServers ?? {})) if (!out.has(n)) add(n, c, `Projekt ${proj}`)
    } catch {
      /* no ~/.claude.json */
    }
    for (const f of [join(home, 'settings.json'), join(home, 'settings.local.json')]) {
      try {
        const j = JSON.parse(readFileSync(f, 'utf8')) as { mcpServers?: Record<string, Record<string, unknown>> }
        for (const [n, c] of Object.entries(j.mcpServers ?? {})) if (!out.has(n)) add(n, c, f.replace(homedir(), '~'))
      } catch {
        /* ignore */
      }
    }
    // Live status wins over config.
    const live = (sessionId && this.live.get(sessionId)) || [...this.live.values()][0]
    if (live) {
      try {
        for (const st of await live.q.mcpServerStatus()) {
          const e = out.get(st.name) ?? { provider: 'claude' as const, name: st.name, status: 'unknown' as const, source: 'Session' }
          e.status = st.status
          e.detail = st.serverInfo?.name ? `${st.serverInfo.name} ${st.serverInfo.version ?? ''}`.trim() : e.detail
          out.set(st.name, e)
        }
      } catch (e) {
        console.warn('[claude] mcpServerStatus failed', (e as Error).message)
      }
    }
    return [...out.values()]
  }

  async mcpAction(name: string, action: 'reconnect' | 'enable' | 'disable' | 'reload', sessionId?: string): Promise<void> {
    const live = (sessionId && this.live.get(sessionId)) || [...this.live.values()][0]
    if (!live) throw new Error('Keine laufende Claude-Session. Zuerst einen Prompt senden, dann MCP-Aktionen ausführen.')
    if (action === 'reconnect' || action === 'reload') await live.q.reconnectMcpServer(name)
    else await live.q.toggleMcpServer(name, action === 'enable')
  }

  async stopTask(sessionId: string, taskId: string): Promise<void> {
    const live = this.live.get(sessionId)
    if (!live) return
    await live.q.stopTask(taskId)
    const t = live.taskInfo.get(taskId)
    if (t && t.status === 'running') {
      t.status = 'stopped'
      t.endedAt = Date.now()
      this.publishTasks(live)
    }
  }

  /** Claude Code branches the transcript: the next prompt resumes at the marker (needs a fresh process). */
  async rewind(session: Session): Promise<boolean> {
    this.dispose(session.id)
    return true
  }

  async fork(): Promise<string | null> {
    return null
  }

  /** Processes that were told to stop but may still be shutting down, with the account they ran under. */
  private exiting = new Set<{ accountId: string; done: Promise<void> }>()

  /**
   * Stops every Claude process of an account and waits until they have exited (bounded), so the
   * account's folder can be deleted without a late write recreating it.
   */
  async stopAccount(accountId: string, timeoutMs = 10_000): Promise<void> {
    for (const [sessionId, live] of this.live) if (live.accountId === accountId) this.dispose(sessionId)
    const pending = [...this.exiting].filter((e) => e.accountId === accountId).map((e) => e.done)
    if (!pending.length) return
    await Promise.race([Promise.all(pending), new Promise((r) => setTimeout(r, timeoutMs))])
    await new Promise((r) => setTimeout(r, 300))
  }

  /** Ends the process for this session; the next prompt resumes it with current settings. */
  dispose(sessionId: string): void {
    const live = this.live.get(sessionId)
    if (!live) return
    const entry = { accountId: live.accountId, done: live.pumping.catch(() => undefined) }
    this.exiting.add(entry)
    void entry.done.then(() => this.exiting.delete(entry))
    this.live.delete(sessionId)
    live.inbox.close()
    live.q.close()
    live.abort.abort()
  }

  async shutdown(): Promise<void> {
    for (const id of [...this.live.keys()]) this.dispose(id)
  }
}
