import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { existsSync, readdirSync, statSync, createReadStream } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { homedir, networkInterfaces } from 'node:os'
import { WebSocketServer, WebSocket } from 'ws'
import QRCode from 'qrcode'
import type {
  Automation,
  ExternalAutomationInfo,
  McpServerEntry,
  SavedPrompt,
  UsageStats,
  ApprovalDecision,
  Attachment,
  Block,
  ClientMessage,
  SearchHit,
  CreateSessionInput,
  ForkSessionInput,
  ImportCandidate,
  ModelOption,
  Provider,
  RemoteInfo,
  ServerMessage,
  Session
} from '@shared/protocol'
import { loadConfig, rememberProject } from './config'
import { SessionStore } from './sessions'
import { TerminalManager } from './terminal'
import { collectDiff, createWorktree, git, isGitRepo, removeWorktree } from './git/worktree'
import { execFile } from 'node:child_process'
import type { AgentProvider, McpSpec, SessionSink } from './providers/types'
import { ResumeFailedError, newId } from './providers/types'
import { ClaudeProvider } from './providers/claude'
import { CodexProvider } from './providers/codex'
import { loadClaudeSession, scanClaudeSessions } from './import/claude'
import { TunnelManager } from './tunnel'
import { Automations } from './automations'
import { mcpServerSpec, type BrowserBackend } from './browser'
import { scanCodexAutomations } from './import/automations'
import { loadConfig as cfgLoad, saveConfig, readJson, writeJson } from './config'
import { dropSnapshots, restoreSnapshot, takeSnapshot } from './git/snapshot'
import { githubAction, githubInfo } from './github'
import { addAccount, configDirFor, listAccounts, removeAccount } from './accounts'
import { claudeMarketplaceAction, claudePluginAction, claudePluginsState } from './plugins'
import { mkdirSync, writeFileSync as writeFileSyncFs } from 'node:fs'
import { dataDir } from './config'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
}

/** Plain-text transcript for handing a conversation to a different agent. Keeps the last ~40k chars. */
function transcriptForHandoff(blocks: Block[]): string {
  const parts: string[] = []
  for (const b of blocks) {
    if (b.kind === 'user') parts.push(`## Benutzer\n${b.text}`)
    else if (b.kind === 'assistant') parts.push(`## Assistent\n${b.text}`)
    else if (b.kind === 'tool') parts.push(`> Tool ${b.name}: ${b.title}${b.output ? `\n${b.output.slice(0, 800)}` : ''}`)
  }
  let text = parts.join('\n\n')
  if (text.length > 40000) text = '…\n' + text.slice(-40000)
  return `Du übernimmst eine laufende Unterhaltung von einem anderen Coding-Agenten. Hier ist der bisherige Verlauf:\n\n${text}`
}

/** Playwright MCP CLI; lives outside the asar in packaged builds. */
function playwrightMcpCli(): string {
  const pkg = require.resolve('@playwright/mcp/package.json')
  return join(pkg, '..', 'cli.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
}

const execFileP = (cmd: string, args: string[], opts: { cwd?: string; input?: string }): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { cwd: opts.cwd, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(stdout)))
    if (opts.input !== undefined) child.stdin?.end(opts.input)
  })

interface PendingApproval {
  resolve: (d: ApprovalDecision) => void
  blockId: string
}

/**
 * The core: owns sessions, providers, terminals and fans events out to every
 * connected client over WebSocket. The Electron window and remote browsers
 * are all just clients of this server.
 */
export class CoreServer {
  private http: Server
  private wss: WebSocketServer
  private clients = new Set<WebSocket>()
  private store = new SessionStore()
  private providers: Record<Provider, AgentProvider>
  private claude = new ClaudeProvider()
  private codex = new CodexProvider()
  private terms: TerminalManager
  private approvals = new Map<string, PendingApproval>() // requestId -> pending
  private questions = new Map<string, { resolve: (a: Record<string, string> | null) => void; blockId: string }>()
  private running = new Set<string>()
  /** Prompts sent while a turn is active, run in order afterwards. */
  private queues = new Map<string, { blockId: string; text: string; attachments?: Attachment[] }[]>()
  private version: string
  private tunnels: TunnelManager
  private automations: Automations
  private browser!: BrowserBackend
  private browserSubs = new Set<WebSocket>()
  private prompts: SavedPrompt[] = readJson<SavedPrompt[]>('prompts.json', [])
  /** Host hook (Electron main) for native notifications. */
  onNotify: (n: { sessionId: string; title: string; body: string; kind: 'done' | 'approval' | 'error' }) => void = () => {}
  /** Host hook: open a URL in the user's default browser (desktop only). */
  onOpenExternal: (url: string) => void = () => {}

