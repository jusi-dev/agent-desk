import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'smol-toml'

export interface ExternalAutomation {
  source: 'codex'
  id: string
  name: string
  prompt: string
  cron: string
  cronNote?: string
  active: boolean
  threadId?: string
}

const DAYS: Record<string, string> = { SU: '0', MO: '1', TU: '2', WE: '3', TH: '4', FR: '5', SA: '6' }

/** Best-effort RRULE (RFC 5545) → 5-field cron. Intervals > 1 cannot be expressed and are noted. */
export function rruleToCron(rrule: string): { cron: string; note?: string } {
  const parts = Object.fromEntries(rrule.split(';').map((kv) => kv.split('=') as [string, string]))
  const hour = parts.BYHOUR ?? '9'
  const minute = parts.BYMINUTE ?? '0'
  const interval = Number(parts.INTERVAL ?? '1')
  let cron: string
  switch (parts.FREQ) {
    case 'HOURLY':
      cron = `${minute} ${interval > 1 ? `*/${interval}` : '*'} * * *`
      break
    case 'DAILY':
      cron = `${minute} ${hour} ${interval > 1 ? `*/${interval}` : '*'} * *`
      break
    case 'WEEKLY': {
      const days = parts.BYDAY ? parts.BYDAY.split(',').map((d) => DAYS[d.slice(-2)] ?? '1').join(',') : '1'
      cron = `${minute} ${hour} * * ${days}`
      break
    }
    case 'MONTHLY':
      cron = `${minute} ${hour} ${parts.BYMONTHDAY ?? '1'} ${interval > 1 ? `*/${interval}` : '*'} *`
      break
    default:
      cron = `${minute} ${hour} * * *`
  }
  const note = parts.FREQ === 'WEEKLY' && interval > 1 ? `Original alle ${interval} Wochen; Cron kann das nicht abbilden, läuft jetzt wöchentlich.` : undefined
  return { cron, note }
}

/** Reads ~/.codex/automations/<id>/automation.toml. */
export function scanCodexAutomations(): ExternalAutomation[] {
  const root = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'automations')
  if (!existsSync(root)) return []
  const out: ExternalAutomation[] = []
  for (const dir of readdirSync(root)) {
    const f = join(root, dir, 'automation.toml')
    if (!existsSync(f)) continue
    try {
      const t = parse(readFileSync(f, 'utf8')) as Record<string, unknown>
      const { cron, note } = rruleToCron(String(t.rrule ?? ''))
      out.push({
        source: 'codex',
        id: String(t.id ?? dir),
        name: String(t.name ?? dir),
        prompt: String(t.prompt ?? ''),
        cron,
        cronNote: note,
        active: String(t.status ?? 'ACTIVE') === 'ACTIVE',
        threadId: t.target_thread_id ? String(t.target_thread_id) : undefined
      })
    } catch (e) {
      console.warn('[automations] cannot read', f, (e as Error).message)
    }
  }
  return out
}
