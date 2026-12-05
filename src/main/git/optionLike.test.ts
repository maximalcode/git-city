import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpResult } from '../../shared/types'

/**
 * #225: every direct op that puts a renderer-supplied name where git reads
 * options refuses a dash-leading one before git is spawned, and a normal name
 * reaches git exactly as before. exec is mocked, so "not spawned" is literal.
 */

const { runGit, runGitResult, runGitBuffer } = vi.hoisted(() => ({
  runGit: vi.fn(),
  runGitResult: vi.fn(),
  runGitBuffer: vi.fn()
}))

vi.mock('./exec', () => ({ runGit, runGitResult, runGitBuffer }))

import { cherryPick, rebaseOnto } from './advanced'
import { createBranch, deleteBranch, switchBranch } from './branches'
import { getFileDiff } from './diff'
import { blameFile } from './history'
import { imageDiff } from './images'
import { mergeBranch } from './merge'
import { recoverToBranch, resetTo } from './reflog'
import { FriendlyError } from './result'
import { commitDetail, searchCommits } from './search'
import { createTag, deleteTag } from './tags'
import { addWorktree, removeWorktree } from './worktrees'

const REPO = '/repo'
const spawned = (): number =>
  runGit.mock.calls.length + runGitResult.mock.calls.length + runGitBuffer.mock.calls.length
const argvs = (): string[][] => runGitResult.mock.calls.map((c) => c[1] as string[])

beforeEach(() => {
  vi.clearAllMocks()
  runGitResult.mockResolvedValue({ code: 0, stdout: '', stderr: '' })
  runGit.mockResolvedValue('')
  runGitBuffer.mockResolvedValue(null)
})

interface WriteCase {
  op: string
  refused: () => Promise<OpResult>
  normal: () => Promise<OpResult>
  /** the argv the normal call must still produce */
  argv: string[]
}

const writes: WriteCase[] = [
  {
    op: 'createBranch',
    refused: () => createBranch(REPO, '--force', false),
    normal: () => createBranch(REPO, 'feature/x', false),
    argv: ['branch', 'feature/x']
  },
  {
    op: 'createBranch (and switch)',
    refused: () => createBranch(REPO, '-f', true),
    normal: () => createBranch(REPO, 'feature/x', true),
    argv: ['switch', '-c', 'feature/x']
  },
  {
    op: 'deleteBranch',
    refused: () => deleteBranch(REPO, '-D', false),
    normal: () => deleteBranch(REPO, 'old', false),
    argv: ['branch', '-d', 'old']
  },
  {
    op: 'switchBranch',
    refused: () => switchBranch(REPO, '--detach'),
    normal: () => switchBranch(REPO, 'main'),
    argv: ['switch', 'main']
  },
  {
    op: 'createTag (name)',
    refused: () => createTag(REPO, '-d', 'victim'),
    normal: () => createTag(REPO, 'v1.0', 'abc123'),
    argv: ['tag', 'v1.0', 'abc123']
  },
  {
    op: 'createTag (ref)',
    refused: () => createTag(REPO, 'v1.0', '--contains'),
    normal: () => createTag(REPO, 'v1.0'),
    argv: ['tag', 'v1.0']
  },
  {
    op: 'deleteTag',
    refused: () => deleteTag(REPO, '--list'),
    normal: () => deleteTag(REPO, 'v1.0'),
    argv: ['tag', '-d', 'v1.0']
  },
  {
    op: 'resetTo',
    refused: () => resetTo(REPO, '--hard', 'keep'),
    normal: () => resetTo(REPO, 'HEAD@{1}', 'keep'),
    argv: ['reset', '--keep', 'HEAD@{1}', '--']
  },
  {
    op: 'recoverToBranch (name)',
    refused: () => recoverToBranch(REPO, '-D', 'abc123'),
    normal: () => recoverToBranch(REPO, 'rescue', 'abc123'),
    argv: ['branch', 'rescue', 'abc123']
  },
  {
    op: 'recoverToBranch (ref)',
    refused: () => recoverToBranch(REPO, 'rescue', '-f'),
    normal: () => recoverToBranch(REPO, 'rescue', 'HEAD@{2}'),
    argv: ['branch', 'rescue', 'HEAD@{2}']
  },
  {
    op: 'mergeBranch',
    refused: () => mergeBranch(REPO, '--squash'),
    normal: () => mergeBranch(REPO, 'feature/x'),
    argv: ['merge', '--no-edit', 'feature/x']
  },
  {
    op: 'cherryPick',
    refused: () => cherryPick(REPO, '--quit'),
    normal: () => cherryPick(REPO, 'abc123'),
    argv: ['cherry-pick', 'abc123']
  },
  {
    op: 'rebaseOnto',
    refused: () => rebaseOnto(REPO, '--exec=touch x'),
    normal: () => rebaseOnto(REPO, 'main'),
    argv: ['rebase', 'main']
  },
  {
    op: 'addWorktree (ref)',
    refused: () => addWorktree(REPO, '/tmp/wt', '--detach'),
    normal: () => addWorktree(REPO, '/tmp/wt', 'feature/x'),
    argv: ['worktree', 'add', '--', '/tmp/wt', 'feature/x']
  }
]

