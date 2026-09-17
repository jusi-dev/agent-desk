# Agent Desk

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

## Entwicklung

```bash
npm install
npm run dev        # Electron mit Vite-HMR (Remote-Zugriff braucht einen Build, siehe unten)
npm run build      # baut out/
npm start          # startet den Build (inkl. Remote-Zugriff)
npm run dist       # erzeugt dist/Agent Desk.app und .dmg (unsigniert)
```

## Fernsteuerung (Handy)

1. In der Sidebar auf **📱 Remote** klicken.
2. QR-Code mit dem Handy scannen (gleiches WLAN) oder eine der angezeigten URLs öffnen.
   Die URL enthält das Zugriffs-Token einmalig im Fragment (`#token=…`); der Browser merkt es sich.
3. Für den Zugriff von unterwegs Tailscale auf Mac und Handy installieren. Die 100.x-Adresse wird
   dann automatisch als bevorzugte URL angezeigt. Der Server bindet nur an lokale Interfaces; ein
   Port-Forwarding ins Internet ist nicht vorgesehen.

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

## Kontingent

Das Tacho-Symbol in der Sidebar zeigt die Nutzung pro Anbieter: Codex über `account/rateLimits/read`
und die `account/rateLimits/updated`-Notification, Claude über die `rate_limit_event`-Nachrichten
des SDK (erscheinen nach dem ersten Prompt einer Session).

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

## Worktrees

Mit aktivierter Option legt jede Session einen Branch `agent-desk/<slug>` und einen Worktree unter
`~/.agent-desk/worktrees/<repo>/<slug>` an. Beim Löschen der Session kann beides mit entfernt werden.

## Umgebungsvariablen

- `AGENT_DESK_CLAUDE_BIN` / `AGENT_DESK_CODEX_BIN`: Pfad zum jeweiligen CLI erzwingen.
- Beim Start wird der PATH der Login-Shell übernommen, damit die App auch aus dem Finder heraus
  `claude`, `codex` und `git` findet.
