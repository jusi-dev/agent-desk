import { create } from 'zustand'
import { applyTheme, rememberTheme, storedTheme, type ThemeName } from './theme'
import type { AccountInfo, PluginsState, PluginAction, Block, DiffFile, GitHubInfo, Group, ImportCandidate, ModelOption, Provider, ProviderStatus, ProviderUsage, RemoteInfo, SearchHit, ServerMessage, Session, SlashCommandInfo, Automation, McpServerEntry, SavedPrompt, UsageStats, BrowserStatus, ExternalAutomationInfo } from '@shared/protocol'
import type { Client } from './ws'

export type Tab = 'chat' | 'diff' | 'terminal' | 'tasks' | 'github'

interface State {
  client: Client | null
  httpUrl: string
  token: string
  commands: Record<string, SlashCommandInfo[]>
  searchResults: { query: string; results: SearchHit[] } | null
  github: Record<string, GitHubInfo>
  githubResult: { sessionId: string; ok: boolean; message: string; url?: string } | null
  connection: 'connecting' | 'open' | 'closed' | 'unauthorized'
  isDesktop: boolean
  version: string
  sessions: Session[]
  groups: Group[]
  models: Record<Provider, ModelOption[]> | null
  usage: Partial<Record<Provider, ProviderUsage>>
  /** Claude usage per account id (default = 'default'). */
  accountUsage: Record<string, ProviderUsage>
  accounts: AccountInfo[]
  plugins: Partial<Record<Provider, PluginsState>>
  /** Results of plugin actions by request id; `confirm` asks before running a plugin's own install command. */
  pluginResults: Record<string, { ok: boolean; message: string; confirm?: { command: string; sha256: string; id: string; provider: Provider; action: PluginAction }; appsNeedingAuth?: { name: string; installUrl: string | null }[] }>
  stats: UsageStats | null
  prompts: SavedPrompt[]
  mcp: { servers: McpServerEntry[]; errors: string[] } | null
  automations: Automation[]
  externalAutomations: ExternalAutomationInfo[] | null
  browser: BrowserStatus | null
  /** Right-hand panel content. */
  sidePanel: 'browser' | 'terminal' | null
  setSidePanel(p: 'browser' | 'terminal' | null): void
  /** DOM slot inside the side panel the terminal is portaled into. */
  terminalSlot: HTMLElement | null
  setTerminalSlot(el: HTMLElement | null): void
  browserFrame: { pageId: string; data: string; meta: Record<string, number> } | null
  importCandidates: ImportCandidate[] | null
  importErrors: string[]
  importResult: { imported: number; errors: string[] } | null
  activeId: string | null
  blocks: Record<string, Block[]>
  diffs: Record<string, { files: DiffFile[]; error?: string; loadedAt: number }>
  tab: Tab
  sidebarOpen: boolean
  remote: RemoteInfo | null
  providers: ProviderStatus[]
  projects: { recent: string[]; home: string }
  fsList: { path: string; dirs: string[]; isGitRepo: boolean; error?: string } | null
  dialog: 'none' | 'new' | 'remote' | 'import' | 'usage' | 'search' | 'stats' | 'prompts' | 'mcp' | 'automations' | 'compare' | 'accounts' | 'plugins'
  lastError: string | null
  theme: ThemeName
  setTheme(t: ThemeName): void
  drafts: Record<string, string>
  setDraft(sessionId: string, text: string): void

  setClient(c: Client, isDesktop: boolean, httpUrl: string, token: string): void
  setConnection(s: State['connection']): void
  handle(msg: ServerMessage): void
  select(id: string | null): void
  setTab(t: Tab): void
  setSidebar(open: boolean): void
  setDialog(d: State['dialog']): void
  clearError(): void
}

// Streaming deltas arrive many times per second; apply them in batches to keep React work low.
const pendingDeltas = new Map<string, Map<string, string>>()
let deltaTimer: ReturnType<typeof setTimeout> | null = null
function flushDeltas(): void {
  deltaTimer = null
  const s = useStore.getState()
  const blocks = { ...s.blocks }
  for (const [sessionId, per] of pendingDeltas) {
    const list = blocks[sessionId]
    if (!list) continue
    blocks[sessionId] = list.map((b) => {
      const d = per.get(b.id)
      return d && (b.kind === 'assistant' || b.kind === 'thinking') ? { ...b, text: b.text + d } : b
    })
  }
  pendingDeltas.clear()
  useStore.setState({ blocks })
}

