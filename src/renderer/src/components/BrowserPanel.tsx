import { useEffect, useRef, useState } from 'react'
import { Globe, Terminal as TerminalIcon, X } from 'lucide-react'
import { useStore } from '../lib/store'
import { BrowserView } from './BrowserView'

const WIDTH_KEY = 'agentDesk.browserPanelW'
const DEFAULT_W = 560
const MIN_W = 320
/** Room the chat keeps next to the panel while dragging (CSS caps the panel the same way on resize). */
const MIN_MAIN = 380

/** Right-hand panel (browser or terminal): resizable on desktop, full-screen overlay on phones. */
export function BrowserPanel() {
  const { sidePanel, setSidePanel, setTerminalSlot, activeId } = useStore()
  const [width, setWidth] = useState<number>(() => Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_W)
  const [dragging, setDragging] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const drag = useRef<{ startX: number; startW: number; maxW: number; w: number } | null>(null)

  useEffect(() => {
    if (sidePanel !== 'terminal') setTerminalSlot(null)
  }, [sidePanel, setTerminalSlot])

  const endDrag = () => {
    if (!drag.current) return
    localStorage.setItem(WIDTH_KEY, String(drag.current.w))
    drag.current = null
    setDragging(false)
    document.body.classList.remove('resizing')
  }

  if (!sidePanel) return null
  return (
    <>
      {/* Its own strip next to the panel, so neither the panel's clipping nor the native browser view covers it. */}
      <div
        className={`panel-splitter ${dragging ? 'active' : ''}`}
        title="Ziehen zum Anpassen · Doppelklick: Standardbreite"
        onPointerDown={(e) => {
          if (e.button !== 0 || !panel.current) return
          e.preventDefault()
          // Start from the width on screen: CSS may have capped the saved one on a smaller window.
          const r = panel.current.getBoundingClientRect()
          const mainLeft = document.querySelector('.main')?.getBoundingClientRect().left ?? 0
          drag.current = { startX: e.clientX, startW: r.width, maxW: Math.max(MIN_W, r.right - mainLeft - MIN_MAIN), w: Math.round(r.width) }
          e.currentTarget.setPointerCapture(e.pointerId)
          setDragging(true)
          document.body.classList.add('resizing')
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d) return
          d.w = Math.round(Math.min(d.maxW, Math.max(MIN_W, d.startW + (d.startX - e.clientX))))
          setWidth(d.w)
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onDoubleClick={() => {
          setWidth(DEFAULT_W)
          localStorage.setItem(WIDTH_KEY, String(DEFAULT_W))
        }}
      />
      <aside className="browser-panel" ref={panel} style={{ width }}>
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
    </>
  )
}
