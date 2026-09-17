import { query, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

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

  /** Latest rate-limit information seen on any query (claude.ai subscriptions only). */
  usage(): ProviderUsage {
    return {
      provider: 'claude',
      windows: [...this.usageWindows.values()],
      updatedAt: this.usageUpdatedAt,
      note: this.usageWindows.size ? undefined : 'Wird nach dem ersten Prompt aus den Rate-Limit-Events des SDK befüllt.'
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
              sink.patch({ providerSessionId: msg.session_id, model: session.model || undefined, pendingFork: undefined })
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
            this.onUsage(this.usage())
            break
          }
          case 'result': {
            finishStreaming()
            const usage = msg.usage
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
    }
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
