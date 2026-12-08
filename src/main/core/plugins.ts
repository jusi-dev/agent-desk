import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'
import type { PluginAction, PluginComponents, PluginEntry, PluginMarketplace, PluginsState } from '@shared/protocol'
import { accountLabel, configDirFor, envForAccount } from './accounts'
import { loadConfig } from './config'
import { findBin } from './env'

const exec = promisify(execFile)

/**
 * Claude Code plugins, managed through the `claude plugin` CLI (it has JSON output and needs no
 * prompts). Every call runs with the account's config dir, so each Claude account has its own set.
 */

interface CliResult {
  stdout: string
  stderr: string
  code: number
}

/**
 * Working directory for every CLI call: an empty folder outside HOME and outside any project.
 * Claude Code reads `<cwd>/.claude/settings.json` as project settings, so with cwd = HOME a
 * scope-less command in one account edited the user's real ~/.claude/settings.json.
 */
export function neutralCwd(): string {
  let dir = join(tmpdir(), 'agent-desk-cli')
  if (!relative(homedir(), dir).startsWith('..')) dir = `/tmp/agent-desk-cli-${process.getuid?.() ?? 0}`
  mkdirSync(dir, { recursive: true })
  return dir
}

async function runClaude(args: string[], accountId?: string, timeout = 180_000): Promise<CliResult> {
  // An unknown (e.g. just removed) account must never fall back to the user's default ~/.claude.
  if (accountId && accountId !== 'default' && !loadConfig().accounts.some((a) => a.id === accountId)) {
    return { stdout: '', stderr: `Konto ${accountId} existiert nicht (mehr)`, code: 2 }
  }
  const bin = findBin('claude', process.env.AGENT_DESK_CLAUDE_BIN)
  if (!bin) return { stdout: '', stderr: 'claude CLI nicht gefunden', code: 127 }
  try {
    const { stdout, stderr } = await exec(bin, args, { env: envForAccount(accountId) as NodeJS.ProcessEnv, cwd: neutralCwd(), timeout, maxBuffer: 32 * 1024 * 1024 })
    return { stdout, stderr, code: 0 }
  } catch (e) {
    const err = e as Error & { stdout?: string; stderr?: string; code?: number | string }
    return { stdout: err.stdout ?? '', stderr: err.stderr || err.message, code: typeof err.code === 'number' ? err.code : 1 }
  }
}

const clean = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '').replace(/[✔✘✓✗…]/g, '').trim()
// Without a TTY the spinner text and the result share a line ("Adding marketplace…✔ Successfully…").
const lastLine = (s: string): string => s.split(/[\r\n✔✘✓✗]+/).map(clean).filter(Boolean).pop() ?? ''

/** What an installed plugin brings, read from its folder (the CLI only prints this as text). */
function components(installPath?: string): PluginComponents | undefined {
  if (!installPath || !existsSync(installPath)) return undefined
  const count = (dir: string, pred: (full: string, name: string) => boolean): number => {
    try {
      return readdirSync(join(installPath, dir)).filter((n) => pred(join(installPath, dir, n), n)).length
    } catch {
      return 0
    }
  }
  let manifest: Record<string, unknown> = {}
  try {
    manifest = JSON.parse(readFileSync(join(installPath, '.claude-plugin', 'plugin.json'), 'utf8'))
  } catch {
    /* no manifest */
  }
  let mcp = 0
  try {
    const j = JSON.parse(readFileSync(join(installPath, '.mcp.json'), 'utf8')) as Record<string, unknown>
    mcp = Object.keys((j.mcpServers as Record<string, unknown>) ?? j).length
  } catch {
    if (manifest.mcpServers && typeof manifest.mcpServers === 'object') mcp = Object.keys(manifest.mcpServers).length
  }
  return {
    skills: count('skills', (full) => existsSync(join(full, 'SKILL.md'))),
    agents: count('agents', (_f, n) => n.endsWith('.md')),
    commands: count('commands', (_f, n) => n.endsWith('.md')),
    hooks: existsSync(join(installPath, 'hooks', 'hooks.json')) || !!manifest.hooks,
    mcp
  }
}

