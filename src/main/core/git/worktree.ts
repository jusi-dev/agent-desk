import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import type { DiffFile } from '@shared/protocol'

const exec = promisify(execFile)

export async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 })
  return stdout
}

export async function isGitRepo(path: string): Promise<boolean> {
  try {
    const out = await git(path, ['rev-parse', '--is-inside-work-tree'])
    return out.trim() === 'true'
  } catch {
    return false
  }
}

export function worktreeRoot(): string {
  const dir = join(homedir(), '.agent-desk', 'worktrees')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'session'
  )
}

/** Creates a new branch + worktree for a session, based on the repo's current HEAD. */
export async function createWorktree(
  repoPath: string,
  title: string
): Promise<{ path: string; branch: string }> {
  const repoName = basename(repoPath)
  const base = slugify(title)
  let name = base
  let n = 1
  let path = join(worktreeRoot(), repoName, name)
  while (existsSync(path)) {
    n += 1
    name = `${base}-${n}`
    path = join(worktreeRoot(), repoName, name)
  }
  mkdirSync(join(worktreeRoot(), repoName), { recursive: true })
  const branch = `agent-desk/${name}`
  await git(repoPath, ['worktree', 'add', '-b', branch, path, 'HEAD'])
  return { path, branch }
}

export async function removeWorktree(repoPath: string, wtPath: string, branch: string): Promise<void> {
  try {
    await git(repoPath, ['worktree', 'remove', '--force', wtPath])
  } catch (e) {
    console.warn('worktree remove failed', e)
  }
  try {
    await git(repoPath, ['branch', '-D', branch])
  } catch {
    /* branch may be merged/deleted already */
  }
}

function countDiff(diff: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) additions++
    else if (line.startsWith('-')) deletions++
  }
  return { additions, deletions }
}

/** Working-tree changes relative to HEAD, including untracked files. */
export async function collectDiff(cwd: string): Promise<DiffFile[]> {
  const files: DiffFile[] = []
  const status = await git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  const entries = status.split('\0').filter(Boolean)
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const xy = entry.slice(0, 2)
    let path = entry.slice(3)
    let renamedFrom: string | undefined
    if (xy[0] === 'R' || xy[0] === 'C') {
      renamedFrom = entries[++i]
    }
    let kind: DiffFile['status'] = 'modified'
    if (xy === '??') kind = 'untracked'
    else if (xy.includes('A')) kind = 'added'
    else if (xy.includes('D')) kind = 'deleted'
    else if (xy[0] === 'R') kind = 'renamed'

    let diff = ''
    try {
      if (kind === 'untracked') {
        const full = join(cwd, path)
        let content = ''
        try {
          content = readFileSync(full, 'utf8')
        } catch {
          content = ''
        }
        if (content.includes('\0')) {
          diff = `Binary file ${path}`
        } else {
          const lines = content.split('\n')
          if (lines[lines.length - 1] === '') lines.pop()
          diff = [
            `--- /dev/null`,
            `+++ b/${path}`,
            `@@ -0,0 +1,${lines.length} @@`,
            ...lines.map((l) => `+${l}`)
          ].join('\n')
        }
      } else {
        diff = await git(cwd, ['diff', 'HEAD', '--', path, ...(renamedFrom ? [renamedFrom] : [])])
      }
    } catch (e) {
      diff = `(diff unavailable: ${(e as Error).message})`
    }
    if (renamedFrom) path = `${renamedFrom} → ${path}`
    files.push({ path, status: kind, diff, ...countDiff(diff) })
  }
  return files
}
