import { BrowserWindow, WebContentsView, shell, type WebContents } from 'electron'
import { homedir } from 'node:os'
import type { BrowserStatus, BrowserInput } from '@shared/protocol'
import { CdpProxy, type BrowserBackend } from './core/browser'

interface Tab {
  id: string // CDP target id
  view: WebContentsView
}

/**
 * Native browser pane inside the main window: one WebContentsView per tab,
 * shown at the bounds the renderer reports for its panel. Agents drive the
 * very same views through the filtered CDP proxy; remote clients get a
 * screencast of the active view.
 */
export class ElectronBrowserPane implements BrowserBackend {
  private tabs: Tab[] = []
  private activeId: string | null = null
  private bounds: { x: number; y: number; width: number; height: number } | null = null
  private visible = false
  private proxy: CdpProxy
  private subscribers = 0
  private casting: WebContents | null = null
  onStatus: (s: BrowserStatus) => void = () => {}
  onFrame: (pageId: string, data: string, meta: Record<string, number>) => void = () => {}

  constructor(
    private win: () => BrowserWindow | null,
    private debugPort: number
  ) {
    this.proxy = new CdpProxy({
      upstream: async () => {
        const r = await fetch(`http://127.0.0.1:${this.debugPort}/json/version`)
        const j = (await r.json()) as { webSocketDebuggerUrl: string }
        return j.webSocketDebuggerUrl
      },
      isAgentTarget: (id) => this.tabs.some((t) => t.id === id),
      createTarget: async (url) => this.newTab(url),
      closeTarget: async (id) => this.closeTab(id)
    })
  }

  // ------------------------------------------------------------ helpers
  private emit(): void {
    this.onStatus(this.status())
  }

  private async targetId(wc: WebContents): Promise<string> {
    const attached = wc.debugger.isAttached()
    if (!attached) wc.debugger.attach('1.3')
    const info = (await wc.debugger.sendCommand('Target.getTargetInfo')) as { targetInfo: { targetId: string } }
    return info.targetInfo.targetId
  }

  private layout(): void {
    const win = this.win()
    if (!win) return
    for (const t of this.tabs) {
      const show = this.visible && !!this.bounds && t.id === this.activeId
      t.view.setVisible(show)
      if (show && this.bounds) t.view.setBounds(this.bounds)
    }
  }

  /** Moves all tab views into a freshly created main window (the design switch rebuilds it). */
  adopt(from: BrowserWindow, to: BrowserWindow): void {
    for (const t of this.tabs) {
      try {
        from.contentView.removeChildView(t.view)
      } catch {
        /* old window already gone */
      }
      to.contentView.addChildView(t.view)
    }
    // Hidden until the new renderer reports where its panel is.
    this.bounds = null
    this.visible = false
    this.layout()
  }

  /** Renderer reports where the panel is (window coordinates) or null when closed. */
  setBounds(b: { x: number; y: number; width: number; height: number } | null): void {
    this.bounds = b
    this.visible = !!b && b.width > 10 && b.height > 10
    this.layout()
  }

  status(): BrowserStatus {
    return {
      running: true,
      available: true,
      endpoint: undefined,
      tabs: this.tabs.map((t) => ({ id: t.id, url: t.view.webContents.getURL(), title: t.view.webContents.getTitle() })),
      active: this.activeId ?? undefined
    }
  }

  async ensure(): Promise<void> {
    if (this.tabs.length === 0) await this.newTab('about:blank')
  }

  async mcpEndpoint(): Promise<string> {
    // No tab is created here: Playwright MCP asks for one (Target.createTarget) when it needs it.
    return this.proxy.start()
  }

  // --------------------------------------------------------------- tabs
  async newTab(url = 'about:blank'): Promise<string> {
    const win = this.win()
    if (!win) throw new Error('Kein Fenster')
    const view = new WebContentsView({ webPreferences: { partition: 'persist:agent-browser', sandbox: true, contextIsolation: true } })
    win.contentView.addChildView(view)
    const wc = view.webContents
    wc.setWindowOpenHandler(({ url: u }) => {
      void this.newTab(u)
      return { action: 'deny' }
    })
    const id = await this.targetId(wc)
    const tab: Tab = { id, view }
    this.tabs.push(tab)
    this.activeId = id
    this.proxy.onTargetKnown()
    const refresh = () => this.emit()
    wc.on('did-navigate', refresh)
    wc.on('did-navigate-in-page', refresh)
    wc.on('page-title-updated', refresh)
    wc.on('did-finish-load', refresh)
    wc.on('destroyed', () => {
      this.tabs = this.tabs.filter((t) => t !== tab)
      if (this.activeId === id) this.activeId = this.tabs[this.tabs.length - 1]?.id ?? null
      this.layout()
      this.emit()
    })
    this.layout()
    await wc.loadURL(url).catch(() => {})
    this.emit()
    if (this.subscribers > 0) this.startCast()
    return id
  }

