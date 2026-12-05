import { spawn } from 'child_process'
import { existsSync } from 'fs'
import { createInterface } from 'readline'
import { FriendlyError } from './result'
import { permissionMessage } from './openErrors'

/**
 * Shared git process runners.
 *
 * A GUI app launched from Finder or the Dock inherits launchd's PATH —
 * `/usr/bin:/bin:/usr/sbin:/sbin` — not the one from your shell profile. git
 * lives at /usr/bin/git and survives that; almost nothing installed by a
 * package manager does. So `gh`, installed by Homebrew into /opt/homebrew/bin,
 * is invisible to the packaged app while `gh auth status` works perfectly in
 * the user's terminal — and we then tell them to install the thing they have
 * already installed.
 *
 * Appended, never prepended: a binary the user has deliberately put earlier on
 * their own PATH still wins.
 */
const EXTRA_BIN_DIRS =
  process.platform === 'win32'
    ? []
    : ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/snap/bin']

export function searchPath(): string {
  const current = process.env.PATH ?? ''
  // Augment a PATH; never invent one. An empty PATH is a deliberate statement —
  // it is how the missing-git tests say "nothing is reachable" — and quietly
  // handing it four directories back would answer a question nobody asked.
  if (current === '') return ''
  const have = new Set(current.split(':').filter(Boolean))
  const home = process.env.HOME
  const candidates = home ? [...EXTRA_BIN_DIRS, `${home}/.local/bin`] : EXTRA_BIN_DIRS
  // only real directories: a bogus entry is just something for every exec to stat
  const extra = candidates.filter((d) => !have.has(d) && existsSync(d))
  return extra.length === 0 ? current : [current, ...extra].join(':')
}

/**
 * Shared git process runners. Every git child process gets:
 * - GIT_TERMINAL_PROMPT=0  → missing credentials fail fast instead of hanging
 *   (the GUI has no terminal to answer a prompt anyway)
 * - GIT_EDITOR=true        → merge/rebase/cherry-pick --continue never open an editor
 */
export const GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_EDITOR: 'true',
  GIT_SEQUENCE_EDITOR: 'true',
  PATH: searchPath()
}

export interface GitResult {
  code: number
  stdout: string
  stderr: string
}

/**
 * Turn a failed spawn into something worth showing, or null to pass the raw
 * error along.
 *
 * Every git call goes through a spawn, so a machine without git on PATH fails
 * with a bare `spawn git ENOENT` — which reaches the user as either a generic
 * "could not load" or that raw string, neither of which says what to do. The
 * packaged app is the case that matters: installing the .exe or .dmg does not
 * install git.
 *
 * The same errno covers three different situations, and they need three
 * different sentences: no git, no folder, and no permission.
 */
export function spawnFailure(err: unknown, cwd?: string): FriendlyError | null {
  const code = (err as NodeJS.ErrnoException)?.code

  // A folder git could see but we cannot enter. Reported as "not a git
  // repository" before, which sent the user to look in entirely the wrong
  // place (#25).
  if (code === 'EACCES' || code === 'EPERM') {
    return new FriendlyError(permissionMessage(cwd ?? 'that folder'))
  }

  if (code !== 'ENOENT') return null
  // spawn reports ENOENT for a missing *cwd* as well as a missing binary, so a
  // repo folder that was renamed, deleted or unmounted since it was opened used
  // to send the user off to install the git they already have.
  if (cwd !== undefined && !existsSync(cwd)) {
    return new FriendlyError(
      `That folder is no longer there: ${cwd}. It may have been moved, renamed, or be on a drive that is not mounted.`
    )
  }
  return new FriendlyError(
    'Git is not installed, or not on your PATH. Install it from git-scm.com, then restart Git City.'
  )
}

/** Run git and always resolve with the exit code + streams; never throws on nonzero exit. */
export function runGitResult(
  cwd: string,
  args: string[],
  opts?: { signal?: AbortSignal; env?: Record<string, string>; input?: string }
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const stdin: 'pipe' | 'ignore' = opts?.input !== undefined ? 'pipe' : 'ignore'
    const child = spawn('git', args, {
      cwd,
      stdio: [stdin, 'pipe', 'pipe'],
      env: opts?.env ? { ...GIT_ENV, ...opts.env } : GIT_ENV,
      signal: opts?.signal
    })
    let stdout = ''
    let stderr = ''
    if (opts?.input !== undefined && child.stdin) {
      child.stdin.on('error', () => {}) // ignore EPIPE if git rejects before reading
      child.stdin.write(opts.input)
      child.stdin.end()
    }
    child.stdout!.on('data', (d) => (stdout += d))
    child.stderr!.on('data', (d) => (stderr += d))
    child.on('error', (err) => {
      // AbortSignal fires 'error' with ABORT_ERR; surface as a normal failed result
      if ((err as NodeJS.ErrnoException).code === 'ABORT_ERR') {
        resolve({ code: -1, stdout, stderr: stderr || 'Operation cancelled.' })
      } else {
        reject(spawnFailure(err, cwd) ?? err)
      }
    })
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
  })
}

/** Run git and return stdout; throws with git's stderr on failure. */
export async function runGit(cwd: string, args: string[]): Promise<string> {
  const res = await runGitResult(cwd, args)
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `git ${args.join(' ')} exited with ${res.code}`)
  }
  return res.stdout
}

/**
 * Run git and return raw stdout bytes (never string-decoded) — for binary
 * content like image blobs. Resolves null on a nonzero exit (e.g. the path
 * doesn't exist at that ref) instead of throwing. Caps output to avoid loading
 * a huge binary into memory.
 */
export type GitBufferResult =
  { kind: 'ok'; bytes: Buffer } | { kind: 'too-large' } | { kind: 'unavailable' }

/** Run git with a hard stdout cap while preserving limit failures. */
export function runGitBufferBounded(
  cwd: string,
  args: string[],
  maxBytes = 12 * 1024 * 1024
): Promise<GitBufferResult> {
  return new Promise((resolve) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: GIT_ENV })
    const chunks: Buffer[] = []
    let total = 0
    let over = false
    child.stdout.on('data', (d: Buffer) => {
      total += d.length
      if (total > maxBytes) {
        over = true
        child.kill()
        return
      }
      chunks.push(d)
    })
    child.stderr.on('data', () => {}) // discard; a failure just means "no blob"
    child.on('error', () => resolve({ kind: 'unavailable' }))
    child.on('close', (code) => {
      if (over) resolve({ kind: 'too-large' })
      else if (code !== 0) resolve({ kind: 'unavailable' })
      else resolve({ kind: 'ok', bytes: Buffer.concat(chunks) })
    })
  })
}

export function runGitBuffer(
  cwd: string,
  args: string[],
  maxBytes = 12 * 1024 * 1024
): Promise<Buffer | null> {
  return runGitBufferBounded(cwd, args, maxBytes).then((result) =>
    result.kind === 'ok' ? result.bytes : null
  )
}

/** Stream git stdout line by line (for large outputs like `git log`). */
export function runGitLines(
  cwd: string,
  args: string[],
  onLine: (line: string) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: GIT_ENV })
    let err = ''
    child.stderr.on('data', (d) => (err += d))
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    rl.on('line', onLine)
    child.on('error', (e) => reject(spawnFailure(e, cwd) ?? e))
    child.on('close', (code, signal) => {
      if (code === 0) resolve()
      // A killed process has a null code, which used to print as "exited with
      // null". The signal is the only thing that says what happened, and this
      // text is what lands in the main-process log.
      else reject(new Error(err.trim() || `git ${args.join(' ')} exited with ${code ?? signal}`))
    })
  })
}
