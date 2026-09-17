import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Apps launched from Finder/Dock get a minimal PATH. Ask the user's login
 * shell for its PATH so `claude`, `codex`, `git`, node etc. are found.
 */
export function fixPath(): void {
  if (process.platform === 'win32') return
  const shell = process.env.SHELL || '/bin/zsh'
  try {
    const out = execFileSync(shell, ['-ilc', 'echo -n "__PATH__=$PATH"'], {
      encoding: 'utf8',
      timeout: 5000,
      env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' }
    })
    const m = out.match(/__PATH__=(.*)$/m)
    if (m && m[1]) process.env.PATH = m[1]
  } catch (e) {
    console.warn('could not read login shell PATH', (e as Error).message)
  }
  const extra = [join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
  const nvm = join(homedir(), '.nvm', 'versions', 'node')
  if (existsSync(nvm)) {
    for (const v of readdirSync(nvm).sort().reverse()) extra.push(join(nvm, v, 'bin'))
  }
  const parts = (process.env.PATH ?? '').split(':')
  for (const p of extra) if (existsSync(p) && !parts.includes(p)) parts.push(p)
  process.env.PATH = parts.join(':')
}

/** Find an executable on PATH or in well-known locations. */
export function findBin(name: string, envOverride?: string): string | null {
  if (envOverride && existsSync(envOverride)) return envOverride
  for (const dir of (process.env.PATH ?? '').split(':')) {
    const p = join(dir, name)
    if (dir && existsSync(p)) return p
  }
  return null
}

/**
 * When Agent Desk itself is started from inside a Claude Code session (e.g.
 * `npm run dev` in Claude Desktop), the inherited environment points the
 * child `claude` at that session's proxy and breaks subscription auth.
 * Drop those variables; user-set ones like ANTHROPIC_API_KEY,
 * CLAUDE_CONFIG_DIR and CLAUDE_CODE_OAUTH_TOKEN are kept.
 */
export function scrubInheritedAgentEnv(): void {
  const keep = new Set(['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL'])
  for (const k of Object.keys(process.env)) {
    if (keep.has(k)) continue
    if (k === 'CLAUDECODE' || k === 'ANTHROPIC_BASE_URL' || k.startsWith('CLAUDE_')) delete process.env[k]
  }
}
