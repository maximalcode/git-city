import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, realpath, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { runGit } from './git/exec'
import { rehearsalAvailability, runRehearsalTool } from './rehearsal'
import { inspectRecovery, inspectRecoveryBeforeWrite } from './rehearsalRecovery'

vi.mock('./rehearsal', () => ({ rehearsalAvailability: vi.fn(), runRehearsalTool: vi.fn() }))
beforeEach(() => {
  vi.mocked(rehearsalAvailability).mockResolvedValue({
    available: true,
    configured: true,
    message: ''
  })
})

it.each([
  { schema: 99, state: 'after_ref_change', rehearsal: 'id', operation: 'apply' },
  { schema: 1, state: 'future_state', rehearsal: 'id', operation: 'apply' },
  { schema: 1, state: 'none' },
  { schema: 1, state: 'after_ref_change' },
  { schema: 1, kind: 'refused', message: 'Damaged journal; index.lock must not trigger a retry' }
])(
  'blocks unsupported recovery documents without offering repair actions (%j)',
  async (document) => {
    vi.mocked(runRehearsalTool)
      .mockClear()
      .mockResolvedValue({
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          repository: process.cwd(),
          action: 'inspect',
          can_complete: true,
          can_rollback: true,
          ...document
        })
      })
    const recovery = await inspectRecovery('/configured/tool', process.cwd())
    expect(recovery.state).toBe('unknown')
    expect(recovery.can_complete).toBe(false)
    expect(recovery.can_rollback).toBe(false)
    expect(runRehearsalTool).toHaveBeenCalledExactlyOnceWith(
      '/configured/tool',
      ['--json', 'recover'],
      process.cwd()
    )
  }
)

it('tolerates optional additions to a valid recovery status', async () => {
  vi.mocked(runRehearsalTool).mockResolvedValue({
    code: 0,
    stderr: '',
    stdout: JSON.stringify({
      schema: 1,
      repository: process.cwd(),
      action: 'inspect',
      state: 'none',
      can_complete: false,
      can_rollback: false,
      message: 'An optional explanation'
    })
  })
  expect((await inspectRecovery('/configured/tool', process.cwd())).state).toBe('none')
})

describe('the recovery check before an ordinary write (#222)', () => {
  let root = ''
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'git-city-write-recovery-')))
    await runGit(root, ['init', '-b', 'main'])
    vi.mocked(rehearsalAvailability).mockClear()
    vi.mocked(runRehearsalTool)
      .mockClear()
      .mockResolvedValue({
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          schema: 1,
          repository: root,
          action: 'inspect',
          state: 'after_ref_change',
          rehearsal: 'id-1',
          operation: 'apply',
          can_complete: true,
          can_rollback: true
        })
      })
  })
  afterEach(() => rm(root, { recursive: true, force: true }))
  const spawns = (): number =>
    vi.mocked(rehearsalAvailability).mock.calls.length +
    vi.mocked(runRehearsalTool).mock.calls.length

  it('spawns nothing when no journal exists, even beside the lock file', async () => {
    expect((await inspectRecoveryBeforeWrite('/configured/tool', root)).state).toBe('none')
    await writeFile(join(root, '.git/rehearse-apply.lock'), '')
    expect((await inspectRecoveryBeforeWrite('/configured/tool', root)).state).toBe('none')
    expect(spawns()).toBe(0)
  })

  it('asks the tool exactly as before when a journal exists, and blocks', async () => {
    await writeFile(join(root, '.git/rehearse-apply'), 'journal')
    const recovery = await inspectRecoveryBeforeWrite('/configured/tool', root)
    expect(recovery.state).toBe('after_ref_change')
    expect(rehearsalAvailability).toHaveBeenCalledExactlyOnceWith('/configured/tool')
    expect(runRehearsalTool).toHaveBeenCalledExactlyOnceWith(
      '/configured/tool',
      ['--json', 'recover'],
      root
    )
  })

  it('leaves the full inspection used by Apply, Undo and Recover asking the tool', async () => {
    expect((await inspectRecovery('/configured/tool', root)).state).toBe('after_ref_change')
    expect(spawns()).toBe(2)
  })
})
