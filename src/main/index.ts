import { app, BrowserWindow, dialog, ipcMain, Notification, shell } from 'electron'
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

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 500,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 16 },
    // Liquid Glass lets the desktop shine through (native vibrancy); classic stays solid.
    ...(loadConfig().theme === 'glass'
      ? { vibrancy: 'under-window' as const, visualEffectState: 'active' as const, backgroundColor: '#00000000' }
      : { backgroundColor: '#1f1e1b' }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      sandbox: false
    }
  })
  // Links must never replace the app UI: hand them to the core (agent browser or system browser).
  win.webContents.on('will-navigate', (e, url) => {
    const own = new URL(url)
    if (own.hostname === '127.0.0.1' || own.hostname === 'localhost') return
    e.preventDefault()
    void shell.openExternal(url)
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadURL(`http://127.0.0.1:${loadConfig().port}/${process.env.AGENT_DESK_DEBUG_PANEL ? '?panel=browser' : ''}`)
  if (process.env.AGENT_DESK_DEBUG_PANEL) {
    // Debug aid: dump a screenshot a few seconds after start.
    setTimeout(() => void win?.capturePage().then((img) => require('node:fs').writeFileSync(process.env.AGENT_DESK_DEBUG_PANEL!, img.toPNG())), 6000)
  }
  win.on('closed', () => (win = null))
}

app.whenReady().then(async () => {
  const cfg = loadConfig()
  // In development the binary is plain Electron; give the Dock our name and icon anyway.
  if (process.platform === 'darwin' && !app.isPackaged) {
    const icon = join(app.getAppPath(), 'build', 'icon.png')
    if (existsSync(icon)) app.dock?.setIcon(icon)
  }
  ipcMain.handle('bridge', () => ({ port: cfg.port, token: cfg.token, version: app.getVersion(), theme: loadConfig().theme ?? 'classic' }))
  ipcMain.handle('set-theme', (_e, theme: 'classic' | 'glass') => {
    const c = loadConfig()
    c.theme = theme === 'glass' ? 'glass' : 'classic'
    saveConfig(c)
    if (!win || process.platform !== 'darwin') return
    if (c.theme === 'glass') {
      win.setBackgroundColor('#00000000')
      win.setVibrancy('under-window')
    } else {
      win.setVibrancy(null)
      win.setBackgroundColor('#1f1e1b')
    }
  })
  ipcMain.handle('pickFolder', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })

  const rendererDir = join(import.meta.dirname, '../renderer')
  const pane = new ElectronBrowserPane(() => win, BROWSER_DEBUG_PORT)
  ipcMain.on('browser-bounds', (_e, b: { x: number; y: number; width: number; height: number } | null) => {
    if (process.env.AGENT_DESK_CDP_DEBUG) console.log('[pane] bounds', JSON.stringify(b), 'window', JSON.stringify(win?.getContentSize()))
    pane.setBounds(b)
  })
  core = new CoreServer(existsSync(join(rendererDir, 'index.html')) ? rendererDir : null, app.getVersion(), pane)
  core.onOpenExternal = (url) => void shell.openExternal(url)
  core.onNotify = ({ title, body, sessionId }) => {
    if (win?.isFocused()) return
    if (!Notification.isSupported()) return
    const n = new Notification({ title, body, silent: false })
    n.on('click', () => {
      if (!win) createWindow()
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
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Keep the core running for remote clients even when the window is closed.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  void core?.close()
})
