import { app, BrowserWindow, dialog, ipcMain, Notification, shell, type Rectangle } from 'electron'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { CoreServer } from './core/server'
import { loadConfig, saveConfig } from './core/config'
import { fixPath, scrubInheritedAgentEnv } from './core/env'
import { ElectronBrowserPane } from './browser-pane'

scrubInheritedAgentEnv()
fixPath()
app.setName('Agent Desk')
// Agents drive the in-app browser through a filtered CDP proxy on top of this loopback port.
const BROWSER_DEBUG_PORT = Number(process.env.AGENT_DESK_BROWSER_PORT) || 47822
app.commandLine.appendSwitch('remote-debugging-port', String(BROWSER_DEBUG_PORT))
app.commandLine.appendSwitch('remote-allow-origins', '*')
// Keep the data directory stable regardless of the display name.
app.setPath('userData', join(app.getPath('appData'), 'agent-desk'))

let core: CoreServer | null = null
let win: BrowserWindow | null = null
let pane: ElectronBrowserPane | null = null

// ---------------------------------------------------------------- Liquid Glass
type GlassKind = 'native' | 'vibrancy' | 'none'
let liquidGlass: (typeof import('electron-liquid-glass'))['default'] | null = null
/** What the current window uses as its material; reported to the renderer via the bridge. */
let glassKind: GlassKind = 'none'

const wantsGlass = (): boolean => process.platform === 'darwin' && loadConfig().theme === 'glass'

async function loadLiquidGlass(): Promise<void> {
  if (process.platform !== 'darwin') return
  try {
    liquidGlass = (await import('electron-liquid-glass')).default
  } catch (e) {
    console.warn('[glass] electron-liquid-glass unavailable:', (e as Error).message)
  }
}

/**
 * Puts Apple's Liquid Glass (NSGlassEffectView, macOS 26+) behind the web contents of a
 * transparent window. On older macOS the addon itself falls back to NSVisualEffectView;
 * if the addon is missing altogether, Electron's vibrancy stands in.
 */
function applyGlass(w: BrowserWindow): void {
  let id = -1
  try {
    id = liquidGlass?.addView(w.getNativeWindowHandle(), {}) ?? -1
  } catch (e) {
    console.warn('[glass] addView failed:', (e as Error).message)
  }
  if (id < 0) {
    w.setVibrancy('under-window')
    glassKind = 'vibrancy'
  }
  w.invalidateShadow()
  console.log(`[glass] ${id >= 0 && glassKind === 'native' ? 'NSGlassEffectView' : 'vibrancy'} applied (view ${id})`)
}

function createWindow(bounds?: Rectangle): BrowserWindow {
  const glass = wantsGlass()
  glassKind = glass ? (liquidGlass ? (liquidGlass.isGlassSupported() ? 'native' : 'vibrancy') : 'vibrancy') : 'none'
  const w = new BrowserWindow({
    width: bounds?.width ?? 1280,
    height: bounds?.height ?? 860,
    ...(bounds ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: 720,
    minHeight: 500,
    // Shown once the page (and the glass behind it) is ready, so no empty or clear frame flashes up.
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 16 },
    // Liquid Glass needs a transparent window: the web layer stays clear where the glass should show.
    ...(glass ? { transparent: true, backgroundColor: '#00000000', hasShadow: true } : { backgroundColor: '#1f1e1b' }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      sandbox: false
    }
  })
  if (glass) w.setWindowButtonVisibility(true)
  const reveal = (): void => {
    if (!w.isDestroyed() && !w.isVisible()) w.show()
  }
  w.webContents.once('did-finish-load', () => {
    if (glass) applyGlass(w)
    reveal()
  })
  setTimeout(reveal, 4000)
  // Links must never replace the app UI: hand them to the core (agent browser or system browser).
  w.webContents.on('will-navigate', (e, url) => {
    const own = new URL(url)
    if (own.hostname === '127.0.0.1' || own.hostname === 'localhost') return
    e.preventDefault()
    void shell.openExternal(url)
  })
  w.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) void w.loadURL(devUrl)
  else void w.loadURL(`http://127.0.0.1:${loadConfig().port}/${process.env.AGENT_DESK_DEBUG_PANEL ? '?panel=browser' : ''}`)
  if (process.env.AGENT_DESK_DEBUG_PANEL) {
    // Debug aid: dump a screenshot a few seconds after start.
    setTimeout(() => void w.capturePage().then((img) => require('node:fs').writeFileSync(process.env.AGENT_DESK_DEBUG_PANEL!, img.toPNG())), 6000)
  }
  w.on('closed', () => {
    if (win === w) win = null
  })
  return w
}