describe('direct write ops refuse a dash-leading name (#225)', () => {
  it.each(writes)('$op: refused without spawning git', async ({ refused }) => {
    const res = await refused()
    expect(res.ok).toBe(false)
    expect(res.friendly).toBe(true)
    expect(res.message).toMatch(/starts with "-"/)
    expect(spawned()).toBe(0)
  })

  it.each(writes)('$op: a normal name reaches git as before', async ({ normal, argv }) => {
    const res = await normal()
    expect(res.ok).toBe(true)
    expect(argvs()).toContainEqual(argv)
  })

  it('switchBranch: a remote ref whose short name starts with "-" is refused', async () => {
    runGitResult.mockImplementation(async (_repo: string, args: string[]) => ({
      code: args.includes('refs/remotes/origin/-x') ? 0 : 1,
      stdout: '',
      stderr: ''
    }))
    const res = await switchBranch(REPO, 'origin/-x')
    expect(res.ok).toBe(false)
    expect(argvs().some((a) => a[0] === 'switch')).toBe(false)
  })

  it('switchBranch: a remote ref still creates its tracking branch', async () => {
    runGitResult.mockImplementation(async (_repo: string, args: string[]) => ({
      code: args.includes('refs/heads/origin/feature') ? 1 : 0,
      stdout: '',
      stderr: ''
    }))
    expect((await switchBranch(REPO, 'origin/feature')).ok).toBe(true)
    expect(argvs()).toContainEqual(['switch', '-c', 'feature', '--track', 'origin/feature'])
  })
})

describe('worktree paths go after -- (#225)', () => {
  it('addWorktree: a folder named "-x" is a path, not refused', async () => {
    expect((await addWorktree(REPO, '-x', 'main')).ok).toBe(true)
    expect(argvs()).toContainEqual(['worktree', 'add', '--', '-x', 'main'])
  })

  it('removeWorktree: the path follows --, with or without --force', async () => {
    await removeWorktree(REPO, '-x', false)
    await removeWorktree(REPO, '/tmp/wt', true)
    expect(argvs()).toEqual([
      ['worktree', 'remove', '--', '-x'],
      ['worktree', 'remove', '--force', '--', '/tmp/wt']
    ])
  })
})

interface ReadCase {
  op: string
  refused: () => Promise<unknown>
  normal: () => Promise<unknown>
  /** an argument the normal call must still pass to git */
  passes: string
}

const reads: ReadCase[] = [
  {
    op: 'getFileDiff (rev)',
    refused: () => getFileDiff(REPO, 'a.txt', { rev: '--output=/tmp/x' }),
    normal: () => getFileDiff(REPO, 'a.txt', { rev: 'abc123' }),
    passes: 'abc123'
  },
  {
    op: 'blameFile (rev)',
    refused: () => blameFile(REPO, 'a.txt', '--contents=/etc/passwd'),
    normal: () => blameFile(REPO, 'a.txt', 'abc123'),
    passes: 'abc123'
  },
  {
    op: 'commitDetail',
    refused: () => commitDetail(REPO, '--output=/tmp/x'),
    normal: () => commitDetail(REPO, 'abc123'),
    passes: 'abc123'
  }
]

describe('read-only ops refuse a dash-leading revision (#225)', () => {
  it.each(reads)('$op: throws a FriendlyError without spawning git', async ({ refused }) => {
    await expect(refused()).rejects.toBeInstanceOf(FriendlyError)
    expect(spawned()).toBe(0)
  })

  it.each(reads)('$op: a normal revision reaches git as before', async ({ normal, passes }) => {
    await normal()
    const all = [...runGit.mock.calls, ...runGitResult.mock.calls].map((c) => c[1] as string[])
    expect(all.some((a) => a.includes(passes))).toBe(true)
  })

  it('imageDiff (rev): refused without spawning; a normal rev reads both sides', async () => {
    await expect(imageDiff(REPO, 'a.png', '-x')).rejects.toBeInstanceOf(FriendlyError)
    expect(spawned()).toBe(0)
    await imageDiff(REPO, 'a.png', 'abc123')
    expect(runGitBuffer.mock.calls.map((c) => c[1])).toEqual([
      ['show', 'abc123~1:a.png'],
      ['show', 'abc123:a.png']
    ])
  })

  it('searchCommits (hash scope): a dash-leading query never reaches git show', async () => {
    await searchCommits(REPO, '--output=/tmp/x', 'hash')
    expect(argvs().some((a) => a.includes('show'))).toBe(false)
    // it still searches messages, where the query is the value of --grep=
    expect(argvs().some((a) => a.includes('--grep=--output=/tmp/x'))).toBe(true)
  })

  it('searchCommits (hash scope): a normal hash is still looked up with git show', async () => {
    await searchCommits(REPO, 'abc1234', 'hash')
    expect(argvs()[0]).toContain('show')
    expect(argvs()[0]).toContain('abc1234')
  })
})
