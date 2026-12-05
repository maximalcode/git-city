import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import type { OpResult, RebaseEntry } from '../../shared/types'
import { runGit, runGitResult } from './exec'
import { nothingToDo } from './result'
import { prepareRebasePlan } from '../../shared/rebasePlan'
import { gitOp } from './gitOp'

/**
 * Load the last `count` first-parent commits of HEAD for the interactive-rebase
 * editor (newest first), plus the base they sit on. `base` is null when the
 * range reaches the root commit (caller rebases with --root).
 */
export async function getRebaseTodo(
  repoPath: string,
  count: number
): Promise<{ entries: RebaseEntry[]; base: string | null; hasMerges: boolean }> {
  const raw = await runGit(repoPath, [
    '-c',
    'core.quotepath=false',
    'log',
    '--first-parent',
    `--max-count=${count}`,
    '--format=%H%x09%P%x09%s',
    'HEAD'
  ])
  const entries: RebaseEntry[] = []
  let hasMerges = false
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    const [hash, parents, ...subject] = line.split('\t')
    if ((parents ?? '').split(' ').filter(Boolean).length > 1) hasMerges = true
    entries.push({ hash, shortHash: hash.slice(0, 7), subject: subject.join('\t'), action: 'pick' })
  }

  let base: string | null = null
  if (entries.length > 0) {
    const oldest = entries[entries.length - 1].hash
    const parent = await runGitResult(repoPath, ['rev-parse', '--verify', '--quiet', `${oldest}^`])
    base = parent.code === 0 ? parent.stdout.trim() : null
  }
  return { entries, base, hasMerges }
}

/**
 * Quote a path for the POSIX `sh` git runs editor commands through (git's
 * bundled sh on Windows too). Single quotes make every character literal —
 * spaces, `"`, `$`, backticks — and an embedded `'` becomes `'\''`.
 * Backslashes become forward slashes so Windows paths reach git's MSYS `cp`
 * in the form it reads reliably.
 */
export function shellQuotePath(path: string): string {
  return `'${path.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`
}

/**
 * Run a non-interactive `git rebase -i` by feeding it a prepared todo file.
 * The sequence editor is set to `cp '<ourTodo>'`; git appends its own todo
 * path, so cp overwrites it with ours — no node helper, no shell scripting.
 * `entries` arrive newest-first (display order) and are reversed to the
 * oldest-first order git's todo expects.
 *
 * The todo lives in a fresh `mkdtemp` directory (0700 on POSIX) and is created
 * exclusively, so another user can neither predict nor pre-create the path.
 * The directory is removed afterwards, whether the rebase succeeds or fails.
 *
 * `reword` is intentionally unsupported (needs per-commit message editing);
 * `squash` uses git's default combined message (GIT_EDITOR=true).
 */
export async function runInteractiveRebase(
  repoPath: string,
  base: string | null,
  entries: RebaseEntry[]
): Promise<OpResult> {
  const prepared = prepareRebasePlan({ base, entries })
  if (!prepared.ok) return nothingToDo(prepared.message)
  const todoDir = await mkdtemp(join(tmpdir(), 'gitcity-rebase-'))
  try {
    const todoFile = join(todoDir, 'git-rebase-todo')
    await writeFile(todoFile, prepared.todo, { encoding: 'utf8', flag: 'wx' })
    const env = { GIT_SEQUENCE_EDITOR: `cp ${shellQuotePath(todoFile)}`, GIT_EDITOR: 'true' }
    return await gitOp(repoPath, prepared.command, { conflicts: true, env })
  } finally {
    await rm(todoDir, { recursive: true, force: true }).catch(() => {})
  }
}
