import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GitCityApi, RepoChangeReason, WorkingStatus } from '../../shared/types'
import { setBridge } from './lib/bridge'
import { diffIsCurrent, liveDiffTrigger, statusFingerprint, useStore } from './store'

/**
 * #205: the hunk list and the live diff read file *contents*, but were keyed
 * on the status letters only. Staging one more hunk of a file that is already
 * `MM` leaves every letter as it was, so neither refetched and the next hunk
 * press failed with "This change moved — reopen the file."
 */

/** The same `MM` file every time: what git reports before and after the op. */
function partlyStaged(): WorkingStatus {
  return {
    branch: 'main',
    detachedAt: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    files: [{ path: 'a.ts', index: 'M', worktree: 'M', conflicted: false }],
    opState: 'none',
    stashCount: 0,
    remotes: [],
    headHash: 'fixedhead'
  } as unknown as WorkingStatus
}

function fakeBridge(): { api: GitCityApi; fireRepoChanged: (r: RepoChangeReason[]) => void } {
  let listener: ((r: RepoChangeReason[]) => void) | null = null
  const api = new Proxy(
    {},
    {
      get:
        (_t, prop: string) =>
        (...args: unknown[]): unknown => {
          if (prop === 'onRepoChanged') {
            listener = args[0] as (r: RepoChangeReason[]) => void
            return () => {}
          }
          if (prop === 'onProgress') return () => {}
          if (prop === 'status') return Promise.resolve(partlyStaged())
          if (prop === 'checkRehearsalRecovery') return Promise.resolve(null)
          if (['branches', 'stashList', 'tags', 'submodules', 'worktrees'].includes(prop))
            return Promise.resolve([])
          return Promise.resolve({ ok: true })
        }
    }
  )
  return {
    api: api as GitCityApi,
    fireRepoChanged: (r) => listener?.(r)
  }
}

/** Let the listener's awaited refreshStatus and everything after it settle. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  useStore.setState({ repoPath: '/repo', workingStatus: null, opError: null, opInProgress: null })
})

afterEach(() => setBridge(null))

describe('the working-tree revision', () => {
  it('moves after a hunk op even when no status letter changed', async () => {
    const { api } = fakeBridge()
    setBridge(api)
    await useStore.getState().refreshStatus()
    const fingerprint = statusFingerprint(useStore.getState().workingStatus)
    const before = useStore.getState().worktreeRevision

    await useStore.getState().applyHunk('a.ts', '@@ -1 +1 @@', 'stage')

    // the letters really did not move — this is the case that went stale
    expect(statusFingerprint(useStore.getState().workingStatus)).toBe(fingerprint)
    expect(useStore.getState().worktreeRevision).not.toBe(before)
  })

  it('moves after a line-level op too', async () => {
    const { api } = fakeBridge()
    setBridge(api)
    const before = useStore.getState().worktreeRevision

    await useStore.getState().applyLines('a.ts', '@@ -1 +1 @@', [0], 'discard')

    expect(useStore.getState().worktreeRevision).not.toBe(before)
  })

  it('moves when the watcher reports a working-tree or index change', async () => {
    const { api, fireRepoChanged } = fakeBridge()
    setBridge(api)
    useStore.getState().init()

    for (const reason of ['worktree', 'index'] as const) {
      const before = useStore.getState().worktreeRevision
      fireRepoChanged([reason])
      await settle()
      expect(useStore.getState().worktreeRevision).not.toBe(before)
    }
  })

  it('stays put for a ref-only watcher event', async () => {
    const { api, fireRepoChanged } = fakeBridge()
    setBridge(api)
    useStore.getState().init()
    const before = useStore.getState().worktreeRevision

    fireRepoChanged(['refs'])
    await settle()

    expect(useStore.getState().worktreeRevision).toBe(before)
  })
})

describe('liveDiffTrigger', () => {
  it('follows the revision for the live working-tree diff', () => {
    expect(liveDiffTrigger(null, 1)).not.toBe(liveDiffTrigger(null, 2))
  })

  it('ignores it for a diff pinned to a historical rev', () => {
    expect(liveDiffTrigger('abc123', 1)).toBe(liveDiffTrigger('abc123', 2))
  })
})

describe('diffIsCurrent', () => {
  it('keeps the diff on screen while the same file and rev refetch', () => {
    expect(diffIsCurrent({ path: 'a.ts', at: null }, 'a.ts', null)).toBe(true)
    expect(diffIsCurrent({ path: 'a.ts', at: 'abc' }, 'a.ts', 'abc')).toBe(true)
  })

  it("never shows one file's diff under another's name", () => {
    expect(diffIsCurrent({ path: 'a.ts', at: null }, 'b.ts', null)).toBe(false)
  })

  it('never shows one rev under another', () => {
    expect(diffIsCurrent({ path: 'a.ts', at: null }, 'a.ts', 'abc')).toBe(false)
    expect(diffIsCurrent({ path: 'a.ts', at: 'abc' }, 'a.ts', 'def')).toBe(false)
  })

  it('has nothing to keep without data', () => {
    expect(diffIsCurrent(null, 'a.ts', null)).toBe(false)
  })
})
