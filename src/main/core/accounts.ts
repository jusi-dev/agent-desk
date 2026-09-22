import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { AccountInfo } from '@shared/protocol'
import { loadConfig, saveConfig } from './config'
import { findBin } from './env'

const exec = promisify(execFile)

export const DEFAULT_CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')

export function accountsRoot(): string {
  const dir = join(homedir(), '.agent-desk', 'claude-accounts')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** Config dir for an account id; undefined/'default' → the user's normal ~/.claude. */
export function configDirFor(accountId?: string): string {
  if (!accountId || accountId === 'default') return DEFAULT_CLAUDE_DIR
  const a = loadConfig().accounts.find((x) => x.id === accountId)
  return a?.configDir ?? DEFAULT_CLAUDE_DIR
}

export function accountLabel(accountId?: string): string {
  if (!accountId || accountId === 'default') return 'Standard'
  return loadConfig().accounts.find((x) => x.id === accountId)?.label ?? accountId
}

interface Oauth {
  accessToken: string
  expiresAt?: number
  subscriptionType?: string
  rateLimitTier?: string
}

/**
 * Read the OAuth credentials Claude Code stored for a config dir. macOS keeps
 * them in the Keychain: the default dir under "Claude Code-credentials", other
 * dirs under a name suffixed with a hash of the dir. Linux/Windows use a file.
 */
export async function readOAuth(configDir: string): Promise<Oauth | null> {
  const parse = (raw: string | null): Oauth | null => {
    if (!raw) return null
    try {
      const j = JSON.parse(raw) as { claudeAiOauth?: Oauth }
      return j.claudeAiOauth?.accessToken ? j.claudeAiOauth : null
    } catch {
      return null
    }
  }
  const file = join(configDir, '.credentials.json')
  if (existsSync(file)) return parse(readFileSync(file, 'utf8'))
  if (process.platform !== 'darwin') return null
  const names = configDir === DEFAULT_CLAUDE_DIR ? ['Claude Code-credentials'] : [`Claude Code-credentials-${createHash('sha256').update(configDir).digest('hex').slice(0, 8)}`, 'Claude Code-credentials']
  for (const name of names) {
    try {
      const { stdout } = await exec('security', ['find-generic-password', '-s', name, '-w'])
      const o = parse(stdout.trim())
      if (o) return o
    } catch {
      /* try next */
    }
  }
  return null
}

/**
 * Env for running Claude Code under an account. The default account must NOT
 * get CLAUDE_CONFIG_DIR set explicitly: Claude Code then treats even ~/.claude
 * as a custom dir and looks for credentials under a different Keychain name.
 */
export function envForAccount(accountId?: string): Record<string, string | undefined> {
  const dir = configDirFor(accountId)
  if (dir === DEFAULT_CLAUDE_DIR) return { ...process.env }
  return { ...process.env, CLAUDE_CONFIG_DIR: dir }
}

async function authStatus(configDir: string): Promise<{ loggedIn: boolean; email?: string; subscription?: string }> {
  const bin = findBin('claude', process.env.AGENT_DESK_CLAUDE_BIN)
  if (!bin) return { loggedIn: false }
  try {
    const env = configDir === DEFAULT_CLAUDE_DIR ? { ...process.env } : { ...process.env, CLAUDE_CONFIG_DIR: configDir }
    const { stdout } = await exec(bin, ['auth', 'status'], { env, timeout: 15000 })
    const j = JSON.parse(stdout) as { loggedIn?: boolean; email?: string; subscriptionType?: string }
    return { loggedIn: !!j.loggedIn, email: j.email, subscription: j.subscriptionType }
  } catch {
    return { loggedIn: false }
  }
}

export async function listAccounts(): Promise<AccountInfo[]> {
  const cfg = loadConfig()
  const all = [{ id: 'default', label: 'Standard', configDir: DEFAULT_CLAUDE_DIR }, ...cfg.accounts]
  return Promise.all(
    all.map(async (a) => {
      const st = await authStatus(a.configDir)
      return { id: a.id, label: a.label, configDir: a.configDir, isDefault: a.id === 'default', ...st }
    })
  )
}

/** Creates a config dir seeded with the user's settings so permissions and CLAUDE.md carry over. */
export function addAccount(label: string): AccountInfo {
  const cfg = loadConfig()
  const id = Math.random().toString(36).slice(2, 8)
  const configDir = join(accountsRoot(), id)
  mkdirSync(configDir, { recursive: true })
  for (const f of ['settings.json', 'CLAUDE.md']) {
    const src = join(DEFAULT_CLAUDE_DIR, f)
    if (existsSync(src)) copyFileSync(src, join(configDir, f))
  }
  // Onboarding state and global MCP servers live in <configDir>/.claude.json.
  try {
    const orig = JSON.parse(readFileSync(join(DEFAULT_CLAUDE_DIR, '.claude.json'), 'utf8')) as Record<string, unknown>
    writeFileSync(join(configDir, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, mcpServers: orig.mcpServers ?? {} }, null, 2))
  } catch {
    writeFileSync(join(configDir, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true }, null, 2))
  }
  cfg.accounts.push({ id, label: label.trim() || `Konto ${cfg.accounts.length + 2}`, configDir })
  saveConfig(cfg)
  return { id, label: label.trim() || `Konto ${cfg.accounts.length + 1}`, configDir, isDefault: false, loggedIn: false }
}

export function removeAccount(id: string): void {
  const cfg = loadConfig()
  const a = cfg.accounts.find((x) => x.id === id)
  if (!a) return
  cfg.accounts = cfg.accounts.filter((x) => x.id !== id)
  saveConfig(cfg)
  if (a.configDir.startsWith(accountsRoot())) rmSync(a.configDir, { recursive: true, force: true })
}
