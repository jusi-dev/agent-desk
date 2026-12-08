import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import appCss from '../../renderer/src/styles.css?raw'
import protocolSrc from '../../shared/protocol.ts?raw'
import modsSrc from '../../renderer/src/lib/mod-api.ts?raw'
import { dataDir, loadConfig } from './config'

const exec = promisify(execFile)

/**
 * Own designs, one folder each (like herdr's themes): `theme.css` is loaded after the built-in
 * stylesheet in every client and reloaded on each change, `mods/*.js` extend the app, `assets/`
 * holds images and fonts. One design is active. A dev/test instance (AGENT_DESK_DATA) keeps its own.
 */
export function designsRoot(): string {
  return process.env.AGENT_DESK_DATA ? join(process.env.AGENT_DESK_DATA, 'designs') : join(homedir(), '.agent-desk', 'designs')
}

/** The single design folder of the first version (before there were several). */
function legacyDir(): string {
  return process.env.AGENT_DESK_DATA ? join(process.env.AGENT_DESK_DATA, 'design') : join(homedir(), '.agent-desk', 'design')
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/

/** Folder of a design; throws for names that could leave the designs folder. */
export function designDir(slug: string): string {
  if (!SLUG.test(slug)) throw new Error(`Ungültiger Design-Name: ${slug}`)
  return join(designsRoot(), slug)
}

export interface ModMeta {
  file: string
  enabled: boolean
  /** The mod's first comment line, e.g. "zeigt die Uhrzeit oben in der Seitenleiste". */
  summary?: string
}

export interface DesignMeta {
  slug: string
  name: string
  dir: string
  mods: ModMeta[]
  /** mtime of preview.jpg (the thumbnail), if there is one. */
  preview?: number
  updatedAt: number
}

/** Mod files (mods/*.js, *.mjs) of a design, in load order. */
export function listMods(slug: string): string[] {
  try {
    return readdirSync(join(designDir(slug), 'mods'))
      .filter((f) => /\.m?js$/.test(f) && !f.startsWith('.'))
      .sort()
  } catch {
    return []
  }
}

/** design.json: what Agent Desk keeps about a design (its name, the mods the user switched off). */
interface DesignFile {
  name?: string
  modsOff?: string[]
}

function readMeta(dir: string): DesignFile {
  try {
    const j = JSON.parse(readFileSync(join(dir, 'design.json'), 'utf8')) as DesignFile
    return { name: typeof j.name === 'string' ? j.name : undefined, modsOff: Array.isArray(j.modsOff) ? j.modsOff.filter((f) => typeof f === 'string') : [] }
  } catch {
    return {}
  }
}

function writeMeta(dir: string, patch: DesignFile): void {
  writeFileSync(join(dir, 'design.json'), JSON.stringify({ ...readMeta(dir), ...patch }, null, 2) + '\n')
}

function readName(dir: string, slug: string): string {
  return readMeta(dir).name?.trim() || slug
}

/** The mod's first comment line, shown next to its switch. */
function modSummary(file: string): string | undefined {
  try {
    const head = readFileSync(file, 'utf8').slice(0, 600)
    const line = head.match(/^\s*\/\/\s*(.+)/)?.[1] ?? head.match(/^\s*\/\*+\s*(.+?)\s*(\*\/|$)/m)?.[1]
    return line?.replace(/^mods\/[\w.-]+:\s*/, '').trim().slice(0, 160) || undefined
  } catch {
    return undefined
  }
}

/** Mods of a design with their switch (and summary). */
function modsOf(slug: string, dir: string): ModMeta[] {
  const off = new Set(readMeta(dir).modsOff ?? [])
  return listMods(slug).map((file) => ({ file, enabled: !off.has(file), summary: modSummary(join(dir, 'mods', file)) }))
}

/** The mods of a design that are switched on, in load order. */
export function enabledMods(slug: string): string[] {
  const off = new Set(readMeta(designDir(slug)).modsOff ?? [])
  return listMods(slug).filter((f) => !off.has(f))
}

/** Switches one mod of a design on or off; the file stays either way. */
export function setModEnabled(slug: string, file: string, enabled: boolean): void {
  const dir = designDir(slug)
  if (!listMods(slug).includes(file)) throw new Error(`Mod ${file} nicht gefunden`)
  const off = new Set(readMeta(dir).modsOff ?? [])
  if (enabled) off.delete(file)
  else off.add(file)
  writeMeta(dir, { modsOff: [...off].sort() })
}

export function listDesigns(): DesignMeta[] {
  let names: string[] = []
  try {
    names = readdirSync(designsRoot()).filter((n) => SLUG.test(n))
  } catch {
    return []
  }
  const out: DesignMeta[] = []
  for (const slug of names) {
    const dir = join(designsRoot(), slug)
    try {
      if (!statSync(dir).isDirectory() || !existsSync(join(dir, 'theme.css'))) continue
      const preview = join(dir, 'preview.jpg')
      out.push({ slug, name: readName(dir, slug), dir, mods: modsOf(slug, dir), preview: existsSync(preview) ? statSync(preview).mtimeMs : undefined, updatedAt: statSync(join(dir, 'theme.css')).mtimeMs })
    } catch {
      /* vanished meanwhile */
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'de'))
}

/** The design shown in the app (config), or the first one if that one is gone; null when there is none. */
export function activeDesign(): string | null {
  const all = listDesigns()
  const want = loadConfig().design
  return all.find((d) => d.slug === want)?.slug ?? all[0]?.slug ?? null
}

/** A free folder name for a design called `name`. */
function slugFor(name: string): string {
  const base =
    name
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'design'
  let slug = base
  for (let i = 2; existsSync(join(designsRoot(), slug)); i++) slug = `${base}-${i}`
  return slug
}

export function renameDesign(slug: string, name: string): void {
  const dir = designDir(slug)
  if (!existsSync(dir)) throw new Error('Design nicht gefunden')
  writeMeta(dir, { name: name.trim().slice(0, 60) || slug })
}

/** What a design consists of (what duplicating copies); the rest is written by Agent Desk. */
const OWN = (file: string): boolean => !/(^|[/\\])(\.git|reference|AGENTS\.md|CLAUDE\.md|preview\.jpg|design\.json|\.DS_Store)$/.test(file)

/** Creates a design (empty, or as a copy of `from`) and returns its folder name. */
export async function createDesign(name: string, version: string, from?: string): Promise<string> {
  mkdirSync(designsRoot(), { recursive: true })
  const slug = slugFor(name)
  const dir = join(designsRoot(), slug)
  if (from) cpSync(designDir(from), dir, { recursive: true, filter: (src) => OWN(src.slice(designDir(from).length)) })
  else mkdirSync(dir, { recursive: true })
  renameDesign(slug, name)
  // A copy keeps which mods were switched off.
  if (from) writeMeta(dir, { modsOff: readMeta(designDir(from)).modsOff ?? [] })
  await ensureDesign(slug, version, from ? `Kopie von ${readName(designDir(from), from)}` : 'Startpunkt')
  return slug
}

/**
 * The first version kept one design in ~/.agent-desk/design; it becomes the design "Mein Design".
 * Returns the old and new folder so chats that worked there can follow.
 */
export function migrateLegacyDesign(): { from: string; to: string; slug: string } | null {
  const old = legacyDir()
  if (!existsSync(join(old, 'theme.css'))) return null
  mkdirSync(designsRoot(), { recursive: true })
  const slug = slugFor('Mein Design')
  const to = join(designsRoot(), slug)
  renameSync(old, to)
  renameDesign(slug, 'Mein Design')
  return { from: old, to, slug }
}

const STARTER = `/*
 * Eigenes Design für Agent Desk.
 * Agent Desk lädt diese Datei nach dem eingebauten Stylesheet und übernimmt jede Änderung sofort.
 * Anleitung: AGENTS.md · eingebautes Stylesheet zum Nachschlagen: reference/app.css
 * Ausschalten: ⌘⇧L oder Werkzeuge → Designs.
 */
`

function guide(version: string, name: string): string {
  return `# Agent Desk: das Design „${name}“

> Diese Datei schreibt Agent Desk (v${version}) bei jedem Start neu. Nicht bearbeiten.

Agent Desk ist eine Desktop-App (Electron, React) für Claude Code und Codex. Der Benutzer kann mehrere eigene Designs
haben, jedes in einem eigenen Ordner. **Dieser Ordner ist das Design „${name}“**: arbeite nur hier, nicht in den
Nachbarordnern. Ist es das aktive Design, lädt Agent Desk alles hier in der Mac-App, in Fenstern einzelner Chats und auf
verbundenen Handys und Tablets. Jede gespeicherte Änderung erscheint sofort, ohne Neustart.

- \`theme.css\`: das Aussehen. Wird **nach** dem eingebauten Stylesheet geladen.
- \`mods/*.js\`: Mods. JavaScript, das neue Elemente und Verhalten hinzufügt (wie bei herdr).
- \`assets/\`: Bilder (PNG, JPG, WebP, GIF, SVG, AVIF) und Schriften (WOFF2, WOFF, TTF, OTF).
- \`icon.png\`: wenn vorhanden das Dock-Symbol der App (quadratisch, 1024px).

## Deine Aufgabe

Der Benutzer beschreibt, wie Agent Desk aussehen oder was es zusätzlich können soll. Du setzt es um.

- Aussehen gehört in \`theme.css\`, neues Verhalten in eine Mod. Eine Mod pro Idee, mit sprechendem Dateinamen.
- Ändere gezielt und behalte frühere Wünsche bei, ausser der Benutzer will etwas anderes.
- Ordne \`theme.css\` in Abschnitte mit kurzen Kommentaren (Farben, Schrift, Seitenleiste, Chat …).
- Lesbar bleiben: genug Kontrast, Text nicht kleiner als etwa 11px, Schaltflächen gut klickbar.
- Denk an Hell und Dunkel (\`@media (prefers-color-scheme: dark)\`), an beide eingebauten Designs und ans Handy
  (unter 800px Breite).
- \`AGENTS.md\`, \`CLAUDE.md\` und \`reference/\` schreibt Agent Desk selbst. Nicht bearbeiten.

## Bilder

Bilder und Schriften liegen in \`assets/\` und werden relativ eingebunden:

\`\`\`css
.app { background: url(assets/hintergrund.jpg) center / cover no-repeat; }
@font-face { font-family: 'Meine Schrift'; src: url(assets/meine-schrift.woff2) format('woff2'); }
\`\`\`

- Woher: Bilder, die der Benutzer in den Chat zieht, liegen auch als Datei vor (der Pfad steht unter seiner
  Nachricht): kopiere sie nach \`assets/\`. Aus dem Netz lädst du sie mit \`curl -L -o assets/name.jpg <URL>\` (nur
  frei nutzbare Bilder). Eigene Grafiken (Muster, Symbole, Verläufe) schreibst du am besten als SVG.
- Grösse: Hintergründe als JPG oder WebP, höchstens etwa 2560px breit und unter 1 MB, denn Handys laden sie übers
  Netz. PNG nur für Transparenz, SVG für Symbole und Muster. Verkleinern geht auf dem Mac mit
  \`sips -Z 2560 assets/bild.jpg\`.
- Lesbarkeit: Über Bildern brauchen Text und Flächen genug Kontrast, z.B. halbtransparente Flächen
  (\`background: rgb(0 0 0 / 0.55)\`) oder \`backdrop-filter: blur(20px)\`.
- In Mods: \`new URL('../assets/bild.png', import.meta.url).href\` liefert die Adresse eines Bildes.

## Hinschauen: das Werkzeug \`agent_desk_design\`

Du kannst die App sehen. Prüfe **jede** Änderung mit einem Screenshot, bevor du sagst, dass sie fertig ist.

- \`screenshot\` mit \`view\`:
  - \`window\`: das echte Fenster, so wie der Benutzer es gerade sieht. Es zeigt das aktive Design; ist das gerade
    ein anderes, sagt dir der Hinweis zum Bild das.
  - \`phone\`, \`tablet\`, \`desktop\`: eine Vorschau in dieser Grösse, immer mit diesem Design. Sie zeigt den
    fokussierten Chat oder den mit \`session\` (ID) gewählten.
- In der Vorschau öffnet \`open\` vorher etwas, damit du es gestalten kannst: \`tools-menu\`, \`new-session\`, \`usage\`,
  \`plugins\`, \`mcp\`, \`accounts\`, \`search\`, \`prompts\`, \`automations\`, \`stats\`, \`import\`, \`browser-panel\`,
  \`terminal-panel\`, \`sidebar\` (Handy), \`model-picker\`, \`account-picker\`, \`permission-picker\`.
- \`theme\` (\`classic\` oder \`glass\`) zeigt die Vorschau im anderen Design.
- Bei Liquid Glass liegt echtes macOS-Glas hinter dem Fenster. Auf Screenshots erscheint es als graue Fläche. Das
  echte Glas ist heller und verschwommen.
- \`console\`: die letzten Fehler und Ausgaben der App, zum Beispiel aus Mods. Schau nach jeder Änderung an einer Mod
  hinein.

## theme.css

\`reference/app.css\` ist das komplette eingebaute Stylesheet dieser Version, nur zum Nachlesen. Dort findest du jede
Klasse und jede Regel, die du übersteuern musst.

**Farben und Formen über Variablen.** Das Design „Liquid Glass“ setzt eigene Werte auf \`:root[data-style='glass']\`.
Damit deine Werte in beiden Designs gelten, setze sie auf \`:root[data-style]\`:

\`\`\`css
:root[data-style] { --accent: #6d4aff; --radius: 14px; }
@media (prefers-color-scheme: dark) { :root[data-style] { --bg: #101014; } }
\`\`\`

| Variable | Wofür |
| --- | --- |
| \`--bg\`, \`--bg-2\`, \`--bg-3\`, \`--bg-4\` | Flächen: Hauptfläche, Seitenleiste, Hover und Felder, kräftigere Flächen |
| \`--fg\`, \`--fg-2\`, \`--fg-3\` | Text: normal, gedämpft, leise |
| \`--line\`, \`--line-strong\` | Linien und Rahmen |
| \`--accent\`, \`--accent-hover\`, \`--accent-fg\` | Akzent (Hauptknöpfe, Auswahl) und Text darauf |
| \`--ok\`, \`--warn\`, \`--err\` | Status: läuft, wartet, Fehler |
| \`--user-bubble\` | Hintergrund der eigenen Nachrichten |
| \`--claude\`, \`--codex\` | Markenfarben der Anbieter-Logos |
| \`--radius\`, \`--shadow\` | Ecken und Schatten |
| \`--sidebar-w\` | Breite der Seitenleiste |
| \`--sheet\`, \`--overlay\`, \`--rim\`, \`--glass-blur\` | nur Liquid Glass: Flächen über dem macOS-Glas, Menüs, Lichtkante, Unschärfe |

**Bereiche.**

| Bereich | Selektoren |
| --- | --- |
| App-Rahmen | \`.app\` (Klassen \`.sidebar-open\`, \`.popout\` in Fenstern einzelner Chats), \`.main\` |
| Seitenleiste | \`.sidebar\`, \`.sidebar-head\`, \`.sidebar-list\`, \`.group-title\`, \`.session-item\` (\`.active\`, \`.open\`), \`.dot\` (\`.running\`, \`.waiting\`, \`.error\`), \`.usage-mini\`, \`.sidebar-foot\` |
| Chats | \`.panes\` (\`.two\` bei geteilter Ansicht), \`.pane\`, \`.pane-divider\`, \`.session\` (\`.split-pane\`, \`.focused\`) |
| Kopf eines Chats | \`.session-head\`, \`.session-head .title\`, \`.status\`, \`.tabs\` |
| Chat | \`.chat-scroll\`, \`.msg.user .bubble\`, \`.msg.assistant .md\`, \`.tool\` (\`.tool-head\`, \`.tool-body\`), \`.codeblock\`, \`.result\`, \`.sys\`, \`.approval\`, \`.question\` |
| Eingabe | \`.composer-wrap\`, \`.composer\`, \`.composer textarea\`, \`.composer-bar\`, \`.cb-btn\`, \`.slash-pop\` |
| Rechtes Panel | \`.browser-panel\`, \`.panel-head\`, \`.panel-splitter\`, \`.browser-bar\`, \`.browser-stage\`, \`.panel-terminal\`, \`.terminal\` |
| Dialoge und Menüs | \`.modal-backdrop\`, \`.modal\`, \`.menu\`, \`.popover\`, \`.banner\`, \`.toast\` |
| Leerer Zustand | \`.empty\` |
| Mods | \`.mod-slot\` (\`[data-slot="…"]\`), \`.mod-box\` (\`[data-mod="datei.js"]\`) |

Chats tragen Datenattribute zum Gestalten: \`.session-item\` und \`.session\` haben \`data-provider\` (\`claude\`,
\`codex\`) und \`data-status\` (\`idle\`, \`running\`, \`waiting\`, \`error\`).

**Häufige Wünsche.**

- Schrift der ganzen App: \`body\` (Standard \`14px/1.5\`, Systemschrift).
- Schriftgrösse im Chat: \`.chat-scroll\` gilt für alle Nachrichten; nur eigene \`.msg.user .bubble\`, nur Antworten des
  Agenten \`.msg.assistant .md\`.
- Lesebreite des Chats (820px): steckt im seitlichen Padding von \`.chat-scroll\`.
- Breite der Seitenleiste: \`--sidebar-w\`.

## Alles ausserhalb der Seite

Diese Teile sind kein HTML. Du steuerst sie trotzdem über CSS-Variablen auf \`:root\`, sie gelten sofort:

| Variable | Wirkung |
| --- | --- |
| \`--term-bg\`, \`--term-fg\`, \`--term-cursor\`, \`--term-cursor-accent\`, \`--term-selection\` | Terminal: Hintergrund, Text, Cursor, Auswahl |
| \`--term-black\` … \`--term-white\`, \`--term-bright-black\` … \`--term-bright-white\` | Terminal: die 16 Grundfarben (black, red, green, yellow, blue, magenta, cyan, white) |
| \`--term-font\`, \`--term-font-size\` | Terminal: Schrift und Grösse (Zahl in px) |
| \`--window-bg\` | Mac-App, Design Classic: Fensterfarbe hinter der Seite (sichtbar beim Vergrössern) |
| \`--glass-tint\` | Mac-App, Design Liquid Glass: Tönung des echten macOS-Glases, z.B. \`rgba(120, 80, 255, 0.25)\` |
| \`--glass-material\` | Mac-App, Liquid Glass: \`regular\`, \`clear\`, \`sidebar\`, \`inspector\`, \`control\`, \`dock\`, \`widgets\` |
| \`--window-buttons\` | Mac-App: Position der Fensterknöpfe als \`x y\` in px, Standard \`14 16\` |
| \`--theme-color\` | Farbe der Browserleiste auf dem Handy |

Das Dock-Symbol kommt aus \`icon.png\` in diesem Ordner. Den Inhalt des eingebetteten Browsers (fremde Webseiten)
gestaltest du nicht.

## Mods

Eine Mod ist eine Datei \`mods/name.js\`, ein ES-Modul. Es exportiert eine Funktion, die die Mod-API erhält. Die
genaue API mit allen Typen steht in \`reference/mods.d.ts\`, alle Nachrichten zwischen App und Server in
\`reference/protocol.ts\`.

\`\`\`js
// mods/arbeitszeit.js: zeigt in der Seitenleiste, wie lange ein Agent schon arbeitet.
export default function (api) {
  const since = new Map()
  api.watch((s) => s.sessions, (sessions) => {
    for (const s of sessions) {
      if (s.status === 'running' && !since.has(s.id)) since.set(s.id, Date.now())
      if (s.status !== 'running') since.delete(s.id)
    }
  })
  api.css('.arbeitszeit { font-size: 11px; color: var(--fg-3); font-variant-numeric: tabular-nums; }')
  api.slot('session-item', (el, { session }) => {
    const t = since.get(session.id)
    if (!t) return
    const sec = Math.floor((Date.now() - t) / 1000)
    el.innerHTML = \`<span class="arbeitszeit">\${Math.floor(sec / 60)}:\${String(sec % 60).padStart(2, '0')}</span>\`
  })
  api.every(1000, () => api.refresh('session-item'))
}
\`\`\`

- Beginne jede Mod mit einer Kommentarzeile, die sagt, was sie tut (\`// zeigt …\`). Agent Desk zeigt sie neben dem
  Schalter, mit dem der Benutzer die Mod einzeln an- und ausschaltet. Ausgeschaltete Mods bleiben als Datei erhalten;
  welche aus sind, steht in \`design.json\`. Die Datei verwaltet Agent Desk, nicht bearbeiten.
- Plätze (\`api.slot\`): \`app\` (schwebende Ebene), \`sidebar-top\`, \`sidebar-foot\`, \`session-item\`, \`session-head\`,
  \`chat-top\`, \`message\`, \`composer-bar\`. Jede Mod bekommt im Platz ein eigenes Element. Baue darin mit DOM, nicht
  mit React.
- Mods laufen auch auf dem Handy und in Fenstern einzelner Chats. \`api.state().isDesktop\` unterscheidet.
- Mods haben vollen Zugriff auf die App (\`api.send\` schickt beliebige Befehle). Schreib nur, was der Benutzer will,
  und frag nach, bevor eine Mod etwas Unumkehrbares tut (Chats löschen, Prompts senden).
- Fehler fängt Agent Desk ab, zeigt sie im Werkzeuge-Menü und in \`console\`. Eine Datei pro Mod, keine Imports
  zwischen Mod-Dateien.

## Rückgängig machen

- \`theme.css\` leeren ergibt das Standarddesign, eine Mod-Datei löschen entfernt die Mod.
- Der Benutzer schaltet das eigene Design samt Mods mit ⌘⇧L (Ctrl+Shift+L) oder unter Werkzeuge → Designs aus und
  wieder ein, wechselt dort zwischen seinen Designs und speichert Kopien („Duplizieren“). Mods lassen sich dort auch
  abschalten. Auf dem Handy startet \`?safe\` in der Adresse ohne eigenes Design.
- Dieser Ordner ist ein Git-Repository. Agent Desk legt vor jeder Nachricht einen Snapshot an. Springt der Benutzer
  im Chat zu einer früheren Nachricht zurück, setzt das auch die Dateien zurück.
`
}

/** Creates the design's files on first use and keeps the ones Agent Desk owns current; returns the folder. */
export async function ensureDesign(slug: string, version: string, firstCommit = 'Startpunkt'): Promise<string> {
  const dir = designDir(slug)
  mkdirSync(join(dir, 'reference'), { recursive: true })
  mkdirSync(join(dir, 'mods'), { recursive: true })
  mkdirSync(join(dir, 'assets'), { recursive: true })
  if (!existsSync(join(dir, 'theme.css'))) writeFileSync(join(dir, 'theme.css'), STARTER)
  writeFileSync(join(dir, 'AGENTS.md'), guide(version, readName(dir, slug)))
  // Claude Code reads CLAUDE.md, Codex AGENTS.md; the import keeps one source.
  writeFileSync(join(dir, 'CLAUDE.md'), '@AGENTS.md\n')
  writeFileSync(join(dir, 'reference', 'app.css'), appCss)
  writeFileSync(join(dir, 'reference', 'protocol.ts'), protocolSrc)
  writeFileSync(join(dir, 'reference', 'mods.d.ts'), modsSrc.replaceAll("import('@shared/protocol')", "import('./protocol')"))
  const ignore = join(dir, '.gitignore')
  const ignored = existsSync(ignore) ? readFileSync(ignore, 'utf8') : ''
  const missing = ['AGENTS.md', 'CLAUDE.md', 'reference/', 'preview.jpg', '.DS_Store'].filter((l) => !ignored.split('\n').includes(l))
  if (missing.length) writeFileSync(ignore, `${ignored}${ignored && !ignored.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`)
  if (!existsSync(join(dir, '.git'))) {
    // A repository lets Agent Desk snapshot every turn, so jumping back in the chat also undoes design changes.
    try {
      await exec('git', ['init', '-q'], { cwd: dir })
      await exec('git', ['add', '-A'], { cwd: dir })
      await exec('git', ['-c', 'user.name=Agent Desk', '-c', 'user.email=agent-desk@local', '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', firstCommit], { cwd: dir })
    } catch (e) {
      console.warn('[look] git init failed', (e as Error).message)
    }
  }
  return dir
}

export type DesignChange = 'css' | 'mods' | 'meta'

/** Watches all designs and reports per design what changed: its look, its mods or its name/existence (debounced). */
export class DesignsWatcher {
  private watcher: FSWatcher | null = null
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private last = new Map<string, string>()

  constructor(private onChange: (slug: string, kind: DesignChange) => void) {}

  start(): void {
    const root = designsRoot()
    if (this.watcher) return
    mkdirSync(root, { recursive: true })
    try {
      this.watcher = watch(root, { recursive: true }, (_event, name) => {
        const path = String(name ?? '').replace(/\\/g, '/')
        const [slug, ...rest] = path.split('/')
        if (!slug || !SLUG.test(slug)) return
        const file = rest.join('/')
        // Files Agent Desk writes itself (and git's) are no design changes.
        if (/^(\.git|reference)(\/|$)|^(AGENTS|CLAUDE)\.md$|^preview\.jpg$/.test(file)) return
        const kind: DesignChange = !file || file === 'design.json' ? 'meta' : file === 'mods' || file.startsWith('mods/') ? 'mods' : 'css'
        const key = `${slug}:${kind}`
        clearTimeout(this.timers.get(key))
        this.timers.set(
          key,
          setTimeout(() => {
            this.timers.delete(key)
            if (kind === 'css' && file === 'theme.css') {
              // theme.css unchanged (e.g. saved again): nothing to reload.
              const css = this.read(slug)
              if (css === this.last.get(slug)) return
              this.last.set(slug, css)
            }
            this.onChange(slug, kind)
          }, 120)
        )
      })
    } catch (e) {
      console.warn('[look] watch failed', (e as Error).message)
    }
  }

  stop(): void {
    this.watcher?.close()
    this.watcher = null
    for (const t of this.timers.values()) clearTimeout(t)
  }

  private read(slug: string): string {
    try {
      return readFileSync(join(designDir(slug), 'theme.css'), 'utf8')
    } catch {
      return ''
    }
  }
}

/**
 * The design agent's eyes: a small MCP server (stdio) with `screenshot` and `console`. It forwards to the
 * core's design API; the URL carries a per-run key that only opens screenshots and a read-only preview.
 */
const DESIGN_MCP = `// Agent Desk design tools (MCP over stdio), written by Agent Desk. Lets the design agent see the app.
const BASE = process.env.AGENT_DESK_DESIGN_URL
const OPEN = ['tools-menu', 'new-session', 'usage', 'plugins', 'mcp', 'accounts', 'search', 'prompts', 'automations', 'stats', 'import', 'browser-panel', 'terminal-panel', 'sidebar', 'model-picker', 'account-picker', 'permission-picker']
const TOOLS = [
  {
    name: 'screenshot',
    description: 'Screenshot von Agent Desk. view "window" zeigt das echte Fenster, wie der Benutzer es sieht; "phone", "tablet" und "desktop" rendern eine Vorschau in dieser Grösse. In der Vorschau öffnet "open" vorher ein Menü, einen Dialog oder ein Panel, "theme" wählt das Design, "session" den Chat.',
    inputSchema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['window', 'phone', 'tablet', 'desktop'], description: 'Standard: window' },
        open: { type: 'string', enum: OPEN, description: 'Nur Vorschau: vorher öffnen' },
        theme: { type: 'string', enum: ['classic', 'glass'], description: 'Nur Vorschau: eingebautes Design darunter' },
        session: { type: 'string', description: 'Nur Vorschau: ID des Chats (Standard: der fokussierte)' }
      }
    }
  },
  {
    name: 'console',
    description: 'Die letzten Fehler, Warnungen und Ausgaben der App (z.B. aus Mods), neueste zuletzt.',
    inputSchema: { type: 'object', properties: {} }
  }
]
let buf = ''
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
const fail = (id, text) => reply(id, { isError: true, content: [{ type: 'text', text }] })
async function call(id, name, args) {
  if (name === 'screenshot') {
    // The design this chat works on: previews always show it.
    const r = await fetch(BASE + '/screenshot', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...(args || {}), design: process.env.AGENT_DESK_DESIGN }) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) return fail(id, j.error || 'Screenshot fehlgeschlagen (' + r.status + ')')
    return reply(id, { content: [{ type: 'image', data: j.data, mimeType: j.mime }, { type: 'text', text: j.note }] })
  }
  if (name === 'console') {
    const r = await fetch(BASE + '/console')
    const j = await r.json().catch(() => ({}))
    return reply(id, { content: [{ type: 'text', text: (j.lines || []).join('\\n') || 'Keine Meldungen.' }] })
  }
  send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Unbekanntes Werkzeug: ' + name } })
}
function handle(line) {
  let m
  try {
    m = JSON.parse(line)
  } catch {
    return
  }
  if (m.id === undefined || m.id === null) return
  const p = m.params || {}
  if (m.method === 'initialize') return reply(m.id, { protocolVersion: p.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'agent_desk_design', version: '1.0.0' } })
  if (m.method === 'ping') return reply(m.id, {})
  if (m.method === 'tools/list') return reply(m.id, { tools: TOOLS })
  if (m.method === 'tools/call') return call(m.id, p.name, p.arguments).catch((e) => fail(m.id, 'Agent Desk nicht erreichbar: ' + (e && e.message)))
  send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Methode unbekannt: ' + m.method } })
}
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (line) handle(line)
  }
})
`

/** Writes the design tools' MCP server next to the app data and returns its path. */
export function designMcpScript(): string {
  const file = join(dataDir(), 'design-mcp.cjs')
  if (!existsSync(file) || readFileSync(file, 'utf8') !== DESIGN_MCP) writeFileSync(file, DESIGN_MCP)
  return file
}
