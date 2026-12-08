// Shared protocol between the core server (Electron main) and every client
// (the Electron renderer and remote browsers on phone/tablet).

export type Provider = 'claude' | 'codex'

export type SessionStatus = 'idle' | 'running' | 'waiting' | 'error'

export interface Session {
  id: string
  title: string
  provider: Provider
  /** Repository / project folder chosen by the user. */
  projectPath: string
  /** Directory the agent actually works in (worktree path or projectPath). */
  cwd: string
  worktree?: { path: string; branch: string }
  /** Provider-side conversation id (Claude session_id or Codex threadId). */
  providerSessionId?: string
  model?: string
  /** Reasoning effort; provider-specific vocabulary (Claude: low…max, Codex: from model/list). */
  effort?: string
  /** Provider-specific permission mode id, see PERMISSION_MODES. */
  permissionMode?: string
  /** Claude account (config dir) this session runs with; undefined = default ~/.claude. */
  accountId?: string
  archived?: boolean
  /** Session this one was forked from. */
  forkOf?: string
  /** Same-provider fork not yet materialised on the provider side (Claude forks lazily on first prompt). */
  pendingFork?: boolean
  /** Cross-provider fork: transcript to prepend to the first prompt. */
  pendingContext?: string
  /** Tokens currently in the model context and the model's window, updated after each turn. */
  context?: { used: number; window: number; updatedAt: number }
  /** Background tasks and sub-agents of the current provider process. */
  tasks?: Record<string, TaskInfo>
  /** Claude: chain uuid to resume at on the next prompt (set by rewind). */
  resumeAt?: string
  /** Claude: uuid of the last assistant entry, the rewind point for the next user message. */
  providerCheckpoint?: string
  status: SessionStatus
  createdAt: number
  updatedAt: number
  lastPreview?: string
  /** User-defined group (like Claude Desktop's sidebar groups). */
  groupId?: string
  /** Set when the session was imported from the CLI's own history. */
  imported?: boolean
  /** Sessions created together in parallel mode share this id. */
  pairId?: string
  /** Give the agent the shared browser (Playwright MCP over the app's Chrome). */
  browser?: boolean
}

export interface Attachment {
  id: string
  name: string
  mime: string
  size: number
  /** Absolute path on the Mac running Agent Desk. */
  path: string
  isImage: boolean
}

export interface SlashCommandInfo {
  name: string
  description: string
  hint?: string
  /** Codex skills carry a path that is sent as a skill input. */
  path?: string
}

export interface SearchHit {
  sessionId: string
  title: string
  provider: Provider
  blockId: string
  kind: string
  snippet: string
  ts: number
}

export interface GitHubPr {
  number: number
  title: string
  url: string
  state: string
  isDraft: boolean
  headRefName: string
  author?: string
  checks?: 'success' | 'failure' | 'pending' | 'none'
  updatedAt?: string
}

export interface GitHubIssue {
  number: number
  title: string
  url: string
  labels: string[]
  updatedAt?: string
}

export interface GitHubInfo {
  sessionId: string
  repo?: string
  repoUrl?: string
  defaultBranch?: string
  branch?: string
  ahead?: number
  dirty?: number
  currentPr?: GitHubPr
  prs: GitHubPr[]
  issues: GitHubIssue[]
  error?: string
  loading?: boolean
}

export interface TaskInfo {
  id: string
  description: string
  kind: 'background' | 'subagent'
  status: 'running' | 'completed' | 'failed' | 'stopped'
  startedAt: number
  endedAt?: number
  /** Tool block that spawned it (Task/Bash). */
  blockId?: string
  lastTool?: string
  summary?: string
  tokens?: number
  toolUses?: number
}

export interface Group {
  id: string
  name: string
  order: number
  collapsed?: boolean
}

/** A session found in Claude Code's or Codex's own history, not yet imported. */
export interface ImportCandidate {
  provider: Provider
  providerSessionId: string
  title: string
  cwd: string
  updatedAt: number
  messageCount: number
  alreadyImported: boolean
}

