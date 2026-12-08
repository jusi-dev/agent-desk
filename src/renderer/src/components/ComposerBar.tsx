import { useEffect, useRef, useState } from 'react'
import { BookMarked, ChevronDown, Globe, Shield, Sparkles, UserRound } from 'lucide-react'
import { PERMISSION_MODES, findModel, type Session } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ModSlot } from '../lib/mods'

const EFFORT_LABEL: Record<string, string> = { minimal: 'Minimal', low: 'Niedrig', medium: 'Mittel', high: 'Hoch', xhigh: 'Sehr hoch', max: 'Max' }

function Popover({ open, onClose, children, align }: { open: boolean; onClose: () => void; children: React.ReactNode; align?: 'left' | 'right' }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open, onClose])
  if (!open) return null
  return (
    <div ref={ref} className={`popover ${align ?? 'left'}`}>
      {children}
    </div>
  )
}

/** The row under the composer: model + effort slider, permission mode, context usage. */
export function ComposerBar({ session }: { session: Session }) {
  const { client, models, claudeModels, accounts, accountUsage, setDialog } = useStore()
  const [open, setOpen] = useState<'model' | 'perm' | 'account' | null>(null)
  useEffect(() => {
    if (session.provider === 'claude' && accounts.length === 0) client?.send({ t: 'accounts.list' })
  }, [client, session.provider, accounts.length])
  const acct = session.accountId ?? 'default'
  const account = accounts.find((a) => a.id === acct)
  const claudeList = session.provider === 'claude' ? claudeModels[acct] : undefined
  useEffect(() => {
    if (!models || (session.provider === 'claude' && !claudeList)) client?.send({ t: 'models.list', accountId: session.provider === 'claude' ? acct : undefined })
  }, [client, models, claudeList, session.provider, acct])

  const list = (session.provider === 'claude' ? (claudeList ?? models?.claude) : models?.codex) ?? []
  // An explicit model the list doesn't (or no longer) offer still shows under its own id, not as "Standard".
  const current = findModel(list, session.model)
  const efforts = (current ?? findModel(list))?.efforts ?? []
  const effortIdx = Math.max(0, efforts.indexOf(session.effort ?? ''))
  const modes = PERMISSION_MODES[session.provider]
  const mode = modes.find((m) => m.id === session.permissionMode) ?? modes[0]
  const settings = (p: { model?: string; effort?: string; permissionMode?: string }) =>
    client?.send({ t: 'session.settings', id: session.id, model: p.model ?? undefined, effort: p.effort ?? undefined, permissionMode: p.permissionMode ?? undefined })

  const ctx = session.context
  const pct = ctx && ctx.window ? Math.min(100, Math.round((ctx.used / ctx.window) * 100)) : null

  return (
    <div className="composer-bar">
      <div className="cb-item">
        <button
          className="cb-btn"
          data-picker="model"
          onClick={() => {
            if (open !== 'model') client?.send({ t: 'models.list', force: true, accountId: session.provider === 'claude' ? acct : undefined })
            setOpen(open === 'model' ? null : 'model')
          }}
        >
          <Sparkles size={13} />
          <span>{current?.label ?? session.model ?? 'Standard'}</span>
          {session.effort && <span className="cb-sub">· {EFFORT_LABEL[session.effort] ?? session.effort}</span>}
          <ChevronDown size={12} />
        </button>
        <Popover open={open === 'model'} onClose={() => setOpen(null)}>
          <div className="pop-title">Modell</div>
          <div className="pop-list">
            {list.map((m) => (
              <button key={m.id} className={`pop-row ${m === current ? 'active' : ''}`} onClick={() => settings({ model: m.id, effort: '' })}>
                <span className="pop-main">{m.label}</span>
                {m.description && <span className="pop-desc">{m.description}</span>}
              </button>
            ))}
          </div>
          {efforts.length > 0 && (
            <>
              <div className="pop-title">Reasoning-Aufwand</div>
              <div className="effort">
                <input
                  type="range"
                  min={0}
                  max={efforts.length - 1}
                  step={1}
                  value={session.effort ? effortIdx : efforts.indexOf(current?.defaultEffort ?? '') >= 0 ? efforts.indexOf(current!.defaultEffort!) : Math.floor(efforts.length / 2)}
                  onChange={(e) => settings({ effort: efforts[Number(e.target.value)] })}
                />
                <div className="effort-ticks">
                  {efforts.map((e) => (
                    <span key={e} className={e === (session.effort || current?.defaultEffort) ? 'active' : ''} onClick={() => settings({ effort: e })}>
                      {EFFORT_LABEL[e] ?? e}
                    </span>
                  ))}
                </div>
                <div className="row">
                  <span className="dim small grow">{session.effort ? `Gewählt: ${EFFORT_LABEL[session.effort] ?? session.effort}` : `Standard des Modells${current?.defaultEffort ? ` (${EFFORT_LABEL[current.defaultEffort] ?? current.defaultEffort})` : ''}`}</span>
                  {session.effort && (
                    <button className="ghost small" onClick={() => settings({ effort: '' })}>
                      Zurücksetzen
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </Popover>
      </div>
      {session.provider === 'claude' && (
        <div className="cb-item">
          <button
            className="cb-btn"
            data-picker="account"
            onClick={() => {
              if (open !== 'account') client?.send({ t: 'accounts.list' })
              setOpen(open === 'account' ? null : 'account')
            }}
            title="Claude-Konto dieser Session"
          >
            <UserRound size={13} />
            <span>{account?.label ?? 'Standard'}</span>
            <ChevronDown size={12} />
          </button>
          <Popover open={open === 'account'} onClose={() => setOpen(null)}>
            <div className="pop-title">Konto</div>
            <div className="pop-list">
              {accounts.map((a) => {
                const u = accountUsage[a.id]
                const worst = u?.windows.reduce<number>((m, w) => Math.max(m, w.usedPercent), 0)
                return (
                  <button
                    key={a.id}
                    className={`pop-row ${a.id === (session.accountId ?? 'default') ? 'active' : ''}`}
                    disabled={!a.loggedIn && !a.isDefault}
                    onClick={() => (client?.send({ t: 'session.account', id: session.id, accountId: a.id }), setOpen(null))}
                  >
                    <span className="pop-main">
                      {a.label} {a.subscription && <span className="chip">{a.subscription}</span>}
                    </span>
                    <span className="pop-desc">{a.loggedIn ? `${a.email ?? ''}${u ? ` · ${worst}% belegt` : ''}` : 'nicht angemeldet'}</span>
                  </button>
                )
              })}
            </div>
            <div className="menu-sep" />
            <button className="pop-row" onClick={() => (setDialog('accounts'), setOpen(null))}>
              <span className="pop-main">Konten verwalten…</span>
            </button>
          </Popover>
        </div>
      )}
      <div className="cb-item">
        <button className={`cb-btn ${mode.danger ? 'danger' : ''}`} data-picker="permission" onClick={() => setOpen(open === 'perm' ? null : 'perm')}>
          <Shield size={13} />
          <span>{mode.label}</span>
          <ChevronDown size={12} />
        </button>
        <Popover open={open === 'perm'} onClose={() => setOpen(null)}>
          <div className="pop-title">Berechtigungen</div>
          <div className="pop-list">
            {modes.map((m) => (
              <button key={m.id} className={`pop-row ${m.id === mode.id ? 'active' : ''} ${m.danger ? 'danger' : ''}`} onClick={() => (settings({ permissionMode: m.id }), setOpen(null))}>
                <span className="pop-main">{m.label}</span>
                <span className="pop-desc">{m.description}</span>
              </button>
            ))}
          </div>
        </Popover>
      </div>
      <button
        className={`cb-btn ${session.browser !== false ? 'on' : ''}`}
        title={session.browser !== false ? 'Der Agent darf den eingebetteten Browser benutzen (klicken zum Abschalten)' : 'Browser für den Agenten abgeschaltet (klicken zum Einschalten)'}
        onClick={() => client?.send({ t: 'session.settings', id: session.id, browser: session.browser === false })}
      >
        <Globe size={13} /> Browser
      </button>
      <button className="cb-btn" title="Prompt-Bibliothek" onClick={() => useStore.getState().setDialog('prompts')}>
        <BookMarked size={13} />
      </button>
      <ModSlot name="composer-bar" ctx={{ session }} />
      <span className="grow" />
      {pct !== null && ctx && (
        <span className={`ctx ${pct >= 90 ? 'rejected' : pct >= 70 ? 'warning' : ''}`} title={`${ctx.used.toLocaleString('de-CH')} von ${ctx.window.toLocaleString('de-CH')} Tokens im Kontext`}>
          <span className="ring" style={{ background: `conic-gradient(currentColor ${pct * 3.6}deg, var(--bg-4) 0)` }} />
          <span className="ctx-text">
            {pct}% · {Math.round(ctx.used / 1000)}k / {Math.round(ctx.window / 1000)}k
          </span>
        </span>
      )}
    </div>
  )
}