  async select(pageId: string): Promise<void> {
    if (!this.tabs.some((t) => t.id === pageId)) return
    this.activeId = pageId
    this.layout()
    this.emit()
    if (this.subscribers > 0) this.startCast()
  }

  async closeTab(pageId: string): Promise<void> {
    const tab = this.tabs.find((t) => t.id === pageId)
    if (!tab) return
    this.tabs = this.tabs.filter((t) => t !== tab)
    this.win()?.contentView.removeChildView(tab.view)
    if (this.casting === tab.view.webContents) this.stopCast()
    tab.view.webContents.close()
    if (this.activeId === pageId) this.activeId = this.tabs[this.tabs.length - 1]?.id ?? null
    this.layout()
    this.emit()
    if (this.subscribers > 0) this.startCast()
  }

  private active(): WebContents | null {
    return this.tabs.find((t) => t.id === this.activeId)?.view.webContents ?? null
  }

  // -------------------------------------------------------------- input
  async input(ev: BrowserInput): Promise<void> {
    const wc = this.active()
    if (!wc) return
    switch (ev.kind) {
      case 'navigate': {
        let url = (ev.url ?? '').trim()
        if (!/^[a-z]+:/i.test(url)) url = /\s|^[^.]+$/.test(url) ? `https://www.google.com/search?q=${encodeURIComponent(url)}` : `https://${url}`
        await wc.loadURL(url).catch(() => {})
        break
      }
      case 'back':
        wc.navigationHistory.goBack()
        break
      case 'forward':
        wc.navigationHistory.goForward()
        break
      case 'reload':
        wc.reload()
        break
      case 'click': {
        const button = ev.button ?? 'left'
        wc.sendInputEvent({ type: 'mouseMove', x: ev.x!, y: ev.y! })
        wc.sendInputEvent({ type: 'mouseDown', x: ev.x!, y: ev.y!, button, clickCount: ev.clickCount ?? 1 })
        wc.sendInputEvent({ type: 'mouseUp', x: ev.x!, y: ev.y!, button, clickCount: ev.clickCount ?? 1 })
        break
      }
      case 'move':
        wc.sendInputEvent({ type: 'mouseMove', x: ev.x!, y: ev.y! })
        break
      case 'wheel':
        wc.sendInputEvent({ type: 'mouseWheel', x: ev.x!, y: ev.y!, deltaX: -(ev.deltaX ?? 0), deltaY: -(ev.deltaY ?? 0) })
        break
      case 'text':
        for (const ch of ev.text ?? '') {
          wc.sendInputEvent({ type: 'keyDown', keyCode: ch })
          wc.sendInputEvent({ type: 'char', keyCode: ch })
          wc.sendInputEvent({ type: 'keyUp', keyCode: ch })
        }
        break
      case 'key': {
        const keyCode = ev.key === ' ' ? 'Space' : (ev.key ?? '')
        const modifiers: Array<'shift' | 'control' | 'alt' | 'meta'> = []
        if ((ev.modifiers ?? 0) & 8) modifiers.push('shift')
        if ((ev.modifiers ?? 0) & 2) modifiers.push('control')
        if ((ev.modifiers ?? 0) & 1) modifiers.push('alt')
        if ((ev.modifiers ?? 0) & 4) modifiers.push('meta')
        wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
        if (ev.key === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: 'Enter', modifiers })
        wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
        break
      }
    }
  }

  // --------------------------------------------------------- screencast
  subscribe(on: boolean): void {
    this.subscribers = Math.max(0, this.subscribers + (on ? 1 : -1))
    if (this.subscribers > 0) this.startCast()
    else this.stopCast()
  }

  private startCast(): void {
    const wc = this.active()
    if (!wc || this.casting === wc) return
    this.stopCast()
    this.casting = wc
    const d = wc.debugger
    if (!d.isAttached()) d.attach('1.3')
    const onMessage = (_e: unknown, method: string, params: { data: string; metadata: Record<string, number>; sessionId: number }) => {
      if (method !== 'Page.screencastFrame' || this.casting !== wc) return
      void d.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
      const id = this.tabs.find((t) => t.view.webContents === wc)?.id ?? ''
      this.onFrame(id, params.data, params.metadata)
    }
    d.on('message', onMessage)
    void d.sendCommand('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: 1600, maxHeight: 1200, everyNthFrame: 1 }).catch(() => {})
    ;(wc as WebContents & { __castOff?: () => void }).__castOff = () => {
      d.off('message', onMessage)
      void d.sendCommand('Page.stopScreencast').catch(() => {})
    }
  }

  private stopCast(): void {
    const wc = this.casting as (WebContents & { __castOff?: () => void }) | null
    if (wc && !wc.isDestroyed()) wc.__castOff?.()
    this.casting = null
  }

  async stop(): Promise<void> {
    this.stopCast()
    for (const t of [...this.tabs]) await this.closeTab(t.id)
    await this.proxy.stop()
  }

  openExternal(url: string): void {
    void shell.openExternal(url)
  }

  profileHint(): string {
    return `${homedir()}/Library/Application Support/agent-desk/Partitions/agent-browser`
  }
}