export type Block =
  | {
      kind: 'user'
      id: string
      ts: number
      text: string
      /** Provider marker to rewind to the state before this message (Claude: chain uuid, Codex: turn id). */
      rewindTo?: string
      /** Git commit object capturing the working tree right before this message. */
      snapshot?: string
      /** Waiting until the current turn finishes. */
      queued?: boolean
      attachments?: Attachment[]
    }
  | { kind: 'assistant'; id: string; ts: number; text: string; streaming?: boolean }
  | { kind: 'thinking'; id: string; ts: number; text: string; streaming?: boolean }
  | {
      kind: 'tool'
      id: string
      ts: number
      name: string
      title: string
      input?: unknown
      output?: string
      status: 'running' | 'done' | 'error'
      /** Background task id (Claude Code); allows stopping it while the chat stays usable. */
      taskId?: string
      background?: boolean
      /** Compact log of what a sub-agent did inside this tool call. */
      activity?: { ts: number; text: string }[]
    }
  | {
      kind: 'question'
      id: string
      ts: number
      requestId: string
      questions: { question: string; header: string; multiSelect?: boolean; options: { label: string; description?: string }[] }[]
      answers?: Record<string, string>
      status: 'pending' | 'answered' | 'cancelled'
    }
  | {
      kind: 'approval'
      id: string
      ts: number
      requestId: string
      title: string
      detail: string
      canAllowSession: boolean
      status: 'pending' | 'allowed' | 'allowed_session' | 'denied' | 'cancelled'
    }
  | {
      kind: 'result'
      id: string
      ts: number
      ok: boolean
      text?: string
      durationMs?: number
      costUsd?: number
      inputTokens?: number
      outputTokens?: number
    }
  | { kind: 'system'; id: string; ts: number; text: string; level: 'info' | 'warn' | 'error' }

export type ApprovalDecision = 'allow' | 'allow_session' | 'deny'

export interface DiffFile {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked'
  additions: number
  deletions: number
  diff: string
}

export type TunnelKind = 'tailscale' | 'cloudflare' | 'cloudflare-named' | 'ngrok'

export interface TunnelState {
  kind: TunnelKind
  available: boolean
  status: 'stopped' | 'starting' | 'running' | 'error'
  url?: string
  detail?: string
  /** Link the user has to open once (e.g. enable Serve in the tailnet admin). */
  actionUrl?: string
}

export interface RemoteInfo {
  port: number
  token: string
  urls: string[]
  qrDataUrl?: string
  tunnels: TunnelState[]
  /** Preferred URL (tunnel if running, else Tailscale IP, else LAN). */
  bestUrl?: string
}

export interface UsageWindow {
  label: string
  usedPercent: number
  resetsAt?: number
  status?: 'ok' | 'warning' | 'rejected'
}

export interface PluginComponents {
  skills: number
  agents: number
  commands: number
  hooks: boolean
  mcp: number
}

export interface PluginEntry {
  provider: Provider
  /** plugin@marketplace */
  id: string
  name: string
  marketplace: string
  description?: string
  version?: string
  installed: boolean
  enabled: boolean
  /** Claude: user, project or local. */
  scope?: string
  projectPath?: string
  installCount?: number
  /** Claude: read from the installed plugin folder. */
  components?: PluginComponents
  /** Codex plugins built for the Codex desktop app; their tools only exist there. */
  desktopOnly?: boolean
  /** Switched off for Agent Desk's own Codex server only (config.toml stays untouched). */
  offInAgentDesk?: boolean
  note?: string
}

export interface PluginMarketplace {
  name: string
  source: string
}

export interface PluginsState {
  provider: Provider
  accountId?: string
  plugins: PluginEntry[]
  marketplaces: PluginMarketplace[]
  errors: string[]
  loadedAt: number
}

export type PluginAction = 'install' | 'uninstall' | 'enable' | 'disable' | 'update' | 'useInAgentDesk' | 'offInAgentDesk'

export interface AccountInfo {
  id: string
  label: string
  configDir: string
  isDefault: boolean
  loggedIn: boolean
  email?: string
  subscription?: string
}

export interface ProviderUsage {
  provider: Provider
  accountId?: string
  accountLabel?: string
  plan?: string
  windows: UsageWindow[]
  updatedAt: number
  note?: string
}

