import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, realpath, rm } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import pin from '../../rehearse-toolchain.json'
import type { RehearsalApplyRequest, RehearsalReport } from '../shared/types'
import { runGit } from './git/exec'
import { withRepoLock } from './git/queue'
import { registerIpc } from './ipc'
import { rehearsalDraftsExist } from './rehearsalDraftIpc'
import { runRehearsalTool } from './rehearsalProcess'

// Drive the real IPC handlers, so the test covers exactly the lock composition
// the renderer reaches, without the real tool (#206).
type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const electron = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  userData: ''
}))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => electron.userData, on: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn() },
  dialog: {},
  ipcMain: {
    handle: (channel: string, handler: Handler) => electron.handlers.set(channel, handler)
  }
}))
vi.mock('./ipcOps', () => ({ registerOpsIpc: vi.fn() }))
vi.mock('./rehearsalDraftQuit', () => ({ registerRehearsalDraftQuitBarrier: vi.fn() }))
vi.mock('./rehearsalBundle', async (original) => ({
  ...(await original<typeof import('./rehearsalBundle')>()),
  resolveRehearsalTool: () => '/tool'
}))
vi.mock('./git/queue', async (original) => ({
  ...(await original<typeof import('./git/queue')>()),
  withRepoLock: vi.fn((await original<typeof import('./git/queue')>()).withRepoLock)
}))
vi.mock('./rehearsalProcess', async (original) => ({
  ...(await original<typeof import('./rehearsalProcess')>()),
  runRehearsalTool: vi.fn()
}))
vi.mock('./rehearsalDraftIpc', async (original) => ({
  ...(await original<typeof import('./rehearsalDraftIpc')>()),
  rehearsalDraftsExist: vi.fn()
}))

function barrier(): { promise: Promise<void>; release: () => void } {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

/** A deadlock never rejects; fail fast and unambiguously instead of at 60 s. */
function settles<T>(label: string, promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} did not settle within 2 s: the locks deadlocked`)),
        2000
      )
    })
  ]).finally(() => clearTimeout(timer))
}

let root: string
const releases: (() => void)[] = []
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'git-city-lock-order-')))
  electron.userData = join(root, 'user-data')
  await runGit(root, ['init', '-b', 'main'])
  electron.handlers.clear()
  vi.mocked(withRepoLock).mockClear()
  vi.mocked(runRehearsalTool).mockReset()
  vi.mocked(rehearsalDraftsExist).mockReset()
  registerIpc()
})
afterEach(async () => {
  for (const release of releases.splice(0)) release()
  await rm(root, { recursive: true, force: true })
})

it('settles Apply and Discard started concurrently for the same rehearsal', async () => {
  const identity = { id: 'r1', repository: root, origin_worktree: root, repository_id: 'repo' }
  vi.mocked(runRehearsalTool).mockImplementation(async (_tool, args) => {
    const reply = (value: unknown): { code: number; stdout: string; stderr: string } => ({
      code: 0,
      stderr: '',
      stdout: typeof value === 'string' ? value : JSON.stringify(value)
    })
    if (args[0] === '--version') return reply(`git-rehearse ${pin.version}`)
    if (args[1] === 'list')
      return reply({
        schema: 1,
        rehearsals: [
          {
            ...identity,
            command: ['merge', 'topic'],
            checkout: { kind: 'branch', target: 'main' },
            pre_state: {},
            created_unix: 1,
            execution: 'clean',
            lifecycle: 'kept',
            active: false,
            storage: { root: join(root, 'storage') }
          }
        ]
      })
    if (args[1] === 'recover')
      return reply({
        schema: 1,
        action: 'inspect',
        repository: root,
        state: 'none',
        can_complete: false,
        can_rollback: false
      })
    if (args[1] === 'discard') return reply({ schema: 1, exit_code: 0, discarded: ['r1'] })
    throw new Error(`Unexpected tool call: ${args.join(' ')}`)
  })
  // Hold Apply at its draft check, the first thing it does once it owns its
  // first lock, so Discard is guaranteed to request its locks in between.
  const entered = barrier()
  const drafts = barrier()
  releases.push(drafts.release)
  vi.mocked(rehearsalDraftsExist).mockImplementation(async () => {
    entered.release()
    await drafts.promise
    return false
  })
  // No expected result revision: Apply refuses right after its recovery check
  // under the write queue, which keeps the fake small but crosses both locks.
  const request = {
    report: identity as RehearsalReport,
    reviewRevision: 'reviewed'
  } as unknown as RehearsalApplyRequest

  const apply = electron.handlers.get('git-city:rehearsal-apply')!({}, request)
  await settles('Apply admission', entered.promise)
  const discard = electron.handlers.get('git-city:rehearsal-discard')!({}, root, [identity])
  // Three lock requests means both sides have asked for the locks they take
  // first, whatever the order: Apply's held lock(s) and Discard's next one.
  await settles(
    'Discard admission',
    vi.waitFor(() => expect(withRepoLock).toHaveBeenCalledTimes(3))
  )
  drafts.release()

  const [applied, discarded] = await settles('Apply and Discard', Promise.all([apply, discard]))
  expect(applied).toMatchObject({ kind: 'refused', recovery: { state: 'none' } })
  expect(discarded).toEqual({ discarded: ['r1'], failures: [] })
})
