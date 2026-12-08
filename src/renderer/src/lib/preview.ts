import { useEffect, useRef } from 'react'
import { useStore } from './store'
import { rememberTheme } from './theme'

/**
 * Preview mode: the design agent's screenshots load the app in a hidden window with ?preview=<size>.
 * It shows the requested chat, opens what the agent wants to see and then reports that it is ready.
 */
const params = new URLSearchParams(location.search)
export const PREVIEW = params.get('preview')

// Picked up by main.tsx's applyTheme(storedTheme()) right after this module loads.
const theme = params.get('theme')
if (PREVIEW && (theme === 'glass' || theme === 'classic')) rememberTheme(theme)

declare global {
  interface Window {
    __agentDeskPreviewReady?: boolean
  }
}

function open(what: string | null): void {
  const st = useStore.getState()
  const click = (sel: string) => document.querySelector<HTMLElement>(sel)?.click()
  switch (what) {
    case 'tools-menu':
      // On a phone the menu sits in the sidebar overlay.
      if (window.innerWidth <= 800) st.setSidebar(true)
      setTimeout(() => click('button[title="Werkzeuge"]'), 120)
      break
    case 'new-session':
      st.setDialog('new')
      break
    case 'usage':
    case 'plugins':
    case 'mcp':
    case 'accounts':
    case 'search':
    case 'prompts':
    case 'automations':
    case 'stats':
    case 'import':
      st.setDialog(what)
      break
    case 'browser-panel':
      st.setSidePanel('browser')
      break
    case 'terminal-panel':
      st.setSidePanel('terminal')
      break
    case 'sidebar':
      st.setSidebar(true)
      break
    case 'model-picker':
    case 'account-picker':
    case 'permission-picker':
      click(`[data-picker="${what.replace('-picker', '')}"]`)
      break
  }
}

export function usePreview(): void {
  const version = useStore((s) => s.version)
  const sessions = useStore((s) => s.sessions)
  const activeId = useStore((s) => s.activeId)
  const loaded = useStore((s) => (s.activeId ? !!s.blocks[s.activeId] : true))
  const done = useRef(false)
  useEffect(() => {
    if (!PREVIEW || done.current || !version) return
    const want = params.get('session')
    if (want && activeId !== want && sessions.some((x) => x.id === want)) return useStore.getState().select(want)
    if (!loaded) return
    done.current = true
    setTimeout(() => {
      open(params.get('open'))
      setTimeout(() => (window.__agentDeskPreviewReady = true), 450)
    }, 350)
  }, [version, sessions, activeId, loaded])
}
