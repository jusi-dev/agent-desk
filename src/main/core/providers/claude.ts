import { query, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

interface ClaudeOAuth {
  accessToken: string
  expiresAt?: number
  subscriptionType?: string
  rateLimitTier?: string
}

/** Read-only access to the stored Claude Code login, used solely to query the user's own usage. */
async function readClaudeOAuth(): Promise<ClaudeOAuth | null> {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) return { accessToken: process.env.CLAUDE_CODE_OAUTH_TOKEN }
  let raw: string | null = null
  const file = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), '.credentials.json')
  if (existsSync(file)) raw = readFileSync(file, 'utf8')
  else if (process.platform === 'darwin') {
    try {
      const { stdout } = await exec('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'])
      raw = stdout.trim()
    } catch {
      raw = null
    }
  }
  if (!raw) return null
  try {
    const j = JSON.parse(raw) as { claudeAiOauth?: ClaudeOAuth }
    return j.claudeAiOauth?.accessToken ? j.claudeAiOauth : null
  } catch {
    return null
  }
}

/** macOS keeps the OAuth credentials in the Keychain, other platforms in ~/.claude/.credentials.json. */
async function hasClaudeCredentials(): Promise<boolean> {
  if (process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN) return true
  if (existsSync(join(homedir(), '.claude', '.credentials.json'))) return true
  if (process.platform === 'darwin') {
    try {
      await exec('security', ['find-generic-password', '-s', 'Claude Code-credentials'])
      return true
    } catch {
      return false
    }
  }
  return false
}
import type { Block, ModelOption, ProviderStatus, ProviderUsage, Session, UsageWindow } from '@shared/protocol'
import { type AgentProvider, type SessionSink, newId } from './types'
import { findBin } from '../env'

interface Active {
  abort: AbortController
  q: ReturnType<typeof query>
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
    default: {
      const j = JSON.stringify(input)
      return j.length > 160 ? j.slice(0, 160) + '…' : j
    }
  }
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

/**
 * Claude Code via the Agent SDK. Each prompt is one `query()` call that
 * resumes the session's previous conversation. Authentication is whatever
 * `claude` itself is logged in with (Pro/Max subscription or API key).
 */
export class ClaudeProvider implements AgentProvider {
  readonly id = 'claude' as const
  private active = new Map<string, Active>()
  private usageWindows = new Map<string, UsageWindow>()
  private usageUpdatedAt = 0
  onUsage: (u: ProviderUsage) => void = () => {}

  private usageCache: { at: number; usage: ProviderUsage } | null = null

