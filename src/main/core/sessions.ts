import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Block, Group, Session } from '@shared/protocol'
import { dataDir } from './config'

/**
 * Persistent store for sessions and their chat blocks.
 * sessions.json holds the metadata, sessions/<id>.json the blocks.
 */
export class SessionStore {
  private sessions = new Map<string, Session>()
  private groups: Group[] = []
  private blocks = new Map<string, Block[]>()
  private dirty = new Set<string>()
  private timer: NodeJS.Timeout | null = null

  constructor() {
    this.load()
  }

  private get dir(): string {
    const d = join(dataDir(), 'sessions')
    if (!existsSync(d)) mkdirSync(d, { recursive: true })
    return d
  }

  private load(): void {
    const idx = join(dataDir(), 'sessions.json')
    if (existsSync(idx)) {
      try {
        const list: Session[] = JSON.parse(readFileSync(idx, 'utf8'))
        for (const s of list) {
          // Nothing is running after a restart.
          this.sessions.set(s.id, { ...s, status: 'idle' })
        }
      } catch (e) {
        console.error('failed to load sessions.json', e)
      }
    }
    const gfile = join(dataDir(), 'groups.json')
    if (existsSync(gfile)) {
      try {
        this.groups = JSON.parse(readFileSync(gfile, 'utf8'))
      } catch {
        this.groups = []
      }
    }
    for (const f of readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue
      const id = f.slice(0, -5)
      if (!this.sessions.has(id)) continue
      try {
        this.blocks.set(id, JSON.parse(readFileSync(join(this.dir, f), 'utf8')))
      } catch {
        this.blocks.set(id, [])
      }
    }
  }

  list(): Session[] {
    return [...this.sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id)
  }

  upsert(session: Session): void {
    this.sessions.set(session.id, session)
    this.scheduleFlush('__index__')
  }

  remove(id: string): void {
    this.sessions.delete(id)
    this.blocks.delete(id)
    const f = join(this.dir, `${id}.json`)
    if (existsSync(f)) rmSync(f)
    this.scheduleFlush('__index__')
  }

  listGroups(): Group[] {
    return [...this.groups].sort((a, b) => a.order - b.order)
  }

  setGroups(groups: Group[]): void {
    this.groups = groups
    this.scheduleFlush('__groups__')
  }

  getBlocks(id: string): Block[] {
    return this.blocks.get(id) ?? []
  }

  setBlocks(id: string, blocks: Block[]): void {
    this.blocks.set(id, blocks)
    this.scheduleFlush(id)
  }

  private scheduleFlush(key: string): void {
    this.dirty.add(key)
    if (this.timer) return
    this.timer = setTimeout(() => this.flush(), 300)
  }

  flush(): void {
    this.timer = null
    for (const key of this.dirty) {
      if (key === '__groups__') {
        writeFileSync(join(dataDir(), 'groups.json'), JSON.stringify(this.groups, null, 2))
      } else if (key === '__index__') {
        writeFileSync(join(dataDir(), 'sessions.json'), JSON.stringify(this.list(), null, 2))
      } else if (this.blocks.has(key)) {
        writeFileSync(join(this.dir, `${key}.json`), JSON.stringify(this.blocks.get(key)))
      }
    }
    this.dirty.clear()
  }
}
