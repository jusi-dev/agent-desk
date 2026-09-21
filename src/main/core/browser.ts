import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import type { BrowserStatus, BrowserInput } from '@shared/protocol'
import { loadConfig } from './config'

/**
 * One shared, visible Chrome for all agents (like Claude Desktop's browser pane):
 * launched with remote debugging, a persistent profile under ~/.agent-desk, and
 * exposed to the agents through Playwright MCP (`--cdp-endpoint`). The same CDP
 * endpoint feeds a screencast into the app's Browser tab so the user can watch
 * and take over, locally or from the phone.
 */
interface Tab {
  id: string
  url: string
  title: string
  wsUrl: string
}

const CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  join(homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
]

export class BrowserHost {
  private proc: ChildProcess | null = null
  private starting: Promise<void> | null = null
  private tabs: Tab[] = []
  private activeId: string | null = null
  private cast: { ws: WebSocket; pageId: string; nextId: number } | null = null
  private subscribers = 0
  private pollTimer: NodeJS.Timeout | null = null
  private lastError: string | undefined
  onStatus: (s: BrowserStatus) => void = () => {}
  onFrame: (pageId: string, data: string, meta: Record<string, number>) => void = () => {}

  get port(): number {
    return loadConfig().browserPort ?? 47822
  }

  get endpoint(): string {
    return `http://127.0.0.1:${this.port}`
  }

  get profileDir(): string {
    const d = join(homedir(), '.agent-desk', 'browser-profile')
    if (!existsSync(d)) mkdirSync(d, { recursive: true })
    return d
  }

  executable(): string | null {
    const env = process.env.AGENT_DESK_BROWSER_BIN
    if (env && existsSync(env)) return env
    return CANDIDATES.find((c) => existsSync(c)) ?? null
  }

  status(): BrowserStatus {
    return {
      running: !!this.proc,
      windowed: !!loadConfig().browserWindowed,
      available: !!this.executable(),
      endpoint: this.proc ? this.endpoint : undefined,
      error: this.lastError,
      tabs: this.tabs.map((t) => ({ id: t.id, url: t.url, title: t.title })),
      active: this.activeId ?? undefined
    }
  }

  private emit(): void {
    this.onStatus(this.status())
  }

  private async version(): Promise<boolean> {
    try {
      const r = await fetch(`${this.endpoint}/json/version`, { signal: AbortSignal.timeout(1500) })
      return r.ok
    } catch {
      return false
    }
  }

  /** Launch Chrome if it is not already listening on our port. */
  async ensure(): Promise<void> {
    if (this.proc && (await this.version())) return
    if (this.starting) return this.starting
    this.starting = (async () => {
      if (await this.version()) {
        // Someone (a previous app run) left it running; adopt it.
        this.proc = this.proc ?? ({ pid: -1, kill: () => {} } as unknown as ChildProcess)
        return
      }
      const bin = this.executable()
      if (!bin) throw new Error('Kein Chrome/Chromium gefunden. Google Chrome installieren oder AGENT_DESK_BROWSER_BIN setzen.')
      const cfg = loadConfig()
      const args = [
        `--remote-debugging-port=${this.port}`,
        '--remote-allow-origins=*',
        `--user-data-dir=${this.profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-features=TranslateUI',
        '--window-size=1280,900',
        // Inside the app by default: the Browser tab shows the screencast, no extra window.
        ...(cfg.browserWindowed ? [] : ['--headless=new', '--hide-scrollbars']),
        'about:blank'
      ]
      const proc = spawn(bin, args, { stdio: 'ignore', detached: false })
      proc.on('exit', () => {
        this.proc = null
        this.stopCast()
        this.tabs = []
        this.emit()
      })
      this.proc = proc
      for (let i = 0; i < 40; i++) {
        if (await this.version()) break
        await new Promise((r) => setTimeout(r, 250))
      }
      if (!(await this.version())) throw new Error('Chrome hat den Debug-Port nicht geöffnet.')
      this.lastError = undefined
    })().catch((e) => {
      this.lastError = (e as Error).message
      this.emit()
      throw e
    })
    try {
      await this.starting
    } finally {
      this.starting = null
    }
    await this.refreshTabs()
    this.emit()
  }

  /** Spec for an MCP server that gives an agent this browser. */
  mcpServer(cliPath: string): { command: string; args: string[]; env: Record<string, string> } {
    return {
      command: process.execPath,
      args: [cliPath, '--cdp-endpoint', this.endpoint],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    }
  }

  // ---------------------------------------------------------------- tabs
  async refreshTabs(): Promise<void> {
    if (!this.proc) return
    try {
      const r = await fetch(`${this.endpoint}/json/list`, { signal: AbortSignal.timeout(1500) })
      const list = (await r.json()) as Array<{ id: string; type: string; url: string; title: string; webSocketDebuggerUrl?: string }>
      this.tabs = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl && !t.url.startsWith('chrome://') && !t.url.startsWith('devtools://')).map((t) => ({ id: t.id, url: t.url, title: t.title, wsUrl: t.webSocketDebuggerUrl! }))
      if (!this.activeId || !this.tabs.some((t) => t.id === this.activeId)) this.activeId = this.tabs[0]?.id ?? null
    } catch {
      /* browser gone */
    }
  }

  async select(pageId: string): Promise<void> {
    await this.refreshTabs()
    if (!this.tabs.some((t) => t.id === pageId)) return
    this.activeId = pageId
    await fetch(`${this.endpoint}/json/activate/${pageId}`).catch(() => {})
    if (this.subscribers > 0) await this.startCast()
    this.emit()
  }

  async newTab(url = 'about:blank'): Promise<void> {
    await this.ensure()
    const r = await fetch(`${this.endpoint}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
    const t = (await r.json()) as { id: string }
    await this.refreshTabs()
    await this.select(t.id)
  }

  async closeTab(pageId: string): Promise<void> {
    await fetch(`${this.endpoint}/json/close/${pageId}`).catch(() => {})
    await new Promise((r) => setTimeout(r, 200))
    await this.refreshTabs()
    if (this.activeId === pageId || !this.activeId) {
      this.activeId = this.tabs[0]?.id ?? null
      if (this.subscribers > 0) await this.startCast()
    }
    this.emit()
  }

  // ----------------------------------------------------------- screencast
  subscribe(on: boolean): void {
    this.subscribers = Math.max(0, this.subscribers + (on ? 1 : -1))
    if (on) {
      void this.ensure()
        .then(() => this.startCast())
        .catch(() => {})
      if (!this.pollTimer) {
        this.pollTimer = setInterval(() => {
          const before = JSON.stringify(this.tabs.map((t) => [t.id, t.url, t.title]))
          const active = this.activeId
          void this.refreshTabs().then(() => {
            const changed = before !== JSON.stringify(this.tabs.map((t) => [t.id, t.url, t.title]))
            if (changed || active !== this.activeId) {
              this.emit()
              if (active !== this.activeId) void this.startCast()
            }
            // Follow the agent: a newly created page becomes active.
            const newest = this.tabs[this.tabs.length - 1]
            if (newest && this.cast && !this.tabs.some((t) => t.id === this.cast!.pageId)) void this.select(newest.id)
          })
        }, 2000)
      }
    } else if (this.subscribers === 0) {
      this.stopCast()
      if (this.pollTimer) clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }

  private send(ws: WebSocket, id: number, method: string, params?: unknown): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id, method, params }))
  }

