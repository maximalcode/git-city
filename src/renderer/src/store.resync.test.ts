import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest'
import type { GitCityApi, RepoAnalysis, WorkingStatus } from '../../shared/types'
import { setBridge } from './lib/bridge'
import { OP_VIEWS, useStore, viewsAfter, type OpName } from './store'

/**
 * The first tests of the store itself.
 *
 * They exist because `bridge()` can be handed a fake (#106) — before that the
 * store closed over the global `window.gitCity`, so there was nothing to
 * inject and nothing here could be written at all.
 */

let head = 0
function status(): WorkingStatus {
  // a fresh headHash per call: refreshStatus skips work when the fingerprint
  // is unchanged, and this module-level memory outlives a single test
  head += 1
  return {
    branch: 'main',
    detachedAt: null,
    upstream: 'origin/main',
    ahead: 0,
    behind: 0,
    files: [],
    opState: 'none',
    stashCount: 0,
    remotes: [],
    headHash: `hash${head}`
  }
}

const EMPTY_ANALYSIS = { snapshots: [], files: [] } as unknown as RepoAnalysis

/** Records every method called on it; `overrides` decide what they answer. */
function fakeBridge(overrides: Record<string, (...args: never[]) => unknown> = {}): {
  api: GitCityApi
  calls: string[]
} {
  const calls: string[] = []
  const defaults: Record<string, unknown> = {
    status: undefined, // filled per call below
    branches: [{ name: 'main', current: true }],
    stashList: [{ index: 0, message: 'wip' }],
    tags: [{ name: 'v1' }],
    submodules: [{ path: 'vendor/x' }],
    worktrees: [{ path: '/repo' }],
    analyzeRepo: EMPTY_ANALYSIS
  }
  const api = new Proxy(
    {},
    {
      get:
        (_t, prop: string) =>
        (...args: never[]): unknown => {
          calls.push(prop)
          const override = overrides[prop]
          if (override) return override(...args)
          if (prop === 'status') return Promise.resolve(status())
          return Promise.resolve(prop in defaults ? defaults[prop] : { ok: true })
        }
    }
  )
  return { api: api as GitCityApi, calls }
}

beforeEach(() => {
  useStore.setState({
    repoPath: '/repo',
    workingStatus: null,
    branches: [],
    stashes: [],
    tags: [],
    submodules: [],
    worktrees: [],
    opError: null,
    opInProgress: null,
    mergeView: null,
    rebaseOpen: true,
    analysis: null
  })
})

afterEach(() => setBridge(null))

describe('resync', () => {
  it('reloads every view', async () => {
    const { api } = fakeBridge()
    setBridge(api)

    await useStore.getState().resync()

    const s = useStore.getState()
    expect(s.workingStatus?.branch).toBe('main')
    expect(s.branches).toHaveLength(1)
    expect(s.stashes).toHaveLength(1)
    expect(s.tags).toHaveLength(1)
    expect(s.submodules).toHaveLength(1)
    expect(s.worktrees).toHaveLength(1)
  })

  it('reloads only the views it was asked for', async () => {
    const { api, calls } = fakeBridge()
    setBridge(api)

    await useStore.getState().resync(['branches', 'tags'])

    expect(calls).toEqual(['branches', 'tags'])
    expect(useStore.getState().tags).toHaveLength(1)
    expect(useStore.getState().stashes).toEqual([])
  })

  it('keeps going when one view fails, and says nothing about it', async () => {
    const { api } = fakeBridge({
      worktrees: () => Promise.reject(new Error('git worktree list exploded'))
    })
    setBridge(api)

    await useStore.getState().resync()

    const s = useStore.getState()
    expect(s.branches).toHaveLength(1)
    expect(s.worktrees).toEqual([])
    // a failed background view must not replace the outcome of what the user did
    expect(s.opError).toBeNull()
    expect(s.statusError).toBeNull()
  })

  it('reports an unreadable working tree, which is not the same as a clean one', async () => {
    const { api } = fakeBridge({ status: () => Promise.reject(new Error('index is corrupt')) })
    setBridge(api)

    await useStore.getState().resync(['status'])

    expect(useStore.getState().statusError).toBe('index is corrupt')
  })

  it('does nothing with no repository open', async () => {
    const { api, calls } = fakeBridge()
    setBridge(api)
    useStore.setState({ repoPath: null })

    await useStore.getState().resync()

    expect(calls).toEqual([])
  })
})

