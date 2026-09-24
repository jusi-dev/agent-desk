export type ThemeName = 'classic' | 'glass'

const KEY = 'agentDesk.theme'

export function storedTheme(): ThemeName {
  try {
    return localStorage.getItem(KEY) === 'glass' ? 'glass' : 'classic'
  } catch {
    return 'classic'
  }
}

/** Applies the design to <html>; on the desktop also switches native window vibrancy. */
export function applyTheme(theme: ThemeName, persistNative = true): void {
  const root = document.documentElement
  root.dataset.style = theme
  root.classList.toggle('desktop', !!window.agentDesk)
  try {
    localStorage.setItem(KEY, theme)
  } catch {
    /* private mode */
  }
  if (persistNative) void window.agentDesk?.setTheme(theme)
}