  constructor(
    private staticDir: string | null,
    version: string,
    browser: BrowserBackend
  ) {
    this.version = version
    this.providers = { claude: this.claude, codex: this.codex }
    this.browser = browser
    this.browser.onStatus = (status) => this.broadcast({ t: 'browser.status', status })
    this.browser.onFrame = (pageId, data, meta) => {
      const msg = JSON.stringify({ t: 'browser.frame', pageId, data, meta })
      for (const c of this.browserSubs) if (c.readyState === WebSocket.OPEN) c.send(msg)
    }
    const browserMcp = async (session: Session): Promise<Record<string, McpSpec>> => {
      if (session.browser === false) return {}
      const endpoint = await this.browser.mcpEndpoint()
      return { agent_desk_browser: mcpServerSpec(playwrightMcpCli(), endpoint) }
    }
    this.claude.extraMcp = browserMcp
    this.codex.extraMcp = browserMcp
    this.automations = new Automations(
      (a) => this.runAutomation(a),
      (list) => this.broadcast({ t: 'automations', automations: list })
    )
    this.tunnels = new TunnelManager(loadConfig().port)
    this.tunnels.onChange = () => {
      void this.remoteInfo().then((info) => this.broadcast({ t: 'remote.info', info }))
    }
    this.claude.onUsage = (u) => this.broadcast({ t: 'usage', usage: [u] })
    this.claude.onCommands = (sessionId, commands) => this.broadcast({ t: 'commands.invalidate', commands: { [sessionId]: commands } })
    this.codex.onUsage = (u) => this.broadcast({ t: 'usage', usage: [u] })
    this.terms = new TerminalManager(
      (sessionId, data) => this.broadcast({ t: 'term.data', sessionId, data }),
      (sessionId) => this.broadcast({ t: 'term.exit', sessionId })
    )
    this.http = createServer((req, res) => this.handleHttp(req, res))
    this.wss = new WebSocketServer({ noServer: true })
    this.http.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://x')
      if (url.pathname !== '/ws' || url.searchParams.get('token') !== loadConfig().token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        socket.destroy()
        return
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws))
    })
  }

  get port(): number {
    return loadConfig().port
  }

  listen(): Promise<void> {
    const cfg = loadConfig()
    return new Promise((resolve, reject) => {
      this.http.once('error', reject)
      this.http.listen(cfg.port, cfg.listenAll ? '0.0.0.0' : '127.0.0.1', () => resolve())
    })
  }

  async close(): Promise<void> {
    await this.browser.stop()
    this.automations.stop()
    this.tunnels.stopAll()
    this.terms.killAll()
    this.store.flush()
    await Promise.all(Object.values(this.providers).map((p) => p.shutdown()))
    for (const c of this.clients) c.close()
    this.http.close()
  }

  // ------------------------------------------------------------------ http
  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname.startsWith('/attachments/')) {
      if (url.searchParams.get('token') !== loadConfig().token) {
        res.writeHead(401)
        res.end()
        return
      }
      const rel = normalize(decodeURIComponent(url.pathname.slice('/attachments/'.length))).replace(/^(\.\.[/\\])+/, '')
      const full = join(dataDir(), 'attachments', rel)
      if (!full.startsWith(join(dataDir(), 'attachments')) || !existsSync(full) || statSync(full).isDirectory()) {
        res.writeHead(404)
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': MIME[extname(full)] ?? 'application/octet-stream', 'cache-control': 'private, max-age=3600' })
      createReadStream(full).pipe(res)
      return
    }
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, version: this.version }))
      return
    }
    if (!this.staticDir) {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('agent-desk dev mode: renderer is served by Vite; run `npm run build` for remote access')
      return
    }
    let file = normalize(url.pathname).replace(/^(\.\.[/\\])+/, '')
    if (file === '/' || file === '\\') file = '/index.html'
    let full = join(this.staticDir, file)
    if (!full.startsWith(resolve(this.staticDir)) || !existsSync(full) || statSync(full).isDirectory()) {
      full = join(this.staticDir, 'index.html')
    }
    res.writeHead(200, {
      'content-type': MIME[extname(full)] ?? 'application/octet-stream',
      'cache-control': 'no-cache'
    })
    createReadStream(full).pipe(res)
  }

  // -------------------------------------------------------------- websocket
  private onConnection(ws: WebSocket): void {
    this.clients.add(ws)
    ws.on('close', () => {
      this.clients.delete(ws)
      if (this.browserSubs.delete(ws)) this.browser.subscribe(false)
    })
    ws.on('message', (raw) => {
      let msg: ClientMessage
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      this.handle(ws, msg).catch((e) => this.send(ws, { t: 'error', message: (e as Error).message }))
    })
    this.send(ws, { t: 'hello', sessions: this.store.list(), groups: this.store.listGroups(), version: this.version })
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
  }

  private broadcast(msg: ServerMessage): void {
    const data = JSON.stringify(msg)
    for (const c of this.clients) if (c.readyState === WebSocket.OPEN) c.send(data)
  }

  private async handle(ws: WebSocket, msg: ClientMessage): Promise<void> {
    switch (msg.t) {
      case 'hello':
        this.send(ws, { t: 'hello', sessions: this.store.list(), groups: this.store.listGroups(), version: this.version })
        return
      case 'session.create': {
        try {
          const session = await this.createSession(msg.input)
          this.send(ws, { t: 'session.created', req: msg.req, session })
        } catch (e) {
          this.send(ws, { t: 'session.created', req: msg.req, error: (e as Error).message })
        }
        return
      }
      case 'session.delete':
        await this.deleteSession(msg.id, msg.removeWorktree)
        return
      case 'session.open':
        this.send(ws, { t: 'session.blocks', sessionId: msg.id, blocks: this.store.getBlocks(msg.id) })
        return
      case 'session.settings': {
        const patch: Partial<Session> = {}
        if (msg.model !== undefined) patch.model = msg.model || undefined
        if (msg.effort !== undefined) patch.effort = msg.effort || undefined
        if (msg.permissionMode !== undefined) patch.permissionMode = msg.permissionMode || undefined
        if (msg.browser !== undefined) patch.browser = msg.browser === null ? undefined : msg.browser
        this.patchSession(msg.id, patch)
        // Settings apply on the next prompt: end an idle provider process so it restarts with them.
        const s = this.store.get(msg.id)
        if (s && !this.running.has(s.id)) this.providers[s.provider].dispose(s.id)
        return
      }
      case 'session.fork': {
        try {
          const session = await this.forkSession(msg.input)
          this.send(ws, { t: 'session.created', req: msg.req, session })
        } catch (e) {
          this.send(ws, { t: 'session.created', req: msg.req, error: (e as Error).message })
        }
        return
      }
      case 'session.rewind': {
        const s = this.store.get(msg.sessionId)
        if (!s) return
        if (this.running.has(s.id)) {
          this.send(ws, { t: 'session.rewound', sessionId: s.id, text: '', error: 'Session ist gerade beschäftigt' })
          return
        }
        const blocks = this.store.getBlocks(s.id)
        const idx = blocks.findIndex((b) => b.id === msg.blockId)
        const target = blocks[idx]
        if (idx < 0 || target.kind !== 'user') return
        const dropped = blocks.slice(idx).filter((b) => b.kind === 'user').length
        try {
          await this.providers[s.provider].rewind(s, target.rewindTo, dropped)
          if (s.provider === 'claude') {
            // No marker means "before the first message": start a fresh conversation.
            this.patchSession(s.id, target.rewindTo ? { resumeAt: target.rewindTo } : { providerSessionId: undefined, resumeAt: undefined, providerCheckpoint: undefined })
          }
          let fileNote = 'Dateiänderungen bleiben bestehen.'
          if (msg.restoreFiles && target.snapshot) {
            try {
              const r = await restoreSnapshot(s.cwd, target.snapshot)
              fileNote = `Dateien zurückgesetzt (${r.restored} wiederhergestellt, ${r.deleted} entfernt).`
            } catch (e) {
              fileNote = `Dateien konnten nicht zurückgesetzt werden: ${(e as Error).message}`
            }
          } else if (msg.restoreFiles && !target.snapshot) {
            fileNote = 'Kein Datei-Snapshot für diese Nachricht vorhanden.'
          }
          const kept = blocks.slice(0, idx)
          kept.push({ kind: 'system', id: newId(), ts: Date.now(), level: 'info', text: `Zurückgesprungen: ${dropped} Nachricht(en) verworfen. ${fileNote}` })
          this.store.setBlocks(s.id, kept)
          this.broadcast({ t: 'session.blocks', sessionId: s.id, blocks: kept })
          this.patchSession(s.id, { context: undefined })
          this.send(ws, { t: 'session.rewound', sessionId: s.id, text: target.text })
        } catch (e) {
          this.upsertBlock(s.id, { kind: 'system', id: newId(), ts: Date.now(), level: 'error', text: `Zurückspringen fehlgeschlagen: ${(e as Error).message}` })
          this.send(ws, { t: 'session.rewound', sessionId: s.id, text: '', error: (e as Error).message })
        }
        return
      }
      case 'session.archive':
        this.patchSession(msg.id, { archived: msg.archived })
        return
      case 'tunnel.start':
        await this.tunnels.start(msg.kind)
        return
      case 'tunnel.stop':
        await this.tunnels.stop(msg.kind)
        return
      case 'plugins.list': {
        try {
          const state = msg.provider === 'claude' ? await claudePluginsState(msg.accountId) : await this.codex.pluginsState(msg.refresh)
          this.send(ws, { t: 'plugins.state', state })
        } catch (e) {
          this.send(ws, { t: 'plugins.state', state: { provider: msg.provider, accountId: msg.accountId, plugins: [], marketplaces: [], errors: [(e as Error).message], loadedAt: Date.now() } })
        }
        return
      }
      case 'plugins.action':
      case 'plugins.marketplace': {
        const accounts = msg.allAccounts ? (await listAccounts()).map((a) => a.id) : [msg.accountId ?? 'default']
        let changed = false
        try {
          if (msg.t === 'plugins.action') {
            if (msg.provider === 'claude') {
              const r = await claudePluginAction(msg.action, msg.id, accounts, msg.acceptCommand)
              changed = r.ok
              this.send(ws, { t: 'plugins.result', req: msg.req, ok: r.ok, message: r.message, confirm: r.confirm ? { ...r.confirm, id: msg.id, provider: 'claude', action: msg.action } : undefined })
            } else {
              const r = await this.codex.pluginAction(msg.action, msg.id)
              changed = r.ok
              this.send(ws, { t: 'plugins.result', req: msg.req, ok: r.ok, message: r.message, appsNeedingAuth: r.appsNeedingAuth })
            }
          } else {
            const target = msg.action === 'add' ? msg.source?.trim() : msg.name
            if (msg.action !== 'update' && !target) throw new Error('Quelle oder Name fehlt')
            const r = msg.provider === 'claude' ? await claudeMarketplaceAction(msg.action, target, accounts) : await this.codex.marketplaceAction(msg.action, target)
            changed = r.ok
            this.send(ws, { t: 'plugins.result', req: msg.req, ok: r.ok, message: r.message })
          }
        } catch (e) {
          this.send(ws, { t: 'plugins.result', req: msg.req, ok: false, message: (e as Error).message })
        }
        if (changed) await this.afterPluginChange(msg.provider, accounts)
        const state = msg.provider === 'claude' ? await claudePluginsState(msg.accountId) : await this.codex.pluginsState()
        this.send(ws, { t: 'plugins.state', state })
        return
      }
      case 'plugins.reload': {
        await this.afterPluginChange('claude')
        await this.afterPluginChange('codex')
        this.send(ws, { t: 'plugins.result', req: msg.req, ok: true, message: 'Plugins in allen laufenden Sessions neu geladen.' })
        return
      }
      case 'accounts.list':
        this.send(ws, { t: 'accounts', accounts: await listAccounts() })
        return
      case 'accounts.add':
        addAccount(msg.label)
        this.broadcast({ t: 'accounts', accounts: await listAccounts() })
        return
      case 'accounts.remove': {
        // Stop Claude processes of this account (including ones still shutting down) and wait for them to exit;
        // a late write would otherwise recreate the folder.
        const users = this.store.list().filter((s) => s.accountId === msg.id)
        await this.claude.stopAccount(msg.id)
        removeAccount(msg.id)
        for (const s of users) this.patchSession(s.id, { accountId: undefined, providerSessionId: undefined, resumeAt: undefined, providerCheckpoint: undefined })
        this.broadcast({ t: 'accounts', accounts: await listAccounts() })
        return
      }
      case 'accounts.login': {
        // Runs the interactive login in the session's terminal so the browser flow works as in the CLI.
        const s = this.store.get(msg.sessionId)
        if (!s) return
        const dir = configDirFor(msg.id)
        const scrollback = this.terms.open(s.id, s.cwd, 100, 30)
        if (scrollback) this.send(ws, { t: 'term.data', sessionId: s.id, data: scrollback })
        const prefix = msg.id === 'default' ? '' : `CLAUDE_CONFIG_DIR=${JSON.stringify(dir)} `
        setTimeout(() => this.terms.write(s.id, `${prefix}claude auth login\n`), 400)
        this.send(ws, { t: 'accounts.loginStarted', sessionId: s.id, accountId: msg.id })
        return
      }
      case 'session.account': {
        const s = this.store.get(msg.id)
        if (!s || s.provider !== 'claude') return
        const next = msg.accountId && msg.accountId !== 'default' ? msg.accountId : undefined
        if (next === s.accountId) return
        if (this.running.has(s.id)) {
          this.send(ws, { t: 'error', message: 'Konto wechseln erst, wenn die Session nicht beschäftigt ist.' })
          return
        }
        this.providers.claude.dispose(s.id)
        const blocks = this.store.getBlocks(s.id)
        const hasHistory = blocks.some((b) => b.kind === 'user')
        // The conversation lives in the old account's config dir: start fresh there and hand the transcript over.
        this.patchSession(s.id, {
          accountId: next,
          providerSessionId: undefined,
          resumeAt: undefined,
          providerCheckpoint: undefined,
          pendingFork: undefined,
          pendingContext: hasHistory ? transcriptForHandoff(blocks) : undefined,
          context: undefined
        })
        this.upsertBlock(s.id, { kind: 'system', id: newId(), ts: Date.now(), level: 'info', text: `Konto gewechselt zu „${(await listAccounts()).find((a) => a.id === (next ?? 'default'))?.label ?? 'Standard'}“.${hasHistory ? ' Der bisherige Verlauf wird beim nächsten Prompt als Kontext übergeben.' : ''}` })
        return
      }
      case 'usage.get': {
        const accounts = await listAccounts()
        const claudeUsage = await Promise.all(accounts.filter((a) => a.loggedIn || a.isDefault).map((a) => this.claude.usage(false, a.id)))
        const usage = [...claudeUsage, await this.codex.usage().catch((e) => ({ provider: 'codex' as const, windows: [], updatedAt: Date.now(), note: (e as Error).message }))]
        this.send(ws, { t: 'usage', usage })
        return
      }
      case 'models.list': {
        const [claude, codex] = await Promise.all([
          this.claude.models(msg.force).catch(() => [] as ModelOption[]),
          this.codex.models(msg.force).catch(() => [] as ModelOption[])
        ])
        this.send(ws, { t: 'models', models: { claude, codex } })
        return
      }
      case 'session.rename': {
        const s = this.store.get(msg.id)
        if (s) this.patchSession(s.id, { title: msg.title })
        return
      }
      case 'session.createParallel': {
        try {
          const pairId = newId()
          const created: Session[] = []
          for (const provider of msg.input.providers) {
            const session = await this.createSession({
              provider,
              projectPath: msg.input.projectPath,
              useWorktree: msg.input.useWorktree,
              title: `${msg.input.title?.trim() || 'Parallel'} · ${provider === 'claude' ? 'Claude' : 'Codex'}`
            })
            this.patchSession(session.id, { pairId })
            created.push(this.store.get(session.id)!)
          }
          this.send(ws, { t: 'session.created', req: msg.req, session: created[0] })
          for (const s of created) void this.prompt(s.id, msg.input.prompt).catch((e) => console.error('parallel prompt failed', e))
        } catch (e) {
          this.send(ws, { t: 'session.created', req: msg.req, error: (e as Error).message })
        }
        return
      }
      case 'stats.get':
        this.send(ws, { t: 'stats', stats: this.stats() })
        return
      case 'prompts.list':
        this.send(ws, { t: 'prompts', prompts: this.prompts })
        return
      case 'prompts.save': {
        const existing = msg.prompt.id ? this.prompts.find((p) => p.id === msg.prompt.id) : undefined
        if (existing) Object.assign(existing, { title: msg.prompt.title, body: msg.prompt.body, updatedAt: Date.now() })
        else this.prompts.push({ id: newId(), title: msg.prompt.title, body: msg.prompt.body, updatedAt: Date.now() })
        writeJson('prompts.json', this.prompts)
        this.broadcast({ t: 'prompts', prompts: this.prompts })
        return
      }
      case 'prompts.delete':
        this.prompts = this.prompts.filter((p) => p.id !== msg.id)
        writeJson('prompts.json', this.prompts)
        this.broadcast({ t: 'prompts', prompts: this.prompts })
        return
      case 'mcp.list': {
        const errors: string[] = []
        const servers: McpServerEntry[] = []
        for (const p of Object.values(this.providers)) {
          try {
            servers.push(...(await p.mcpServers(msg.sessionId)))
          } catch (e) {
            errors.push(`${p.id}: ${(e as Error).message}`)
          }
        }
        this.send(ws, { t: 'mcp', servers, errors })
        return
      }
      case 'mcp.action': {
        try {
          await this.providers[msg.provider].mcpAction(msg.name, msg.action, msg.sessionId)
        } catch (e) {
          this.send(ws, { t: 'error', message: (e as Error).message })
        }
        await this.handle(ws, { t: 'mcp.list', sessionId: msg.sessionId })
        return
      }
      case 'diff.revert': {
        const s = this.store.get(msg.sessionId)
        if (!s) return
        try {
          if (msg.hunk) {
            const patch = `diff --git a/${msg.path} b/${msg.path}\n--- a/${msg.path}\n+++ b/${msg.path}\n${msg.hunk.endsWith('\n') ? msg.hunk : msg.hunk + '\n'}`
            await execFileP('git', ['apply', '-R', '--recount', '--whitespace=nowarn', '-'], { cwd: s.cwd, input: patch })
          } else {
            const tracked = (await git(s.cwd, ['ls-files', '--error-unmatch', '--', msg.path]).catch(() => '')).trim()
            if (tracked) await git(s.cwd, ['checkout', 'HEAD', '--', msg.path])
            else await execFileP('rm', ['-f', '--', msg.path], { cwd: s.cwd })
          }
        } catch (e) {
          this.send(ws, { t: 'error', message: `Verwerfen fehlgeschlagen: ${(e as Error).message}` })
        }
        await this.handle(ws, { t: 'diff.get', sessionId: s.id })
        return
      }
      case 'diff.open': {
        const s = this.store.get(msg.sessionId)
        if (s) await execFileP('open', [join(s.cwd, msg.path)], {}).catch((e) => this.send(ws, { t: 'error', message: (e as Error).message }))
        return
      }
      case 'tunnel.config': {
        const cfg = cfgLoad()
        cfg.cloudflareTunnelToken = msg.token.trim() || undefined
        cfg.cloudflareHostname = msg.hostname.trim().replace(/^https?:\/\//, '').replace(/\/$/, '') || undefined
        saveConfig(cfg)
        this.send(ws, { t: 'remote.info', info: await this.remoteInfo() })
        return
      }
      case 'automations.scanExternal': {
        const mine = this.automations.all()
        const items: ExternalAutomationInfo[] = []
        for (const a of scanCodexAutomations()) {
          let cwd: string | undefined
          let sessionId: string | undefined
          if (a.threadId) {
            sessionId = this.store.list().find((s) => s.providerSessionId === a.threadId)?.id
            cwd = sessionId ? this.store.get(sessionId)?.cwd : undefined
            if (!cwd) cwd = await this.codex.readThread(a.threadId).then((t) => t.cwd).catch(() => undefined)
          }
          items.push({ ...a, cwd, sessionId, alreadyImported: mine.some((m) => m.name === a.name && m.prompt === a.prompt) })
        }
        this.send(ws, { t: 'automations.external', items })
        return
      }
      case 'automations.import': {
        for (const a of scanCodexAutomations()) {
          if (!msg.ids.includes(a.id)) continue
          let sessionId = a.threadId ? this.store.list().find((s) => s.providerSessionId === a.threadId)?.id : undefined
          let cwd = sessionId ? this.store.get(sessionId)!.cwd : undefined
          if (!cwd && a.threadId) cwd = await this.codex.readThread(a.threadId).then((t) => t.cwd).catch(() => undefined)
          if (!sessionId && a.threadId) {
            // Bring the target thread in so the automation continues that conversation.
            try {
              await this.importSession('codex', a.threadId)
              sessionId = this.store.list().find((s) => s.providerSessionId === a.threadId)?.id
            } catch {
              /* start fresh sessions instead */
            }
          }
          this.automations.save({ name: a.name, cron: a.cron, provider: 'codex', cwd: cwd ?? homedir(), prompt: a.prompt, enabled: a.active, mode: sessionId ? 'session' : 'new', sessionId })
        }
        this.send(ws, { t: 'automations', automations: this.automations.all() })
        return
      }
      case 'browser.subscribe':
        if (msg.on && !this.browserSubs.has(ws)) {
          this.browserSubs.add(ws)
          this.browser.subscribe(true)
        } else if (!msg.on && this.browserSubs.delete(ws)) this.browser.subscribe(false)
        this.send(ws, { t: 'browser.status', status: this.browser.status() })
        return
      case 'browser.start':
        await this.browser.ensure().catch((e) => this.send(ws, { t: 'error', message: (e as Error).message }))
        this.send(ws, { t: 'browser.status', status: this.browser.status() })
        return
      case 'browser.stop':
        await this.browser.stop()
        return
      case 'browser.select':
        await this.browser.select(msg.pageId)
        return
      case 'browser.newTab':
        await this.browser.newTab(msg.url).catch((e) => this.send(ws, { t: 'error', message: (e as Error).message }))
        return
      case 'browser.closeTab':
        await this.browser.closeTab(msg.pageId)
        return
      case 'browser.input':
        await this.browser.input(msg.ev)
        return
      case 'link.open': {
        if (!/^https?:\/\//i.test(msg.url)) return
        if (msg.external) {
          this.onOpenExternal(msg.url)
          return
        }
        try {
          await this.browser.newTab(msg.url)
          this.send(ws, { t: 'browser.opened', url: msg.url })
        } catch (e) {
          this.send(ws, { t: 'error', message: (e as Error).message })
        }
        return
      }
      case 'automations.list':
        this.send(ws, { t: 'automations', automations: this.automations.all() })
        return
      case 'automations.save': {
        const err = Automations.validate(msg.automation.cron)
        if (err) {
          this.send(ws, { t: 'error', message: `Ungültiger Cron-Ausdruck: ${err}` })
          return
        }
        this.automations.save(msg.automation)
        return
      }
      case 'automations.delete':
        this.automations.delete(msg.id)
        return
      case 'automations.run':
        void this.automations.trigger(msg.id)
        return
      case 'session.setCwd': {
        const s = this.store.get(msg.id)
        if (!s) return
        const cwd = resolve(msg.cwd.startsWith('~') ? join(homedir(), msg.cwd.slice(1)) : msg.cwd)
        if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
          this.send(ws, { t: 'error', message: `Ordner nicht gefunden: ${cwd}` })
          return
        }
        if (this.running.has(s.id)) {
          this.send(ws, { t: 'error', message: 'Arbeitsverzeichnis kann nur gewechselt werden, wenn die Session nicht arbeitet.' })
          return
        }
        // Worktree sessions keep their repo; plain sessions follow the folder.
        this.patchSession(s.id, { cwd, projectPath: s.worktree ? s.projectPath : cwd })
        this.terms.kill(s.id)
        this.providers[s.provider].dispose(s.id)
        rememberProject(s.worktree ? s.projectPath : cwd)
        this.upsertBlock(s.id, { kind: 'system', id: newId(), ts: Date.now(), level: 'info', text: `Arbeitsverzeichnis gewechselt zu ${cwd}` })
        return
      }
      case 'prompt': {
        const attachments = this.saveAttachments(msg.sessionId, msg.attachments ?? [])
        await this.prompt(msg.sessionId, msg.text, undefined, attachments)
        return
      }
      case 'commands.list': {
        const s = this.store.get(msg.sessionId)
        if (!s) return
        try {
          const commands = await this.providers[s.provider].commands(s, this.sinkFor(s.id))
          this.send(ws, { t: 'commands', sessionId: s.id, commands })
        } catch (e) {
          this.send(ws, { t: 'commands', sessionId: s.id, commands: [] })
          console.warn('commands.list failed', (e as Error).message)
        }
        return
      }
      case 'search':
        this.send(ws, { t: 'search.results', query: msg.query, results: this.search(msg.query) })
        return
      case 'github.info': {
        const s = this.store.get(msg.sessionId)
        if (!s) return
        this.send(ws, { t: 'github.info', info: await githubInfo(s) })
        return
      }
      case 'github.action': {
        const s = this.store.get(msg.sessionId)
        if (!s) return
        if (msg.action === 'session.fromIssue' && msg.number) {
          try {
            const issue = await githubAction(s, 'issue.read', msg.number)
            const session = await this.createSession({
              provider: msg.provider ?? s.provider,
              projectPath: s.projectPath,
              useWorktree: msg.useWorktree ?? true,
              title: `#${msg.number} ${issue.title ?? ''}`.slice(0, 80)
            })
            this.send(ws, { t: 'session.created', req: msg.req ?? 'issue', session })
            void this.prompt(session.id, `Bearbeite GitHub-Issue #${msg.number}: ${issue.title}\n\n${issue.body ?? ''}\n\nIssue-URL: ${issue.url ?? ''}\n\nAnalysiere zuerst das Repository, erkläre kurz deinen Plan und setze ihn dann um.`)
          } catch (e) {
            this.send(ws, { t: 'github.result', sessionId: s.id, action: msg.action, ok: false, message: (e as Error).message })
          }
          return
        }
        try {
          const r = await githubAction(s, msg.action, msg.number)
          this.send(ws, { t: 'github.result', sessionId: s.id, action: msg.action, ok: true, message: r.message ?? 'OK', url: r.url })
        } catch (e) {
          this.send(ws, { t: 'github.result', sessionId: s.id, action: msg.action, ok: false, message: (e as Error).message })
        }
        this.send(ws, { t: 'github.info', info: await githubInfo(s) })
        return
      }
      case 'interrupt': {
        const s = this.store.get(msg.sessionId)
        if (s) await this.providers[s.provider].interrupt(s.id)
        return
      }
      case 'question.answer': {
        const q = this.questions.get(msg.requestId)
        if (!q) return
        this.questions.delete(msg.requestId)
        const b = this.store.getBlocks(msg.sessionId).find((x) => x.id === q.blockId)
        if (b && b.kind === 'question') this.upsertBlock(msg.sessionId, { ...b, answers: msg.answers, status: 'answered' })
        q.resolve(msg.answers)
        return
      }
      case 'task.stop': {
        const s = this.store.get(msg.sessionId)
        if (s) await this.providers[s.provider].stopTask(s.id, msg.taskId)
        return
      }
      case 'queue.remove': {
        const q = this.queues.get(msg.sessionId) ?? []
        this.queues.set(msg.sessionId, q.filter((x) => x.blockId !== msg.blockId))
        this.removeBlock(msg.sessionId, msg.blockId)
        return
      }
      case 'approval.respond': {
        const p = this.approvals.get(msg.requestId)
        if (!p) return
        this.approvals.delete(msg.requestId)
        const blocks = this.store.getBlocks(msg.sessionId)
        const b = blocks.find((x) => x.id === p.blockId)
        if (b && b.kind === 'approval') {
          const status = msg.decision === 'allow' ? 'allowed' : msg.decision === 'allow_session' ? 'allowed_session' : 'denied'
          this.upsertBlock(msg.sessionId, { ...b, status })
        }
        p.resolve(msg.decision)
        return
      }
      case 'diff.get': {
        const s = this.store.get(msg.sessionId)
        if (!s) return
        try {
          const files = (await isGitRepo(s.cwd)) ? await collectDiff(s.cwd) : []
          this.send(ws, { t: 'diff', sessionId: s.id, files })
        } catch (e) {
          this.send(ws, { t: 'diff', sessionId: s.id, files: [], error: (e as Error).message })
        }
        return
      }
      case 'term.open': {
        const s = this.store.get(msg.sessionId)
        if (!s) return
        const scrollback = this.terms.open(s.id, s.cwd, msg.cols, msg.rows)
        if (scrollback) this.send(ws, { t: 'term.data', sessionId: s.id, data: scrollback })
        return
      }
      case 'term.input':
        this.terms.write(msg.sessionId, msg.data)
        return
      case 'term.resize':
        this.terms.resize(msg.sessionId, msg.cols, msg.rows)
        return
      case 'group.create': {
        const groups = this.store.listGroups()
        groups.push({ id: newId(), name: msg.name.trim() || 'Gruppe', order: groups.length })
        this.store.setGroups(groups)
        this.broadcast({ t: 'groups', groups: this.store.listGroups() })
        return
      }
      case 'group.rename':
      case 'group.toggle': {
        const groups = this.store.listGroups().map((g) =>
          g.id !== msg.id ? g : msg.t === 'group.rename' ? { ...g, name: msg.name.trim() || g.name } : { ...g, collapsed: msg.collapsed }
        )
        this.store.setGroups(groups)
        this.broadcast({ t: 'groups', groups })
        return
      }
      case 'group.delete': {
        this.store.setGroups(this.store.listGroups().filter((g) => g.id !== msg.id))
        for (const s of this.store.list()) if (s.groupId === msg.id) this.patchSession(s.id, { groupId: undefined })
        this.broadcast({ t: 'groups', groups: this.store.listGroups() })
        return
      }
      case 'session.move':
        this.patchSession(msg.id, { groupId: msg.groupId ?? undefined })
        return
      case 'import.scan': {
        const imported = new Set(this.store.list().map((s) => s.providerSessionId).filter((x): x is string => !!x))
        const claude = scanClaudeSessions(imported)
        const errors = [...claude.errors]
        let codex: ImportCandidate[] = []
        try {
          codex = await this.codex.listThreads(imported)
        } catch (e) {
          errors.push(`Codex: ${(e as Error).message}`)
        }
        const candidates = [...claude.candidates, ...codex].sort((a, b) => b.updatedAt - a.updatedAt)
        this.send(ws, { t: 'import.candidates', candidates, errors })
        return
      }
      case 'import.run': {
        let imported = 0
        const errors: string[] = []
        for (const item of msg.items) {
          try {
            await this.importSession(item.provider, item.providerSessionId, msg.groupId ?? undefined)
            imported++
          } catch (e) {
            errors.push(`${item.provider} ${item.providerSessionId.slice(0, 8)}: ${(e as Error).message}`)
          }
        }
        this.broadcast({ t: 'sessions', sessions: this.store.list() })
        this.send(ws, { t: 'import.done', imported, errors })
        return
      }
      case 'projects.list':
        this.send(ws, { t: 'projects', recent: loadConfig().recentProjects.filter((p) => existsSync(p)), home: homedir() })
        return
      case 'fs.list': {
        const path = msg.path.startsWith('~') ? join(homedir(), msg.path.slice(1)) : msg.path
        try {
          const dirs = readdirSync(path, { withFileTypes: true })
            .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
            .map((d) => d.name)
            .sort((a, b) => a.localeCompare(b))
          this.send(ws, { t: 'fs.list', path, dirs, isGitRepo: await isGitRepo(path) })
        } catch (e) {
          this.send(ws, { t: 'fs.list', path, dirs: [], isGitRepo: false, error: (e as Error).message })
        }
        return
      }
      case 'remote.info':
        this.send(ws, { t: 'remote.info', info: await this.remoteInfo() })
        return
      case 'providers.status': {
        const statuses = await Promise.all(Object.values(this.providers).map((p) => p.status()))
        this.send(ws, { t: 'providers.status', statuses })
        return
      }
    }
  }

  // --------------------------------------------------------------- sessions
  private patchSession(id: string, patch: Partial<Session>): Session | undefined {
    const s = this.store.get(id)
    if (!s) return
    const next = { ...s, ...patch, updatedAt: Date.now() }
    this.store.upsert(next)
    this.broadcast({ t: 'session.update', session: next })
    return next
  }

  private upsertBlock(sessionId: string, block: Block): void {
    const blocks = this.store.getBlocks(sessionId)
    const i = blocks.findIndex((b) => b.id === block.id)
    // Copy: providers keep mutating their own block objects while streaming.
    const copy = { ...block }
    if (i >= 0) blocks[i] = copy
    else blocks.push(copy)
    this.store.setBlocks(sessionId, blocks)
    this.broadcast({ t: 'block.upsert', sessionId, block })
  }

  private async createSession(input: CreateSessionInput): Promise<Session> {
    const projectPath = resolve(input.projectPath.startsWith('~') ? join(homedir(), input.projectPath.slice(1)) : input.projectPath)
    if (!existsSync(projectPath)) throw new Error(`Ordner nicht gefunden: ${projectPath}`)
    const title = input.title?.trim() || `${input.provider === 'claude' ? 'Claude' : 'Codex'} · ${projectPath.split('/').pop()}`
    let cwd = projectPath
    let worktree: Session['worktree']
    if (input.useWorktree) {
      if (!(await isGitRepo(projectPath))) throw new Error('Worktrees brauchen ein Git-Repository.')
      worktree = await createWorktree(projectPath, title)
      cwd = worktree.path
    }
    rememberProject(projectPath)
    const now = Date.now()
    const session: Session = {
      id: newId(),
      title,
      provider: input.provider,
      projectPath,
      cwd,
      worktree,
      model: input.model || undefined,
      effort: input.effort || undefined,
      permissionMode: input.permissionMode || undefined,
      status: 'idle',
      createdAt: now,
      updatedAt: now
    }
    this.store.upsert(session)
    this.store.setBlocks(session.id, [])
    this.broadcast({ t: 'sessions', sessions: this.store.list() })
    return session
  }

  /**
   * Fork: copies the transcript into a new session. Same provider → the
   * provider forks its own conversation (Codex now, Claude on first prompt).
   * Other provider → the transcript is prepended to the first prompt.
   */
  private async forkSession(input: ForkSessionInput): Promise<Session> {
    const src = this.store.get(input.id)
    if (!src) throw new Error('Session nicht gefunden')
    const blocks = this.store.getBlocks(src.id)
    const title = input.title?.trim() || `${src.title} (Fork)`
    let cwd = src.cwd
    let worktree = src.worktree
    if (input.useWorktree) {
      if (!(await isGitRepo(src.projectPath))) throw new Error('Worktrees brauchen ein Git-Repository.')
      worktree = await createWorktree(src.projectPath, title)
      cwd = worktree.path
    }
    const same = input.provider === src.provider
    const now = Date.now()
    const session: Session = {
      id: newId(),
      title,
      provider: input.provider,
      projectPath: src.projectPath,
      cwd,
      worktree,
      model: same ? src.model : undefined,
      effort: same ? src.effort : undefined,
      permissionMode: same ? src.permissionMode : undefined,
      groupId: src.groupId,
      forkOf: src.id,
      status: 'idle',
      createdAt: now,
      updatedAt: now,
      lastPreview: src.lastPreview
    }
    if (same && src.providerSessionId) {
      const forked = await this.providers[src.provider].fork(src)
      if (forked) session.providerSessionId = forked
      else {
        session.providerSessionId = src.providerSessionId
        session.pendingFork = true
      }
    } else if (!same) {
      session.pendingContext = transcriptForHandoff(blocks)
    }
    this.store.upsert(session)
    this.store.setBlocks(session.id, [
      ...blocks.map((b) => ({ ...b })),
      { kind: 'system', id: newId(), ts: now, level: 'info', text: `Fork von „${src.title}“${same ? '' : ` (${src.provider} → ${input.provider}, Verlauf wird beim ersten Prompt übergeben)`}` }
    ])
    this.broadcast({ t: 'sessions', sessions: this.store.list() })
    return session
  }

  /** Bring a session from the CLI's own history into Agent Desk; later prompts resume it. */
  private async importSession(provider: Provider, providerSessionId: string, groupId?: string): Promise<void> {
    if (this.store.list().some((s) => s.providerSessionId === providerSessionId)) return
    const data = provider === 'claude' ? loadClaudeSession(providerSessionId) : await this.codex.readThread(providerSessionId)
    if (!data) throw new Error('Transcript nicht gefunden')
    const cwd = data.cwd && existsSync(data.cwd) ? data.cwd : homedir()
    const now = Date.now()
    const last = data.blocks[data.blocks.length - 1]
    const firstUser = data.blocks.find((b) => b.kind === 'user')
    const session: Session = {
      id: newId(),
      title: data.title || (firstUser && firstUser.kind === 'user' ? firstUser.text.slice(0, 60) : providerSessionId.slice(0, 8)),
      provider,
      projectPath: cwd,
      cwd,
      providerSessionId,
      model: data.model,
      status: 'idle',
      createdAt: data.blocks[0]?.ts ?? now,
      updatedAt: last?.ts ?? now,
      lastPreview: firstUser && firstUser.kind === 'user' ? firstUser.text.slice(0, 80) : undefined,
      groupId,
      imported: true
    }
    if (existsSync(cwd)) rememberProject(cwd)
    this.store.upsert(session)
    this.store.setBlocks(session.id, data.blocks)
  }

  /** After plugin changes: running sessions pick them up and every client drops its cached slash list. */
  private async afterPluginChange(provider: Provider, accounts?: string[]): Promise<void> {
    if (provider === 'claude') {
      const commands = await this.claude.reloadPlugins(accounts).catch(() => ({}))
      this.broadcast({ t: 'commands.invalidate', commands })
    } else {
      await this.codex.reloadSkills().catch(() => undefined)
      this.broadcast({ t: 'commands.invalidate' })
    }
  }

  private async deleteSession(id: string, removeWt: boolean): Promise<void> {
    const s = this.store.get(id)
    if (!s) return
    this.providers[s.provider].dispose(id)
    this.terms.kill(id)
    for (const [rid, q] of this.questions) {
      if (this.store.getBlocks(id).some((b) => b.id === q.blockId)) {
        q.resolve(null)
        this.questions.delete(rid)
      }
    }
    for (const [rid, p] of this.approvals) {
      if (this.store.getBlocks(id).some((b) => b.id === p.blockId)) {
        p.resolve('deny')
        this.approvals.delete(rid)
      }
    }
    await dropSnapshots(s.cwd, s.id)
    if (removeWt && s.worktree) await removeWorktree(s.projectPath, s.worktree.path, s.worktree.branch)
    this.store.remove(id)
    this.broadcast({ t: 'session.removed', id })
  }

  private sinkFor(sessionId: string): SessionSink {
    return {
      upsert: (block) => this.upsertBlock(sessionId, block),
      delta: (blockId, delta) => {
        const blocks = this.store.getBlocks(sessionId)
        const b = blocks.find((x) => x.id === blockId)
        if (b && (b.kind === 'assistant' || b.kind === 'thinking')) {
          b.text += delta
          this.store.setBlocks(sessionId, blocks)
        }
        this.broadcast({ t: 'block.delta', sessionId, blockId, delta })
      },
      patch: (patch) => {
        this.patchSession(sessionId, patch)
      },
      askQuestion: (req) =>
        new Promise<Record<string, string> | null>((resolve) => {
          const block: Block = { kind: 'question', id: newId(), ts: Date.now(), requestId: req.requestId, questions: req.questions, status: 'pending' }
          this.questions.set(req.requestId, { resolve, blockId: block.id })
          this.upsertBlock(sessionId, block)
          this.patchSession(sessionId, { status: 'waiting' })
          this.notify(sessionId, 'approval', 'Frage vom Agenten', req.questions[0]?.question ?? '')
        }),
      markTurn: (rewindTo) => {
        const blocks = this.store.getBlocks(sessionId)
        const last = [...blocks].reverse().find((b) => b.kind === 'user')
        if (last && last.kind === 'user' && !last.rewindTo) this.upsertBlock(sessionId, { ...last, rewindTo })
      },
      askApproval: (req) =>
        new Promise<ApprovalDecision>((resolve) => {
          const block: Block = {
            kind: 'approval',
            id: newId(),
            ts: Date.now(),
            requestId: req.requestId,
            title: req.title,
            detail: req.detail,
            canAllowSession: req.canAllowSession,
            status: 'pending'
          }
          this.approvals.set(req.requestId, { resolve, blockId: block.id })
          this.upsertBlock(sessionId, block)
          this.patchSession(sessionId, { status: 'waiting' })
          this.notify(sessionId, 'approval', req.title, req.detail.split('\n')[0].slice(0, 120))
        })
    }
  }

  private removeBlock(sessionId: string, blockId: string): void {
    const blocks = this.store.getBlocks(sessionId).filter((b) => b.id !== blockId)
    this.store.setBlocks(sessionId, blocks)
    this.broadcast({ t: 'session.blocks', sessionId, blocks })
  }

  private saveAttachments(sessionId: string, items: { name: string; mime: string; data: string }[]): Attachment[] {
    if (!items.length) return []
    const dir = join(dataDir(), 'attachments', sessionId)
    mkdirSync(dir, { recursive: true })
    return items.slice(0, 20).map((it) => {
      const id = newId()
      const safe = it.name.replace(/[^\w.-]+/g, '_').slice(0, 80) || 'datei'
      const file = join(dir, `${id}-${safe}`)
      const buf = Buffer.from(it.data, 'base64')
      writeFileSyncFs(file, buf)
      return { id, name: it.name, mime: it.mime, size: buf.length, path: file, isImage: it.mime.startsWith('image/') }
    })
  }

  private search(query: string): SearchHit[] {
    const q = query.trim().toLowerCase()
    if (q.length < 2) return []
    const hits: SearchHit[] = []
    for (const s of this.store.list()) {
      if (s.title.toLowerCase().includes(q)) hits.push({ sessionId: s.id, title: s.title, provider: s.provider, blockId: '', kind: 'title', snippet: s.title, ts: s.updatedAt })
      for (const b of this.store.getBlocks(s.id)) {
        const text = b.kind === 'user' || b.kind === 'assistant' || b.kind === 'thinking' ? b.text : b.kind === 'tool' ? `${b.title} ${b.output ?? ''}` : ''
        const i = text.toLowerCase().indexOf(q)
        if (i < 0) continue
        const start = Math.max(0, i - 60)
        hits.push({ sessionId: s.id, title: s.title, provider: s.provider, blockId: b.id, kind: b.kind, snippet: (start > 0 ? '…' : '') + text.slice(start, i + q.length + 80).replace(/\s+/g, ' '), ts: b.ts })
        if (hits.length >= 200) return hits
      }
    }
    return hits.sort((a, b) => b.ts - a.ts)
  }

  private async prompt(sessionId: string, text: string, queuedBlockId?: string, attachments: Attachment[] = []): Promise<void> {
    const s = this.store.get(sessionId)
    if (!s) throw new Error('Session nicht gefunden')
    if (this.running.has(sessionId)) {
      // Busy: park the message and show it greyed out until its turn comes.
      const blockId = newId()
      const q = this.queues.get(sessionId) ?? []
      q.push({ blockId, text, attachments })
      this.queues.set(sessionId, q)
      this.upsertBlock(sessionId, { kind: 'user', id: blockId, ts: Date.now(), text, queued: true, attachments })
      return
    }
    this.running.add(sessionId)
    if (queuedBlockId) this.removeBlock(sessionId, queuedBlockId)
    if (!existsSync(s.cwd)) {
      // Imported or old sessions may point at a folder that is gone (e.g. a temporary workspace).
      const fallback = existsSync(s.projectPath) ? s.projectPath : homedir()
      this.patchSession(sessionId, { cwd: fallback, worktree: undefined })
      this.upsertBlock(sessionId, { kind: 'system', id: newId(), ts: Date.now(), level: 'warn', text: `Arbeitsverzeichnis ${s.cwd} existiert nicht mehr, verwende ${fallback}.` })
      this.providers[s.provider].dispose(sessionId)
    }
    const userBlockId = newId()
    const snapshot = (await takeSnapshot(s.cwd, s.id, userBlockId)) ?? undefined
    this.upsertBlock(sessionId, {
      kind: 'user',
      id: userBlockId,
      ts: Date.now(),
      text,
      // Claude: the rewind point is the last assistant entry before this message (undefined = session start).
      rewindTo: s.provider === 'claude' ? s.resumeAt || s.providerCheckpoint : undefined,
      snapshot,
      attachments: attachments.length ? attachments : undefined
    })
    this.patchSession(sessionId, { status: 'running', lastPreview: text.slice(0, 80) })
    const sink = this.sinkFor(sessionId)
    try {
      let providerText = text
      if (s.pendingContext) {
        providerText = `${s.pendingContext}\n\n---\n\nNeue Anweisung des Benutzers:\n${text}`
        this.patchSession(sessionId, { pendingContext: undefined })
      }
      try {
        await this.providers[s.provider].prompt(this.store.get(sessionId)!, providerText, sink, attachments)
      } catch (e) {
        if (!(e instanceof ResumeFailedError) || !this.store.get(sessionId)?.providerSessionId) throw e
        // The stored conversation is unusable (e.g. its original folder is gone). Start over with the transcript as context.
        const blocks = this.store.getBlocks(sessionId).filter((b) => !(b.kind === 'result' && !b.ok) && b.kind !== 'system')
        this.patchSession(sessionId, { providerSessionId: undefined, resumeAt: undefined, providerCheckpoint: undefined, pendingFork: undefined, pendingContext: undefined })
        sink.upsert({ kind: 'system', id: newId(), ts: Date.now(), level: 'warn', text: `Die gespeicherte Unterhaltung konnte nicht fortgesetzt werden (${e.message.split('\n')[0].slice(0, 160)}). Neue Unterhaltung mit dem bisherigen Verlauf als Kontext.` })
        const handoff = `${transcriptForHandoff(blocks.slice(0, -1))}\n\n---\n\nNeue Anweisung des Benutzers:\n${text}`
        await this.providers[s.provider].prompt(this.store.get(sessionId)!, handoff, sink, attachments)
      }
      this.patchSession(sessionId, { status: 'idle' })
      const last = [...this.store.getBlocks(sessionId)].reverse().find((b) => b.kind === 'assistant' || b.kind === 'result')
      const body = last?.kind === 'assistant' ? last.text.replace(/\s+/g, ' ').slice(0, 140) : last?.kind === 'result' && !last.ok ? `Fehler: ${last.text ?? ''}` : 'Fertig'
      this.notify(sessionId, last?.kind === 'result' && !last.ok ? 'error' : 'done', `${s.title} ist fertig`, body)
    } catch (e) {
      sink.upsert({ kind: 'system', id: newId(), ts: Date.now(), level: 'error', text: (e as Error).message })
      this.patchSession(sessionId, { status: 'error' })
      this.notify(sessionId, 'error', `${s.title}: Fehler`, (e as Error).message.slice(0, 140))
    } finally {
      this.running.delete(sessionId)
      // Run the next queued message, if any.
      const next = this.queues.get(sessionId)?.shift()
      if (next) void this.prompt(sessionId, next.text, next.blockId, next.attachments).catch((e) => console.error('queued prompt failed', e))
    }
  }

  private notify(sessionId: string, kind: 'done' | 'approval' | 'error', title: string, body: string): void {
    const n = { sessionId, title, body, kind }
    this.broadcast({ t: 'notify', ...n })
    this.onNotify(n)
  }

  /** Cost and token usage aggregated from result blocks. */
  private stats(): UsageStats {
    const empty = () => ({ turns: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 })
    const perProvider: UsageStats['perProvider'] = { claude: empty(), codex: empty() }
    const days = new Map<string, UsageStats['perDay'][number]>()
    const perSession: UsageStats['perSession'] = []
    for (const s of this.store.list()) {
      let turns = 0
      let cost = 0
      let tokens = 0
      let lastAt = 0
      for (const b of this.store.getBlocks(s.id)) {
        if (b.kind !== 'result') continue
        turns++
        cost += b.costUsd ?? 0
        tokens += (b.inputTokens ?? 0) + (b.outputTokens ?? 0)
        lastAt = Math.max(lastAt, b.ts)
        const p = perProvider[s.provider]
        p.turns++
        p.costUsd += b.costUsd ?? 0
        p.inputTokens += b.inputTokens ?? 0
        p.outputTokens += b.outputTokens ?? 0
        p.durationMs += b.durationMs ?? 0
        const day = new Date(b.ts).toISOString().slice(0, 10)
        const d = days.get(day) ?? { day, costUsd: 0, turns: 0, claude: 0, codex: 0 }
        d.costUsd += b.costUsd ?? 0
        d.turns++
        d[s.provider]++
        days.set(day, d)
      }
      if (turns) perSession.push({ id: s.id, title: s.title, provider: s.provider, turns, costUsd: cost, tokens, lastAt })
    }
    return { perProvider, perDay: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-60), perSession: perSession.sort((a, b) => b.lastAt - a.lastAt) }
  }

  private async runAutomation(a: Automation): Promise<{ ok: boolean; sessionId?: string; summary: string }> {
    let sessionId = a.mode === 'session' ? a.sessionId : undefined
    if (sessionId && !this.store.get(sessionId)) sessionId = undefined
    if (!sessionId) {
      const s = await this.createSession({ provider: a.provider, projectPath: a.cwd, useWorktree: !!a.useWorktree, title: `${a.name} · ${new Date().toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' })}` })
      sessionId = s.id
    }
    if (this.running.has(sessionId)) return { ok: false, sessionId, summary: 'Session war beschäftigt, Lauf übersprungen' }
    await this.prompt(sessionId, a.prompt)
    const blocks = this.store.getBlocks(sessionId)
    const result = [...blocks].reverse().find((b) => b.kind === 'result')
    const last = [...blocks].reverse().find((b) => b.kind === 'assistant')
    const ok = result?.kind === 'result' ? result.ok : true
    return { ok, sessionId, summary: (last?.kind === 'assistant' ? last.text : '').replace(/\s+/g, ' ').slice(0, 200) || (ok ? 'Fertig' : 'Fehler') }
  }

  // ----------------------------------------------------------------- remote
  async remoteInfo(): Promise<RemoteInfo> {
    const cfg = loadConfig()
    const urls: string[] = []
    for (const [name, addrs] of Object.entries(networkInterfaces())) {
      for (const a of addrs ?? []) {
        if (a.family !== 'IPv4' || a.internal) continue
        // Tailscale (100.x) first so it is the preferred URL.
        const url = `http://${a.address}:${cfg.port}/#token=${cfg.token}`
        if (a.address.startsWith('100.') || name.startsWith('utun')) urls.unshift(url)
        else urls.push(url)
      }
    }
    const tunnels = await this.tunnels.list()
    const running = tunnels.find((t) => t.status === 'running' && t.url)
    if (running?.url) urls.unshift(`${running.url}/#token=${cfg.token}`)
    const bestUrl = urls[0]
    const qrDataUrl = bestUrl ? await QRCode.toDataURL(bestUrl, { margin: 1, width: 240 }) : undefined
    return { port: cfg.port, token: cfg.token, urls, qrDataUrl, tunnels, bestUrl }
  }
}