export const useStore = create<State>((set, get) => ({
  client: null,
  httpUrl: '',
  token: '',
  commands: {},
  searchResults: null,
  github: {},
  githubResult: null,
  connection: 'connecting',
  isDesktop: false,
  version: '',
  sessions: [],
  groups: [],
  models: null,
  usage: {},
  stats: null,
  prompts: [],
  mcp: null,
  automations: [],
  externalAutomations: null,
  browser: null,
  sidePanel: (localStorage.getItem('agentDesk.sidePanel') as 'browser' | 'terminal' | null) || (new URLSearchParams(location.search).get('panel') === 'browser' ? 'browser' : null),
  setSidePanel: (p) => {
    localStorage.setItem('agentDesk.sidePanel', p ?? '')
    set({ sidePanel: p })
  },
  terminalSlot: null,
  setTerminalSlot: (terminalSlot) => set({ terminalSlot }),
  browserFrame: null,
  importCandidates: null,
  importErrors: [],
  importResult: null,
  activeId: localStorage.getItem('agentDesk.active'),
  blocks: {},
  diffs: {},
  tab: 'chat',
  sidebarOpen: window.innerWidth > 800,
  remote: null,
  providers: [],
  projects: { recent: [], home: '' },
  fsList: null,
  dialog: 'none',
  accountUsage: {},
  accounts: [],
  plugins: {},
  pluginResults: {},
  lastError: null,
  theme: storedTheme(),
  setTheme: (theme) => {
    set({ theme })
    if (window.agentDesk) {
      // Desktop: the main process swaps in a window with the right material and the new page
      // loads with this design; only apply locally when no rebuild happens (e.g. same theme).
      rememberTheme(theme)
      void window.agentDesk
        .setTheme(theme)
        .then((r) => {
          if (!r?.recreate) applyTheme(theme)
        })
        .catch(() => applyTheme(theme))
      return
    }
    applyTheme(theme)
  },
  drafts: JSON.parse(localStorage.getItem('agentDesk.drafts') ?? '{}'),
  setDraft: (sessionId, text) =>
    set((st) => {
      const drafts = { ...st.drafts, [sessionId]: text }
      if (!text) delete drafts[sessionId]
      localStorage.setItem('agentDesk.drafts', JSON.stringify(drafts))
      return { drafts }
    }),

  setClient: (client, isDesktop, httpUrl, token) => set({ client, isDesktop, httpUrl, token }),
  setConnection: (connection) => set({ connection }),
  select: (id) => {
    if (id) localStorage.setItem('agentDesk.active', id)
    else localStorage.removeItem('agentDesk.active')
    set({ activeId: id, tab: 'chat', sidebarOpen: window.innerWidth > 800 ? get().sidebarOpen : false })
    if (id && !get().blocks[id]) get().client?.send({ t: 'session.open', id })
  },
  setTab: (tab) => set({ tab }),
  setSidebar: (sidebarOpen) => set({ sidebarOpen }),
  setDialog: (dialog) => set({ dialog, importResult: null, importCandidates: dialog === 'import' ? null : get().importCandidates }),
  clearError: () => set({ lastError: null }),

  handle: (msg) => {
    const s = get()
    switch (msg.t) {
      case 'hello': {
        set({ sessions: msg.sessions, groups: msg.groups, version: msg.version })
        const active = s.activeId && msg.sessions.some((x) => x.id === s.activeId) ? s.activeId : msg.sessions[0]?.id ?? null
        set({ activeId: active, blocks: {} })
        if (active) s.client?.send({ t: 'session.open', id: active })
        break
      }
      case 'sessions':
        set({ sessions: msg.sessions })
        break
      case 'groups':
        set({ groups: msg.groups })
        break
      case 'models':
        set({ models: msg.models })
        break
      case 'stats':
        set({ stats: msg.stats })
        break
      case 'prompts':
        set({ prompts: msg.prompts })
        break
      case 'mcp':
        set({ mcp: { servers: msg.servers, errors: msg.errors } })
        break
      case 'automations':
        set({ automations: msg.automations })
        break
      case 'automations.external':
        set({ externalAutomations: msg.items })
        break
      case 'browser.status':
        set({ browser: msg.status })
        break
      case 'browser.opened':
        get().setSidePanel('browser')
        break
      case 'browser.frame':
        set({ browserFrame: { pageId: msg.pageId, data: msg.data, meta: msg.meta } })
        break
      case 'usage': {
        const usage = { ...s.usage }
        const accountUsage = { ...s.accountUsage }
        for (const u of msg.usage) {
          if (u.provider === 'claude') {
            accountUsage[u.accountId ?? 'default'] = u
            if (!u.accountId || u.accountId === 'default') usage.claude = u
          } else usage[u.provider] = u
        }
        set({ usage, accountUsage })
        break
      }
      case 'plugins.state':
        set({ plugins: { ...s.plugins, [msg.state.provider]: msg.state } })
        break
      case 'plugins.result':
        set({ pluginResults: { ...s.pluginResults, [msg.req]: { ok: msg.ok, message: msg.message, confirm: msg.confirm, appsNeedingAuth: msg.appsNeedingAuth } } })
        break
      case 'commands.invalidate':
        // Plugins changed: take fresh lists where the server sent them, refetch the rest on the next "/".
        set({ commands: msg.commands ? { ...msg.commands } : {} })
        break
      case 'accounts':
        set({ accounts: msg.accounts })
        break
      case 'accounts.loginStarted':
        set({ tab: 'terminal', dialog: 'none' })
        break
      case 'import.candidates':
        set({ importCandidates: msg.candidates, importErrors: msg.errors })
        break
      case 'import.done':
        set({ importResult: { imported: msg.imported, errors: msg.errors }, importCandidates: null })
        break
      case 'session.update':
        set({ sessions: s.sessions.map((x) => (x.id === msg.session.id ? msg.session : x)) })
        break
      case 'session.removed': {
        const sessions = s.sessions.filter((x) => x.id !== msg.id)
        const { [msg.id]: _drop, ...blocks } = s.blocks
        set({ sessions, blocks, activeId: s.activeId === msg.id ? sessions[0]?.id ?? null : s.activeId })
        if (s.activeId === msg.id && sessions[0]) s.client?.send({ t: 'session.open', id: sessions[0].id })
        break
      }
      case 'session.blocks':
        set({ blocks: { ...s.blocks, [msg.sessionId]: msg.blocks } })
        break
      case 'block.delta': {
        if (!s.blocks[msg.sessionId]) break
        let per = pendingDeltas.get(msg.sessionId)
        if (!per) pendingDeltas.set(msg.sessionId, (per = new Map()))
        per.set(msg.blockId, (per.get(msg.blockId) ?? '') + msg.delta)
        if (!deltaTimer) deltaTimer = setTimeout(flushDeltas, 50)
        break
      }
      case 'block.upsert': {
        // An upsert carries the full text: drop any queued deltas for that block.
        pendingDeltas.get(msg.sessionId)?.delete(msg.block.id)
        const list = s.blocks[msg.sessionId]
        if (!list) break
        const i = list.findIndex((b) => b.id === msg.block.id)
        const next = i >= 0 ? list.map((b, j) => (j === i ? msg.block : b)) : [...list, msg.block]
        set({ blocks: { ...s.blocks, [msg.sessionId]: next } })
        break
      }
      case 'diff':
        set({ diffs: { ...s.diffs, [msg.sessionId]: { files: msg.files, error: msg.error, loadedAt: Date.now() } } })
        break
      case 'remote.info':
        set({ remote: msg.info })
        break
      case 'providers.status':
        set({ providers: msg.statuses })
        break
      case 'projects':
        set({ projects: { recent: msg.recent, home: msg.home } })
        break
      case 'fs.list':
        set({ fsList: msg })
        break
      case 'error':
        set({ lastError: msg.message })
        break
      case 'commands':
        set({ commands: { ...s.commands, [msg.sessionId]: msg.commands } })
        break
      case 'search.results':
        set({ searchResults: { query: msg.query, results: msg.results } })
        break
      case 'github.info':
        set({ github: { ...s.github, [msg.info.sessionId]: msg.info } })
        break
      case 'github.result':
        set({ githubResult: { sessionId: msg.sessionId, ok: msg.ok, message: msg.message, url: msg.url } })
        break
      case 'session.rewound': {
        if (msg.error) set({ lastError: msg.error })
        else set({ drafts: { ...s.drafts, [msg.sessionId]: msg.text } })
        break
      }
      case 'notify': {
        // Desktop window: the main process shows native notifications. Browsers: Web Notifications when hidden.
        if (!s.isDesktop && document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          const n = new Notification(msg.title, { body: msg.body, tag: msg.sessionId })
          n.onclick = () => {
            window.focus()
            get().select(msg.sessionId)
          }
        }
        break
      }
      case 'session.created':
        if (msg.error) set({ lastError: msg.error })
        else if (msg.session) {
          set({ sessions: [msg.session, ...s.sessions.filter((x) => x.id !== msg.session!.id)], dialog: 'none' })
          get().select(msg.session.id)
        }
        break
      default:
        break
    }
  }
}))
