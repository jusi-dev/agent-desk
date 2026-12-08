import { useState } from 'react'
import { Check, Copy, FolderOpen, Palette, Pencil, Plus, Trash2, X } from 'lucide-react'
import type { Provider } from '@shared/protocol'
import { useStore } from '../lib/store'
import { AppMark, ProviderLogo } from './icons'
import { ModSwitches } from './ModSwitches'

const req = () => Math.random().toString(36).slice(2)

/**
 * The own designs, like herdr's themes: each one a folder with CSS, mods and images. Pick one, let an agent work
 * on it, keep a copy before trying something new ("Duplizieren"), rename or delete.
 */
export function DesignsDialog() {
  const { look, client, setDialog, isDesktop, httpUrl, token } = useStore()
  const [naming, setNaming] = useState<{ mode: 'new' | 'copy' | 'rename'; slug?: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [modsOpen, setModsOpen] = useState<string | null>(null)
  const designs = look?.designs ?? []
  const shown = look?.enabled ? look.active : null
  const send = client?.send.bind(client)

  const design = (provider: Provider, slug: string) => send?.({ t: 'look.session', req: req(), provider, design: slug })
  const commit = () => {
    if (!naming || !naming.name.trim()) return
    if (naming.mode === 'rename' && naming.slug) send?.({ t: 'design.rename', req: req(), slug: naming.slug, name: naming.name.trim() })
    else send?.({ t: 'design.create', req: req(), name: naming.name.trim(), from: naming.mode === 'copy' ? naming.slug : undefined })
    setNaming(null)
  }

  return (
    <div className="modal-backdrop" onClick={() => setDialog('none')}>
      <div className="modal designs-modal" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 className="grow">Designs</h2>
          <button className="icon" title="Schliessen" onClick={() => setDialog('none')}>
            <X size={16} />
          </button>
        </div>
        <p className="dim small designs-intro">
          Jedes Design ist ein eigener Ordner mit CSS, Mods, Bildern und Dock-Symbol. Ein Agent gestaltet es mit dir; jede Änderung erscheint sofort. Vor einem Experiment
          duplizieren, dann bleibt die alte Fassung erhalten.
        </p>
        <div className="design-grid">
          <div className={`design-card ${!shown ? 'active' : ''}`}>
            <button className="design-thumb standard" onClick={() => send?.({ t: 'look.set', enabled: false })} title="Eingebautes Aussehen verwenden">
              <AppMark size={36} />
            </button>
            <div className="design-name">
              {!shown && <Check size={13} />} Standard
            </div>
            <div className="dim small">Eingebautes Aussehen</div>
          </div>
          {designs.map((d) => (
            <div key={d.slug} className={`design-card ${shown === d.slug ? 'active' : ''}`}>
              <button className="design-thumb" onClick={() => send?.({ t: 'look.set', design: d.slug })} title={shown === d.slug ? 'Aktives Design' : 'Dieses Design verwenden'}>
                {d.preview ? <img src={`${httpUrl}/designs/${encodeURIComponent(token)}/${d.slug}/preview.jpg?v=${d.preview}`} alt="" draggable={false} /> : <Palette size={28} />}
              </button>
              <div className="design-name" title={d.name}>
                {shown === d.slug && <Check size={13} />} {d.name}
              </div>
              {d.mods.length ? (
                <button className="design-mods-toggle small" onClick={() => setModsOpen(modsOpen === d.slug ? null : d.slug)} title="Mods einzeln an- und ausschalten">
                  {d.mods.filter((m) => m.enabled).length} von {d.mods.length} {d.mods.length === 1 ? 'Mod' : 'Mods'} an {modsOpen === d.slug ? '▴' : '▾'}
                </button>
              ) : (
                <div className="dim small">Nur Aussehen</div>
              )}
              {modsOpen === d.slug && (
                <div className="design-mods">
                  <ModSwitches design={d.slug} />
                </div>
              )}
              {deleting === d.slug ? (
                <div className="design-actions confirm-inline">
                  <span className="small">In den Papierkorb?</span>
                  <button className="small danger" onClick={() => (send?.({ t: 'design.delete', req: req(), slug: d.slug }), setDeleting(null))}>
                    Löschen
                  </button>
                  <button className="small ghost" onClick={() => setDeleting(null)}>
                    Nein
                  </button>
                </div>
              ) : (
                <div className="design-actions">
                  <button className="icon tiny" title="Mit Claude gestalten" onClick={() => design('claude', d.slug)}>
                    <ProviderLogo provider="claude" size={14} />
                  </button>
                  <button className="icon tiny" title="Mit Codex gestalten" onClick={() => design('codex', d.slug)}>
                    <ProviderLogo provider="codex" size={14} />
                  </button>
                  <span className="grow" />
                  <button className="icon tiny" title="Duplizieren (als neues Design speichern)" onClick={() => setNaming({ mode: 'copy', slug: d.slug, name: `${d.name} Kopie` })}>
                    <Copy size={14} />
                  </button>
                  <button className="icon tiny" title="Umbenennen" onClick={() => setNaming({ mode: 'rename', slug: d.slug, name: d.name })}>
                    <Pencil size={14} />
                  </button>
                  {isDesktop && (
                    <button className="icon tiny" title="Ordner öffnen" onClick={() => send?.({ t: 'look.reveal', design: d.slug })}>
                      <FolderOpen size={14} />
                    </button>
                  )}
                  <button className="icon tiny" title="Löschen" onClick={() => setDeleting(d.slug)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              )}
            </div>
          ))}
          <button className="design-card new" onClick={() => setNaming({ mode: 'new', name: 'Neues Design' })}>
            <Plus size={22} />
            <span>Neues Design</span>
          </button>
        </div>
        {naming && (
          <form
            className="row design-naming"
            onSubmit={(e) => {
              e.preventDefault()
              commit()
            }}
          >
            <span className="small nowrap">{naming.mode === 'rename' ? 'Neuer Name' : naming.mode === 'copy' ? 'Kopie speichern als' : 'Name'}</span>
            <input className="input grow" value={naming.name} autoFocus onChange={(e) => setNaming({ ...naming, name: e.target.value })} onFocus={(e) => e.target.select()} />
            <button className="primary" type="submit" disabled={!naming.name.trim()}>
              {naming.mode === 'rename' ? 'Umbenennen' : naming.mode === 'copy' ? 'Speichern' : 'Anlegen'}
            </button>
            <button className="ghost" type="button" onClick={() => setNaming(null)}>
              Abbrechen
            </button>
          </form>
        )}
        <div className="modal-actions">
          {look?.active && (
            <label className="check-inline small" title="Auch mit ⌘⇧L">
              <input type="checkbox" checked={look.enabled} onChange={(e) => send?.({ t: 'look.set', enabled: e.target.checked })} />
              Eigenes Design an
            </label>
          )}
          {look?.active && (look.designs.find((d) => d.slug === look.active)?.mods.length ?? 0) > 0 && (
            <label className="check-inline small" title="Hauptschalter für alle Mods; einzeln schaltest du sie an den Designs">
              <input type="checkbox" checked={look.modsEnabled} disabled={!look.enabled} onChange={(e) => send?.({ t: 'look.set', mods: e.target.checked })} />
              Mods ausführen
            </label>
          )}
          <span className="grow" />
          <button className="primary" onClick={() => setDialog('none')}>
            Fertig
          </button>
        </div>
      </div>
    </div>
  )
}