export interface ProviderStatus {
  provider: Provider
  available: boolean
  loggedIn: boolean | null
  detail: string
}

export interface ModelOption {
  id: string
  label: string
  description?: string
  /** Claude: wire id an alias row resolves to (e.g. opus → claude-opus-…), to match ids stored on sessions. */
  resolved?: string
  efforts: string[]
  defaultEffort?: string
  isDefault?: boolean
}

/** The row for a model id: exact match, else the alias row resolving to it; no id means the default row. */
export function findModel(list: ModelOption[], id?: string): ModelOption | undefined {
  if (!id) return list.find((m) => m.isDefault)
  return list.find((m) => m.id === id) ?? list.find((m) => !m.isDefault && m.resolved === id)
}

export interface PermissionModeOption {
  id: string
  label: string
  description: string
  danger?: boolean
}

export const PERMISSION_MODES: Record<Provider, PermissionModeOption[]> = {
  claude: [
    { id: 'default', label: 'Nachfragen', description: 'Fragt bei jeder nicht freigegebenen Aktion' },
    { id: 'acceptEdits', label: 'Edits automatisch', description: 'Dateiänderungen ohne Rückfrage, Befehle fragen' },
    { id: 'auto', label: 'Auto', description: 'Ein Klassifizierer entscheidet über Freigaben' },
    { id: 'plan', label: 'Nur planen', description: 'Keine Änderungen, nur Analyse und Plan' },
    { id: 'bypassPermissions', label: 'Alles erlauben', description: 'Keine Rückfragen, keine Sandbox', danger: true }
  ],
  codex: [
    { id: 'on-request', label: 'Nachfragen', description: 'Sandbox mit Schreibzugriff im Projekt, fragt bei Bedarf' },
    { id: 'read-only', label: 'Nur lesen', description: 'Sandbox ohne Schreibzugriff' },
    { id: 'auto', label: 'Auto', description: 'Sandbox mit Schreibzugriff, keine Rückfragen' },
    { id: 'full-access', label: 'Alles erlauben', description: 'Keine Sandbox, keine Rückfragen', danger: true }
  ]
}

export interface SavedPrompt {
  id: string
  title: string
  body: string
  updatedAt: number
}

export interface McpServerEntry {
  provider: Provider
  name: string
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled' | 'unknown'
  source: string
  tools?: number
  detail?: string
  command?: string
}

export interface Automation {
  id: string
  name: string
  cron: string
  enabled: boolean
  provider: Provider
  cwd: string
  prompt: string
  /** 'new' starts a fresh session per run, 'session' appends to an existing one. */
  mode: 'new' | 'session'
  sessionId?: string
  useWorktree?: boolean
  lastRun?: number
  nextRun?: number
  history: { at: number; ok: boolean; sessionId?: string; summary: string }[]
}

export interface UsageStats {
  perProvider: Record<Provider, { turns: number; costUsd: number; inputTokens: number; outputTokens: number; durationMs: number }>
  perDay: { day: string; costUsd: number; turns: number; claude: number; codex: number }[]
  perSession: { id: string; title: string; provider: Provider; turns: number; costUsd: number; tokens: number; lastAt: number }[]
}

/** Instruction both agents get so they use the embedded browser instead of launching their own. */
export const BROWSER_GUIDE = 'Agent Desk stellt dir einen eingebetteten Browser bereit (MCP-Server agent_desk_browser mit Tools wie browser_navigate, browser_snapshot, browser_click, browser_type, browser_fill_form, browser_press_key, browser_tabs, browser_take_screenshot, browser_wait_for, browser_evaluate, browser_navigate_back). Wenn der Benutzer etwas im Browser, auf einer Webseite oder online erledigt haben will, benutze ausschliesslich diese Tools; die Seiten sind für den Benutzer live im Browser-Panel sichtbar und Logins bleiben erhalten. Starte niemals einen eigenen Browser, installiere kein Playwright, Puppeteer oder Chrome und verwende keine Skripte dafür. Öffne mit browser_tabs bei Bedarf einen neuen Tab, statt den aktuellen Tab des Benutzers zu übernehmen.'

