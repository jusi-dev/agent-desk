# Agent Desk

> **Hinweis:** Dieses Projekt ist zu 100 % vibe-coded. Der gesamte Code wurde von Claude (Claude Code)
> im Dialog geschrieben und iterativ nach Feedback angepasst. Es gibt keine Tests und keinen Anspruch
> auf Vollständigkeit oder Sicherheit. Nutzung auf eigene Verantwortung.

Eine macOS-App (Electron + React + TypeScript), die **Claude Code** und **Codex** mit deinen
eigenen Subscriptions in einer Chat-Oberfläche im Stil von Claude Desktop vereint, inklusive
Git-Worktrees pro Session, Diff-Ansicht, integriertem Terminal und Fernsteuerung vom Handy.

## Architektur

```
Electron main (src/main)
 ├─ core/server.ts      HTTP + WebSocket-Hub auf Port 47821 (0.0.0.0), Token-geschützt
 ├─ core/providers/
 │   ├─ claude.ts       @anthropic-ai/claude-agent-sdk → spawnt dein installiertes `claude`
 │   └─ codex.ts        `codex app-server` (JSON-RPC 2.0 über stdio), ein Prozess für alle Threads
 ├─ core/git/worktree.ts  git worktree add/remove, Diff-Sammlung
 ├─ core/terminal.ts    node-pty, eine Shell pro Session
 └─ core/sessions.ts    Persistenz (userData/data/sessions.json + sessions/<id>.json)
Renderer (src/renderer)  React + zustand, spricht NUR WebSocket → identische UI im Electron-Fenster
                          und im Handy-Browser
```

Der Electron-Renderer und der Handy-Browser sind gleichberechtigte Clients desselben Servers.
Deshalb funktioniert alles, was am Mac geht, auch remote: Sessions anlegen, Prompts senden,
Genehmigungen erteilen, Diffs lesen, Terminal benutzen.

## Voraussetzungen

- Node 20+ (getestet mit 24)
- `claude` CLI installiert und eingeloggt: im Terminal `claude` starten und `/login` ausführen
- `codex` CLI installiert und eingeloggt: `npm i -g @openai/codex && codex login`
- git

## Lokale Installation nach Änderungen

```bash
npm run install:local
```

Baut das Bundle und tauscht `/Applications/Agent Desk.app` aus, ohne eine laufende Instanz zu
beenden (die alte Version wandert in den Papierkorb). Danach Agent Desk beenden und neu starten.

## Entwicklung

```bash
npm install
npm run dev        # Electron mit Vite-HMR (Remote-Zugriff braucht einen Build, siehe unten)
npm run build      # baut out/
npm start          # startet den Build (inkl. Remote-Zugriff)
npm run dist       # erzeugt dist/Agent Desk.app und .dmg (unsigniert)
```

## Fernsteuerung (Handy)

1. In der Sidebar auf das Smartphone-Symbol klicken.
2. QR-Code mit dem Handy scannen oder eine der angezeigten URLs öffnen. Die URL enthält das
   Zugriffs-Token einmalig im Fragment (`#token=…`); der Browser merkt es sich.
3. Ohne Port-Forwarding von unterwegs: im Dialog einen Tunnel starten.
   - **Tailscale Serve**: HTTPS-URL im Tailnet (`https://<mac>.<tailnet>.ts.net`), Handy braucht die
     Tailscale-App. Beim ersten Start muss Serve einmalig im Tailnet freigeschaltet werden; der
     Link dazu erscheint im Dialog. Die Serve-Konfiguration bleibt bis „Stopp“ bestehen.
   - **Cloudflare Tunnel, feste Adresse**: im Zero-Trust-Dashboard einen Tunnel anlegen, Public
     Hostname auf `http://localhost:47821` zeigen lassen, Token und Hostname im Remote-Dialog
     eintragen. Die Adresse bleibt über Neustarts stabil.
   - **Cloudflare Quick Tunnel** (`brew install cloudflared`): öffentliche `trycloudflare.com`-URL ohne
     Konto, wechselt bei jedem Start.
   - **ngrok** (`brew install ngrok` + Authtoken): öffentliche URL.
   Die App bindet nur lokale Interfaces; jede Verbindung braucht das Token. HTTPS über einen Tunnel ist
   Voraussetzung für Web-Benachrichtigungen und „Zum Home-Bildschirm“ auf iOS.

