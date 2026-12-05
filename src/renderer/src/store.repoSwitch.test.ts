import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GitCityApi, RepoAnalysis, WorkingStatus } from '../../shared/types'
import { setBridge } from './lib/bridge'
import { useStore } from './store'

/**
 * #224: a refresh reads `repoPath`, waits on the bridge, then writes. If
 * another repository is opened in between, the answer for the old one must be
 * dropped — not shown under the new one's name.
 */

const A = '/repo-a'
const B = '/repo-b'

function status(headHash: string): WorkingStatus {
  return {
    branch: 'main',
    detachedAt: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    files: [{ path: 'from-a.ts', index: 'M', worktree: ' ', conflicted: false }],
    opState: 'none',
    stashCount: 0,
    remotes: [],
    headHash
  } as unknown as WorkingStatus
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

/**
 * Every call parks until the test settles it by method name, so a test can
 * decide exactly when the answer for repository A arrives.
 */
function deferredBridge(): {
  api: GitCityApi
  pending: (method: string) => Pending
} {
  const parked = new Map<string, Pending>()
  const api = new Proxy(
    {},
    {
      get: (_t, prop: string) => (): unknown =>
        new Promise((resolve, reject) => parked.set(prop, { resolve, reject }))
    }
  )
  return {
    api: api as GitCityApi,
    pending: (method) => {
      const p = parked.get(method)
      if (!p) throw new Error(`no call to ${method} is waiting`)
      return p
    }
  }
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

const B_ANALYSIS = { snapshots: [{ hash: 'b1', index: 0 }], files: [] } as unknown as RepoAnalysis

/** Open B the way the app leaves the store between repositories. */
async function switchToB(): Promise<void> {
  // backToWelcome is what forgets the previous repository's status fingerprint,
  // exactly as loadRepo does when a new one opens
  await useStore.getState().backToWelcome()
  useStore.setState({ repoPath: B, screen: 'city', analysis: B_ANALYSIS, snapshotIndex: 0 })
}

beforeEach(() => {
  useStore.setState({
    repoPath: A,
    workingStatus: null,
    statusError: null,
    opError: null,
    opInProgress: null,
    branches: [],
    stashes: [],
    tags: [],
    submodules: [],
    worktrees: [],
    analysis: null,
    snapshotIndex: 0
  })
})

afterEach(() => setBridge(null))

describe('a late answer for a repository that is no longer open', () => {
  it('does not put A’s working tree under B, nor poison the fingerprint B compares against', async () => {
    const { api, pending } = deferredBridge()
    setBridge(api)
    const fromA = useStore.getState().refreshStatus()
    await switchToB()
    pending('status').resolve(status('same'))
    await fromA

    expect(useStore.getState().workingStatus).toBeNull()

    // B's first status happens to fingerprint the same as A's late one. Had
    // A's answer set lastFingerprint, this would be skipped as "unchanged".
    const fromB = useStore.getState().refreshStatus()
    const bStatus = status('same')
    pending('status').resolve(bStatus)
    await fromB
    expect(useStore.getState().workingStatus).toBe(bStatus)
  })

  it('does not put A’s status error on B', async () => {
    const { api, pending } = deferredBridge()
    setBridge(api)
    const fromA = useStore.getState().refreshStatus()
    await switchToB()
    pending('status').reject(new Error('A went away'))
    await fromA
    expect(useStore.getState().statusError).toBeNull()
  })

  it.each([
    ['branches', 'branches'],
    ['stashes', 'stashList'],
    ['tags', 'tags'],
    ['submodules', 'submodules'],
    ['worktrees', 'worktrees']
  ] as const)('does not put A’s %s into B', async (view, method) => {
    const { api, pending } = deferredBridge()
    setBridge(api)
    const fromA = useStore.getState().resync([view])
    await settle()
    await switchToB()
    pending(method).resolve([{ name: 'from-a', path: '/repo-a/x' }])
    await fromA
    expect(useStore.getState()[view]).toEqual([])
  })

  it('does not let a full resync for A write any view of B', async () => {
    const { api, pending } = deferredBridge()
    setBridge(api)
    const fromA = useStore.getState().resync()
    // status goes first and alone; let it answer while A is still open
    pending('status').resolve(status('a'))
    await settle()
    await switchToB()
    for (const method of ['branches', 'stashList', 'tags', 'submodules', 'worktrees'])
      pending(method).resolve([{ name: 'from-a' }])
    await fromA
    const s = useStore.getState()
    expect([s.branches, s.stashes, s.tags, s.submodules, s.worktrees]).toEqual([[], [], [], [], []])
  })

  it('does not replace B’s city with A’s analysis', async () => {
    const { api, pending } = deferredBridge()
    setBridge(api)
    const fromA = useStore.getState().refreshAnalysis()
    await switchToB()
    const aAnalysis = {
      snapshots: [
        { hash: 'a1', index: 0 },
        { hash: 'a2', index: 1 }
      ],
      files: []
    } as unknown as RepoAnalysis
    pending('analyzeRepo').resolve(aAnalysis)
    await fromA
    const s = useStore.getState()
    expect(s.analysis).toBe(B_ANALYSIS)
    expect(s.snapshotIndex).toBe(0)
    expect(s.reanalyzing).toBe(false)
  })

  it('does not put A’s analysis failure on B', async () => {
    const { api, pending } = deferredBridge()
    setBridge(api)
    const fromA = useStore.getState().refreshAnalysis()
    await switchToB()
    pending('analyzeRepo').reject(new Error('A went away'))
    await fromA
    expect(useStore.getState().opError).toBeNull()
  })
})

describe('the same repository staying open', () => {
  it('still takes the answers it asked for', async () => {
    const { api, pending } = deferredBridge()
    setBridge(api)
    const run = useStore.getState().resync(['status', 'branches'])
    const st = status('kept')
    pending('status').resolve(st)
    await settle()
    pending('branches').resolve([{ name: 'main' }])
    await run
    expect(useStore.getState().workingStatus).toBe(st)
    expect(useStore.getState().branches).toEqual([{ name: 'main' }])
  })
})
