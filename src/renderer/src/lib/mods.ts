import { createElement, useEffect, useRef, useSyncExternalStore, type ReactElement } from 'react'
import type { Dispose, ModApi, ModSlotName, ModState } from './mod-api'
import { useStore } from './store'
import { designBase, PREVIEW_DESIGN } from './look'

/** `?safe` starts without the own design and its mods. */
const SAFE = new URLSearchParams(location.search).has('safe')

// ------------------------------------------------------------------ slots
type Render = (el: HTMLElement, ctx: Record<string, unknown>) => void | Dispose
const slots = new Map<ModSlotName, Map<string, { mod: string; render: Render }>>()
const versions = new Map<ModSlotName, number>()
const slotListeners = new Set<() => void>()
let seq = 0

function bump(name?: ModSlotName): void {
  for (const n of name ? [name] : [...new Set([...versions.keys(), ...slots.keys()])]) versions.set(n, (versions.get(n) ?? 0) + 1)
  for (const l of slotListeners) l()
}
const subscribeSlots = (l: () => void) => {
  slotListeners.add(l)
  return () => slotListeners.delete(l)
}

/** A place where mods can put their own elements; renders nothing while no mod uses it. */
export function ModSlot({ name, ctx = {}, className }: { name: ModSlotName; ctx?: Record<string, unknown>; className?: string }): ReactElement | null {
  const version = useSyncExternalStore(subscribeSlots, () => versions.get(name) ?? 0)
  const host = useRef<HTMLSpanElement>(null)
  const regs = slots.get(name)
  const count = regs?.size ?? 0
  useEffect(() => {
    const el = host.current
    if (!el || !regs || !count) return
    const cleanups: { mod: string; fn: Dispose }[] = []
    for (const { mod, render } of regs.values()) {
      const box = document.createElement('span')
      box.className = 'mod-box'
      box.dataset.mod = mod
      el.appendChild(box)
      try {
        const c = render(box, ctx)
        if (typeof c === 'function') cleanups.push({ mod, fn: c })
      } catch (e) {
        modError(mod, e)
      }
    }
    return () => {
      for (const c of cleanups) safely(c.mod, c.fn)
      el.replaceChildren()
    }
    // The context's values (a session, a block …) decide when a slot renders again.
  }, [version, count, ...Object.values(ctx)]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!count) return null
  return createElement('span', { ref: host, className: `mod-slot ${className ?? ''}`, 'data-slot': name })
}

// ----------------------------------------------------------------- status
export interface ModStatus {
  active: string[]
  errors: { mod: string; message: string; at: number }[]
}
let status: ModStatus = { active: [], errors: [] }
const statusListeners = new Set<() => void>()
function setStatus(next: ModStatus): void {
  status = next
  for (const l of statusListeners) l()
}
/** Loaded mods and their recent errors (for the tools menu). */
export function useModStatus(): ModStatus {
  return useSyncExternalStore(
    (l) => {
      statusListeners.add(l)
      return () => statusListeners.delete(l)
    },
    () => status
  )
}

function modError(mod: string, e: unknown): void {
  const message = e instanceof Error ? e.message : String(e)
  // The design agent reads these through its console tool.
  console.error(`[Mod ${mod}]`, e)
  setStatus({ ...status, errors: [...status.errors, { mod, message, at: Date.now() }].slice(-20) })
}

function safely(mod: string, fn: () => void): void {
  try {
    fn()
  } catch (e) {
    modError(mod, e)
  }
}

/** Short notice at the bottom of the window (also used by mods). */
export function toast(text: string): void {
  useStore.setState({ toast: { text: String(text).slice(0, 300), id: Date.now() } })
}

// -------------------------------------------------------------------- api
function snapshot(): ModState {
  const s = useStore.getState()
  return {
    sessions: s.sessions,
    activeId: s.activeId,
    panes: s.panes,
    popout: s.popout,
    theme: s.theme,
    isDesktop: s.isDesktop,
    connection: s.connection,
    claudeUsage: s.accountUsage,
    codexUsage: s.usage.codex,
    look: s.look
  }
}

/** 'mod+shift+t' style shortcuts; mod is ⌘ on the Mac and Ctrl elsewhere. */
function matches(combo: string, e: KeyboardEvent): boolean {
  const parts = combo.toLowerCase().split('+').map((p) => p.trim())
  const key = parts.pop() ?? ''
  const mac = /mac/i.test(navigator.platform)
  const want = {
    meta: parts.includes('cmd') || parts.includes('meta') || (mac && parts.includes('mod')),
    ctrl: parts.includes('ctrl') || (!mac && parts.includes('mod')),
    alt: parts.includes('alt') || parts.includes('option'),
    shift: parts.includes('shift')
  }
  return e.key.toLowerCase() === key && e.metaKey === want.meta && e.ctrlKey === want.ctrl && e.altKey === want.alt && e.shiftKey === want.shift
}

