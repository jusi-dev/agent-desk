import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, Notification, shell, type NativeImage, type Rectangle, type WebContents } from 'electron'
import { basename, join } from 'node:path'
import { existsSync, writeFileSync } from 'node:fs'
import type { WindowStyle } from '@shared/protocol'
import { CoreServer, type DesignShot } from './core/server'
import { loadConfig, saveConfig } from './core/config'
import { activeDesign, designDir, listDesigns } from './core/look'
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
/** Chats shown in windows of their own: session id → window. */
const popouts = new Map<string, BrowserWindow>()

// ------------------------------------------------------- design agent's eyes
/** Recent console output of all app windows, for the design agent (mod errors and the like). */
const consoleLines: string[] = []
function captureConsole(wc: WebContents, label: string): void {
  wc.on('console-message', (e) => {
    // Dev builds warn about the missing CSP on every load; that is noise for the design agent.
    if (e.level === 'debug' || e.message.includes('Electron Security Warning')) return
    const where = e.sourceId ? ` (${basename(e.sourceId.split('?')[0])}:${e.lineNumber})` : ''
    consoleLines.push(`${new Date().toLocaleTimeString('de-CH')} ${label} ${e.level}: ${e.message.slice(0, 2000)}${where}`)
    if (consoleLines.length > 200) consoleLines.splice(0, consoleLines.length - 200)
  })
}

/** Screenshots as JPEG, at most 1600 px on the long edge (models scale larger ones down anyway). */
function encodeShot(img: NativeImage): { data: string; mime: string } {
  const { width, height } = img.getSize()
  const scale = Math.min(1, 1600 / Math.max(width, height, 1))
  const out = scale < 1 ? img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' }) : img
  return { data: out.toJPEG(88).toString('base64'), mime: 'image/jpeg' }
}

/** Liquid Glass leaves the page transparent where the glass shows; a capture only has the page, so lay it on grey. */
function flatten(img: NativeImage): NativeImage {
  const [r, g, b] = nativeTheme.shouldUseDarkColors ? [44, 46, 52] : [200, 203, 210]
  const { width, height } = img.getSize()
  const px = img.toBitmap()
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3] / 255
    if (a === 1) continue
    // BGRA, premultiplied alpha
    px[i] = Math.min(255, px[i] + b * (1 - a))
    px[i + 1] = Math.min(255, px[i + 1] + g * (1 - a))
    px[i + 2] = Math.min(255, px[i + 2] + r * (1 - a))
    px[i + 3] = 255
  }
  return nativeImage.createFromBitmap(px, { width, height })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * The app in a hidden window: a read-only client (preview key) in its own storage, so it never changes what the
 * user has open. `design` renders that design instead of the active one.
 */
async function renderPreview(opts: DesignShot & { width: number; height: number }): Promise<NativeImage> {
  const pw = new BrowserWindow({ show: false, width: opts.width, height: opts.height, useContentSize: true, webPreferences: { partition: 'agent-desk-preview', backgroundThrottling: false } })
  captureConsole(pw.webContents, '[Vorschau]')
  try {
    const q = new URLSearchParams({ preview: opts.view ?? 'desktop' })
    if (opts.open) q.set('open', opts.open)
    if (opts.theme) q.set('theme', opts.theme)
    if (opts.design) q.set('design', opts.design)
    const session = opts.session || (await win?.webContents.executeJavaScript('localStorage.getItem("agentDesk.active")').catch(() => null))
    if (session) q.set('session', String(session))
    await pw.loadURL(`http://127.0.0.1:${loadConfig().port}/?${q}#token=${encodeURIComponent(core!.previewKey)}`)
    // The page reports when its data is in and the requested menu or dialog is open.
    const until = Date.now() + 12000
    while (Date.now() < until && !(await pw.webContents.executeJavaScript('window.__agentDeskPreviewReady === true').catch(() => false))) await sleep(150)
    await sleep(300)
    return await pw.webContents.capturePage(undefined, { stayHidden: true })
  } finally {
    pw.destroy()
  }
}

/** Thumbnail for the Designs dialog: the design on a desktop-sized preview, stored in its folder. */
async function designThumb(slug: string): Promise<void> {
  if (!win || win.isDestroyed()) return
  const img = await renderPreview({ view: 'desktop', design: slug, width: 1280, height: 800 })
  writeFileSync(`${designDir(slug)}/preview.jpg`, img.resize({ width: 640, quality: 'best' }).toJPEG(80))
}

