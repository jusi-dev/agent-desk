import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import type { TunnelKind, TunnelState } from '@shared/protocol'
import { findBin } from './env'
import { loadConfig } from './config'

const exec = promisify(execFile)

/**
 * Outbound tunnels so a phone can reach the app without port forwarding:
 *  - tailscale: `tailscale serve` publishes the port on the tailnet with HTTPS (needs Tailscale on the phone).
 *  - cloudflare: `cloudflared tunnel --url` gives a public trycloudflare.com URL (no account).
 *  - ngrok: `ngrok http` gives a public URL (needs an ngrok account/authtoken).
 * All of them proxy WebSockets, and the app's token still guards every connection.
 */
export class TunnelManager {
  private procs = new Map<TunnelKind, ChildProcess>()
  private states = new Map<TunnelKind, TunnelState>()
  onChange: () => void = () => {}

  constructor(private port: number) {}

  private bin(kind: TunnelKind): string | null {
    // Prefer the app's own CLI on macOS: a Homebrew `tailscale` may not match the running tailscaled.
    if (kind === 'tailscale') return (existsSync('/Applications/Tailscale.app/Contents/MacOS/Tailscale') ? '/Applications/Tailscale.app/Contents/MacOS/Tailscale' : null) ?? findBin('tailscale')
    if (kind === 'cloudflare' || kind === 'cloudflare-named') return findBin('cloudflared')
    return findBin('ngrok')
  }

  private set(kind: TunnelKind, patch: Partial<TunnelState>): void {
    const prev = this.states.get(kind) ?? { kind, available: !!this.bin(kind), status: 'stopped' as const }
    this.states.set(kind, { ...prev, ...patch })
    this.onChange()
  }

  async list(): Promise<TunnelState[]> {
    const kinds: TunnelKind[] = ['cloudflare-named', 'cloudflare', 'tailscale', 'ngrok']
    const cfg = loadConfig()
    const hints: Record<TunnelKind, string> = {
      'cloudflare-named': cfg.cloudflareTunnelToken ? `Feste Adresse: https://${cfg.cloudflareHostname ?? '?'}` : 'Token und Hostname aus dem Cloudflare-Zero-Trust-Dashboard eintragen',
      tailscale: 'Tailscale auf Mac und Handy, dann HTTPS-URL im Tailnet',
      cloudflare: 'Öffentliche URL ohne Konto, wechselt bei jedem Start',
      ngrok: 'brew install ngrok + ngrok config add-authtoken'
    }
    for (const k of kinds) {
      if (!this.states.has(k)) this.states.set(k, { kind: k, available: !!this.bin(k), status: 'stopped', detail: hints[k] })
      else this.states.get(k)!.available = !!this.bin(k)
      if (k === 'cloudflare-named') {
        const st = this.states.get(k)!
        st.available = !!this.bin(k) && !!cfg.cloudflareTunnelToken && !!cfg.cloudflareHostname
        if (st.status === 'stopped') st.detail = hints[k]
      }
    }
    if (this.states.get('tailscale')?.status === 'stopped') await this.detectTailscaleServe()
    return kinds.map((k) => this.states.get(k)!)
  }

  /** `tailscale serve` survives app restarts, so detect an existing config. */
  private async detectTailscaleServe(): Promise<void> {
    const bin = this.bin('tailscale')
    if (!bin) return
    try {
      const { stdout } = await exec(bin, ['serve', 'status', '--json'])
      const cfg = JSON.parse(stdout || '{}') as { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> }
      for (const [host, web] of Object.entries(cfg.Web ?? {})) {
        for (const h of Object.values(web.Handlers ?? {})) {
          if (h.Proxy?.endsWith(`:${this.port}`)) this.set('tailscale', { status: 'running', url: `https://${host.replace(/:443$/, '')}` })
        }
      }
    } catch {
      /* no serve config */
    }
  }