interface Installed {
  id: string
  version?: string
  scope: string
  enabled: boolean
  installPath?: string
  projectPath?: string
}
interface Available {
  pluginId: string
  name: string
  description?: string
  marketplaceName: string
  version?: string
  installCount?: number
}

/**
 * A new account's settings declare the user's marketplaces, but Claude Code only fetches them when a
 * session first starts there. Add the missing ones so plugins can be listed and installed right away.
 */
async function ensureDeclaredMarketplaces(accountId: string | undefined, known: string[], errors: string[]): Promise<boolean> {
  if (!accountId || accountId === 'default') return false
  let declared: Record<string, { source?: { path?: string; repo?: string; url?: string } }> = {}
  try {
    declared = JSON.parse(readFileSync(join(configDirFor(accountId), 'settings.json'), 'utf8')).extraKnownMarketplaces ?? {}
  } catch {
    return false
  }
  let added = false
  for (const [name, d] of Object.entries(declared)) {
    const src = d.source?.path ?? d.source?.repo ?? d.source?.url
    if (known.includes(name) || !src) continue
    let r = await runClaude(['plugin', 'marketplace', 'add', src, '--scope', 'user'], accountId, 300_000)
    if (r.code !== 0) {
      console.warn(`[plugins] marketplace add ${name} failed, retrying:`, lastLine(r.stderr || r.stdout))
      await new Promise((res) => setTimeout(res, 1500))
      r = await runClaude(['plugin', 'marketplace', 'add', src, '--scope', 'user'], accountId, 300_000)
    }
    if (r.code === 0) added = true
    else errors.push(`Marktplatz ${name} konnte nicht geladen werden: ${lastLine(r.stderr || r.stdout)}`)
  }
  return added
}

export async function claudePluginsState(accountId?: string): Promise<PluginsState> {
  const errors: string[] = []
  let mk = await runClaude(['plugin', 'marketplace', 'list', '--json'], accountId)
  try {
    const known = (JSON.parse(mk.stdout) as Array<{ name: string }>).map((m) => m.name)
    if (await ensureDeclaredMarketplaces(accountId, known, errors)) mk = await runClaude(['plugin', 'marketplace', 'list', '--json'], accountId)
  } catch {
    /* reported below */
  }
  const list = await runClaude(['plugin', 'list', '--json', '--available'], accountId)
  let installed: Installed[] = []
  let available: Available[] = []
  try {
    const j = JSON.parse(list.stdout) as { installed?: Installed[]; available?: Available[] }
    installed = j.installed ?? []
    available = j.available ?? []
  } catch {
    errors.push(`Plugins (${accountLabel(accountId)}): ${lastLine(list.stderr || list.stdout) || 'keine Antwort'}`)
  }
  let marketplaces: PluginMarketplace[] = []
  try {
    marketplaces = (JSON.parse(mk.stdout) as Array<Record<string, string | undefined>>).map((m) => ({
      name: String(m.name),
      source: m.repo ?? m.url ?? m.path ?? m.installLocation ?? m.source ?? ''
    }))
  } catch {
    errors.push(`Marktplätze: ${lastLine(mk.stderr || mk.stdout) || 'keine Antwort'}`)
  }
  const byId = new Map<string, PluginEntry>()
  for (const a of available) {
    byId.set(a.pluginId, {
      provider: 'claude',
      id: a.pluginId,
      name: a.name,
      marketplace: a.marketplaceName,
      description: a.description,
      version: a.version,
      installCount: a.installCount,
      installed: false,
      enabled: false
    })
  }
  for (const i of installed) {
    const prev = byId.get(i.id)
    // A user-scope install wins over project or local entries of the same plugin.
    if (prev?.installed && prev.scope === 'user' && i.scope !== 'user') continue
    const at = i.id.lastIndexOf('@')
    byId.set(i.id, {
      provider: 'claude',
      id: i.id,
      name: prev?.name ?? (at > 0 ? i.id.slice(0, at) : i.id),
      marketplace: prev?.marketplace ?? (at > 0 ? i.id.slice(at + 1) : ''),
      description: prev?.description,
      installCount: prev?.installCount,
      version: i.version ?? prev?.version,
      installed: true,
      enabled: i.enabled,
      scope: i.scope,
      projectPath: i.projectPath,
      components: components(i.installPath)
    })
  }
  const plugins = [...byId.values()].sort((a, b) => Number(b.installed) - Number(a.installed) || (b.installCount ?? 0) - (a.installCount ?? 0) || a.name.localeCompare(b.name))
  return { provider: 'claude', accountId, plugins, marketplaces, errors, loadedAt: Date.now() }
}

