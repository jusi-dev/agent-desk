import { useEffect, useState } from 'react'
import { AlertCircle, Check, CircleDot, ExternalLink, GitPullRequest, Loader2, RefreshCw, Upload } from 'lucide-react'
import type { Provider, Session } from '@shared/protocol'
import { useStore } from '../lib/store'
import { ProviderLogo } from './icons'

function Checks({ c }: { c?: string }) {
  if (!c || c === 'none') return null
  return <span className={`checks ${c}`}>{c === 'success' ? <Check size={12} /> : c === 'failure' ? <AlertCircle size={12} /> : <Loader2 size={12} className="spin" />} {c === 'success' ? 'Checks ok' : c === 'failure' ? 'Checks fehlgeschlagen' : 'Checks laufen'}</span>
}

export function GitHubPanel({ session }: { session: Session }) {
  const { client, github, githubResult } = useStore()
  const info = github[session.id]
  const [provider, setProvider] = useState<Provider>(session.provider)
  const [busy, setBusy] = useState<string | null>(null)
  const refresh = () => client?.send({ t: 'github.info', sessionId: session.id })
  useEffect(() => {
    refresh()
  }, [client, session.id, session.cwd])
  useEffect(() => {
    if (githubResult?.sessionId === session.id) setBusy(null)
  }, [githubResult, session.id])
  const act = (action: 'push' | 'pr.create') => {
    setBusy(action)
    client?.send({ t: 'github.action', sessionId: session.id, action })
  }
  const fromIssue = (number: number) => {
    setBusy(`issue-${number}`)
    client?.send({ t: 'github.action', sessionId: session.id, action: 'session.fromIssue', number, provider, useWorktree: true, req: `issue-${number}` })
  }

  if (!info) return <div className="dim pad center"><Loader2 size={16} className="spin" /> Lade GitHub-Daten…</div>
  return (
    <div className="gh">
      <div className="gh-head">
        <div className="grow">
          <div className="gh-repo">
            {info.repoUrl ? <a href={info.repoUrl} target="_blank" rel="noreferrer">{info.repo}</a> : <span className="dim">{info.error ?? 'Kein Repository'}</span>}
          </div>
          <div className="dim small">
            Branch <code>{info.branch || '–'}</code>
            {info.ahead !== undefined ? ` · ${info.ahead} Commit(s) nicht gepusht` : info.branch ? ' · kein Upstream' : ''}
            {info.dirty ? ` · ${info.dirty} uncommittete Datei(en)` : ''}
          </div>
        </div>
        <button className="icon" title="Aktualisieren" onClick={refresh}>
          <RefreshCw size={14} />
        </button>
      </div>
      {info.error && info.repo && <div className="sys warn">{info.error}</div>}
      {githubResult?.sessionId === session.id && (
        <div className={`sys ${githubResult.ok ? 'info' : 'error'}`}>
          {githubResult.message}
          {githubResult.url && (
            <>
              {' '}
              <a href={githubResult.url} target="_blank" rel="noreferrer">
                {githubResult.url}
              </a>
            </>
          )}
        </div>
      )}
      {info.repo && (
        <section className="gh-section">
          <h3>Aktueller Branch</h3>
          {info.currentPr ? (
            <div className="gh-row">
              <GitPullRequest size={14} />
              <a href={info.currentPr.url} target="_blank" rel="noreferrer" className="grow">
                #{info.currentPr.number} {info.currentPr.title}
              </a>
              <Checks c={info.currentPr.checks} />
              {info.currentPr.isDraft && <span className="chip">Draft</span>}
            </div>
          ) : (
            <div className="dim small">Kein Pull Request für diesen Branch.</div>
          )}
          <div className="row gap">
            <button className="small with-icon" disabled={!!busy || !info.branch} onClick={() => act('push')}>
              {busy === 'push' ? <Loader2 size={13} className="spin" /> : <Upload size={13} />} Pushen
            </button>
            {!info.currentPr && info.branch && info.branch !== info.defaultBranch && (
              <button className="primary small with-icon" disabled={!!busy} onClick={() => act('pr.create')}>
                {busy === 'pr.create' ? <Loader2 size={13} className="spin" /> : <GitPullRequest size={13} />} Pull Request erstellen
              </button>
            )}
          </div>
        </section>
      )}
      {info.prs.length > 0 && (
        <section className="gh-section">
          <h3>Offene Pull Requests ({info.prs.length})</h3>
          {info.prs.map((p) => (
            <div key={p.number} className="gh-row">
              <GitPullRequest size={14} />
              <a href={p.url} target="_blank" rel="noreferrer" className="grow">
                #{p.number} {p.title} <span className="dim small">{p.headRefName}</span>
              </a>
              <Checks c={p.checks} />
              {p.isDraft && <span className="chip">Draft</span>}
            </div>
          ))}
        </section>
      )}
      {info.repo && (
        <section className="gh-section">
          <div className="row">
            <h3 className="grow">Offene Issues ({info.issues.length})</h3>
            <span className="dim small">Session starten mit</span>
            <div className="seg">
              {(['claude', 'codex'] as const).map((p) => (
                <button key={p} className={provider === p ? 'active' : ''} onClick={() => setProvider(p)}>
                  <ProviderLogo provider={p} size={12} tone="mono" />
                </button>
              ))}
            </div>
          </div>
          {info.issues.length === 0 && <div className="dim small">Keine offenen Issues.</div>}
          {info.issues.map((i) => (
            <div key={i.number} className="gh-row">
              <CircleDot size={14} />
              <a href={i.url} target="_blank" rel="noreferrer" className="grow">
                #{i.number} {i.title}
                {i.labels.map((l) => (
                  <span key={l} className="chip">
                    {l}
                  </span>
                ))}
              </a>
              <button className="small" disabled={!!busy} onClick={() => fromIssue(i.number)} title="Neue Session mit Worktree, Issue-Text als erster Prompt">
                {busy === `issue-${i.number}` ? <Loader2 size={12} className="spin" /> : <ExternalLink size={12} />} Session
              </button>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
