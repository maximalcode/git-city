import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GitCityApi, OpResult, RepoAnalysis, WorkingStatus } from '../../shared/types'
import { setBridge } from './lib/bridge'
import { useStore } from './store'

/**
 * #255: what a call leaves behind belongs to the repository it was started in,
 * and to that visit of it. Repositories are opened through `openPath`, the way
 * the welcome screen and the worktree switcher do, so the per-repository flags
 * and the visit token are exercised on the real switching path.
 */

const A = '/work/repo-a'
const B = '/work/repo-b'

const STATUS = {
  branch: 'main',
  detachedAt: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  files: [],
  opState: 'none',
  stashCount: 0,
  remotes: [],
  headHash: 'h1'
} as unknown as WorkingStatus

const ANALYSIS = { snapshots: [{ hash: 'h1', index: 0 }], files: [] } as unknown as RepoAnalysis

const DEFAULTS: Record<string, unknown> = {
  repoSize: { commits: 1, files: 1 },
  analyzeRepo: ANALYSIS,
  status: STATUS,
  rehearsalRecovery: { state: 'none' },
  rehearsalList: { repository: '', entries: [] },
  hostStatus: { authed: false, isRepo: false },
  branches: [],
  stashList: [],
  tags: [],
  submodules: [],
  worktrees: []
}

interface Pending {
  resolve: (value: unknown) => void
}

/**
 * The named methods park until settled — by method, repository and, when one
 * repository has several waiting, their order (0 = oldest); the rest answer at once.
 */
