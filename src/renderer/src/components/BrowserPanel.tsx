import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { useStore } from '../lib/store'
import { BrowserView } from './BrowserView'

/** Right-hand panel like Claude Desktop's browser pane: resizable on desktop, full-screen overlay on phones. */
export function BrowserPanel() {
  const { browserPanel, setBrowserPanel } = useStore()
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

  if (!browserPanel) return null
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
        <strong>Browser</strong>
        <span className="grow" />
        <button className="icon tiny" title="Panel schliessen" onClick={() => setBrowserPanel(false)}>
          <X size={15} />
        </button>
      </div>
      <BrowserView visible={true} />
    </aside>
  )
}
