import { createServer, type Server } from 'node:http'
import WebSocket, { WebSocketServer } from 'ws'
import type { BrowserStatus, BrowserInput } from '@shared/protocol'

/** What the core needs from a browser implementation (the Electron pane provides it). */
export interface BrowserBackend {
  ensure(): Promise<void>
  status(): BrowserStatus
  select(pageId: string): Promise<void>
  newTab(url?: string): Promise<string>
  closeTab(pageId: string): Promise<void>
  input(ev: BrowserInput): Promise<void>
  /** Screencast for remote clients; frames go to onFrame. */
  subscribe(on: boolean): void
  stop(): Promise<void>
  /** CDP endpoint (http) the agents may use; only agent pages are visible there. */
  mcpEndpoint(): Promise<string>
  onStatus: (s: BrowserStatus) => void
  onFrame: (pageId: string, data: string, meta: Record<string, number>) => void
}

export function mcpServerSpec(cliPath: string, endpoint: string): { command: string; args: string[]; env: Record<string, string> } {
  return { command: process.execPath, args: [cliPath, '--cdp-endpoint', endpoint], env: { ELECTRON_RUN_AS_NODE: '1' } }
}

/**
 * Filtering Chrome-DevTools-Protocol proxy in front of Electron's remote
 * debugging port. Agents (Playwright MCP) connect here and only ever see the
 * agent web views, never the app window. Target creation is delegated to the
 * pane because Electron does not support Target.createTarget.
 */
export interface ProxyHooks {
  /** Upstream browser websocket URL. */
  upstream(): Promise<string>
  isAgentTarget(targetId: string): boolean
  createTarget(url: string): Promise<string>
  closeTarget(targetId: string): Promise<void>
  /** Called when a client attached, to map its target ids. */
}

interface Frame {
  id?: number
  sessionId?: string
  method?: string
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: unknown
}

export class CdpProxy {
  /** Pane calls this after a new tab's target id is known, to release held events. */
  onTargetKnown: () => void = () => {}
  private http: Server | null = null
  private wss: WebSocketServer | null = null
  port = 0

  constructor(private hooks: ProxyHooks) {}