## Benachrichtigungen

Wenn ein Agent fertig ist, eine Freigabe braucht oder ein Fehler auftritt, zeigt die Mac-App eine
native Benachrichtigung (nur wenn das Fenster nicht im Vordergrund ist; Klick öffnet die Session).
Remote-Browser erhalten Web-Notifications, sobald die Berechtigung erteilt wurde und der Tab im
Hintergrund ist.

Das Token liegt in `~/Library/Application Support/agent-desk/data/config.json` und kann dort
geändert werden (App danach neu starten). `listenAll: false` beschränkt den Server auf 127.0.0.1.

## Modell, Effort und Berechtigungen

Pro Session lassen sich Modell, Reasoning-Effort und Berechtigungsmodus wählen (Header-Auswahl bzw.
„…“-Menü, beim Anlegen im Dialog). Codex-Modelle kommen aus `model/list`, Claude-Modelle sind eine
statische Liste (das SDK kennt sie nur innerhalb einer laufenden Query).

Berechtigungsmodi:

| Agent Desk      | Claude Code (`permissionMode`) | Codex (`approvalPolicy` / `sandbox`) |
|-----------------|--------------------------------|--------------------------------------|
| Nachfragen      | `default`                      | `on-request` / `workspace-write`     |
| Edits automatisch | `acceptEdits`                | –                                    |
| Nur lesen       | –                              | `on-request` / `read-only`           |
| Auto            | `auto` (Klassifizierer)        | `never` / `workspace-write`          |
| Nur planen      | `plan`                         | –                                    |
| Alles erlauben  | `bypassPermissions`            | `never` / `danger-full-access`       |

## Forken

„…“ → „Forken…“ kopiert den Verlauf in eine neue Session. Beim gleichen Agenten wird die
Unterhaltung anbieterseitig geforkt (Codex `thread/fork`, Claude `resume` + `forkSession` beim
ersten Prompt). Beim Wechsel des Agenten wird der bisherige Verlauf als Text (max. 40k Zeichen)
dem ersten Prompt vorangestellt.

## Anhänge, Slash-Commands, Suche, GitHub

- **Anhänge**: Dateien und Bilder per Drag & Drop oder Einfügen aus der Zwischenablage ins
  Eingabefeld. Bilder gehen als Bild an den Agenten, andere Dateien werden lokal abgelegt
  (`data/attachments/<session>/`) und dem Agenten als Pfad genannt.
- **Slash-Commands**: `/` am Zeilenanfang öffnet die Liste. Claude liefert seine Befehle und Skills
  über das SDK, Codex seine Skills über `skills/list`; ein Codex-Skill wird als Skill-Input gesendet.
- **Suche**: Lupe in der Sidebar oder `⌘K`, Volltext über Titel, Nachrichten und Tool-Ausgaben.
- **GitHub-Tab**: Repository, Branch, PR des aktuellen Branches mit Check-Status, offene PRs und
  Issues über die `gh`-CLI. Aktionen: Branch pushen, PR erstellen (`gh pr create --fill`),
  aus einem Issue eine neue Session mit Worktree starten (der Issue-Text wird als erster Prompt
  gesendet).

## Mehrere Claude-Konten

Über die Kontowahl in der Eingabeleiste („Konten verwalten…“) lassen sich weitere Claude-Logins
anlegen. Jedes Konto ist ein eigener Claude-Code-Ordner (`~/.agent-desk/claude-accounts/<id>`, via
`CLAUDE_CONFIG_DIR`) mit eigenem Login und eigenem Kontingent; Settings und CLAUDE.md werden vom
Standardkonto kopiert. „Anmelden“ startet `claude auth login` im Terminal der aktuellen Session.
Der Kontingent-Dialog zeigt alle angemeldeten Konten. Beim Kontowechsel in einer Session beginnt eine
neue Unterhaltung beim anderen Konto, der bisherige Verlauf wird als Kontext übergeben (die Unterhaltung
selbst liegt im Ordner des alten Kontos und kann dort nicht fortgesetzt werden).