/**
 * A window's transparency is fixed when it is created, so switching the design swaps in a new
 * window at the same place. Sessions, agents and terminals live in the main process and keep
 * running; the agent browser tabs move over to the new window.
 */
function recreateWindow(): void {
  const old = win && !win.isDestroyed() ? win : null
  const next = createWindow(old?.getBounds())
  win = next
  if (old) {
    pane?.adopt(old, next)
    next.once('show', () => {
      if (!old.isDestroyed()) old.destroy()
    })
  }
  console.log(`[window] rebuilt for design ${loadConfig().theme ?? 'classic'}`)
}

app.whenReady().then(async () => {
  const cfg = loadConfig()
  // In development the binary is plain Electron; give the Dock our name and icon anyway.
  if (process.platform === 'darwin' && !app.isPackaged) {
    const icon = join(app.getAppPath(), 'build', 'icon.png')
    if (existsSync(icon)) app.dock?.setIcon(icon)
  }
  ipcMain.handle('bridge', () => ({ port: cfg.port, token: cfg.token, version: app.getVersion(), theme: loadConfig().theme ?? 'classic', glass: glassKind }))
  ipcMain.handle('set-theme', (_e, theme: 'classic' | 'glass') => {
    const c = loadConfig()
    const next = theme === 'glass' ? 'glass' : 'classic'
    const changed = (c.theme ?? 'classic') !== next
    c.theme = next
    saveConfig(c)
    // On macOS the window is rebuilt (after this reply) so the new design gets its material.
    const recreate = changed && process.platform === 'darwin'
    if (recreate) setImmediate(recreateWindow)
    return { recreate }
  })
  ipcMain.handle('pickFolder', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })

  const rendererDir = join(import.meta.dirname, '../renderer')
  pane = new ElectronBrowserPane(() => win, BROWSER_DEBUG_PORT)
  const browserPane = pane
  ipcMain.on('browser-bounds', (_e, b: { x: number; y: number; width: number; height: number } | null) => {
    if (process.env.AGENT_DESK_CDP_DEBUG) console.log('[pane] bounds', JSON.stringify(b), 'window', JSON.stringify(win?.getContentSize()))
    browserPane.setBounds(b)
  })
  core = new CoreServer(existsSync(join(rendererDir, 'index.html')) ? rendererDir : null, app.getVersion(), browserPane)
  core.onOpenExternal = (url) => void shell.openExternal(url)
  core.onNotify = ({ title, body, sessionId }) => {
    if (win?.isFocused()) return
    if (!Notification.isSupported()) return
    const n = new Notification({ title, body, silent: false })
    n.on('click', () => {
      if (!win) win = createWindow()
      win?.show()
      win?.focus()
      win?.webContents.send('open-session', sessionId)
    })
    n.show()
  }
  try {
    await core.listen()
  } catch (e) {
    dialog.showErrorBox('Agent Desk', `Server konnte nicht auf Port ${cfg.port} starten:\n${(e as Error).message}`)
    app.quit()
    return
  }
  await loadLiquidGlass()
  win = createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) win = createWindow()
  })
})

// Keep the core running for remote clients even when the window is closed.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  void core?.close()
})