/** The real main window, or a preview of the asking chat's design at another size. */
async function designShot(opts: DesignShot): Promise<{ data: string; mime: string; note: string }> {
  const view = opts.view ?? 'window'
  if (view === 'window') {
    if (!win || win.isDestroyed()) throw new Error('Das Hauptfenster ist geschlossen.')
    // A window behind others is not drawn (and its timers pause): the first capture wakes it, the second is current.
    await win.webContents.capturePage()
    await sleep(200)
    const img = await win.webContents.capturePage()
    const glass = glassWindows.has(win)
    const [w, h] = win.getContentSize()
    // The window shows the active design; say so when the asking chat works on another one (or it is off).
    const active = activeDesign()
    const name = (slug: string | null) => listDesigns().find((d) => d.slug === slug)?.name ?? slug
    const other =
      loadConfig().customLook === false
        ? ' Achtung: Das eigene Design ist gerade ausgeschaltet, das Fenster zeigt das Standarddesign.'
        : opts.design && opts.design !== active
          ? ` Achtung: Aktiv ist gerade das Design „${name(active)}“, nicht „${name(opts.design)}“. Für dein Design nimm eine Vorschau (phone, tablet, desktop).`
          : ''
    return {
      ...encodeShot(glass ? flatten(img) : img),
      note: `Hauptfenster, ${w}×${h} pt, eingebautes Design ${glass ? 'Liquid Glass (echtes Glas als graue Fläche dargestellt)' : 'Classic'}.${other}${opts.open ? ' "open" gilt nur für Vorschauen.' : ''}`
    }
  }
  const sizes: Record<string, [number, number]> = { phone: [390, 844], tablet: [834, 1112], desktop: [1280, 800] }
  const [width, height] = sizes[view] ?? sizes.desktop
  const img = await renderPreview({ ...opts, view, width, height })
  return { ...encodeShot(img), note: `Vorschau "${view}", ${width}×${height} pt${opts.open ? `, geöffnet: ${opts.open}` : ''}${opts.theme ? `, eingebautes Design ${opts.theme}` : ''}.` }
}

// ---------------------------------------------------------------- Liquid Glass
type GlassKind = 'native' | 'vibrancy' | 'none'
let liquidGlass: (typeof import('electron-liquid-glass'))['default'] | null = null
/** What the current window uses as its material; reported to the renderer via the bridge. */
let glassKind: GlassKind = 'none'
/** Windows built transparent for the glass design (native glass or vibrancy). */
const glassWindows = new WeakSet<BrowserWindow>()
/** Native glass view per window, for live tint/variant changes. */
const glassViews = new WeakMap<BrowserWindow, number>()
/** Last window style the own design asked for, per window. */
const styles = new WeakMap<BrowserWindow, WindowStyle>()
const CLASSIC_BG = '#1f1e1b'
const TRAFFIC_LIGHTS = { x: 14, y: 16 }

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
function applyGlass(w: BrowserWindow, tint?: string): void {
  let id = -1
  try {
    // Adding again replaces the window's previous glass view (used for a new tint).
    id = liquidGlass?.addView(w.getNativeWindowHandle(), tint ? { tintColor: tint } : {}) ?? -1
  } catch (e) {
    console.warn('[glass] addView failed:', (e as Error).message)
  }
  if (id < 0) {
    w.setVibrancy('under-window')
    glassKind = 'vibrancy'
  } else glassViews.set(w, id)
  w.invalidateShadow()
  console.log(`[glass] ${id >= 0 && glassKind === 'native' ? 'NSGlassEffectView' : 'vibrancy'} applied (view ${id})`)
}

/** Window parts the own design sets through CSS variables (the renderer reads them and reports here). */
function applyWindowStyle(w: BrowserWindow, style: WindowStyle): void {
  const prev = styles.get(w) ?? {}
  styles.set(w, style)
  if (JSON.stringify(prev) !== JSON.stringify(style)) console.log('[window] style', JSON.stringify(style))
  // A transparent window would turn opaque: the background only applies to the classic design.
  if (!glassWindows.has(w) && style.background !== prev.background) w.setBackgroundColor(style.background || CLASSIC_BG)
  if (process.platform !== 'darwin') return
  if (style.trafficLights?.x !== prev.trafficLights?.x || style.trafficLights?.y !== prev.trafficLights?.y) w.setWindowButtonPosition(style.trafficLights ?? TRAFFIC_LIGHTS)
  if (!glassViews.has(w) || !liquidGlass || glassKind !== 'native') return
  const tintChanged = (style.glassTint ?? '') !== (prev.glassTint ?? '')
  if (tintChanged) applyGlass(w, style.glassTint)
  if (tintChanged || (style.glassVariant ?? '') !== (prev.glassVariant ?? '')) {
    const variants = liquidGlass.GlassMaterialVariant as Record<string, number>
    const id = glassViews.get(w)
    if (id !== undefined) liquidGlass.unstable_setVariant(id, variants[style.glassVariant ?? 'regular'] ?? variants.regular)
  }
}

/** Dock icon from the own design (icon.png in the design folder), or the app's own again. */
function setDockIcon(file: string | null): void {
  if (process.platform !== 'darwin' || !app.dock) return
  const fallback = app.isPackaged ? join(process.resourcesPath, 'icon.icns') : join(app.getAppPath(), 'build', 'icon.png')
  const img = nativeImage.createFromPath(file ?? fallback)
  if (img.isEmpty()) return
  app.dock.setIcon(img)
  console.log(`[design] dock icon ${file ?? 'default'}`)
}

