import { useEffect } from 'react'
import { useStore } from './store'

/** Fired after the own design was loaded, swapped or removed, so canvas parts (terminal) re-read their colours. */
export const LOOK_EVENT = 'agent-desk-look'

/** Stylesheet URL the page should end up with ('' = none); late loads of older versions drop out. */
let wanted = ''

const params = new URLSearchParams(location.search)
/** `?safe` starts without the own design (for when it made the app unusable on a phone). */
const SAFE = params.has('safe')
/** Previews and thumbnails render one particular design, whichever is active. */
export const PREVIEW_DESIGN = params.get('preview') ? params.get('design') : null

/** Where the own design's files come from: the active design, or the one a preview asks for. */
export function designBase(httpUrl: string, token: string): string {
  const t = encodeURIComponent(token)
  return PREVIEW_DESIGN ? `${httpUrl}/designs/${t}/${encodeURIComponent(PREVIEW_DESIGN)}/` : `${httpUrl}/look/${t}/`
}

/** Any CSS colour as #RRGGBBAA ('' when it is not one). */
function toHex(color: string): string {
  if (!color) return ''
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return ''
  ctx.fillStyle = '#010203'
  ctx.fillStyle = color
  const v = String(ctx.fillStyle)
  if (v === '#010203' && color.replace(/\s/g, '').toLowerCase() !== '#010203') return ''
  if (v.startsWith('#')) return `${v}ff`
  const m = v.match(/rgba?\(([^)]+)\)/)
  if (!m) return ''
  const [r, g, b, a = '1'] = m[1].split(',').map((x) => x.trim())
  const hex = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')
  return `#${hex(Number(r))}${hex(Number(g))}${hex(Number(b))}${hex(Number(a) * 255)}`
}

/** Parts outside the page (window background, glass, window buttons, phone status bar) from CSS variables. */
function syncOutside(): void {
  const cs = getComputedStyle(document.documentElement)
  const v = (n: string) => cs.getPropertyValue(n).trim()
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) meta.content = v('--theme-color') || '#1f1e1b'
  if (!window.agentDesk?.setWindowStyle) return
  const lights = v('--window-buttons').split(/\s+/).map((x) => Number.parseFloat(x))
  window.agentDesk.setWindowStyle({
    background: toHex(v('--window-bg')) || undefined,
    glassTint: toHex(v('--glass-tint')) || undefined,
    glassVariant: v('--glass-material') || undefined,
    trafficLights: lights.length === 2 && lights.every(Number.isFinite) ? { x: lights[0], y: lights[1] } : undefined
  })
}

function changed(): void {
  syncOutside()
  window.dispatchEvent(new Event(LOOK_EVENT))
}

/** Loads the user's own theme.css after the built-in styles and swaps it in on every change. */
export function useCustomLook(): void {
  const look = useStore((s) => s.look)
  const httpUrl = useStore((s) => s.httpUrl)
  const token = useStore((s) => s.token)
  const on = !SAFE && !!token && (PREVIEW_DESIGN ? !!look : !!look?.active && look.enabled)
  const version = look?.version
  useEffect(() => {
    const sheets = () => [...document.querySelectorAll<HTMLLinkElement>('link[data-look]')]
    if (!on) {
      wanted = ''
      const had = sheets().length > 0
      for (const l of sheets()) l.remove()
      if (had) changed()
      return
    }
    const href = `${designBase(httpUrl, token)}theme.css?v=${version}`
    wanted = href
    if (sheets().some((l) => l.getAttribute('href') === href)) return
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.dataset.look = ''
    link.href = href
    // Replace the old sheet only once the new one is there, so a reload never flashes the default look.
    link.onload = link.onerror = () => {
      if (wanted !== href) {
        link.remove()
        return
      }
      for (const l of sheets()) if (l !== link) l.remove()
      changed()
    }
    document.head.appendChild(link)
  }, [on, version, httpUrl, token])

  // Light/dark switches change the variables too.
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', changed)
    return () => mq.removeEventListener('change', changed)
  }, [])
}
