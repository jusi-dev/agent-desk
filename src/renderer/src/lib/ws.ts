import type { ClientMessage, ServerMessage } from '@shared/protocol'

type Listener = (msg: ServerMessage) => void

/** Small reconnecting WebSocket client used by desktop and remote UIs alike. */
export class Client {
  private ws: WebSocket | null = null
  private listeners = new Set<Listener>()
  private queue: string[] = []
  private closed = false
  private attempt = 0
  onStatus: (s: 'connecting' | 'open' | 'closed' | 'unauthorized') => void = () => {}

  constructor(
    private url: string,
    private token: string
  ) {}

  connect(): void {
    this.closed = false
    this.onStatus('connecting')
    const ws = new WebSocket(`${this.url}/ws?token=${encodeURIComponent(this.token)}`)
    this.ws = ws
    ws.onopen = () => {
      this.attempt = 0
      this.onStatus('open')
      for (const q of this.queue) ws.send(q)
      this.queue = []
    }
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data) as ServerMessage
      for (const l of this.listeners) l(msg)
    }
    ws.onclose = (ev) => {
      this.ws = null
      if (this.closed) return
      if (ev.code === 1006 && this.attempt === 0 && ev.reason === '') {
        // Could be a 401 during handshake; the caller decides by retrying.
      }
      this.onStatus('closed')
      const delay = Math.min(10000, 500 * 2 ** this.attempt++)
      setTimeout(() => this.connect(), delay)
    }
  }

  close(): void {
    this.closed = true
    this.ws?.close()
  }

  send(msg: ClientMessage): void {
    const data = JSON.stringify(msg)
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(data)
    else this.queue.push(data)
  }

  on(l: Listener): () => void {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }
}

/** Resolve server URL + token for the current environment. */
export async function resolveConnection(): Promise<{ httpUrl: string; wsUrl: string; token: string; isDesktop: boolean }> {
  if (window.agentDesk) {
    const b = await window.agentDesk.bridge()
    // The desktop config is authoritative for the design; it also decided the window material.
    const { applyTheme } = await import('./theme')
    if (b.theme && b.theme !== document.documentElement.dataset.style) applyTheme(b.theme)
    document.documentElement.dataset.glass = b.glass ?? 'none'
    return { httpUrl: `http://127.0.0.1:${b.port}`, wsUrl: `ws://127.0.0.1:${b.port}`, token: b.token, isDesktop: true }
  }
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''))
  let token = hash.get('token') ?? ''
  if (token) {
    localStorage.setItem('agentDesk.token', token)
    history.replaceState(null, '', location.pathname)
  } else {
    token = localStorage.getItem('agentDesk.token') ?? ''
  }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  return { httpUrl: location.origin, wsUrl: `${proto}://${location.host}`, token, isDesktop: false }
}
