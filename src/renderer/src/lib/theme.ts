export type ThemeName = 'classic' | 'glass'

const KEY = 'agentDesk.theme'

export function storedTheme(): ThemeName {
  try {
    return localStorage.getItem(KEY) === 'glass' ? 'glass' : 'classic'
  } catch {
    return 'classic'
  }
}

export function rememberTheme(theme: ThemeName): void {
  try {
    localStorage.setItem(KEY, theme)
  } catch {
    /* private mode */
  }
}

/** Applies the design to <html>. On the desktop the window material comes from the main process. */
export function applyTheme(theme: ThemeName): void {
  const root = document.documentElement
  root.dataset.style = theme
  root.classList.toggle('desktop', !!window.agentDesk)
  rememberTheme(theme)
}
