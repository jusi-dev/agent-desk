import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Block, ImportCandidate } from '@shared/protocol'

/**
 * Reads Claude Code's own session history from ~/.claude/projects/<cwd-slug>/<sessionId>.jsonl.
 * Format observed with Claude Code 2.1.x: one JSON object per line with a `type` field
 * ('user' | 'assistant' | 'custom-title' | 'summary' | bookkeeping types) and, for messages,
 * an Anthropic `message` payload plus `cwd`, `timestamp`, `sessionId`, `isSidechain`.
 */

const projectsDir = () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects')

interface Line {
  type: string
  uuid?: string
  timestamp?: string
  cwd?: string
  sessionId?: string
  isSidechain?: boolean
  isMeta?: boolean
  customTitle?: string
  summary?: string
  message?: { role: string; content: unknown; model?: string }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .filter((c) => c && typeof c === 'object' && (c as { type: string }).type === 'text')
      .map((c) => String((c as { text: string }).text))
      .join('\n')
  }
  return ''
}

function readLines(file: string): Line[] {
  const out: Line[] = []
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    if (!raw.trim()) continue
    try {
      out.push(JSON.parse(raw))
    } catch {
      /* skip corrupt line */
    }
  }
  return out
}

export function scanClaudeSessions(importedIds: Set<string>): { candidates: ImportCandidate[]; errors: string[] } {
  const candidates: ImportCandidate[] = []
  const errors: string[] = []
  const root = projectsDir()
  if (!existsSync(root)) return { candidates, errors }
  for (const dir of readdirSync(root)) {
    const full = join(root, dir)
    let files: string[] = []
    try {
      if (!statSync(full).isDirectory()) continue
      files = readdirSync(full).filter((f) => f.endsWith('.jsonl'))
    } catch {
      continue
    }
    for (const f of files) {
      const file = join(full, f)
      try {
        const lines = readLines(file)
        let cwd = ''
        let title = ''
        let firstUser = ''
        let count = 0
        let sessionId = f.slice(0, -6)
        for (const l of lines) {
          if (l.sessionId) sessionId = l.sessionId
          if (l.cwd && !cwd) cwd = l.cwd
          if (l.type === 'custom-title' && l.customTitle) title = l.customTitle
          if (l.type === 'summary' && l.summary && !title) title = l.summary
          if ((l.type === 'user' || l.type === 'assistant') && !l.isSidechain && !l.isMeta) {
            count++
            if (l.type === 'user' && !firstUser) {
              const t = textOf(l.message?.content).trim()
              if (t && !t.startsWith('<')) firstUser = t
            }
          }
        }
        if (count === 0) continue
        candidates.push({
          provider: 'claude',
          providerSessionId: sessionId,
          title: title || firstUser.slice(0, 80) || sessionId.slice(0, 8),
          cwd,
          updatedAt: statSync(file).mtimeMs,
          messageCount: count,
          alreadyImported: importedIds.has(sessionId)
        })
      } catch (e) {
        errors.push(`${file}: ${(e as Error).message}`)
      }
    }
  }
  return { candidates, errors }
}

/** Convert a Claude Code transcript into Agent Desk blocks. */
export function loadClaudeSession(sessionId: string): { blocks: Block[]; cwd: string; title: string; model?: string } | null {
  const root = projectsDir()
  if (!existsSync(root)) return null
  let file: string | null = null
  for (const dir of readdirSync(root)) {
    const candidate = join(root, dir, `${sessionId}.jsonl`)
    if (existsSync(candidate)) {
      file = candidate
      break
    }
  }
  if (!file) return null
  const lines = readLines(file)
  const blocks: Block[] = []
  const tools = new Map<string, Extract<Block, { kind: 'tool' }>>()
  let cwd = ''
  let title = ''
  let model: string | undefined
  let lastEntryUuid: string | undefined
  for (const l of lines) {
    if (l.cwd && !cwd) cwd = l.cwd
    if (l.type === 'custom-title' && l.customTitle) title = l.customTitle
    if (l.isSidechain || l.isMeta) continue
    const ts = l.timestamp ? Date.parse(l.timestamp) : Date.now()
    if (l.type === 'user' && l.message) {
      const c = l.message.content
      if (typeof c === 'string') {
        if (c.trim()) blocks.push({ kind: 'user', id: l.uuid ?? String(blocks.length), ts, text: c, rewindTo: lastEntryUuid })
      } else if (Array.isArray(c)) {
        for (const part of c as Array<Record<string, unknown>>) {
          if (part.type === 'tool_result') {
            const t = tools.get(String(part.tool_use_id))
            if (t) {
              t.output = textOf(part.content).slice(0, 20000)
              t.status = part.is_error ? 'error' : 'done'
            }
          } else if (part.type === 'text') {
            const text = String(part.text)
            if (text.trim() && !text.startsWith('<')) blocks.push({ kind: 'user', id: `${l.uuid}-${blocks.length}`, ts, text, rewindTo: lastEntryUuid })
          }
        }
      }
    } else if (l.type === 'assistant' && l.message) {
      if (l.uuid) lastEntryUuid = l.uuid
      if (l.message.model) model = l.message.model
      const c = l.message.content
      if (!Array.isArray(c)) continue
      for (const part of c as Array<Record<string, unknown>>) {
        const id = `${l.uuid}-${blocks.length}`
        if (part.type === 'text' && String(part.text).trim()) {
          blocks.push({ kind: 'assistant', id, ts, text: String(part.text) })
        } else if (part.type === 'thinking' && String(part.thinking ?? '').trim()) {
          blocks.push({ kind: 'thinking', id, ts, text: String(part.thinking) })
        } else if (part.type === 'tool_use') {
          const input = (part.input ?? {}) as Record<string, unknown>
          const name = String(part.name)
          const summary =
            typeof input.command === 'string'
              ? input.command
              : typeof input.file_path === 'string'
                ? input.file_path
                : typeof input.pattern === 'string'
                  ? input.pattern
                  : JSON.stringify(input).slice(0, 160)
          const b: Extract<Block, { kind: 'tool' }> = { kind: 'tool', id: String(part.id), ts, name, title: summary, input, status: 'done' }
          tools.set(String(part.id), b)
          blocks.push(b)
        }
      }
    }
  }
  return { blocks, cwd, title, model }
}
