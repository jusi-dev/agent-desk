import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { DEFAULT_PORT } from '@shared/protocol'

export interface AppConfig {
  port: number
  token: string
  recentProjects: string[]
  /** Bind to all interfaces so phones on the LAN / Tailscale can reach the app. */
  listenAll: boolean
  /** Cloudflare named tunnel (Zero Trust dashboard token) and its public hostname. */
  cloudflareTunnelToken?: string
  cloudflareHostname?: string
  /** UI design: classic (solid) or glass (Liquid Glass, native vibrancy on macOS). */
  theme?: 'classic' | 'glass'
  /** Codex plugins switched off for Agent Desk's own app-server (undefined = the desktop-only defaults). */
  codexPluginsOff?: string[]
  /** Additional Claude logins, each with its own CLAUDE_CONFIG_DIR. */
  accounts: { id: string; label: string; configDir: string }[]
  /** Electron remote-debugging port (loopback) the agent browser proxy connects to. */
  browserPort?: number
  /** Load the user's own theme.css (undefined = on). */
  customLook?: boolean
  /** Run the own design's mods (undefined = on). */
  customMods?: boolean
  /** Active own design (folder name under ~/.agent-desk/designs); undefined = the first one. */
  design?: string
}

export function dataDir(): string {
  // AGENT_DESK_DATA lets a second (dev/test) instance run beside the installed app.
  const dir = process.env.AGENT_DESK_DATA ?? join(app.getPath('userData'), 'data')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

const file = () => join(dataDir(), 'config.json')

let cached: AppConfig | null = null

export function loadConfig(): AppConfig {
  if (cached) return cached
  let cfg: Partial<AppConfig> = {}
  try {
    if (existsSync(file())) cfg = JSON.parse(readFileSync(file(), 'utf8'))
  } catch {
    cfg = {}
  }
  cached = {
    port: Number(process.env.AGENT_DESK_PORT) || cfg.port || DEFAULT_PORT,
    token: cfg.token ?? randomBytes(24).toString('base64url'),
    recentProjects: cfg.recentProjects ?? [],
    listenAll: cfg.listenAll ?? true,
    accounts: cfg.accounts ?? [],
    cloudflareTunnelToken: cfg.cloudflareTunnelToken,
    cloudflareHostname: cfg.cloudflareHostname,
    theme: cfg.theme === 'glass' ? 'glass' : 'classic',
    codexPluginsOff: cfg.codexPluginsOff,
    customLook: cfg.customLook,
    customMods: cfg.customMods,
    design: cfg.design
  }
  saveConfig(cached)
  return cached
}

export function saveConfig(cfg: AppConfig): void {
  cached = cfg
  writeFileSync(file(), JSON.stringify(cfg, null, 2))
}

export function rememberProject(path: string): void {
  const cfg = loadConfig()
  cfg.recentProjects = [path, ...cfg.recentProjects.filter((p) => p !== path)].slice(0, 20)
  saveConfig(cfg)
}

/** Small JSON document store in the data dir (prompts, automations …). */
export function readJson<T>(name: string, fallback: T): T {
  const f = join(dataDir(), name)
  try {
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T) : fallback
  } catch {
    return fallback
  }
}

export function writeJson(name: string, value: unknown): void {
  writeFileSync(join(dataDir(), name), JSON.stringify(value, null, 2))
}
