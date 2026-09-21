import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { GitHubInfo, GitHubIssue, GitHubPr, Session } from '@shared/protocol'
import { findBin } from './env'
import { git, isGitRepo } from './git/worktree'

const exec = promisify(execFile)

async function gh(cwd: string, args: string[]): Promise<string> {
  const bin = findBin('gh')
  if (!bin) throw new Error('GitHub CLI (gh) nicht gefunden: brew install gh && gh auth login')
  const { stdout } = await exec(bin, args, { cwd, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } })
  return stdout
}

function mapPr(p: Record<string, unknown>): GitHubPr {
  const rollup = (p.statusCheckRollup as Array<{ conclusion?: string; status?: string; state?: string }> | undefined) ?? []
  let checks: GitHubPr['checks'] = rollup.length ? 'success' : 'none'
  for (const c of rollup) {
    const v = (c.conclusion ?? c.state ?? c.status ?? '').toUpperCase()
    if (['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED'].includes(v)) checks = 'failure'
    else if (!['SUCCESS', 'NEUTRAL', 'SKIPPED', 'COMPLETED'].includes(v) && checks !== 'failure') checks = 'pending'
  }
  return {
    number: Number(p.number),
    title: String(p.title ?? ''),
    url: String(p.url ?? ''),
    state: String(p.state ?? ''),
    isDraft: !!p.isDraft,
    headRefName: String(p.headRefName ?? ''),
    author: (p.author as { login?: string } | undefined)?.login,
    checks,
    updatedAt: p.updatedAt ? String(p.updatedAt) : undefined
  }
}

const PR_FIELDS = 'number,title,url,state,isDraft,headRefName,author,statusCheckRollup,updatedAt'

/** Repository, branch, current PR and open PRs/issues for the session's working directory. */
export async function githubInfo(session: Session): Promise<GitHubInfo> {
  const cwd = session.cwd
  const info: GitHubInfo = { sessionId: session.id, prs: [], issues: [] }
  if (!(await isGitRepo(cwd))) return { ...info, error: 'Kein Git-Repository' }
  try {
    info.branch = (await git(cwd, ['branch', '--show-current'])).trim()
    info.dirty = (await git(cwd, ['status', '--porcelain'])).split('\n').filter(Boolean).length
    try {
      info.ahead = Number((await git(cwd, ['rev-list', '--count', '@{upstream}..HEAD'])).trim())
    } catch {
      info.ahead = undefined // no upstream yet
    }
  } catch (e) {
    return { ...info, error: (e as Error).message }
  }
  try {
    const repo = JSON.parse(await gh(cwd, ['repo', 'view', '--json', 'nameWithOwner,url,defaultBranchRef'])) as { nameWithOwner: string; url: string; defaultBranchRef?: { name: string } }
    info.repo = repo.nameWithOwner
    info.repoUrl = repo.url
    info.defaultBranch = repo.defaultBranchRef?.name
  } catch (e) {
    return { ...info, error: `GitHub: ${(e as Error).message.split('\n')[0]}` }
  }
  const [prs, issues, current] = await Promise.all([
    gh(cwd, ['pr', 'list', '--limit', '30', '--json', PR_FIELDS]).then((o) => (JSON.parse(o) as Record<string, unknown>[]).map(mapPr)).catch(() => [] as GitHubPr[]),
    gh(cwd, ['issue', 'list', '--limit', '40', '--json', 'number,title,url,labels,updatedAt'])
      .then((o) => (JSON.parse(o) as Array<{ number: number; title: string; url: string; labels: { name: string }[]; updatedAt: string }>).map((i): GitHubIssue => ({ number: i.number, title: i.title, url: i.url, labels: i.labels.map((l) => l.name), updatedAt: i.updatedAt })))
      .catch(() => [] as GitHubIssue[]),
    info.branch ? gh(cwd, ['pr', 'view', info.branch, '--json', PR_FIELDS]).then((o) => mapPr(JSON.parse(o))).catch(() => undefined) : Promise.resolve(undefined)
  ])
  info.prs = prs
  info.issues = issues
  info.currentPr = current
  return info
}

export async function githubAction(session: Session, action: string, number?: number): Promise<{ message?: string; url?: string; title?: string; body?: string }> {
  const cwd = session.cwd
  switch (action) {
    case 'push': {
      const branch = (await git(cwd, ['branch', '--show-current'])).trim()
      if (!branch) throw new Error('Kein Branch ausgecheckt')
      await git(cwd, ['push', '-u', 'origin', branch])
      return { message: `Branch ${branch} gepusht` }
    }
    case 'pr.create': {
      const branch = (await git(cwd, ['branch', '--show-current'])).trim()
      if (!branch) throw new Error('Kein Branch ausgecheckt')
      await git(cwd, ['push', '-u', 'origin', branch])
      const out = await gh(cwd, ['pr', 'create', '--fill', '--head', branch])
      const url = out.match(/https:\/\/github\.com\/\S+/)?.[0]
      return { message: 'Pull Request erstellt', url }
    }
    case 'issue.read': {
      if (!number) throw new Error('Issue-Nummer fehlt')
      const j = JSON.parse(await gh(cwd, ['issue', 'view', String(number), '--json', 'title,body,url'])) as { title: string; body: string; url: string }
      return j
    }
    default:
      throw new Error(`Unbekannte Aktion ${action}`)
  }
}