  private async startCast(): Promise<void> {
    await this.refreshTabs()
    const tab = this.tabs.find((t) => t.id === this.activeId) ?? this.tabs[0]
    if (!tab) {
      this.stopCast()
      return
    }
    if (this.cast?.pageId === tab.id && this.cast.ws.readyState === WebSocket.OPEN) return
    this.stopCast()
    const ws = new WebSocket(tab.wsUrl, { perMessageDeflate: false })
    const cast = { ws, pageId: tab.id, nextId: 1 }
    this.cast = cast
    ws.on('open', () => {
      this.send(ws, cast.nextId++, 'Page.enable')
      this.send(ws, cast.nextId++, 'Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: 1600, maxHeight: 1200, everyNthFrame: 1 })
    })
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as { method?: string; params?: { data: string; metadata: Record<string, number>; sessionId: number } }
      if (m.method === 'Page.screencastFrame' && m.params) {
        this.send(ws, cast.nextId++, 'Page.screencastFrameAck', { sessionId: m.params.sessionId })
        this.onFrame(tab.id, m.params.data, m.params.metadata)
      }
    })
    ws.on('close', () => {
      if (this.cast === cast) this.cast = null
    })
    ws.on('error', () => {
      if (this.cast === cast) this.cast = null
    })
  }

  private stopCast(): void {
    if (this.cast) {
      try {
        this.send(this.cast.ws, this.cast.nextId++, 'Page.stopScreencast')
        this.cast.ws.close()
      } catch {
        /* ignore */
      }
    }
    this.cast = null
  }

  // ---------------------------------------------------------------- input
  async input(ev: BrowserInput): Promise<void> {
    const c = this.cast
    if (!c || c.ws.readyState !== WebSocket.OPEN) return
    const call = (method: string, params: unknown) => this.send(c.ws, c.nextId++, method, params)
    switch (ev.kind) {
      case 'click': {
        const button = ev.button ?? 'left'
        call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ev.x, y: ev.y, modifiers: ev.modifiers ?? 0 })
        call('Input.dispatchMouseEvent', { type: 'mousePressed', x: ev.x, y: ev.y, button, clickCount: ev.clickCount ?? 1, modifiers: ev.modifiers ?? 0 })
        call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ev.x, y: ev.y, button, clickCount: ev.clickCount ?? 1, modifiers: ev.modifiers ?? 0 })
        break
      }
      case 'move':
        call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ev.x, y: ev.y })
        break
      case 'wheel':
        call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: ev.x, y: ev.y, deltaX: ev.deltaX ?? 0, deltaY: ev.deltaY ?? 0 })
        break
      case 'text':
        call('Input.insertText', { text: ev.text ?? '' })
        break
      case 'key': {
        const base = { key: ev.key, code: ev.code, modifiers: ev.modifiers ?? 0, windowsVirtualKeyCode: ev.keyCode, nativeVirtualKeyCode: ev.keyCode }
        call('Input.dispatchKeyEvent', { type: ev.text ? 'keyDown' : 'rawKeyDown', ...base, text: ev.text, unmodifiedText: ev.text })
        call('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
        break
      }
      case 'navigate': {
        let url = (ev.url ?? '').trim()
        if (!/^[a-z]+:/i.test(url)) url = /\s|^[^.]+$/.test(url) ? `https://www.google.com/search?q=${encodeURIComponent(url)}` : `https://${url}`
        call('Page.navigate', { url })
        break
      }
      case 'back':
        call('Runtime.evaluate', { expression: 'history.back()' })
        break
      case 'forward':
        call('Runtime.evaluate', { expression: 'history.forward()' })
        break
      case 'reload':
        call('Page.reload', {})
        break
    }
  }

  async stop(): Promise<void> {
    this.stopCast()
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
    if (this.proc && this.proc.pid && this.proc.pid > 0) this.proc.kill()
    this.proc = null
    this.tabs = []
    this.emit()
  }
}
