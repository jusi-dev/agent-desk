import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { git, isGitRepo } from './worktree'

const exec = promisify(execFile)

/**
 * Working-tree snapshots for rewind. The tree (tracked + untracked, minus
 * ignored files) is written through a temporary index into a commit object and
 * pinned under refs/agent-desk/<session>/<block> so gc keeps it. The branch,
 * index and HEAD are never touched.
 */
export async function takeSnapshot(cwd: string, sessionId: string, blockId: string): Promise<string | null> {
  if (!(await isGitRepo(cwd))) return null
  const dir = mkdtempSync(join(tmpdir(), 'agent-desk-idx-'))
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') }
  try {
    await exec('git', ['add', '-A', '--', '.'], { cwd, env, maxBuffer: 64 * 1024 * 1024 })
    const { stdout: tree } = await exec('git', ['write-tree'], { cwd, env })
    const { stdout: commit } = await exec('git', ['commit-tree', tree.trim(), '-m', `agent-desk snapshot ${sessionId}/${blockId}`], {
      cwd,
      env: { ...env, GIT_AUTHOR_NAME: 'Agent Desk', GIT_AUTHOR_EMAIL: 'agent-desk@local', GIT_COMMITTER_NAME: 'Agent Desk', GIT_COMMITTER_EMAIL: 'agent-desk@local' }
    })
    await git(cwd, ['update-ref', `refs/agent-desk/${sessionId}/${blockId}`, commit.trim()])
    return commit.trim()
  } catch (e) {
    console.warn('[snapshot] failed', (e as Error).message)
    return null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Restore the working tree to a snapshot: overwrite changed files, delete files created since. */
export async function restoreSnapshot(cwd: string, commit: string): Promise<{ restored: number; deleted: number }> {
  const inSnapshot = new Set((await git(cwd, ['ls-tree', '-r', '--name-only', '-z', commit])).split('\0').filter(Boolean))
  const now = (await git(cwd, ['ls-files', '-co', '--exclude-standard', '-z'])).split('\0').filter(Boolean)
  const toDelete = now.filter((f) => !inSnapshot.has(f))
  // Files whose content differs from the snapshot (tracked or not).
  const changed = (await git(cwd, ['diff', '--name-only', '-z', commit, '--', '.'])).split('\0').filter(Boolean)
  const untrackedInSnapshot = [...inSnapshot].filter((f) => !now.includes(f)) // deleted since the snapshot
  const restoreList = [...new Set([...changed, ...untrackedInSnapshot])].filter((f) => inSnapshot.has(f))
  if (restoreList.length) {
    for (let i = 0; i < restoreList.length; i += 200) {
      await git(cwd, ['restore', `--source=${commit}`, '--worktree', '--', ...restoreList.slice(i, i + 200)])
    }
  }
  for (let i = 0; i < toDelete.length; i += 200) {
    await exec('rm', ['-f', '--', ...toDelete.slice(i, i + 200)], { cwd })
  }
  return { restored: restoreList.length, deleted: toDelete.length }
}

export async function dropSnapshots(cwd: string, sessionId: string): Promise<void> {
  try {
    const refs = (await git(cwd, ['for-each-ref', '--format=%(refname)', `refs/agent-desk/${sessionId}/`])).split('\n').filter(Boolean)
    for (const r of refs) await git(cwd, ['update-ref', '-d', r])
  } catch {
    /* repo may be gone */
  }
}