describe('runOp', () => {
  it('hands back the result instead of making callers watch opError', async () => {
    const { api } = fakeBridge({ stage: () => Promise.resolve({ ok: true }) })
    setBridge(api)

    const result = await useStore.getState().stage(['a.ts'])

    expect(result.ok).toBe(true)
    expect(useStore.getState().opError).toBeNull()
  })

  it('hands back the failure, with the code the main process decided', async () => {
    const { api } = fakeBridge({
      deleteBranch: () =>
        Promise.resolve({ ok: false, code: 'not-merged', message: 'raw git text' })
    })
    setBridge(api)

    const result = await useStore.getState().deleteBranch('feature', false)

    expect(result).toMatchObject({ ok: false, code: 'not-merged' })
  })

  it('resyncs every view once an op that reloads everything lands', async () => {
    const { api, calls } = fakeBridge()
    setBridge(api)

    await useStore.getState().commit('msg', false)

    expect(calls).toContain('status')
    expect(calls).toContain('branches')
    expect(calls).toContain('stashList')
    expect(calls).toContain('tags')
    expect(calls).toContain('submodules')
    expect(calls).toContain('worktrees')
  })

  it('shows the curated sentence, not what git printed', async () => {
    const { api } = fakeBridge({
      push: () =>
        Promise.resolve({ ok: false, code: 'rejected', message: 'To github.com:you/x.git' })
    })
    setBridge(api)

    await useStore.getState().push(false)

    expect(useStore.getState().opError?.message).toBe(
      "The remote has commits you don't have yet. Pull first, then push again."
    )
  })

  it('carries the failure code through to opError so the UI can react', async () => {
    const { api } = fakeBridge({
      deleteBranch: () =>
        Promise.resolve({ ok: false, code: 'not-merged', message: 'raw git text' })
    })
    setBridge(api)

    await useStore.getState().deleteBranch('feature', false)

    expect(useStore.getState().opError?.code).toBe('not-merged')
    expect(useStore.getState().opError?.message).toBeTruthy()
  })

  it('never ran with no repository open', async () => {
    const { api, calls } = fakeBridge()
    setBridge(api)
    useStore.setState({ repoPath: null })

    const result = await useStore.getState().stage(['a.ts'])

    expect(result.ok).toBe(false)
    expect(calls).toEqual([])
    expect(useStore.getState().opInProgress).toBeNull()
  })
})

/**
 * runInteractiveRebase used to be a copy of runOp, and the copy had drifted:
 * two views of six, git's raw text instead of the curated sentence, and its
 * own inlined copy of shouldSurfaceError (#107).
 */
describe('runInteractiveRebase', () => {
  it('resyncs the views a rebase can invalidate, not just two of them', async () => {
    const { api, calls } = fakeBridge({ rebaseInteractive: () => Promise.resolve({ ok: true }) })
    setBridge(api)

    await useStore.getState().runInteractiveRebase(null, [])

    // dropping a commit can orphan a stash, a tag or a submodule pointer
    expect(calls).toContain('stashList')
    expect(calls).toContain('tags')
    expect(calls).toContain('submodules')
    expect(calls).toContain('worktrees')
    expect(useStore.getState().rebaseOpen).toBe(false)
  })

  it('shows the curated sentence for a coded failure', async () => {
    const { api } = fakeBridge({
      rebaseInteractive: () =>
        Promise.resolve({ ok: false, code: 'dirty', message: 'error: cannot rebase: You have...' })
    })
    setBridge(api)

    const result = await useStore.getState().runInteractiveRebase(null, [])

    expect(result.ok).toBe(false)
    expect(useStore.getState().opError?.message).toBe('Commit or stash your local changes first.')
    // the failure left the todo list up, to fix and retry
    expect(useStore.getState().rebaseOpen).toBe(true)
  })

  it('hands a conflict to the merge view without also raising a toast', async () => {
    const { api } = fakeBridge({
      rebaseInteractive: () =>
        Promise.resolve({ ok: false, code: 'conflict', conflicts: ['a.ts'] }),
      // git leaves .git/rebase-merge behind, so the refreshed status says so —
      // which is where the merge view's source comes from now that this goes
      // through runOp, instead of the hardcoded 'rebase' the copy carried
      status: () => Promise.resolve({ ...status(), opState: 'rebase' })
    })
    setBridge(api)

    await useStore.getState().runInteractiveRebase(null, [])

    expect(useStore.getState().mergeView).toEqual({ active: 'a.ts', source: 'rebase' })
    expect(useStore.getState().opError).toBeNull()
    expect(useStore.getState().rebaseOpen).toBe(false)
  })
})