/** Window parts outside the web page that the own design can change (CSS variables, desktop app only). */
export interface WindowStyle {
  /** Classic design: window colour behind the page (visible while resizing). */
  background?: string
  /** Liquid Glass tint as #RRGGBBAA. */
  glassTint?: string
  /** Liquid Glass material, e.g. 'regular', 'clear', 'sidebar'. */
  glassVariant?: string
  /** Position of the macOS window buttons. */
  trafficLights?: { x: number; y: number }
}

/** A mod file of a design and whether the user has it switched on. */
export interface ModInfo {
  file: string
  enabled: boolean
  /** Its first comment line, describing what it does. */
  summary?: string
}

/** One of the user's own designs (a folder under ~/.agent-desk/designs, see main/core/look.ts). */
export interface DesignInfo {
  /** Folder name, also the id. */
  slug: string
  name: string
  /** Mod files in its mods/ folder, each with its own switch. */
  mods: ModInfo[]
  /** Changes with the thumbnail (preview.jpg); undefined while there is none. */
  preview?: number
  updatedAt: number
}

/** The user's own designs and which one the app shows. */
export interface LookInfo {
  /** Folder that holds all designs. */
  root: string
  designs: DesignInfo[]
  /** The design loaded in the app (null while there is none). */
  active: string | null
  /** Folder of the active design. */
  dir: string | null
  /** Load the active design and its mods (switch: Designs dialog or ⌘⇧L). */
  enabled: boolean
  /** Changes with every edit of the active design's theme.css or assets, so clients reload the stylesheet. */
  version: number
  /** Mods of the active design that are switched on, i.e. what clients load (see lib/mod-api.ts). */
  mods: string[]
  /** Run the mods (own switch). */
  modsEnabled: boolean
  /** Changes with every edit in the active design's mods/, so clients reload them. */
  modsVersion: number
}

export interface BrowserStatus {
  running: boolean
  available: boolean
  endpoint?: string
  error?: string
  tabs: { id: string; url: string; title: string }[]
  active?: string
}

export interface BrowserInput {
  kind: 'click' | 'move' | 'wheel' | 'text' | 'key' | 'navigate' | 'back' | 'forward' | 'reload'
  x?: number
  y?: number
  button?: 'left' | 'right' | 'middle'
  clickCount?: number
  deltaX?: number
  deltaY?: number
  text?: string
  key?: string
  code?: string
  keyCode?: number
  modifiers?: number
  url?: string
}

export interface ExternalAutomationInfo {
  source: 'codex'
  id: string
  name: string
  prompt: string
  cron: string
  cronNote?: string
  active: boolean
  cwd?: string
  sessionId?: string
  alreadyImported: boolean
}

export interface CreateSessionInput {
  provider: Provider
  projectPath: string
  useWorktree: boolean
  title?: string
  model?: string
  effort?: string
  permissionMode?: string
}

export interface ForkSessionInput {
  id: string
  provider: Provider
  title?: string
  useWorktree: boolean
}