export interface PluginActionResult {
  ok: boolean
  message: string
  confirm?: { command: string; sha256: string }
}

/** install / uninstall / enable / disable / update at user scope, for one or several accounts. */
export async function claudePluginAction(action: PluginAction, id: string, accountIds: string[], acceptCommand?: string): Promise<PluginActionResult> {
  const verb = action === 'install' || action === 'uninstall' || action === 'enable' || action === 'disable' || action === 'update' ? action : null
  if (!verb) return { ok: false, message: `Aktion ${action} gibt es für Claude nicht` }
  const lines: string[] = []
  let ok = true
  for (const acc of accountIds) {
    const args = ['plugin', verb, id, '--json', '--scope', 'user']
    if (acceptCommand && (verb === 'install' || verb === 'update')) args.push('--accept-command', acceptCommand)
    const r = await runClaude(args, acc)
    const jsonLine = r.stdout.trim().split('\n').reverse().find((l) => l.trim().startsWith('{'))
    let res: Record<string, unknown> | null = null
    try {
      res = jsonLine ? JSON.parse(jsonLine) : null
    } catch {
      res = null
    }
    // The plugin declares its own install command: nothing ran, the user has to see and accept it first.
    const shown = res?.shownCommand as { sha256?: string; command?: string; display?: string; text?: string } | string | undefined
    if (shown && typeof shown === 'object' && shown.sha256) {
      return { ok: false, message: 'Das Plugin möchte bei der Installation einen eigenen Befehl ausführen.', confirm: { command: shown.command ?? shown.display ?? shown.text ?? JSON.stringify(shown), sha256: shown.sha256 } }
    }
    const good = r.code === 0 && (res?.outcome ?? 'ok') === 'ok'
    ok &&= good
    const msg = (res?.message as string | undefined) || lastLine(r.stderr || r.stdout) || (good ? 'OK' : 'Fehler')
    lines.push(accountIds.length > 1 ? `${accountLabel(acc)}: ${msg}` : msg)
  }
  return { ok, message: lines.join('\n') }
}

export async function claudeMarketplaceAction(action: 'add' | 'remove' | 'update', target: string | undefined, accountIds: string[]): Promise<PluginActionResult> {
  const lines: string[] = []
  let ok = true
  for (const acc of accountIds) {
    const args = ['plugin', 'marketplace', action]
    if (target) args.push(target)
    // Without a scope, remove clears the declaration from every scope, a project's included.
    if (action !== 'update') args.push('--scope', 'user')
    const r = await runClaude(args, acc, 300_000)
    const good = r.code === 0
    ok &&= good
    const msg = lastLine(good ? r.stdout : r.stderr || r.stdout) || (good ? 'OK' : 'Fehler')
    lines.push(accountIds.length > 1 ? `${accountLabel(acc)}: ${msg}` : msg)
  }
  return { ok, message: lines.join('\n') }
}
