import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { Session } from '@shared/protocol'
import { useStore } from '../lib/store'

/**
 * xterm.js bound to the session's PTY on the server. Kept mounted (hidden)
 * so the terminal state survives tab switches.
 */
export function TerminalView({ session, visible }: { session: Session; visible: boolean }) {
  const client = useStore((s) => s.client)
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const opened = useRef(false)

  useEffect(() => {
    if (!host.current || !client) return
    const t = new Terminal({
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 13,
      cursorBlink: true,
      theme: { background: '#161513' },
      allowProposedApi: true
    })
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
    return () => {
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
