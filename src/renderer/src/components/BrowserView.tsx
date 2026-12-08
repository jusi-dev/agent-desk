import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Plus, RotateCw, X } from 'lucide-react'
import type { BrowserInput } from '@shared/protocol'
import { useStore } from '../lib/store'

const KEYS: Record<string, number> = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, Home: 36, End: 35, PageUp: 33, PageDown: 34, ' ': 32 }

/**
 * Live view of the shared agent browser: JPEG screencast frames from CDP,
 * pointer and keyboard events sent back. Works identically on the phone.
 */
export function BrowserView({ visible }: { visible: boolean }) {
  const { client, browser, browserFrame, isDesktop: desktop, popout } = useStore()
  // The native browser view lives in the main window; pop-out windows show it as a live image like phones do.
  const isDesktop = desktop && !popout
  const stage = useRef<HTMLDivElement>(null)

  // Desktop: the native web view is positioned by the main process over this placeholder.
  useEffect(() => {
    if (!isDesktop || !visible) {
      window.agentDesk?.browserBounds(null)
      return
    }
    const report = () => {
      const r = stage.current?.getBoundingClientRect()
      if (r) window.agentDesk?.browserBounds({ x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) })
    }
    report()
    const ro = new ResizeObserver(report)
    if (stage.current) ro.observe(stage.current)
    window.addEventListener('resize', report)
    const iv = setInterval(report, 500)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', report)
      clearInterval(iv)
      window.agentDesk?.browserBounds(null)
    }
  }, [isDesktop, visible])
  const img = useRef<HTMLImageElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const [url, setUrl] = useState('')
  const [editing, setEditing] = useState(false)
  const active = browser?.tabs.find((t) => t.id === browser.active)

  useEffect(() => {
    if (!client) return
    if (isDesktop) {
      client.send({ t: 'browser.start' })
      return
    }
    client.send({ t: 'browser.subscribe', on: visible })
    return () => client.send({ t: 'browser.subscribe', on: false })
  }, [client, visible, isDesktop])

  useEffect(() => {
    if (!editing) setUrl(active?.url ?? '')
  }, [active?.url, editing])

  const send = (ev: BrowserInput) => client?.send({ t: 'browser.input', ev })

  /** Map a pointer position on the scaled image to CSS pixels of the page viewport. */
  const pos = (e: { clientX: number; clientY: number }) => {
    const el = img.current
    const meta = browserFrame?.meta
    if (!el || !meta) return null
    const r = el.getBoundingClientRect()
    const sx = (meta.deviceWidth ?? el.naturalWidth) / r.width
    const sy = (meta.deviceHeight ?? el.naturalHeight) / r.height
    return { x: Math.round((e.clientX - r.left) * sx), y: Math.round((e.clientY - r.top) * sy) }
  }
  const mods = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0)

  const onKey = (e: React.KeyboardEvent) => {
    if (editing) return
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      send({ kind: 'text', text: e.key })
    } else if (KEYS[e.key] !== undefined || e.metaKey || e.ctrlKey) {
      e.preventDefault()
      send({ kind: 'key', key: e.key, code: e.code, keyCode: KEYS[e.key] ?? e.key.toUpperCase().charCodeAt(0), modifiers: mods(e), text: e.key === 'Enter' ? '\r' : undefined })
    }
  }

  return (
    <div className="webpane" ref={wrap} tabIndex={0} onKeyDown={onKey}>
      <div className="browser-bar">
        <button className="icon tiny" onClick={() => send({ kind: 'back' })} title="Zurück">
          <ArrowLeft size={14} />
        </button>
        <button className="icon tiny" onClick={() => send({ kind: 'forward' })} title="Vor">
          <ArrowRight size={14} />
        </button>
        <button className="icon tiny" onClick={() => send({ kind: 'reload' })} title="Neu laden">
          <RotateCw size={14} />
        </button>
        <input
          className="input url"
          value={url}
          placeholder="URL oder Suche"
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              send({ kind: 'navigate', url })
              ;(e.target as HTMLInputElement).blur()
            }
            e.stopPropagation()
          }}
        />
        <select className="input tabs-select" value={browser?.active ?? ''} onChange={(e) => client?.send({ t: 'browser.select', pageId: e.target.value })} title="Tabs">
          {browser?.tabs.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title || t.url}
            </option>
          ))}
          {!browser?.tabs.length && <option value="">Keine Tabs</option>}
        </select>
        <button className="icon tiny" onClick={() => client?.send({ t: 'browser.newTab' })} title="Neuer Tab">
          <Plus size={14} />
        </button>
        <button className="icon tiny" disabled={!browser?.active} onClick={() => browser?.active && client?.send({ t: 'browser.closeTab', pageId: browser.active })} title="Tab schliessen">
          <X size={14} />
        </button>
      </div>
      <div className="browser-stage" ref={stage} onClick={() => wrap.current?.focus()}>
        {isDesktop && !browser?.tabs.length && <div className="dim pad center">Kein Tab offen. Adresse eingeben oder einen Link im Chat anklicken.</div>}
        {!isDesktop && !browser?.running && (
          <div className="empty">
            <p>{browser?.error ?? (browser && !browser.available ? 'Kein Chrome gefunden. Google Chrome installieren.' : 'Der gemeinsame Agent-Browser läuft noch nicht.')}</p>
            <button className="primary" disabled={browser ? !browser.available : false} onClick={() => client?.send({ t: 'browser.start' })}>
              Browser starten
            </button>
            <span className="dim small">Läuft unsichtbar und wird hier angezeigt. Unter dem Eingabefeld „Browser“ einschalten, damit der Agent ihn benutzen darf.</span>
          </div>
        )}
        {!isDesktop && browser?.running && !browserFrame && <div className="dim pad center">Warte auf Bild… {browser.tabs.length === 0 && 'Kein Tab offen.'}</div>}
        {!isDesktop && browser?.running && browserFrame && (
          <img
            ref={img}
            className="browser-frame"
            src={`data:image/jpeg;base64,${browserFrame.data}`}
            draggable={false}
            onClick={(e) => {
              const p = pos(e)
              if (p) send({ kind: 'click', ...p, modifiers: mods(e), clickCount: e.detail || 1 })
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              const p = pos(e)
              if (p) send({ kind: 'click', ...p, button: 'right' })
            }}
            onMouseMove={(e) => {
              if (e.buttons === 0 && Math.random() < 0.15) {
                const p = pos(e)
                if (p) send({ kind: 'move', ...p })
              }
            }}
            onWheel={(e) => {
              const p = pos(e)
              if (p) send({ kind: 'wheel', ...p, deltaX: Math.round(e.deltaX), deltaY: Math.round(e.deltaY) })
            }}
          />
        )}
      </div>
    </div>
  )
}