  async start(): Promise<string> {
    if (this.http) return `http://127.0.0.1:${this.port}`
    this.http = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://x')
      if (url.pathname === '/json/version' || url.pathname === '/json/version/') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ Browser: 'AgentDesk/1.0', 'Protocol-Version': '1.3', webSocketDebuggerUrl: `ws://127.0.0.1:${this.port}/devtools/browser/agent-desk` }))
        return
      }
      if (url.pathname.startsWith('/json')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('[]')
        return
      }
      res.writeHead(404)
      res.end()
    })
    this.wss = new WebSocketServer({ server: this.http })
    this.wss.on('connection', (client) => void this.bridge(client))
    await new Promise<void>((resolve) => this.http!.listen(0, '127.0.0.1', () => resolve()))
    this.port = (this.http.address() as { port: number }).port
    console.log(`[cdp-proxy] listening on http://127.0.0.1:${this.port}`)
    return `http://127.0.0.1:${this.port}`
  }

  private upstreamUrl: string | null = null

  private async bridge(client: WebSocket): Promise<void> {
    const dbg = !!process.env.AGENT_DESK_CDP_DEBUG
    if (dbg) console.log('[cdp-proxy] client connected')
    // Queue client frames until the upstream socket is open: Playwright sends
    // Browser.getVersion immediately after the handshake.
    const early: string[] = []
    let ready = false
    let handleClient: (raw: string) => void = (raw) => early.push(raw)
    client.on('message', (raw) => handleClient(String(raw)))
    let up: WebSocket
    try {
      this.upstreamUrl = this.upstreamUrl ?? (await this.hooks.upstream())
      up = new WebSocket(this.upstreamUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 })
    } catch (e) {
      console.warn('[cdp-proxy] upstream unavailable', (e as Error).message)
      this.upstreamUrl = null
      client.close()
      return
    }
    const pendingUp: string[] = []
    const sendUp = (f: Frame) => {
      const s = JSON.stringify(f)
      if (up.readyState === WebSocket.OPEN) up.send(s)
      else pendingUp.push(s)
    }
    const sendDown = (f: Frame) => {
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(f))
    }
    // Session ids belonging to targets we allow (flattened protocol).
    const allowedSessions = new Set<string>()
    const targetOf = (p: Record<string, unknown> | undefined): string | undefined => {
      const info = p?.targetInfo as { targetId?: string } | undefined
      return info?.targetId ?? (p?.targetId as string | undefined)
    }

    up.on('open', () => {
      for (const s of pendingUp) up.send(s)
      pendingUp.length = 0
    })
    // Target events for ids we do not know yet are held briefly: a tab the pane is
    // creating right now is attached by Chromium before its id is known to us.
    const held: { f: Frame; at: number }[] = []
    const heldSessions = new Map<string, Frame[]>() // session events queued behind a held attach
    const decide = (f: Frame): 'pass' | 'drop' | 'hold' => {
      const tid = targetOf(f.params)
      if (!tid) return 'pass'
      return this.hooks.isAgentTarget(tid) ? 'pass' : 'hold'
    }
    const forward = (f: Frame) => {
      if (f.method === 'Target.attachedToTarget') {
        const sid = f.params?.sessionId as string
        allowedSessions.add(sid)
        sendDown(f)
        for (const q of heldSessions.get(sid) ?? []) sendDown(q)
        heldSessions.delete(sid)
        return
      }
      sendDown(f)
    }
    const reject = (f: Frame) => {
      if (f.method === 'Target.attachedToTarget') {
        const sid = f.params?.sessionId as string | undefined
        if (sid) {
          heldSessions.delete(sid)
          sendUp({ id: 900000 + Math.floor(Math.random() * 100000), method: 'Target.detachFromTarget', params: { sessionId: sid } })
        }
      }
    }
    const flush = (force: boolean) => {
      const now = Date.now()
      for (const h of [...held]) {
        const d = decide(h.f)
        if (d === 'pass') {
          held.splice(held.indexOf(h), 1)
          forward(h.f)
        } else if (force || now - h.at > 1500) {
          held.splice(held.indexOf(h), 1)
          reject(h.f)
        }
      }
    }
    const flushTimer = setInterval(() => flush(false), 250)
    this.onTargetKnown = () => flush(false)

    up.on('message', (raw) => {
      const f = JSON.parse(String(raw)) as Frame
      if (dbg) console.log('[cdp<-]', String(raw).slice(0, 220))
      if (f.id !== undefined && f.id >= 900000) return
      if (f.method?.startsWith('Target.')) {
        if (f.method === 'Target.detachedFromTarget') {
          const sid = f.params?.sessionId as string
          if (!allowedSessions.has(sid)) return
          allowedSessions.delete(sid)
          sendDown(f)
          return
        }
        const d = decide(f)
        if (d === 'hold') {
          held.push({ f, at: Date.now() })
          return
        }
        forward(f)
        return
      }
      if (f.sessionId && !allowedSessions.has(f.sessionId)) {
        // Session events for a held attach are queued so nothing is lost once it is accepted.
        if (held.some((h) => h.f.params?.sessionId === f.sessionId)) {
          const q = heldSessions.get(f.sessionId) ?? []
          q.push(f)
          heldSessions.set(f.sessionId, q)
        }
        return
      }
      sendDown(f)
    })
    up.on('close', () => {
      clearInterval(flushTimer)
      client.close()
    })
    up.on('error', () => client.close())

    handleClient = async (raw: string) => {
      const f = JSON.parse(raw) as Frame
      if (dbg) console.log('[cdp->]', raw.slice(0, 220))
      if (!f.sessionId && f.method === 'Target.createTarget') {
        try {
          const targetId = await this.hooks.createTarget(String(f.params?.url ?? 'about:blank'))
          sendDown({ id: f.id, result: { targetId } })
        } catch (e) {
          sendDown({ id: f.id, error: { code: -32000, message: (e as Error).message } })
        }
        return
      }
      if (!f.sessionId && f.method === 'Target.closeTarget') {
        const tid = String(f.params?.targetId ?? '')
        if (this.hooks.isAgentTarget(tid)) await this.hooks.closeTarget(tid)
        sendDown({ id: f.id, result: { success: true } })
        return
      }
      if (!f.sessionId && f.method === 'Target.getBrowserContexts') {
        sendDown({ id: f.id, result: { browserContextIds: [] } })
        return
      }
      if (!f.sessionId && f.method === 'Target.getTargets') {
        // Answer via upstream but filter the result.
        const id = f.id!
        const once = (raw2: WebSocket.RawData) => {
          const r = JSON.parse(String(raw2)) as Frame
          if (r.id !== id) return
          up.off('message', once)
          const infos = ((r.result?.targetInfos as Array<{ targetId: string }>) ?? []).filter((t) => this.hooks.isAgentTarget(t.targetId))
          sendDown({ id, result: { targetInfos: infos } })
        }
        up.on('message', once)
        sendUp(f)
        return
      }
      if (!f.sessionId && f.method === 'Target.attachToTarget') {
        const tid = String(f.params?.targetId ?? '')
        if (!this.hooks.isAgentTarget(tid)) {
          sendDown({ id: f.id, error: { code: -32000, message: 'No such target' } })
          return
        }
      }
      if (f.sessionId && !allowedSessions.has(f.sessionId)) {
        sendDown({ id: f.id, error: { code: -32001, message: 'Session not found' } })
        return
      }
      sendUp(f)
    }
    ready = true
    for (const raw of early) void handleClient(raw)
    void ready
    client.on('close', () => up.close())
  }

  async stop(): Promise<void> {
    this.wss?.close()
    this.http?.close()
    this.http = null
    this.wss = null
  }
}
