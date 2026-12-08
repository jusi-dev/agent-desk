import { useEffect, useRef } from 'react'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { Session } from '@shared/protocol'
import { useStore } from '../lib/store'
import { LOOK_EVENT } from '../lib/look'

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const

/** Colours and font from CSS variables (--term-*), so the own design reaches the terminal canvas too. */
function termStyle(el: HTMLElement): { theme: ITheme; fontFamily: string; fontSize: number } {
  const cs = getComputedStyle(el)
  const v = (name: string) => cs.getPropertyValue(name).trim() || undefined
  const theme: ITheme = {
    background: v('--term-bg') ?? '#161513',
    foreground: v('--term-fg'),
    cursor: v('--term-cursor'),
    cursorAccent: v('--term-cursor-accent'),
    selectionBackground: v('--term-selection')
  }
  for (const c of ANSI) {
    theme[c] = v(`--term-${c}`)
    theme[`bright${c[0].toUpperCase()}${c.slice(1)}` as keyof ITheme] = v(`--term-bright-${c}`) as never
  }
  return { theme, fontFamily: v('--term-font') ?? 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: Number.parseFloat(v('--term-font-size') ?? '') || 13 }
}

/**
 * xterm.js bound to the session's PTY on the server. The PTY outlives the view:
 * when the panel opens again the server replays its scrollback.
 */
export function TerminalView({ session, visible }: { session: Session; visible: boolean }) {
  const client = useStore((s) => s.client)
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const opened = useRef(false)

  useEffect(() => {
    if (!host.current || !client) return
    const t = new Terminal({ ...termStyle(host.current), cursorBlink: true, allowProposedApi: true })
    const f = new FitAddon()
    t.loadAddon(f)
    t.open(host.current)
    term.current = t
    fit.current = f
    const off = client.on((m) => {
      if (m.t === 'term.data' && m.sessionId === session.id) t.write(m.data)
      if (m.t === 'term.exit' && m.sessionId === session.id) {
        t.write('\r\n\x1b[2m[Shell beendet]\x1b[0m\r\n')
        opened.current = false
      }
    })
    const onData = t.onData((data) => client.send({ t: 'term.input', sessionId: session.id, data }))
    const onResize = t.onResize(({ cols, rows }) => client.send({ t: 'term.resize', sessionId: session.id, cols, rows }))
    const restyle = () => {
      if (!host.current) return
      const st = termStyle(host.current)
      t.options.theme = st.theme
      t.options.fontFamily = st.fontFamily
      t.options.fontSize = st.fontSize
      fit.current?.fit()
    }
    window.addEventListener(LOOK_EVENT, restyle)
    return () => {
      window.removeEventListener(LOOK_EVENT, restyle)
      off()
      onData.dispose()
      onResize.dispose()
      t.dispose()
      term.current = null
    }
  }, [client, session.id])

  useEffect(() => {
    if (!visible || !term.current || !fit.current || !client) return
    const doFit = () => fit.current?.fit()
    doFit()
    if (!opened.current) {
      opened.current = true
      client.send({ t: 'term.open', sessionId: session.id, cols: term.current.cols, rows: term.current.rows })
    }
    term.current.focus()
    const ro = new ResizeObserver(doFit)
    if (host.current) ro.observe(host.current)
    return () => ro.disconnect()
  }, [visible, client, session.id])

  return <div className="terminal" ref={host} style={{ display: visible ? 'block' : 'none' }} />
}
