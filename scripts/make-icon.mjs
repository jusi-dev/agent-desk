// Renders build/icon.svg to build/icon.png (1024²) and build/icon.icns using Electron itself,
// so no extra native image tooling is needed.
import { app, BrowserWindow } from 'electron'
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { execSync } from 'node:child_process'

app.whenReady().then(async () => {
  const svg = readFileSync('build/icon.svg', 'utf8')
  const win = new BrowserWindow({ show: false, width: 1024, height: 1024, transparent: true, frame: false, webPreferences: { offscreen: true } })
  await win.loadURL('data:text/html,' + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`))
  await new Promise((r) => setTimeout(r, 400))
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 })
  writeFileSync('build/icon.png', img.toPNG())
  if (process.platform === 'darwin') {
    rmSync('build/icon.iconset', { recursive: true, force: true })
    mkdirSync('build/icon.iconset')
    for (const [name, size] of [['16x16', 16], ['16x16@2x', 32], ['32x32', 32], ['32x32@2x', 64], ['128x128', 128], ['128x128@2x', 256], ['256x256', 256], ['256x256@2x', 512], ['512x512', 512], ['512x512@2x', 1024]]) {
      writeFileSync(`build/icon.iconset/icon_${name}.png`, img.resize({ width: size, height: size }).toPNG())
    }
    execSync('iconutil -c icns build/icon.iconset -o build/icon.icns')
    rmSync('build/icon.iconset', { recursive: true, force: true })
  }
  console.log('icon written: build/icon.png, build/icon.icns')
  app.quit()
})
