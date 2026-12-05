import { lstat, realpath } from 'fs/promises'
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'path'
import type { OpResult } from '../../shared/types'
import { FriendlyError } from './result'

/**
 * Containment for renderer-supplied paths that the main process hands to the
 * filesystem itself — reads, writes, opening in an editor — rather than to git
 * after `--` (git refuses a pathspec outside the repository on its own). The
 * renderer is the app's own code, so this is hardening, not a known exploit
 * (#232). One check, shared by every such call site, open-in-editor included.
 */

/** True when `child` is `root` itself or somewhere beneath it. */
function within(root: string, child: string): boolean {
  const rel = relative(root, child)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}

/**
 * The pure, lexical half: the absolute path `rel` names inside `repoPath`, or
 * null when it is not a plain relative path that stays inside. Refuses absolute
 * paths in either platform's spelling (`/x`, `C:\x`, `C:x`, `\\server\share`),
 * any `..` segment whichever separator it uses, and NUL bytes — the same answer
 * on every OS, so a Windows-shaped value is refused on a Mac too.
 */
export function lexicalRepoPath(repoPath: string, rel: string): string | null {
  if (typeof rel !== 'string' || rel.includes('\0')) return null
  if (posix.isAbsolute(rel) || win32.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return null
  if (rel.split(/[\\/]/).some((seg) => seg === '..')) return null
  const root = resolve(repoPath)
  const abs = resolve(root, rel)
  return within(root, abs) ? abs : null
}

export interface ContainOpts {
  /**
   * Whether the last component is followed when it is a symlink. True for
   * anything that reads or writes the file's content (readFile/writeFile follow
   * links). False where the consumer reads the link itself — `git diff
   * --no-index` shows a symlink's target text, not what it points at.
   */
  followLink?: boolean
}

/**
 * The full check: `lexicalRepoPath`, then symlinks. The deepest part of the
 * path that exists is resolved with realpath and must still sit inside the
 * repository's own real path; whatever below it does not exist yet cannot be a
 * link. A dangling symlink is refused when followed, since writing through it
 * would create its target wherever that is.
 *
 * So a symlink inside the repository pointing inside it works as before, and a
 * (possibly tracked) symlink pointing outside is refused: git checks it out as
 * a link and stages it as one, but reading or writing THROUGH it would touch a
 * file outside the repository.
 *
 * Returns the absolute path to use (the lexical one), or null when refused.
 */
export async function containedRepoPath(
  repoPath: string,
  rel: string,
  opts: ContainOpts = {}
): Promise<string | null> {
  const abs = lexicalRepoPath(repoPath, rel)
  if (abs === null) return null
  const follow = opts.followLink ?? true
  // a repository that is not there has nothing inside it to escape through;
  // the op itself will fail on its own terms
  const realRoot = await realpath(repoPath).catch(() => resolve(repoPath))

  // walk up to the deepest component that exists (lstat: a dangling link exists)
  let probe = follow ? abs : dirname(abs)
  const rest: string[] = follow ? [] : [basename(abs)]
  for (;;) {
    try {
      await lstat(probe)
    } catch {
      const parent = dirname(probe)
      if (parent === probe) return null
      rest.unshift(basename(probe))
      probe = parent
      continue
    }
    let real: string
    try {
      real = await realpath(probe)
    } catch {
      // it exists but does not resolve: a dangling or looping symlink
      return null
    }
    return within(realRoot, join(real, ...rest)) ? abs : null
  }
}

function outsideMessage(rel: string): string {
  return `"${rel}" points outside this repository, so Git City will not touch it.`
}

/**
 * containedRepoPath for the ops that answer with an OpResult: the absolute
 * path, or the uniform failure (same shape as optionLikeName's, #225).
 */
export async function repoPathOrRefusal(
  repoPath: string,
  rel: string,
  opts?: ContainOpts
): Promise<{ abs: string } | { refusal: OpResult }> {
  const abs = await containedRepoPath(repoPath, rel, opts)
  if (abs !== null) return { abs }
  return {
    refusal: { ok: false, code: 'unknown', message: outsideMessage(rel), friendly: true }
  }
}

/**
 * containedRepoPath for the read-only ops, which report a failure by throwing:
 * the readOnly IPC wrapper shows a FriendlyError verbatim.
 */
export async function assertInsideRepo(
  repoPath: string,
  rel: string,
  opts?: ContainOpts
): Promise<string> {
  const abs = await containedRepoPath(repoPath, rel, opts)
  if (abs === null) throw new FriendlyError(outsideMessage(rel))
  return abs
}
