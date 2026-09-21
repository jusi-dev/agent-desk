import { useEffect, useRef, useState } from 'react'
import { Globe, Terminal as TerminalIcon, X } from 'lucide-react'
import { useStore } from '../lib/store'
import { BrowserView } from './BrowserView'

/** Right-hand panel (browser or terminal): resizable on desktop, full-screen overlay on phones. */
export function BrowserPanel() {
  const { sidePanel, setSidePanel, setTerminalSlot, activeId } = useStore()
  const [width, setWidth] = useState<number>(() => Number(localStorage.getItem('agentDesk.browserPanelW')) || 560)
  const drag = useRef<{ startX: number; startW: number } | null>(null)

  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (!drag.current) return
      const w = Math.min(window.innerWidth * 0.8, Math.max(320, drag.current.startW + (drag.current.startX - e.clientX)))
      setWidth(w)
    }
    const up = () => {
      if (drag.current) localStorage.setItem('agentDesk.browserPanelW', String(width))
      drag.current = null
      document.body.classList.remove('resizing')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [width])

  useEffect(() => {
    if (sidePanel !== 'terminal') setTerminalSlot(null)
  }, [sidePanel, setTerminalSlot])

  if (!sidePanel) return null
  return (
    <aside className="browser-panel" style={{ width }}>
      <div
        className="panel-handle"
        onPointerDown={(e) => {
          drag.current = { startX: e.clientX, startW: width }
          document.body.classList.add('resizing')
        }}
      />
      <div className="panel-head">
        <div className="seg small-seg">
          <button className={sidePanel === 'browser' ? 'active' : ''} onClick={() => setSidePanel('browser')} title="Browser">
            <Globe size={13} /> Browser
          </button>
          <button className={sidePanel === 'terminal' ? 'active' : ''} onClick={() => setSidePanel('terminal')} title="Terminal" disabled={!activeId}>
            <TerminalIcon size={13} /> Terminal
          </button>
        </div>
        <span className="grow" />
        <button className="icon tiny" title="Panel schliessen" onClick={() => setSidePanel(null)}>
          <X size={15} />
        </button>
      </div>
      {sidePanel === 'browser' && <BrowserView visible={true} />}
      {sidePanel === 'terminal' && <div className="panel-terminal" ref={setTerminalSlot} />}
    </aside>
  )
}
