import { useEffect } from 'react'
import { ChevronDown } from 'lucide-react'
import type { Provider } from '@shared/protocol'
import { useStore } from '../lib/store'

/** Compact model + effort selectors. Empty value means "provider default". */
export function ModelPicker({
  provider,
  model,
  effort,
  onChange,
  compact
}: {
  provider: Provider
  model?: string
  effort?: string
  onChange: (patch: { model?: string; effort?: string }) => void
  compact?: boolean
}) {
  const { client, models } = useStore()
  useEffect(() => {
    if (!models) client?.send({ t: 'models.list' })
  }, [client, models])

  const list = models?.[provider] ?? []
  const current = list.find((m) => m.id === (model ?? '')) ?? list.find((m) => m.isDefault)
  const efforts = current?.efforts ?? []
  const unknownModel = model && !list.some((m) => m.id === model)

  return (
    <span className={`picker ${compact ? 'compact' : ''}`}>
      <label className="select">
        <select value={model ?? ''} onChange={(e) => onChange({ model: e.target.value, effort: '' })} title="Modell">
          {unknownModel && <option value={model}>{model}</option>}
          {list.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
          {list.length === 0 && <option value="">Standard</option>}
        </select>
        <ChevronDown size={12} />
      </label>
      {efforts.length > 0 && (
        <label className="select">
          <select value={effort ?? ''} onChange={(e) => onChange({ effort: e.target.value })} title="Reasoning-Aufwand">
            <option value="">Effort: Standard{current?.defaultEffort ? ` (${current.defaultEffort})` : ''}</option>
            {efforts.map((e) => (
              <option key={e} value={e}>
                Effort: {e}
              </option>
            ))}
          </select>
          <ChevronDown size={12} />
        </label>
      )}
    </span>
  )
}
