import { ChevronDown } from 'lucide-react'
import { PERMISSION_MODES, type Provider } from '@shared/protocol'

export function PermissionPicker({ provider, value, onChange, compact }: { provider: Provider; value?: string; onChange: (mode: string) => void; compact?: boolean }) {
  const modes = PERMISSION_MODES[provider]
  const current = modes.find((m) => m.id === value) ?? modes[0]
  return (
    <label className={`select ${current.danger ? 'danger' : ''} ${compact ? 'compact' : ''}`} title={current.description}>
      <select value={current.id} onChange={(e) => onChange(e.target.value)}>
        {modes.map((m) => (
          <option key={m.id} value={m.id}>
            {compact ? m.label : `${m.label} – ${m.description}`}
          </option>
        ))}
      </select>
      <ChevronDown size={12} />
    </label>
  )
}