function fakeBridge(parkedMethods: string[]): {
  api: GitCityApi
  pending: (method: string, repo: string, nth?: number) => Pending
  calls: { method: string; args: unknown[] }[]
} {
  const parked = new Map<string, Pending[]>()
  const calls: { method: string; args: unknown[] }[] = []
  const api = new Proxy(
    {},
    {
      get:
        (_t, prop: string) =>
        (...args: unknown[]): unknown => {
          calls.push({ method: prop, args })
          if (!parkedMethods.includes(prop)) return Promise.resolve(DEFAULTS[prop])
          const key = `${prop}:${String(args[0])}`
          return new Promise((resolve) =>
            parked.set(key, [...(parked.get(key) ?? []), { resolve }])
          )
        }
    }
  )
  return {
    api: api as GitCityApi,
    calls,
    pending: (method, repo, nth = 0) => {
      const waiting = parked.get(`${method}:${repo}`) ?? []
      const p = waiting[nth]
      if (!p) throw new Error(`no call #${nth} to ${method} for ${repo} is waiting`)
      waiting.splice(nth, 1)
      return p
    }
  }
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const open = (path: string): Promise<void> => useStore.getState().openPath(path)
const refused = (message: string): unknown => ({ kind: 'refused', message })

beforeEach(() => {
  useStore.setState({
    repoPath: null,
    screen: 'welcome',
    rehearsalActivity: {},
    rehearsalBusy: false,
    rehearsalRouting: false,
    rehearsalExecutionRepo: null,
    rehearsalResults: {},
    rehearsalCurrent: {},
    rehearsalRequest: null,
    rehearsalModeSetting: null,
    opInProgress: null,
    opError: null,
    mergeView: null
  })
})

afterEach(() => setBridge(null))

describe('a rehearsal call belongs to the repository it was started in (#255)', () => {
  it("does not block Rehearse in B while A's call is still running", async () => {
    const { api, calls } = fakeBridge(['rehearseMerge'])
    setBridge(api)
    await open(A)
    void useStore.getState().rehearse('merge', 'topic')
    expect(useStore.getState().rehearsalBusy).toBe(true)

    await open(B)
    expect(useStore.getState().rehearsalBusy).toBe(false)
    // and the panel in B still says where a rehearsal is executing
    expect(useStore.getState().rehearsalExecutionRepo).toBe(A)

    void useStore.getState().rehearse('merge', 'topic')
    expect(calls.filter((c) => c.method === 'rehearseMerge').map((c) => c.args[0])).toEqual([A, B])
    expect(useStore.getState().rehearsalBusy).toBe(true)
    expect(useStore.getState().rehearsalExecutionRepo).toBe(B)
  })

  it("lets A's late finish leave B's own call busy, and shows A busy again on return", async () => {
    const { api, pending } = fakeBridge(['rehearseMerge'])
    setBridge(api)
    await open(A)
    void useStore.getState().rehearse('merge', 'topic')
    await open(B)
    void useStore.getState().rehearse('merge', 'topic')

    pending('rehearseMerge', A).resolve(refused('from A'))
    await settle()
    let s = useStore.getState()
    expect(s.rehearsalBusy).toBe(true)
    expect(s.rehearsalExecutionRepo).toBe(B)
    expect(s.rehearsalResults[A]).toEqual(refused('from A'))
    expect(s.rehearsalResults[B]).toBeUndefined()

    // back to A: its call has finished, B's is still running elsewhere
    await open(A)
    s = useStore.getState()
    expect(s.rehearsalBusy).toBe(false)
    expect(s.rehearsalExecutionRepo).toBe(B)

    // and B, reopened while its call runs, is busy again until it ends
    await open(B)
    expect(useStore.getState().rehearsalBusy).toBe(true)
    pending('rehearseMerge', B).resolve(refused('from B'))
    await settle()
    s = useStore.getState()
    expect(s.rehearsalBusy).toBe(false)
    expect(s.rehearsalExecutionRepo).toBeNull()
    expect(s.rehearsalActivity).toEqual({})
  })

  it("keeps routing A's action from blocking or clearing B's", async () => {
    const { api, pending, calls } = fakeBridge(['rehearsalMode'])
    setBridge(api)
    await open(A)
    void useStore.getState().routeRehearsal('merge', 'topic')
    expect(useStore.getState().rehearsalRouting).toBe(true)

    await open(B)
    expect(useStore.getState().rehearsalRouting).toBe(false)
    void useStore.getState().routeRehearsal('merge', 'topic')
    expect(calls.filter((c) => c.method === 'rehearsalMode').map((c) => c.args[0])).toEqual([A, B])

    pending('rehearsalMode', A).resolve({ repository: A, mode: null })
    await settle()
    expect(useStore.getState().rehearsalRouting).toBe(true)
    pending('rehearsalMode', B).resolve({ repository: B, mode: null })
    await settle()
    expect(useStore.getState().rehearsalRouting).toBe(false)
  })
})

describe('Cancel (#255)', () => {
  it('names the repository it was pressed in, so main aborts only that one', async () => {
    const { api, calls } = fakeBridge(['push', 'fetch'])
    setBridge(api)
    await open(A)
    void useStore.getState().push(false)
    await open(B)
    void useStore.getState().fetch()
    await useStore.getState().cancelOp()
    expect(calls.filter((c) => c.method === 'cancelOp').map((c) => c.args)).toEqual([[B]])
  })
})

describe('A → B → A while the first visit of A still has an op running (#255)', () => {
  it('writes nothing into the reopened A and leaves its own spinner alone', async () => {
    const { api, pending } = fakeBridge(['pull', 'fetch'])
    setBridge(api)
    await open(A)
    const first = useStore.getState().pull()
    await open(B)
    await open(A)
    void useStore.getState().fetch()
    expect(useStore.getState().opInProgress?.label).toBe('Fetching…')

    const failure: OpResult = {
      ok: false,
      code: 'conflict',
      message: 'Merge conflict in a.ts',
      conflicts: ['a.ts']
    }
    pending('pull', A).resolve(failure)
    expect(await first).toBe(failure)
    const s = useStore.getState()
    // the reopened visit's fetch is still the one on screen
    expect(s.opInProgress?.label).toBe('Fetching…')
    // the merge view belonged to the first visit; its failure is reported by name
    expect(s.mergeView).toBeNull()
    expect(s.opError?.message).toMatch(/^In repo-a: /)
  })

  it("drops the first visit's reanalysis instead of replacing the reopened city", async () => {
    const { api, pending } = fakeBridge(['analyzeRepo'])
    setBridge(api)
    const opening = open(A)
    await settle()
    pending('analyzeRepo', A).resolve(ANALYSIS)
    await opening
    const stale = useStore.getState().refreshAnalysis()

    const toB = open(B)
    await settle()
    pending('analyzeRepo', B).resolve(ANALYSIS)
    await toB
    const back = open(A)
    await settle()
    const reopened = { snapshots: [{ hash: 'h2', index: 0 }], files: [] } as unknown as RepoAnalysis
    // two calls for A wait: the first visit's reanalysis (0) and the reopen's (1)
    pending('analyzeRepo', A, 1).resolve(reopened)
    await back
    useStore.setState({ reanalyzing: true })

    pending('analyzeRepo', A).resolve(ANALYSIS)
    await stale
    expect(useStore.getState().analysis).toBe(reopened)
    // and its finish does not clear a reanalysis the reopened visit runs
    expect(useStore.getState().reanalyzing).toBe(true)
  })
})
