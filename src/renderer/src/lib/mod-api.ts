// Mods: JavaScript modules in the design folder (mods/*.js) that extend Agent Desk, like herdr's mods.
// Each file default-exports a function that receives this API. This file is also copied to
// reference/mods.d.ts in the design folder as the documentation for agents.

// Inline type imports on purpose: main embeds this file as text, and a line-level import statement inside
// that text would attract electron-vite's CommonJS shim.
type Block = import('@shared/protocol').Block
type ClientMessage = import('@shared/protocol').ClientMessage
type LookInfo = import('@shared/protocol').LookInfo
type ProviderUsage = import('@shared/protocol').ProviderUsage
type ServerMessage = import('@shared/protocol').ServerMessage
type Session = import('@shared/protocol').Session

/** Places in the app where mods can put their own elements. */
export type ModSlotName =
  /** Floating layer over the whole window (position your element yourself). Context: {} */
  | 'app'
  /** Under the "Neue Session" button. Context: {} */
  | 'sidebar-top'
  /** Above the usage gauges at the bottom of the sidebar. Context: {} */
  | 'sidebar-foot'
  /** In every chat row of the sidebar, before the status dot. Context: { session } */
  | 'session-item'
  /** In the header of every open chat, before the status. Context: { session, focused } */
  | 'session-head'
  /** Above the messages of a chat. Context: { session } */
  | 'chat-top'
  /** Under every user and agent message. Context: { block, sessionId } */
  | 'message'
  /** In the bar under the input field. Context: { session } */
  | 'composer-bar'

/** What a mod can read about the app. */
export interface ModState {
  sessions: Session[]
  /** The focused chat. */
  activeId: string | null
  /** Chats in the main area (two in split view). */
  panes: string[]
  /** Set in a window that shows one chat on its own. */
  popout: string | null
  theme: 'classic' | 'glass'
  /** True in the Mac app, false in a browser (phone, tablet). */
  isDesktop: boolean
  connection: 'connecting' | 'open' | 'closed' | 'unauthorized'
  /** Claude usage per account id ('default' = main account). */
  claudeUsage: Record<string, ProviderUsage>
  codexUsage?: ProviderUsage
  look: LookInfo | null
}

/** Returned by everything that registers something: call it to undo early (unloading does it anyway). */
export type Dispose = () => void

export interface ModApi {
  /** File name of this mod, e.g. "timer.js". */
  readonly name: string
  /** Current state (do not mutate). */
  state(): ModState
  /** Runs cb whenever the selected value changes (compared with Object.is). */
  watch<T>(select: (s: ModState) => T, cb: (value: T, previous: T) => void): Dispose
  /** Server events by type (see reference/protocol.ts, ServerMessage), or '*' for all. */
  on(type: ServerMessage['t'] | '*', cb: (msg: ServerMessage) => void): Dispose
  /** Sends a client message (see ClientMessage in reference/protocol.ts), e.g. { t: 'prompt', sessionId, text }. */
  send(msg: ClientMessage): void
  /** Messages of a chat as currently loaded in this window. */
  blocks(sessionId: string): Block[]
  /**
   * Renders into a slot: called with an empty element of your own whenever the slot appears, its context
   * changes or refresh() is called. Return a cleanup function if you start timers or listeners in there.
   */
  slot(name: ModSlotName, render: (el: HTMLElement, ctx: Record<string, unknown>) => void | Dispose): Dispose
  /** Renders a slot (or all slots) again, e.g. every second for a timer. */
  refresh(name?: ModSlotName): void
  /** Adds CSS for as long as the mod is loaded. */
  css(text: string): Dispose
  /** Keyboard shortcut such as 'mod+shift+t' (mod = ⌘ on the Mac, Ctrl elsewhere). */
  key(combo: string, fn: (e: KeyboardEvent) => void): Dispose
  /** setInterval that stops when the mod unloads. */
  every(ms: number, fn: () => void): Dispose
  /** Short notice at the bottom of the window. */
  toast(text: string): void
  /** Focuses a chat (replaces the focused side in split view). */
  select(sessionId: string): void
  /** Opens a chat next to the focused one (split view). */
  openBeside(sessionId: string): void
  /** Right-hand panel: 'browser', 'terminal' or null to close. */
  openPanel(panel: 'browser' | 'terminal' | null): void
}

/** The shape of a mod file: `export default function (api) { … }`, optionally returning a cleanup. */
export type Mod = (api: ModApi) => void | Dispose | Promise<void | Dispose>
