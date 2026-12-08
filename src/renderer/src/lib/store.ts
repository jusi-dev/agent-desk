import { create } from 'zustand'
import { applyTheme, rememberTheme, storedTheme, type ThemeName } from './theme'
import type { AccountInfo, LookInfo, PluginsState, PluginAction, Block, DiffFile, GitHubInfo, Group, ImportCandidate, ModelOption, Provider, ProviderStatus, ProviderUsage, RemoteInfo, SearchHit, ServerMessage, Session, SlashCommandInfo, Automation, McpServerEntry, SavedPrompt, UsageStats, BrowserStatus, ExternalAutomationInfo } from '@shared/protocol'
import type { Client } from './ws'

export type Tab = 'chat' | 'diff' | 'tasks' | 'github'

/** This window shows one chat on its own (opened with "In eigenem Fenster"). */
const POPOUT = new URLSearchParams(location.search).get('popout')

const readPanes = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem('agentDesk.panes') ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 2) : []
  } catch {
    return []
  }
}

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
  /** Codex list and the default Claude account's list. */
  models: Record<Provider, ModelOption[]> | null
  /** Claude model lists per account id ('default' included); accounts can differ by plan. */
  claudeModels: Record<string, ModelOption[]>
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
  /** The user's own design (theme.css), see lib/look.ts. */
  look: LookInfo | null
  /** Short notice at the bottom of the window (see lib/mods.ts toast()). */
  toast: { text: string; id: number } | null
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
  /** The focused chat (in split view: the pane last clicked). */
  activeId: string | null
  /** Chats in the main area: one, or two side by side (split view). */
  panes: string[]
  /** Width share of the left pane in split view. */
  splitRatio: number
  setSplitRatio(r: number): void
  /** Set when this window shows one chat on its own. */
  popout: string | null
  /** Chats that currently have a window of their own (desktop). */
  popouts: string[]
  blocks: Record<string, Block[]>
  diffs: Record<string, { files: DiffFile[]; error?: string; loadedAt: number }>
  /** Open tab per session (chat, diff, …). */
  tabs: Record<string, Tab>
  sidebarOpen: boolean
  remote: RemoteInfo | null
  providers: ProviderStatus[]
  projects: { recent: string[]; home: string }
  fsList: { path: string; dirs: string[]; isGitRepo: boolean; error?: string } | null
  dialog: 'none' | 'new' | 'remote' | 'import' | 'usage' | 'search' | 'stats' | 'prompts' | 'mcp' | 'automations' | 'compare' | 'accounts' | 'plugins' | 'designs'
  lastError: string | null
  theme: ThemeName
  setTheme(t: ThemeName): void
  drafts: Record<string, string>
  setDraft(sessionId: string, text: string): void

  setClient(c: Client, isDesktop: boolean, httpUrl: string, token: string): void
  setConnection(s: State['connection']): void
  handle(msg: ServerMessage): void
  select(id: string | null): void
  /** Split view: show a chat next to the focused one. */
  openBeside(id: string): void
  /** Split view: close one side. */
  closePane(id: string): void
  setTab(sessionId: string, t: Tab): void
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
  claudeModels: {},
  usage: {},
  stats: null,
  prompts: [],
  mcp: null,
  automations: [],
  externalAutomations: null,
  browser: null,
  look: null,
  toast: null,
  // Pop-out windows start without a panel and keep theirs to themselves.
  sidePanel: POPOUT ? null : (localStorage.getItem('agentDesk.sidePanel') as 'browser' | 'terminal' | null) || (new URLSearchParams(location.search).get('panel') === 'browser' ? 'browser' : null),
  setSidePanel: (p) => {
    if (!POPOUT) localStorage.setItem('agentDesk.sidePanel', p ?? '')
    set({ sidePanel: p })
  },
  terminalSlot: null,
  setTerminalSlot: (terminalSlot) => set({ terminalSlot }),
  browserFrame: null,
  importCandidates: null,
  importErrors: [],
  importResult: null,
  activeId: POPOUT ?? localStorage.getItem('agentDesk.active'),
  panes: POPOUT ? [POPOUT] : readPanes(),
  splitRatio: Number(localStorage.getItem('agentDesk.splitRatio')) || 0.5,
  setSplitRatio: (splitRatio) => {
    localStorage.setItem('agentDesk.splitRatio', String(splitRatio))
    set({ splitRatio })
  },
  popout: POPOUT,
  popouts: [],
  blocks: {},
  diffs: {},
  tabs: {},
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
    const st = get()
    // A pop-out window stays on its chat.
    if (st.popout && id !== st.popout) return
    // Split view: a chat already shown just gets the focus, any other replaces the focused side.
    const panes = !id ? [] : st.panes.includes(id) ? st.panes : st.panes.length === 2 ? st.panes.map((p) => (p === st.activeId ? id : p)) : [id]
    const fresh = !!id && !st.panes.includes(id)
    if (!st.popout) {
      if (id) localStorage.setItem('agentDesk.active', id)
      else localStorage.removeItem('agentDesk.active')
      localStorage.setItem('agentDesk.panes', JSON.stringify(panes))
    }
    set({
      activeId: id,
      panes,
      tabs: id && fresh ? { ...st.tabs, [id]: 'chat' } : st.tabs,
      sidebarOpen: window.innerWidth > 800 ? st.sidebarOpen : false
    })
    if (id && !st.blocks[id]) st.client?.send({ t: 'session.open', id })
  },
  openBeside: (id) => {
    const st = get()
    if (st.popout) return
    if (st.panes.includes(id)) return get().select(id)
    const cur = st.activeId && st.panes.includes(st.activeId) ? st.activeId : null
    const panes = !cur ? [id] : st.panes.length === 2 ? st.panes.map((p) => (p === cur ? p : id)) : [cur, id]
    localStorage.setItem('agentDesk.panes', JSON.stringify(panes))
    localStorage.setItem('agentDesk.active', id)
    set({ panes, activeId: id, tabs: { ...st.tabs, [id]: 'chat' } })
    if (!st.blocks[id]) st.client?.send({ t: 'session.open', id })
  },
  closePane: (id) => {
    const st = get()
    const panes = st.panes.filter((p) => p !== id)
    const activeId = st.activeId && panes.includes(st.activeId) ? st.activeId : (panes[0] ?? null)
    localStorage.setItem('agentDesk.panes', JSON.stringify(panes))
    if (activeId) localStorage.setItem('agentDesk.active', activeId)
    set({ panes, activeId })
  },
  setTab: (sessionId, tab) => set({ tabs: { ...get().tabs, [sessionId]: tab } }),
  setSidebar: (sidebarOpen) => set({ sidebarOpen }),
  setDialog: (dialog) => set({ dialog, importResult: null, importCandidates: dialog === 'import' ? null : get().importCandidates }),
  clearError: () => set({ lastError: null }),

  handle: (msg) => {
    const s = get()
    switch (msg.t) {
      case 'hello': {
        set({ sessions: msg.sessions, groups: msg.groups, version: msg.version })
        const exists = (id: string | null): id is string => !!id && msg.sessions.some((x) => x.id === id)
        const active = exists(s.activeId) ? s.activeId : (msg.sessions[0]?.id ?? null)
        let panes = s.panes.filter(exists)
        if (active && !panes.includes(active)) panes = panes.length === 2 ? [panes[0], active] : [...panes, active].slice(-2)
        set({ activeId: active, panes, blocks: {} })
        for (const id of panes) s.client?.send({ t: 'session.open', id })
        break
      }
      case 'sessions':
        set({ sessions: msg.sessions })
        break
      case 'groups':
        set({ groups: msg.groups })
        break
      case 'models': {
        const acct = msg.accountId ?? 'default'
        set({
          models: { claude: acct === 'default' ? msg.models.claude : (s.models?.claude ?? msg.models.claude), codex: msg.models.codex },
          claudeModels: { ...s.claudeModels, [acct]: msg.models.claude }
        })
        break
      }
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
      case 'look':
        set({ look: msg.look })
        break
      case 'design.result':
        if (!msg.ok) set({ lastError: msg.message ?? 'Design-Aktion fehlgeschlagen' })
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
        // The login runs in the session's terminal, which lives in the right-hand panel.
        get().setSidePanel('terminal')
        set({ dialog: 'none' })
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
        let panes = s.panes.filter((p) => p !== msg.id)
        const activeId = s.activeId === msg.id ? (panes[0] ?? sessions[0]?.id ?? null) : s.activeId
        if (activeId && !panes.includes(activeId)) panes = [activeId]
        set({ sessions, blocks, panes, activeId })
        if (activeId && activeId !== s.activeId && !blocks[activeId]) s.client?.send({ t: 'session.open', id: activeId })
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
      case 'block.remove': {
        pendingDeltas.get(msg.sessionId)?.delete(msg.blockId)
        const list = s.blocks[msg.sessionId]
        if (list) set({ blocks: { ...s.blocks, [msg.sessionId]: list.filter((b) => b.id !== msg.blockId) } })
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
