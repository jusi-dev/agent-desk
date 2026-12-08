import { useStore } from '../lib/store'
import { useModStatus } from '../lib/mods'

/** One switch per mod of a design; the file stays when a mod is off. Errors only show for the loaded design. */
export function ModSwitches({ design, className }: { design: string; className?: string }) {
  const { look, client } = useStore()
  const status = useModStatus()
  const d = look?.designs.find((x) => x.slug === design)
  if (!d?.mods.length) return null
  const loaded = look?.active === design && look.enabled && look.modsEnabled
  return (
    <>
      {d.mods.map((m) => {
        const errors = loaded ? status.errors.filter((e) => e.mod === m.file) : []
        return (
          <label key={m.file} className={`menu-check ${className ?? ''}`} title={[m.summary, ...errors.map((e) => `Fehler: ${e.message}`)].filter(Boolean).join('\n') || m.file}>
            <input type="checkbox" checked={m.enabled} onChange={(e) => client?.send({ t: 'mod.set', design, file: m.file, enabled: e.target.checked })} />
            <span className="grow mod-label">
              <span className="ellipsis">{m.file.replace(/\.m?js$/, '')}</span>
              {m.summary && <span className="dim small ellipsis">{m.summary}</span>}
            </span>
            {errors.length > 0 && <span className="small danger-text">Fehler</span>}
          </label>
        )
      })}
    </>
  )
}
