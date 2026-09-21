import { useEffect, useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import type { SavedPrompt } from '@shared/protocol'
import { useStore } from '../lib/store'

/** Reusable prompts; "Einfügen" puts the text into the active session's composer. */
export function PromptsDialog() {
  const { client, setDialog, prompts, activeId, drafts, setDraft } = useStore()
  const [edit, setEdit] = useState<Partial<SavedPrompt> | null>(null)
  useEffect(() => {
    client?.send({ t: 'prompts.list' })
  }, [client])
  const insert = (p: SavedPrompt) => {
    if (!activeId) return
    const cur = drafts[activeId] ?? ''
    setDraft(activeId, cur ? `${cur}\n${p.body}` : p.body)
    setDialog('none')
  }
  const save = () => {
    if (!edit?.title?.trim() || !edit.body?.trim()) return
    client?.send({ t: 'prompts.save', prompt: { id: edit.id, title: edit.title.trim(), body: edit.body } })
    setEdit(null)
  }
  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 className="grow">Prompt-Bibliothek</h2>
          <button className="small with-icon" onClick={() => setEdit({ title: '', body: '' })}>
            <Plus size={13} /> Neu
          </button>
        </div>
        {edit && (
          <div className="prompt-edit">
            <input className="input" placeholder="Titel" value={edit.title ?? ''} onChange={(e) => setEdit({ ...edit, title: e.target.value })} autoFocus />
            <textarea className="input" rows={6} placeholder="Prompt-Text" value={edit.body ?? ''} onChange={(e) => setEdit({ ...edit, body: e.target.value })} />
            <div className="row">
              <button className="primary small" onClick={save}>
                Speichern
              </button>
              <button className="ghost small" onClick={() => setEdit(null)}>
                Abbrechen
              </button>
            </div>
          </div>
        )}
        <div className="stat-list">
          {prompts.length === 0 && !edit && <div className="dim pad center">Noch keine Prompts gespeichert.</div>}
          {prompts.map((p) => (
            <div key={p.id} className="prompt-row">
              <div className="grow">
                <div className="t">{p.title}</div>
                <div className="dim small clamp">{p.body}</div>
              </div>
              <button className="small primary" disabled={!activeId} title={activeId ? 'In Eingabefeld einfügen' : 'Zuerst eine Session öffnen'} onClick={() => insert(p)}>
                Einfügen
              </button>
              <button className="icon tiny" onClick={() => setEdit(p)}>
                <Pencil size={13} />
              </button>
              <button className="icon tiny" onClick={() => window.confirm(`„${p.title}“ löschen?`) && client?.send({ t: 'prompts.delete', id: p.id })}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
        <div className="modal-actions">
          <button className="primary" onClick={() => setDialog('none')}>
            Schliessen
          </button>
        </div>
      </div>
    </div>
  )
}