  /**
   * All limits of the claude.ai subscription, from the same endpoint Claude
   * Code's `/usage` uses (GET /api/oauth/usage with the stored OAuth token).
   * Falls back to the rate-limit events seen on queries when the token is
   * unavailable or expired (we never refresh tokens ourselves).
   */
  async usage(force = false): Promise<ProviderUsage> {
    if (!force && this.usageCache && Date.now() - this.usageCache.at < 60_000) return this.usageCache.usage
    const fallback = (note: string): ProviderUsage => ({
      provider: 'claude',
      windows: [...this.usageWindows.values()],
      updatedAt: this.usageUpdatedAt || Date.now(),
      note: this.usageWindows.size ? undefined : note
    })
    const creds = await readClaudeOAuth()
    if (!creds) return fallback('Kein OAuth-Login gefunden. Nach dem ersten Prompt werden Rate-Limit-Events angezeigt.')
    if (creds.expiresAt && creds.expiresAt < Date.now()) return fallback('OAuth-Token abgelaufen; ein Prompt in Claude Code erneuert es.')
    try {
      const r = await fetch('https://api.anthropic.com/api/oauth/usage', {
        headers: { Authorization: `Bearer ${creds.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20' },
        signal: AbortSignal.timeout(8000)
      })
      if (!r.ok) return fallback(`Usage-Endpoint antwortete mit ${r.status}`)
      const j = (await r.json()) as {
        limits?: Array<{ kind: string; group: string; percent: number; severity: string; resets_at: string | null; scope: { model?: { display_name?: string | null } | null; surface?: string | null } | null }>
        five_hour?: { utilization: number; resets_at: string | null } | null
        seven_day?: { utilization: number; resets_at: string | null } | null
      }
      const windows: UsageWindow[] = []
      const status = (sev: string, pct: number): UsageWindow['status'] => (sev === 'critical' || pct >= 100 ? 'rejected' : sev === 'warning' || pct >= 80 ? 'warning' : 'ok')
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
        plan: creds.subscriptionType ? `${creds.subscriptionType}${creds.rateLimitTier?.includes('20x') ? ' 20x' : creds.rateLimitTier?.includes('5x') ? ' 5x' : ''}` : undefined,
        windows,
        updatedAt: Date.now()
      }
      this.usageCache = { at: Date.now(), usage }
      return usage
    } catch (e) {
      return fallback(`Usage-Abfrage fehlgeschlagen: ${(e as Error).message}`)
    }
  }

  /**
   * Prefer the user's own `claude` install: on macOS its Keychain entry is
   * only readable by that binary, so the SDK's bundled copy could not reuse
   * the subscription login.
   */
  private executable(): string | undefined {
    return findBin('claude', process.env.AGENT_DESK_CLAUDE_BIN) ?? undefined
  }

  /**
   * Claude Code resolves aliases itself; the SDK only exposes the list from
   * inside a running query, so this is a static list of current models.
   */
  async models(): Promise<ModelOption[]> {
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
    return [
      { id: '', label: 'Standard (Claude Code Einstellung)', efforts, isDefault: true },
      { id: 'claude-fable-5-1', label: 'Fable 5.1', description: 'Stärkstes Modell', efforts, defaultEffort: 'high' },
      { id: 'opus', label: 'Opus 5', description: 'Komplexe Aufgaben', efforts, defaultEffort: 'high' },
      { id: 'sonnet', label: 'Sonnet 5', description: 'Schnell und ausgewogen', efforts, defaultEffort: 'medium' },
      { id: 'haiku', label: 'Haiku 4.5', description: 'Sehr schnell, einfache Aufgaben', efforts, defaultEffort: 'low' }
    ]
  }

  async status(): Promise<ProviderStatus> {
    const hasCreds = await hasClaudeCredentials()
    const bin = this.executable()
    return {
      provider: 'claude',
      available: true,
      loggedIn: hasCreds ? true : null,
      detail: !bin
        ? 'claude CLI nicht gefunden, nutze SDK-Binary (Login evtl. nötig)'
        : hasCreds
          ? `Angemeldet · ${bin}`
          : 'Nicht angemeldet: im Terminal `claude` starten und /login ausführen'
    }
  }

  async prompt(session: Session, text: string, sink: SessionSink): Promise<void> {
    const abort = new AbortController()
    const options: Options = {
      cwd: session.cwd,
      pathToClaudeCodeExecutable: this.executable(),
      abortController: abort,
      includePartialMessages: true,
      permissionMode: (session.permissionMode as Options['permissionMode']) || 'default',
      allowDangerouslySkipPermissions: session.permissionMode === 'bypassPermissions' ? true : undefined,
      resume: session.providerSessionId,
      forkSession: session.pendingFork ? true : undefined,
      resumeSessionAt: session.resumeAt || undefined,
      model: session.model || undefined,
      effort: (session.effort as Options['effort']) || undefined,
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      canUseTool: async (toolName, input, { signal }) => {
        if (signal.aborted) return { behavior: 'deny', message: 'interrupted' }
        const detail = summarizeToolInput(toolName, input)
        const decision = await sink.askApproval({
          requestId: newId(),
          title: `${toolName} ausführen?`,
          detail,
          canAllowSession: true
        })
        if (decision === 'deny') {
          return { behavior: 'deny', message: 'Der Benutzer hat diese Aktion abgelehnt.' }
        }
        if (decision === 'allow_session') {
          const rule =
            toolName === 'Bash' && typeof input.command === 'string'
              ? { toolName, ruleContent: `${String(input.command).split(' ')[0]}:*` }
              : { toolName }
          return {
            behavior: 'allow',
            updatedInput: input,
            updatedPermissions: [{ type: 'addRules', rules: [rule], behavior: 'allow', destination: 'session' }]
          }
        }
        return { behavior: 'allow', updatedInput: input }
      }
    }

    const q = query({ prompt: text, options })
    this.active.set(session.id, { abort, q })

    // Streaming state for the current assistant message.
    let textBlock: Extract<Block, { kind: 'assistant' }> | null = null
    let thinkBlock: Extract<Block, { kind: 'thinking' }> | null = null
    const toolBlocks = new Map<string, Extract<Block, { kind: 'tool' }>>()
    let lastAssistantUuid: string | undefined
    // content-block index -> kind, to route deltas
    const indexKind = new Map<number, 'text' | 'thinking' | 'tool'>()

    const finishStreaming = () => {
      if (textBlock?.streaming) {
        textBlock = { ...textBlock, streaming: false }
        sink.upsert(textBlock)
      }
      if (thinkBlock?.streaming) {
        thinkBlock = { ...thinkBlock, streaming: false }
        sink.upsert(thinkBlock)
      }
      textBlock = null
      thinkBlock = null
      indexKind.clear()
    }

    try {
      for await (const msg of q as AsyncIterable<SDKMessage>) {
        switch (msg.type) {
          case 'system': {
            if (msg.subtype === 'init') {
              sink.patch({ providerSessionId: msg.session_id, model: session.model || undefined, pendingFork: undefined, resumeAt: undefined })
            } else if (msg.subtype === 'permission_denied') {
              sink.upsert({ kind: 'system', id: newId(), ts: Date.now(), level: 'warn', text: msg.message })
            }
            break
          }
          case 'stream_event': {
            const ev = msg.event
            if (ev.type === 'content_block_start') {
              const cb = ev.content_block
              if (cb.type === 'text') {
                indexKind.set(ev.index, 'text')
                textBlock = { kind: 'assistant', id: newId(), ts: Date.now(), text: '', streaming: true }
                sink.upsert(textBlock)
              } else if (cb.type === 'thinking') {
                indexKind.set(ev.index, 'thinking')
                thinkBlock = { kind: 'thinking', id: newId(), ts: Date.now(), text: '', streaming: true }
                sink.upsert(thinkBlock)
              } else if (cb.type === 'tool_use') {
                indexKind.set(ev.index, 'tool')
              }
            } else if (ev.type === 'content_block_delta') {
              const d = ev.delta
              if (d.type === 'text_delta' && textBlock) {
                textBlock.text += d.text
                sink.delta(textBlock.id, d.text)
              } else if (d.type === 'thinking_delta' && thinkBlock) {
                thinkBlock.text += d.thinking
                sink.delta(thinkBlock.id, d.thinking)
              }
            } else if (ev.type === 'message_stop') {
              finishStreaming()
            }
            break
          }
          case 'assistant': {
            lastAssistantUuid = msg.uuid
            // Authoritative content for the message: create tool blocks, fix up text.
            for (const c of msg.message.content) {
              if (c.type === 'tool_use') {
                const b: Extract<Block, { kind: 'tool' }> = {
                  kind: 'tool',
                  id: c.id,
                  ts: Date.now(),
                  name: c.name,
                  title: summarizeToolInput(c.name, (c.input ?? {}) as Record<string, unknown>),
                  input: c.input,
                  status: 'running'
                }
                toolBlocks.set(c.id, b)
                sink.upsert(b)
              }
            }
            if (msg.error) {
              sink.upsert({ kind: 'system', id: newId(), ts: Date.now(), level: 'error', text: `Claude: ${msg.error}` })
            }
            finishStreaming()
            break
          }
          case 'user': {
            const content = msg.message.content
            if (Array.isArray(content)) {
              for (const c of content) {
                if (c.type === 'tool_result') {
                  const b = toolBlocks.get(c.tool_use_id)
                  if (b) {
                    const out = toolResultText(c.content)
                    const done: typeof b = { ...b, output: out.slice(0, 20000), status: c.is_error ? 'error' : 'done' }
                    toolBlocks.set(c.tool_use_id, done)
                    sink.upsert(done)
                  }
                }
              }
            }
            break
          }
          case 'rate_limit_event': {
            const info = msg.rate_limit_info
            const key = info.rateLimitType ?? 'session'
            const labels: Record<string, string> = {
              five_hour: '5-Stunden-Fenster',
              seven_day: '7-Tage-Fenster',
              seven_day_opus: '7 Tage (Opus)',
              seven_day_sonnet: '7 Tage (Sonnet)',
              seven_day_overage_included: '7 Tage inkl. Überschreitung',
              overage: 'Zusatzkontingent'
            }
            this.usageWindows.set(key, {
              label: labels[key] ?? key,
              usedPercent: Math.round((info.utilization ?? 0) * 100),
              resetsAt: info.resetsAt ? info.resetsAt * 1000 : undefined,
              status: info.status === 'rejected' ? 'rejected' : info.status === 'allowed_warning' ? 'warning' : 'ok'
            })
            this.usageUpdatedAt = Date.now()
            void this.usage(true).then((u) => this.onUsage(u))
            break
          }
          case 'result': {
            finishStreaming()
            const usage = msg.usage
            const mu = Object.values(msg.modelUsage ?? {})[0]
            if (usage) {
              const used = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
              sink.patch({ context: { used, window: mu?.contextWindow ?? 200000, updatedAt: Date.now() } })
            }
            sink.upsert({
              kind: 'result',
              id: newId(),
              ts: Date.now(),
              ok: !msg.is_error,
              text: msg.subtype === 'success' ? undefined : msg.errors?.join('\n') || msg.subtype,
              durationMs: msg.duration_ms,
              costUsd: msg.total_cost_usd,
              inputTokens: usage?.input_tokens,
              outputTokens: usage?.output_tokens
            })
            break
          }
          default:
            break
        }
      }
    } catch (e) {
      if (!abort.signal.aborted) {
        sink.upsert({ kind: 'system', id: newId(), ts: Date.now(), level: 'error', text: `Claude-Fehler: ${(e as Error).message}` })
      } else {
        finishStreaming()
        sink.upsert({ kind: 'system', id: newId(), ts: Date.now(), level: 'info', text: 'Unterbrochen.' })
      }
    } finally {
      this.active.delete(session.id)
      if (lastAssistantUuid) sink.patch({ providerCheckpoint: lastAssistantUuid })
    }
  }

  /** Claude Code branches the transcript: the next prompt resumes at the marker. */
  async rewind(session: Session, rewindTo: string | undefined, _dropped: number, sink?: SessionSink): Promise<boolean> {
    void sink
    void session
    void rewindTo
    return true
  }

  /** Claude Code forks on the next prompt (`resume` + `forkSession`), so nothing to do now. */
  async fork(): Promise<string | null> {
    return null
  }

  async interrupt(sessionId: string): Promise<void> {
    const a = this.active.get(sessionId)
    if (!a) return
    try {
      await a.q.interrupt()
    } catch {
      a.abort.abort()
    }
  }

  dispose(sessionId: string): void {
    this.active.get(sessionId)?.abort.abort()
    this.active.delete(sessionId)
  }

  async shutdown(): Promise<void> {
    for (const a of this.active.values()) a.abort.abort()
    this.active.clear()
  }
}