// ---- client -> server -------------------------------------------------------
export type ClientMessage =
  | { t: 'hello' }
  | { t: 'session.create'; req: string; input: CreateSessionInput }
  | { t: 'session.delete'; id: string; removeWorktree: boolean }
  | { t: 'session.open'; id: string }
  | { t: 'session.rename'; id: string; title: string }
  | { t: 'session.setCwd'; id: string; cwd: string }
  | { t: 'session.createParallel'; req: string; input: { projectPath: string; title?: string; prompt: string; providers: Provider[]; useWorktree: boolean } }
  | { t: 'stats.get' }
  | { t: 'prompts.list' }
  | { t: 'prompts.save'; prompt: Partial<SavedPrompt> & { title: string; body: string } }
  | { t: 'prompts.delete'; id: string }
  | { t: 'mcp.list'; sessionId?: string }
  | { t: 'mcp.action'; provider: Provider; name: string; action: 'reconnect' | 'enable' | 'disable' | 'reload'; sessionId?: string }
  | { t: 'diff.revert'; sessionId: string; path: string; hunk?: string }
  | { t: 'diff.open'; sessionId: string; path: string }
  | { t: 'tunnel.config'; token: string; hostname: string }
  | { t: 'automations.list' }
  | { t: 'automations.save'; automation: Partial<Automation> & { name: string; cron: string; provider: Provider; cwd: string; prompt: string } }
  | { t: 'automations.delete'; id: string }
  | { t: 'automations.run'; id: string }
  | { t: 'automations.scanExternal' }
  | { t: 'automations.import'; ids: string[] }
  | { t: 'browser.subscribe'; on: boolean }
  | { t: 'browser.start' }
  | { t: 'browser.stop' }
  | { t: 'browser.select'; pageId: string }
  | { t: 'browser.newTab'; url?: string }
  | { t: 'browser.closeTab'; pageId: string }
  | { t: 'browser.input'; ev: BrowserInput }
  | { t: 'link.open'; url: string; external: boolean }
  | { t: 'session.settings'; id: string; model?: string | null; effort?: string | null; permissionMode?: string | null; browser?: boolean | null }
  | { t: 'session.fork'; req: string; input: ForkSessionInput }
  | { t: 'session.rewind'; sessionId: string; blockId: string; restoreFiles: boolean }
  | { t: 'session.archive'; id: string; archived: boolean }
  /** `accountId`: Claude account whose model list is wanted (default account when omitted). */
  | { t: 'models.list'; force?: boolean; accountId?: string }
  | { t: 'prompt'; sessionId: string; text: string; attachments?: { name: string; mime: string; data: string }[] }
  | { t: 'commands.list'; sessionId: string }
  | { t: 'search'; query: string }
  | { t: 'github.info'; sessionId: string }
  | { t: 'github.action'; sessionId: string; action: 'push' | 'pr.create' | 'session.fromIssue'; number?: number; provider?: Provider; useWorktree?: boolean; req?: string }
  | { t: 'interrupt'; sessionId: string }
  | { t: 'queue.remove'; sessionId: string; blockId: string }
  | { t: 'question.answer'; sessionId: string; requestId: string; answers: Record<string, string> }
  | { t: 'task.stop'; sessionId: string; taskId: string }
  | { t: 'approval.respond'; sessionId: string; requestId: string; decision: ApprovalDecision }
  | { t: 'diff.get'; sessionId: string }
  | { t: 'term.open'; sessionId: string; cols: number; rows: number }
  | { t: 'term.input'; sessionId: string; data: string }
  | { t: 'term.resize'; sessionId: string; cols: number; rows: number }
  | { t: 'group.create'; name: string }
  | { t: 'group.rename'; id: string; name: string }
  | { t: 'group.delete'; id: string }
  | { t: 'group.toggle'; id: string; collapsed: boolean }
  | { t: 'session.move'; id: string; groupId: string | null }
  | { t: 'import.scan' }
  | { t: 'import.run'; items: { provider: Provider; providerSessionId: string }[]; groupId?: string | null }
  | { t: 'projects.list' }
  | { t: 'fs.list'; path: string }
  | { t: 'remote.info' }
  | { t: 'providers.status' }
  | { t: 'usage.get' }
  | { t: 'tunnel.start'; kind: TunnelKind }
  | { t: 'tunnel.stop'; kind: TunnelKind }
  | { t: 'accounts.list' }
  | { t: 'plugins.list'; provider: Provider; accountId?: string; refresh?: boolean }
  | { t: 'plugins.action'; req: string; provider: Provider; action: PluginAction; id: string; accountId?: string; allAccounts?: boolean; acceptCommand?: string }
  | { t: 'plugins.marketplace'; req: string; provider: Provider; action: 'add' | 'remove' | 'update'; source?: string; name?: string; accountId?: string; allAccounts?: boolean }
  | { t: 'plugins.reload'; req: string }
  | { t: 'accounts.add'; label: string }
  | { t: 'accounts.remove'; id: string }
  | { t: 'accounts.login'; id: string; sessionId: string }
  | { t: 'session.account'; id: string; accountId: string | null }
  /** `design`: make that design the active one. */
  | { t: 'look.set'; enabled?: boolean; mods?: boolean; design?: string }
  /** Opens (or creates) the chat that works on a design (default: the active one; creates a first design if needed). */
  | { t: 'look.session'; req: string; provider: Provider; design?: string }
  | { t: 'look.reveal'; design?: string }
  /** New design, empty or as a copy of `from` ("save as"); it becomes the active one. */
  | { t: 'design.create'; req: string; name: string; from?: string }
  | { t: 'design.rename'; req: string; slug: string; name: string }
  /** Moves the design to the Trash and archives its chats. */
  | { t: 'design.delete'; req: string; slug: string }
  /** Switches one mod of a design on or off (the file stays). */
  | { t: 'mod.set'; design: string; file: string; enabled: boolean }

