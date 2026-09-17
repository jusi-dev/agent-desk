import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

/**
 * Minimal pointer-based drag and drop. HTML5 DnD is unreliable inside
 * Electron's draggable regions and does not work on touch, so this tracks the
 * pointer itself and resolves the drop target via `data-drop` attributes.
 */
export function usePointerDrag(onDrop: (sessionId: string, target: string | null) => void) {
  const [dragging, setDragging] = useState<{ id: string; label: string; x: number; y: number } | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const state = useRef<{ id: string; label: string; startX: number; startY: number; active: boolean } | null>(null)

  const targetAt = (x: number, y: number): string | null => {
    const el = document.elementFromPoint(x, y)
    const drop = el?.closest<HTMLElement>('[data-drop]')
    return drop ? drop.dataset.drop ?? null : null
  }

  const onPointerDown = useCallback((id: string, label: string) => (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    state.current = { id, label, startX: e.clientX, startY: e.clientY, active: false }
    const move = (ev: PointerEvent) => {
      const s = state.current
      if (!s) return
      if (!s.active) {
        if (Math.hypot(ev.clientX - s.startX, ev.clientY - s.startY) < 6) return
        s.active = true
      }
      ev.preventDefault()
      setDragging({ id: s.id, label: s.label, x: ev.clientX, y: ev.clientY })
      setOver(targetAt(ev.clientX, ev.clientY))
    }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      const s = state.current
      state.current = null
      setDragging(null)
      setOver(null)
      if (s?.active) {
        const target = targetAt(ev.clientX, ev.clientY)
        if (target !== null) onDrop(s.id, target === '__none__' ? null : target)
      }
    }
    window.addEventListener('pointermove', move, { passive: false })
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }, [onDrop])

  return { dragging, over, onPointerDown }
}