## Design: Classic und Liquid Glass

Über das Werkzeuge-Menü in der Sidebar-Fusszeile lässt sich zwischen zwei Designs umschalten:

- **Classic**: das bisherige, warme und flächige Design.
- **Liquid Glass**: auf dem Mac (macOS 26+) echtes, natives Liquid Glass. Das Fenster wird transparent
  erzeugt und bekommt über [`electron-liquid-glass`](https://github.com/Meridius-Labs/electron-liquid-glass)
  Apples `NSGlassEffectView` hinter den Webinhalt. Die Sidebar liegt direkt auf dem Glas, Chat und
  Browser-Panel sind getönte Flächen darüber. Auf älterem macOS fällt das Paket auf Vibrancy zurück;
  im Menü steht, welche Variante aktiv ist. Im Browser (Handy) gibt es eine CSS-Nachbildung.

Die Transparenz eines Fensters lässt sich nur beim Erzeugen festlegen. Beim Umschalten baut die App
deshalb ein neues Fenster an gleicher Stelle auf und schliesst das alte; Sessions, laufende Agenten,
Terminals und die Tabs des Agenten-Browsers laufen im Hauptprozess weiter. Einzelne Bedienelemente
(Knöpfe, Tabs) sind HTML und bekommen kein natives Glas, nur das Fenster als Ganzes.

## Rewind

Beim Überfahren einer eigenen Nachricht erscheint links ein Zurück-Symbol. „Zurückspringen“ verwirft
diese und alle späteren Nachrichten, legt den Text wieder ins Eingabefeld und setzt die Unterhaltung
beim Anbieter zurück: Claude über `resumeSessionAt` (Transkript wird ab dort verzweigt), Codex über
`thread/revert`. Mit „Dateiänderungen zurücksetzen“ wird zusätzlich das Arbeitsverzeichnis auf den
Stand vor der Nachricht gebracht: vor jedem Prompt legt Agent Desk einen Git-Snapshot des
Arbeitsverzeichnisses an (temporärer Index, Commit-Objekt unter `refs/agent-desk/<session>/<block>`,
Branch und HEAD bleiben unberührt). Ignorierte Dateien sind nicht Teil des Snapshots.

## Kontingent und Kontext

Die Balken unten in der Sidebar zeigen pro Anbieter das am stärksten belastete Limit und
aktualisieren sich alle 5 Minuten sowie bei Ereignissen; Klick öffnet die Details mit allen Fenstern.
Claude: `GET /api/oauth/usage` mit dem gespeicherten Claude-Code-Login (5h, wöchentlich, wöchentlich
pro Modell), Fallback auf die `rate_limit_event`-Nachrichten des SDK. Codex: `account/rateLimits/read`
und `account/rateLimits/updated`.

Unter dem Eingabefeld steht der aktuelle Kontextverbrauch der Session (Claude aus `usage` der letzten
Antwort, Codex aus `thread/tokenUsage/updated`), daneben Modell, Effort-Regler und Berechtigungsmodus.

## Genehmigungen

Beide Agenten laufen standardmässig im Modus „Nachfragen“:

- Claude Code: `permissionMode: default`, jede nicht per Settings erlaubte Tool-Nutzung wird als
  Genehmigungskarte im Chat angezeigt („Immer in dieser Session“ legt eine Session-Regel an).
- Codex: `approvalPolicy: on-request`, `sandbox: workspace-write`; Befehls- und Dateiänderungs-
  Anfragen erscheinen als Genehmigungskarte.

## Gruppen

Sessions lassen sich wie in Claude Desktop in eigene Gruppen einordnen: Gruppe über das Ordner-Symbol
in der Sidebar anlegen, Sessions per Drag & Drop oder über das Kontextmenü (Rechtsklick / „…“)
verschieben. Gruppen liegen in `data/groups.json`.

## Import bestehender Sessions

Über das Download-Symbol in der Sidebar werden die Verläufe von Claude Code (`~/.claude/projects/*/*.jsonl`)
und Codex (`thread/list` des App-Servers) aufgelistet und können in Agent Desk übernommen werden.
Importierte Sessions behalten ihre Provider-ID und werden beim nächsten Prompt fortgesetzt
(Claude `resume`, Codex `thread/resume`).

## Werkzeuge (Raster-Symbol in der Sidebar)

- **Nutzung und Kosten**: Turns, Tokens und Dauer pro Anbieter, Turns pro Tag, Kosten pro Session
  (bei Claude als Listenpreis-Äquivalent aus den Result-Daten; beide Anbieter laufen über das Abo).
- **Prompt-Bibliothek**: wiederverwendbare Prompts, per Klick ins Eingabefeld einfügen (auch über das
  Buch-Symbol unter dem Eingabefeld).
- **MCP-Server**: Konfiguration und Live-Status beider Anbieter, neu verbinden, aktivieren/deaktivieren.
  Claude braucht dafür eine laufende Session, Codex antwortet über den App-Server.
- **Automationen**: Prompts nach Cron-Zeitplan, solange die App läuft. Jeder Lauf startet eine neue
  Session oder hängt an eine bestehende an; die letzten Läufe sind verlinkt. Claude-Cron und
  Codex-Automationen sind über die SDKs nicht steuerbar, daher diese anbieterunabhängige Variante.
  „Aus Codex“ importiert `~/.codex/automations` (RRULE wird nach Cron übersetzt, der Ziel-Thread wird
  als Session importiert, sodass der Lauf die bestehende Unterhaltung fortsetzt).

## Browser für die Agenten

Das Globus-Symbol im Session-Header öffnet rechts ein Panel mit einem echten, in Agent Desk
eingebetteten Browser (Electron-Webviews, Profil `persist:agent-browser`, Logins bleiben über
Sessions und Agenten erhalten). Der Agent hat diese Tabs standardmässig als MCP-Server
`agent_desk_browser` (Playwright MCP) und bekommt im System-Prompt die Anweisung, für alles im
Web ausschliesslich diesen Browser zu benutzen statt selbst Playwright oder Chrome zu starten.
„Browser“ unter dem Eingabefeld schaltet das pro Session ab. Claude erhält den Server pro Session,
Codex global in `~/.codex/config.toml` plus Developer-Instructions.

Technik: Electron startet mit `--remote-debugging-port` (Loopback, Standard 47822,
`AGENT_DESK_BROWSER_PORT`). Davor sitzt ein filternder CDP-Proxy (`src/main/core/browser.ts`), der
den Agenten nur die Browser-Tabs zeigt, nie das App-Fenster, und „neuer Tab“ an das Panel
delegiert, weil Electron `Target.createTarget` nicht unterstützt. Remote-Clients (Handy) sehen
dasselbe Panel als Screencast und können es bedienen.

Links im Chat: Klick öffnet die Seite im Browser-Panel, Cmd-Klick, Ctrl-Klick oder Mittelklick im
normalen Browser des Systems. Das App-Fenster selbst navigiert nie weg.

## Diff-Review

Im Diff-Tab pro Datei: im Standardprogramm öffnen, Kommentar an den Agenten (landet im Eingabefeld),
Datei verwerfen. Pro Hunk: verwerfen (`git apply -R`) oder kommentieren.

## Parallel-Modus

„Neue Session“ → „Parallel“ schickt denselben Prompt an Claude und Codex, je in einem eigenen
Worktree. Beide Sessions sind verknüpft; „Vergleich“ im Header zeigt die geänderten Dateien und die
letzte Antwort nebeneinander.

## Worktrees

Mit aktivierter Option legt jede Session einen Branch `agent-desk/<slug>` und einen Worktree unter
`~/.agent-desk/worktrees/<repo>/<slug>` an. Beim Löschen der Session kann beides mit entfernt werden.

## Umgebungsvariablen

- `AGENT_DESK_CLAUDE_BIN` / `AGENT_DESK_CODEX_BIN`: Pfad zum jeweiligen CLI erzwingen.
- Beim Start wird der PATH der Login-Shell übernommen, damit die App auch aus dem Finder heraus
  `claude`, `codex` und `git` findet.