/**
 * #251: an op reloads only the views it can change — `status` always, the rest
 * per `OP_VIEWS`. The reads are the bridge calls made after the op's own call,
 * each one or more git spawns in the main process.
 */
describe('what an op reloads', () => {
  const EVERY_VIEW = ['status', 'branches', 'stashList', 'tags', 'submodules', 'worktrees']

  /** The bridge calls made after the op's own, in order. */
  async function readsAfter(op: string, run: () => Promise<unknown>): Promise<string[]> {
    const { api, calls } = fakeBridge()
    setBridge(api)
    await run()
    expect(calls[0]).toBe(op)
    return calls.slice(1)
  }

  // rehearsalRecovery is runOp's own check, made after every op whatever it was
  it('staging a file reloads status and submodules, nothing else', async () => {
    const reads = await readsAfter('stage', () => useStore.getState().stage(['a.ts']))
    expect(reads).toEqual(['rehearsalRecovery', 'status', 'submodules'])
  })

  it('unstaging a file reloads status and submodules, nothing else', async () => {
    const reads = await readsAfter('unstage', () => useStore.getState().unstage(['a.ts']))
    expect(reads).toEqual(['rehearsalRecovery', 'status', 'submodules'])
  })

  it('discarding a file reloads status and submodules, nothing else', async () => {
    const reads = await readsAfter('discard', () => useStore.getState().discard(['a.ts']))
    expect(reads).toEqual(['rehearsalRecovery', 'status', 'submodules'])
  })

  it('a hunk or a few lines are reloaded like a whole file', async () => {
    expect(
      await readsAfter('applyHunk', () => useStore.getState().applyHunk('a.ts', '@@', 'stage'))
    ).toEqual(['rehearsalRecovery', 'status', 'submodules'])
    expect(
      await readsAfter('applyLines', () =>
        useStore.getState().applyLines('a.ts', '@@', [0], 'discard')
      )
    ).toEqual(['rehearsalRecovery', 'status', 'submodules'])
  })

  it('a failed op is reloaded the same way, since it may have half-applied', async () => {
    const { api, calls } = fakeBridge({
      stage: () => Promise.resolve({ ok: false, message: 'nope' })
    })
    setBridge(api)
    await useStore.getState().stage(['a.ts'])
    expect(calls).toEqual(['stage', 'rehearsalRecovery', 'status', 'submodules'])
  })

  it('a fetch reloads branches and tags, not stashes or worktrees', async () => {
    const reads = await readsAfter('fetch', () => useStore.getState().fetch())
    expect(reads).toEqual(['rehearsalRecovery', 'status', 'branches', 'tags', 'submodules'])
  })

  it('a commit still reloads every view', async () => {
    const reads = await readsAfter('commit', () => useStore.getState().commit('msg', false))
    // then the reanalysis a commit asks for
    expect(reads).toEqual(['rehearsalRecovery', ...EVERY_VIEW, 'analyzeRepo'])
  })

  it('abort is decided by the method it actually runs', async () => {
    useStore.setState({ workingStatus: { ...status(), opState: 'rebase' } })
    const reads = await readsAfter('rebaseAbort', () => useStore.getState().abortOp())
    expect(reads).toEqual(['rehearsalRecovery', ...EVERY_VIEW, 'analyzeRepo'])
  })

  it('every op has a decision, and every decision names real views', () => {
    // The type is the real guard: OpName is every bridge method answering an
    // OpResult, so declaring one on GitCityApi without an entry in OP_VIEWS
    // fails `npm run typecheck`.
    expectTypeOf<keyof typeof OP_VIEWS>().toEqualTypeOf<OpName>()
    const known = ['branches', 'stashes', 'tags', 'submodules', 'worktrees']
    for (const [op, views] of Object.entries(OP_VIEWS)) {
      if (views === 'all') continue
      expect(views.length, op).toBeGreaterThan(0)
      for (const v of views) expect(known, `${op}: ${v}`).toContain(v)
    }
  })

  it('status is always reloaded, and an op with no entry reloads everything', () => {
    for (const op of Object.keys(OP_VIEWS) as OpName[]) expect(viewsAfter(op)[0]).toBe('status')
    expect(viewsAfter('notAnOp' as OpName)).toEqual([
      'status',
      'branches',
      'stashes',
      'tags',
      'submodules',
      'worktrees'
    ])
  })
})