  async start(kind: TunnelKind): Promise<void> {
    const bin = this.bin(kind)
    if (!bin) {
      this.set(kind, { status: 'error', detail: 'Programm nicht gefunden' })
      return
    }
    if (kind === 'tailscale') {
      this.set(kind, { status: 'starting', detail: undefined, actionUrl: undefined })
      try {
        // `serve` blocks when Serve is not enabled on the tailnet and prints an enable link instead.
        let out = ''
        try {
          const r = await exec(bin, ['serve', '--bg', `--https=443`, `http://127.0.0.1:${this.port}`], { timeout: 15000 })
          out = r.stdout + r.stderr
        } catch (e) {
          const err = e as Error & { stdout?: string; stderr?: string; killed?: boolean }
          out = (err.stdout ?? '') + (err.stderr ?? '')
          const link = out.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0]
          if (link || /not enabled/i.test(out)) {
            this.set(kind, { status: 'error', detail: 'Serve ist im Tailnet noch nicht freigeschaltet. Link öffnen, bestätigen, dann erneut starten.', actionUrl: link })
            return
          }
          if (!err.killed) throw e
        }
        const { stdout } = await exec(bin, ['status', '--json'])
        const st = JSON.parse(stdout) as { Self?: { DNSName?: string } }
        const host = st.Self?.DNSName?.replace(/\.$/, '')
        this.set(kind, { status: 'running', url: host ? `https://${host}` : undefined, detail: 'Auf dem Handy muss Tailscale aktiv sein' })
      } catch (e) {
        this.set(kind, { status: 'error', detail: (e as Error).message.split('\n')[0] })
      }
      return
    }
    if (this.procs.has(kind)) return
    const cfg = loadConfig()
    const args =
      kind === 'cloudflare'
        ? ['tunnel', '--url', `http://127.0.0.1:${this.port}`, '--no-autoupdate']
        : kind === 'cloudflare-named'
          ? ['tunnel', '--no-autoupdate', 'run', '--token', cfg.cloudflareTunnelToken ?? '', '--url', `http://127.0.0.1:${this.port}`]
          : ['http', String(this.port), '--log', 'stdout', '--log-format', 'json']
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    this.procs.set(kind, proc)
    this.set(kind, { status: 'starting', url: undefined, detail: undefined })
    const onLine = (line: string) => {
      if (kind === 'cloudflare-named') {
        if (/Registered tunnel connection|Connection .* registered/i.test(line)) this.set(kind, { status: 'running', url: `https://${cfg.cloudflareHostname}` })
        if (/error|ERR/i.test(line) && this.states.get(kind)?.status !== 'running') this.set(kind, { detail: line.replace(/^.*?(ERR|error)/, '').slice(0, 200) })
        return
      }
      const m = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/) ?? line.match(/"url":"(https:\/\/[^"]+ngrok[^"]*)"/)
      if (m) this.set(kind, { status: 'running', url: m[1] ?? m[0] })
      if (/error|ERR/i.test(line) && this.states.get(kind)?.status !== 'running') this.set(kind, { detail: line.slice(0, 200) })
    }
    proc.stdout?.on('data', (d) => String(d).split('\n').forEach(onLine))
    proc.stderr?.on('data', (d) => String(d).split('\n').forEach(onLine))
    proc.on('exit', (code) => {
      this.procs.delete(kind)
      this.set(kind, { status: code === 0 || code === null ? 'stopped' : 'error', url: undefined, detail: code ? `beendet mit Code ${code}` : undefined })
    })
  }

  async stop(kind: TunnelKind): Promise<void> {
    if (kind === 'tailscale') {
      const bin = this.bin(kind)
      if (bin) {
        try {
          await exec(bin, ['serve', 'reset'])
        } catch {
          /* ignore */
        }
      }
      this.set(kind, { status: 'stopped', url: undefined })
      return
    }
    this.procs.get(kind)?.kill()
  }

  stopAll(): void {
    for (const p of this.procs.values()) p.kill()
  }
}
