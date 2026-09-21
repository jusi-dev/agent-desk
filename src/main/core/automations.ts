import { CronExpressionParser } from 'cron-parser'
import type { Automation } from '@shared/protocol'
import { readJson, writeJson } from './config'

/**
 * App-level scheduler: runs a prompt on a cron schedule while Agent Desk is
 * running. Provider-agnostic, unlike Claude's cron or Codex automations.
 */
export class Automations {
  private list: Automation[] = readJson<Automation[]>('automations.json', [])
  private timer: NodeJS.Timeout | null = null
  private running = new Set<string>()

  constructor(
    private run: (a: Automation) => Promise<{ ok: boolean; sessionId?: string; summary: string }>,
    private onChange: (list: Automation[]) => void
  ) {
    for (const a of this.list) a.nextRun = this.next(a)
    this.timer = setInterval(() => void this.tick(), 20_000)
  }

  all(): Automation[] {
    return this.list
  }

  private next(a: Automation): number | undefined {
    if (!a.enabled) return undefined
    try {
      return CronExpressionParser.parse(a.cron).next().getTime()
    } catch {
      return undefined
    }
  }

  static validate(cron: string): string | null {
    try {
      CronExpressionParser.parse(cron)
      return null
    } catch (e) {
      return (e as Error).message
    }
  }

  save(input: Partial<Automation> & { name: string; cron: string; provider: Automation['provider']; cwd: string; prompt: string }): Automation {
    const existing = input.id ? this.list.find((a) => a.id === input.id) : undefined
    const a: Automation = {
      id: existing?.id ?? Math.random().toString(36).slice(2, 10),
      history: existing?.history ?? [],
      lastRun: existing?.lastRun,
      enabled: true,
      mode: 'new',
      ...existing,
      ...input
    }
    a.nextRun = this.next(a)
    if (existing) Object.assign(existing, a)
    else this.list.push(a)
    this.persist()
    return a
  }

  delete(id: string): void {
    this.list = this.list.filter((a) => a.id !== id)
    this.persist()
  }

  private persist(): void {
    writeJson('automations.json', this.list)
    this.onChange(this.list)
  }

  async trigger(id: string): Promise<void> {
    const a = this.list.find((x) => x.id === id)
    if (!a || this.running.has(id)) return
    this.running.add(id)
    a.lastRun = Date.now()
    a.nextRun = this.next(a)
    this.persist()
    try {
      const r = await this.run(a)
      a.history.unshift({ at: Date.now(), ...r })
    } catch (e) {
      a.history.unshift({ at: Date.now(), ok: false, summary: (e as Error).message })
    }
    a.history = a.history.slice(0, 30)
    this.running.delete(id)
    this.persist()
  }

  private async tick(): Promise<void> {
    const now = Date.now()
    for (const a of this.list) {
      if (a.enabled && a.nextRun && a.nextRun <= now) await this.trigger(a.id)
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }
}