function createApi(name: string): { api: ModApi; add: (d: Dispose) => Dispose; dispose: () => void } {
  const disposers: Dispose[] = []
  const add = (d: Dispose): Dispose => {
    disposers.push(d)
    return () => {
      const i = disposers.indexOf(d)
      if (i >= 0) disposers.splice(i, 1)
      safely(name, d)
    }
  }
  const guard =
    <A extends unknown[]>(fn: (...a: A) => void) =>
    (...a: A) =>
      safely(name, () => fn(...a))
  const api: ModApi = {
    name,
    state: snapshot,
    watch(select, cb) {
      // Runs once right away, then on every change.
      let prev = select(snapshot())
      guard(cb)(prev, prev)
      return add(
        useStore.subscribe(() => {
          const next = select(snapshot())
          if (Object.is(next, prev)) return
          const before = prev
          prev = next
          guard(cb)(next, before)
        })
      )
    },
    on(type, cb) {
      const client = useStore.getState().client
      if (!client) return () => {}
      return add(client.on((m) => (type === '*' || m.t === type) && guard(cb)(m)))
    },
    send: (msg) => useStore.getState().client?.send(msg),
    blocks: (sessionId) => useStore.getState().blocks[sessionId] ?? [],
    slot(slotName, render) {
      const key = `${name}#${++seq}`
      let map = slots.get(slotName)
      if (!map) slots.set(slotName, (map = new Map()))
      map.set(key, { mod: name, render })
      bump(slotName)
      return add(() => {
        slots.get(slotName)?.delete(key)
        bump(slotName)
      })
    },
    refresh: (slotName) => bump(slotName),
    css(text) {
      const el = document.createElement('style')
      el.dataset.mod = name
      el.textContent = text
      document.head.appendChild(el)
      return add(() => el.remove())
    },
    key(combo, fn) {
      const h = (e: KeyboardEvent) => {
        if (!matches(combo, e)) return
        e.preventDefault()
        guard(fn)(e)
      }
      window.addEventListener('keydown', h)
      return add(() => window.removeEventListener('keydown', h))
    },
    every(ms, fn) {
      const id = setInterval(guard(fn), Math.max(50, ms))
      return add(() => clearInterval(id))
    },
    toast,
    select: (sessionId) => useStore.getState().select(sessionId),
    openBeside: (sessionId) => useStore.getState().openBeside(sessionId),
    openPanel: (panel) => useStore.getState().setSidePanel(panel)
  }
  return { api, add, dispose: () => disposers.splice(0).reverse().forEach((d) => safely(name, d)) }
}

// ----------------------------------------------------------------- loader
let loaded: { name: string; dispose: () => void }[] = []

function unloadAll(): void {
  for (const m of loaded.splice(0).reverse()) m.dispose()
  setStatus({ active: [], errors: status.errors })
}

/** Loads mods/*.js of the own design and reloads them whenever one changes. */
export function useMods(): void {
  const look = useStore((s) => s.look)
  const httpUrl = useStore((s) => s.httpUrl)
  const token = useStore((s) => s.token)
  const client = useStore((s) => s.client)
  // Previews and thumbnails show one particular design together with its mods.
  const own = PREVIEW_DESIGN ? (look?.designs.find((d) => d.slug === PREVIEW_DESIGN)?.mods.filter((m) => m.enabled).map((m) => m.file) ?? []) : (look?.mods ?? [])
  const on = !SAFE && !!token && !!client && !!look && (PREVIEW_DESIGN ? true : !!look.active && look.enabled) && look.modsEnabled && own.length > 0
  const files = on ? own : []
  const key = on ? `${look!.modsVersion}|${files.join('|')}` : ''
  useEffect(() => {
    unloadAll()
    if (!key) return
    let cancelled = false
    const version = key.split('|')[0]
    // A fresh start for the error list on every (re)load.
    setStatus({ active: [], errors: [] })
    void (async () => {
      for (const file of files) {
        const mod = createApi(file)
        try {
          const m = (await import(/* @vite-ignore */ `${designBase(httpUrl, token)}mods/${encodeURIComponent(file)}?v=${version}`)) as { default?: unknown }
          if (cancelled) return
          if (typeof m.default !== 'function') throw new Error('Die Datei exportiert keine Funktion: export default function (api) { … }')
          const ret = await (m.default as (api: ModApi) => unknown)(mod.api)
          if (typeof ret === 'function') mod.add(ret as Dispose)
          if (cancelled) return mod.dispose()
          loaded.push({ name: file, dispose: mod.dispose })
          setStatus({ ...status, active: [...status.active, file] })
        } catch (e) {
          mod.dispose()
          modError(file, e)
        }
      }
    })()
    return () => {
      cancelled = true
      unloadAll()
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
}