// ---- server -> client -------------------------------------------------------
export type ServerMessage =
  | { t: 'hello'; sessions: Session[]; groups: Group[]; version: string }
  | { t: 'sessions'; sessions: Session[] }
  | { t: 'groups'; groups: Group[] }
  | { t: 'import.candidates'; candidates: ImportCandidate[]; errors: string[] }
  | { t: 'import.done'; imported: number; errors: string[] }
  | { t: 'session.update'; session: Session }
  | { t: 'session.removed'; id: string }
  | { t: 'session.created'; req: string; session?: Session; error?: string }
  | { t: 'session.blocks'; sessionId: string; blocks: Block[] }
  | { t: 'block.upsert'; sessionId: string; block: Block }
  | { t: 'block.delta'; sessionId: string; blockId: string; delta: string }
  | { t: 'block.remove'; sessionId: string; blockId: string }
  | { t: 'diff'; sessionId: string; files: DiffFile[]; error?: string }
  | { t: 'term.data'; sessionId: string; data: string }
  | { t: 'term.exit'; sessionId: string }
  | { t: 'projects'; recent: string[]; home: string }
  | { t: 'fs.list'; path: string; dirs: string[]; isGitRepo: boolean; error?: string }
  | { t: 'remote.info'; info: RemoteInfo }
  | { t: 'providers.status'; statuses: ProviderStatus[] }
  /** `accountId`: the Claude account the claude list belongs to. */
  | { t: 'models'; models: Record<Provider, ModelOption[]>; accountId?: string }
  | { t: 'usage'; usage: ProviderUsage[] }
  | { t: 'accounts'; accounts: AccountInfo[] }
  | { t: 'plugins.state'; state: PluginsState }
  | {
      t: 'plugins.result'
      req: string
      ok: boolean
      message: string
      /** A plugin wants to run its own install command: show it and ask before accepting. */
      confirm?: { command: string; sha256: string; id: string; provider: Provider; action: PluginAction }
      appsNeedingAuth?: { name: string; installUrl: string | null }[]
    }
  /** Plugins changed: drop cached slash lists; `commands` carries fresh lists for running sessions. */
  | { t: 'commands.invalidate'; commands?: Record<string, SlashCommandInfo[]> }
  | { t: 'accounts.loginStarted'; sessionId: string; accountId: string }
  | { t: 'session.rewound'; sessionId: string; text: string; error?: string }
  | { t: 'commands'; sessionId: string; commands: SlashCommandInfo[] }
  | { t: 'search.results'; query: string; results: SearchHit[] }
  | { t: 'github.info'; info: GitHubInfo }
  | { t: 'github.result'; sessionId: string; action: string; ok: boolean; message: string; url?: string }
  | { t: 'stats'; stats: UsageStats }
  | { t: 'prompts'; prompts: SavedPrompt[] }
  | { t: 'mcp'; servers: McpServerEntry[]; errors: string[] }
  | { t: 'automations'; automations: Automation[] }
  | { t: 'automations.external'; items: ExternalAutomationInfo[] }
  | { t: 'browser.status'; status: BrowserStatus }
  | { t: 'browser.frame'; pageId: string; data: string; meta: Record<string, number> }
  | { t: 'browser.opened'; url: string }
  | { t: 'notify'; sessionId: string; title: string; body: string; kind: 'done' | 'approval' | 'error' }
  | { t: 'error'; message: string }
  | { t: 'look'; look: LookInfo }
  | { t: 'design.result'; req: string; ok: boolean; slug?: string; message?: string }

export const DEFAULT_PORT = 47821