function broadcastPopouts(): void {
  const ids = [...popouts.keys()]
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('popouts', ids)
}

/** Shows a chat in a window of its own (or brings that window to the front). */
function openPopout(sessionId: string): void {
  const open = popouts.get(sessionId)
  if (open && !open.isDestroyed()) {
    open.show()
    open.focus()
    return
  }
  const main = win && !win.isDestroyed() ? win.getBounds() : null
  const w = createWindow({ popout: sessionId, bounds: main ? { x: main.x + 48, y: main.y + 36, width: 920, height: Math.min(main.height, 900) } : undefined })
  popouts.set(sessionId, w)
  broadcastPopouts()
}

function createWindow(opts: { bounds?: Rectangle; popout?: string } = {}): BrowserWindow {
  const { bounds, popout } = opts
  const glass = wantsGlass()
  glassKind = glass ? (liquidGlass ? (liquidGlass.isGlassSupported() ? 'native' : 'vibrancy') : 'vibrancy') : 'none'
  const w = new BrowserWindow({
    width: bounds?.width ?? (popout ? 920 : 1280),
    height: bounds?.height ?? 860,
    ...(bounds ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: popout ? 420 : 720,
    minHeight: 500,
    // Shown once the page (and the glass behind it) is ready, so no empty or clear frame flashes up.
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: TRAFFIC_LIGHTS,
    // Liquid Glass needs a transparent window: the web layer stays clear where the glass should show.
    ...(glass ? { transparent: true, backgroundColor: '#00000000', hasShadow: true } : { backgroundColor: CLASSIC_BG }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      sandbox: false
    }
  })
  if (glass) {
    glassWindows.add(w)
    w.setWindowButtonVisibility(true)
  }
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
  captureConsole(w.webContents, popout ? '[Fenster]' : '[Hauptfenster]')
  const query = new URLSearchParams()
  if (popout) query.set('popout', popout)
  if (process.env.AGENT_DESK_DEBUG_PANEL) query.set('panel', 'browser')
  const qs = query.toString() ? `?${query}` : ''
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) void w.loadURL(devUrl + qs)
  else void w.loadURL(`http://127.0.0.1:${loadConfig().port}/${qs}`)
  if (process.env.AGENT_DESK_DEBUG_PANEL) {
    // Debug aid: dump a screenshot a few seconds after start.
    setTimeout(() => void w.capturePage().then((img) => require('node:fs').writeFileSync(process.env.AGENT_DESK_DEBUG_PANEL!, img.toPNG())), 6000)
  }
  w.on('closed', () => {
    if (win === w) win = null
    if (popout && popouts.get(popout) === w) {
      popouts.delete(popout)
      broadcastPopouts()
    }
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
  const next = createWindow({ bounds: old?.getBounds() })
  win = next
  if (old) {
    pane?.adopt(old, next)
    next.once('show', () => {
      if (!old.isDestroyed()) old.destroy()
    })
  }
  for (const [id, before] of [...popouts]) {
    if (before.isDestroyed()) continue
    const fresh = createWindow({ popout: id, bounds: before.getBounds() })
    popouts.set(id, fresh)
    fresh.once('show', () => {
      if (!before.isDestroyed()) before.destroy()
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
  ipcMain.handle('bridge', () => ({ port: cfg.port, token: cfg.token, version: app.getVersion(), theme: loadConfig().theme ?? 'classic', glass: glassKind, popouts: [...popouts.keys()] }))
  ipcMain.handle('popout', (_e, sessionId: string) => openPopout(sessionId))
  ipcMain.on('popin', (e, sessionId: string) => {
    // Back into the main window: show the chat there, then close its own window.
    const from = BrowserWindow.fromWebContents(e.sender)
    if (!win || win.isDestroyed()) {
      win = createWindow()
      win.webContents.once('did-finish-load', () => win?.webContents.send('open-session', sessionId))
    } else {
      win.show()
      win.focus()
      win.webContents.send('open-session', sessionId)
    }
    from?.close()
  })
  ipcMain.on('window-style', (e, style: WindowStyle) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (w && !w.isDestroyed()) applyWindowStyle(w, style)
  })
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
  core.onDesignIcon = setDockIcon
  core.onDesignShot = designShot
  core.onDesignConsole = () => [...consoleLines]
  core.onDesignThumb = designThumb
  core.onTrash = (path) => shell.trashItem(path)
  core.onNotify = ({ title, body, sessionId }) => {
    if (win?.isFocused() || popouts.get(sessionId)?.isFocused()) return
    if (!Notification.isSupported()) return
    const n = new Notification({ title, body, silent: false })
    n.on('click', () => {
      // A chat in its own window opens there.
      const own = popouts.get(sessionId)
      if (own && !own.isDestroyed()) {
        own.show()
        own.focus()
        return
      }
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
