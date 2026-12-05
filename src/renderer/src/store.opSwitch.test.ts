import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GitCityApi, OpResult, RepoAnalysis, WorkingStatus } from '../../shared/types'
import { setBridge } from './lib/bridge'
import { useStore } from './store'

/**
 * #229: an op runs for the repository open when it started. If another one is
 * opened before it settles, what the op leaves behind — merge view, effect,
 * revision bump, resync, reanalysis, the busy spinner — must not land in the
 * new one. A failure is still reported, named after the repository it was in.
 */

const A = '/repo-a'
const B = '/repo-b'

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
  headHash: 'b1'
} as unknown as WorkingStatus

const B_ANALYSIS = { snapshots: [{ hash: 'b1', index: 0 }], files: [] } as unknown as RepoAnalysis

/** What an unparked call answers with. */
const DEFAULTS: Record<string, unknown> = {
  status: STATUS,
  rehearsalRecovery: { state: 'none' },
  analyzeRepo: B_ANALYSIS,
  branches: [],
  stashList: [],
  tags: [],
  submodules: [],
  worktrees: []
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

/**
 * Calls to the named methods park until the test settles them (by method and
 * the repository they were asked about); everything else answers at once.
 * Every call is recorded with its arguments.
 */
function fakeBridge(parkedMethods: string[]): {
  api: GitCityApi
  pending: (method: string, repo: string) => Pending
  calls: { method: string; args: unknown[] }[]
} {
  const parked = new Map<string, Pending>()
  const calls: { method: string; args: unknown[] }[] = []
  const api = new Proxy(
    {},
    {
      get:
        (_t, prop: string) =>
        (...args: unknown[]): unknown => {
          calls.push({ method: prop, args })
          if (!parkedMethods.includes(prop)) return Promise.resolve(DEFAULTS[prop])
          return new Promise((resolve, reject) =>
            parked.set(`${prop}:${String(args[0])}`, { resolve, reject })
          )
        }
    }
  )
  return {
    api: api as GitCityApi,
    calls,
    pending: (method, repo) => {
      const p = parked.get(`${method}:${repo}`)
      if (!p) throw new Error(`no call to ${method} for ${repo} is waiting`)
      return p
    }
  }
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

async function switchToB(): Promise<void> {
  await useStore.getState().backToWelcome()
  useStore.setState({ repoPath: B, screen: 'city', analysis: B_ANALYSIS, snapshotIndex: 0 })
}

beforeEach(() => {
  useStore.setState({
    repoPath: A,
    screen: 'city',
    workingStatus: null,
    statusError: null,
    opError: null,
    opInProgress: null,
    mergeView: null,
    effect: null,
    reanalyzing: false,
    worktreeRevision: 0,
    analysis: B_ANALYSIS,
    snapshotIndex: 0
  })
})

afterEach(() => setBridge(null))

describe('an op that settles after another repository was opened', () => {
  it('names A on its failure instead of opening a merge view in B, and still returns it', async () => {
    const { api, pending } = fakeBridge(['pull'])
    setBridge(api)
    const op = useStore.getState().pull()
    await switchToB()
    const failure: OpResult = {
      ok: false,
      code: 'conflict',
      message: 'Merge conflict in a.ts',
      conflicts: ['a.ts']
    }
    pending('pull', A).resolve(failure)
    expect(await op).toBe(failure)
    const s = useStore.getState()
    expect(s.mergeView).toBeNull()
    expect(s.effect).toBeNull()
    expect(s.worktreeRevision).toBe(0)
    expect(s.opError?.message).toBe('In repo-a: Merge conflict in a.ts')
  })

  it('names A on a rejected push, with git’s output kept', async () => {
    const { api, pending } = fakeBridge(['push'])
    setBridge(api)
    const op = useStore.getState().push(false)
    await switchToB()
    const failure: OpResult = { ok: false, code: 'rejected', message: 'x', gitOutput: 'hint: pull' }
    pending('push', A).resolve(failure)
    expect(await op).toBe(failure)
    expect(useStore.getState().opError).toEqual({
      message: "In repo-a: The remote has commits you don't have yet. Pull first, then push again.",
      code: 'rejected',
      gitOutput: 'hint: pull'
    })
  })

  it('names A when the op itself throws', async () => {
    const { api, pending } = fakeBridge(['fetch'])
    setBridge(api)
    const op = useStore.getState().fetch()
    await switchToB()
    pending('fetch', A).reject(new Error('network down'))
    const result = await op
    expect(result.ok).toBe(false)
    expect(useStore.getState().opError?.message).toBe(`In repo-a: ${result.message}`)
  })

  it('reads nothing of B and touches nothing of B when it succeeds', async () => {
    const { api, pending, calls } = fakeBridge(['push'])
    setBridge(api)
    const op = useStore.getState().push(false)
    await switchToB()
    const before = calls.length
    const ok: OpResult = { ok: true }
    pending('push', A).resolve(ok)
    expect(await op).toBe(ok)
    await settle()
    expect(calls.slice(before)).toEqual([])
    const s = useStore.getState()
    expect(s.effect).toBeNull()
    expect(s.worktreeRevision).toBe(0)
    expect(s.opError).toBeNull()
  })

  it('stops resyncing B once B is opened during A’s resync', async () => {
    const { api, pending, calls } = fakeBridge(['commit', 'status'])
    setBridge(api)
    const op = useStore.getState().commit('msg', false, false)
    pending('commit', A).resolve({ ok: true })
    await settle()
    // A's resync is waiting on A's status; B opens now
    await switchToB()
    const before = calls.length
    pending('status', A).resolve(STATUS)
    expect((await op).ok).toBe(true)
    await settle()
    expect(calls.slice(before).filter((c) => c.args[0] === B)).toEqual([])
    const s = useStore.getState()
    expect(s.effect).toBeNull()
    expect(s.reanalyzing).toBe(false)
    expect(s.worktreeRevision).toBe(0)
  })

  it('does not leave B looking busy, nor clear B’s own spinner when it ends', async () => {
    const { api, pending } = fakeBridge(['fetch', 'stage'])
    setBridge(api)
    const fromA = useStore.getState().fetch()
    await switchToB()
    expect(useStore.getState().opInProgress).toBeNull()

    const fromB = useStore.getState().stage(['b.ts'])
    const bSpinner = useStore.getState().opInProgress
    expect(bSpinner?.label).toBe('Staging…')
    pending('fetch', A).resolve({ ok: true })
    await fromA
    expect(useStore.getState().opInProgress).toBe(bSpinner)

    pending('stage', B).resolve({ ok: true })
    await fromB
    expect(useStore.getState().opInProgress).toBeNull()
  })
})

describe('reanalyzing belongs to one repository', () => {
  it('is reset when another repository opens', async () => {
    const { api } = fakeBridge(['analyzeRepo'])
    setBridge(api)
    void useStore.getState().refreshAnalysis()
    expect(useStore.getState().reanalyzing).toBe(true)
    await switchToB()
    expect(useStore.getState().reanalyzing).toBe(false)
  })

  it('is not cleared by A’s late analysis while B is analysing', async () => {
    const { api, pending } = fakeBridge(['analyzeRepo'])
    setBridge(api)
    const fromA = useStore.getState().refreshAnalysis()
    await switchToB()
    const fromB = useStore.getState().refreshAnalysis()
    pending('analyzeRepo', A).resolve(B_ANALYSIS)
    await fromA
    expect(useStore.getState().reanalyzing).toBe(true)

    pending('analyzeRepo', B).resolve(B_ANALYSIS)
    await fromB
    expect(useStore.getState().reanalyzing).toBe(false)
  })
})

describe('the same repository staying open', () => {
  it('opens the merge view for a conflict, unnamed toast-free, as before', async () => {
    const { api, pending } = fakeBridge(['pull'])
    setBridge(api)
    const op = useStore.getState().pull()
    const failure: OpResult = { ok: false, code: 'conflict', message: 'c', conflicts: ['a.ts'] }
    pending('pull', A).resolve(failure)
    expect(await op).toBe(failure)
    const s = useStore.getState()
    expect(s.mergeView).toEqual({ active: 'a.ts', source: 'none' })
    expect(s.opError).toBeNull()
    expect(s.opInProgress).toBeNull()
    expect(s.worktreeRevision).toBe(1)
  })

  it('shows a failure without a repository name', async () => {
    const { api, pending } = fakeBridge(['push'])
    setBridge(api)
    const op = useStore.getState().push(false)
    pending('push', A).resolve({ ok: false, message: 'boom' })
    await op
    expect(useStore.getState().opError).toEqual({
      message: 'boom',
      code: undefined,
      gitOutput: undefined
    })
  })

  it('plays the effect, bumps the revision and resyncs A on success', async () => {
    const { api, pending, calls } = fakeBridge(['push'])
    setBridge(api)
    const op = useStore.getState().push(false)
    pending('push', A).resolve({ ok: true })
    await op
    const s = useStore.getState()
    expect(s.effect?.kind).toBe('push')
    expect(s.worktreeRevision).toBe(1)
    expect(s.opInProgress).toBeNull()
    expect(calls.some((c) => c.method === 'branches' && c.args[0] === A)).toBe(true)
  })
})
