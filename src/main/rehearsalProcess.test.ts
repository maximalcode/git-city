import { afterEach, describe, expect, it, vi } from 'vitest'
import { runGit } from './git/exec'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import {
  rehearsalCallLimit,
  runRehearsalTool,
  setRehearsalReadLimitForTests,
  stopRehearsal,
  withRehearsalExecution
} from './rehearsalProcess'
import { withRepositoryWrite } from './repositoryQueue'

let repo: string
let release: (() => void) | undefined
afterEach(async () => {
  release?.()
  setRehearsalReadLimitForTests(undefined)
  if (repo) {
    await stopRehearsal(repo)
    await rm(repo, { recursive: true, force: true })
  }
})

it('limits only read-only calls; state-changing and stoppable calls run unbounded', () => {
  setRehearsalReadLimitForTests(1234)
  for (const args of [
    ['--version'],
    ['--json', 'show', 'r1'],
    ['--json', 'list'],
    ['--json', 'recover'],
    ['--json', 'undo', '--check']
  ])
    expect(rehearsalCallLimit(args, false), args.join(' ')).toBe(1234)
  for (const args of [
    ['--json', 'apply', 'r1', '--expected-result-revision', 'x'],
    ['--json', 'undo', 'r1'],
    ['--json', 'recover', '--complete', 'r1'],
    ['--json', 'recover', '--rollback', 'r1'],
    ['--json', 'discard', 'r1'],
    ['--json', 'something-new']
  ])
    expect(rehearsalCallLimit(args, false), args.join(' ')).toBeUndefined()
  expect(rehearsalCallLimit(['--json', '--keep', 'merge', 'topic'], true)).toBeUndefined()
  expect(rehearsalCallLimit(['--json', 'show', 'r1'], true)).toBeUndefined()
})

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

describe.skipIf(process.platform === 'win32')('git-rehearse call time limits (#223)', () => {
  /** A fake tool: records its PID and a child's, then either hangs or answers after `delay`. */
  async function fakeTool(delay: string | null): Promise<string> {
    const tool = join(repo, '..', `${repo.split('/').pop()}-tool.sh`)
    await writeFile(
      tool,
      `#!/bin/sh
echo $$ > "${repo}/tool.pid"
sleep ${delay ?? 30} &
echo $! > "${repo}/child.pid"
wait
echo '{"schema":1}'
`
    )
    await chmod(tool, 0o755)
    return tool
  }
  afterEach(async () => {
    if (repo) await rm(`${repo}-tool.sh`, { force: true })
  })

  it('ends a hung read-only call, rejects it, and lets the queued write run', async () => {
    repo = await mkdtemp(join(tmpdir(), 'git-city-limit-'))
    await runGit(repo, ['init', '-b', 'main'])
    const tool = await fakeTool(null)
    setRehearsalReadLimitForTests(800)
    const hung = withRepositoryWrite(repo, () =>
      runRehearsalTool(tool, ['--json', 'recover'], repo)
    )
    const queued = vi.fn()
    const next = withRepositoryWrite(repo, async () => {
      queued()
      return 'ran'
    })
    await expect(hung).rejects.toThrow(/still on disk/)
    const pids = await Promise.all(
      ['tool.pid', 'child.pid'].map(async (file) =>
        Number(await readFile(join(repo, file), 'utf8'))
      )
    )
    // The tool itself is reaped before the call settles; its child went with the group.
    expect(alive(pids[0])).toBe(false)
    await vi.waitFor(() => expect(alive(pids[1])).toBe(false), { timeout: 2000 })
    expect(await next).toBe('ran')
    expect(queued).toHaveBeenCalledOnce()
  }, 15_000)

  it('ends a hung show in the inspection chain so the next inspection runs', async () => {
    repo = await mkdtemp(join(tmpdir(), 'git-city-limit-'))
    const tool = await fakeTool(null)
    setRehearsalReadLimitForTests(200)
    const hung = runRehearsalTool(tool, ['--json', 'show', 'r1'], repo)
    const next = runRehearsalTool('/bin/echo', ['--json', 'list'], repo)
    await expect(hung).rejects.toThrow(/did not finish within 0.2 s/)
    expect(await next).toMatchObject({ code: 0, stdout: '--json list\n' })
  }, 15_000)

  it('leaves a read-only call that answers in time untouched', async () => {
    repo = await mkdtemp(join(tmpdir(), 'git-city-limit-'))
    const tool = await fakeTool('0')
    setRehearsalReadLimitForTests(5000)
    expect(await runRehearsalTool(tool, ['--json', 'list'], repo)).toEqual({
      code: 0,
      stdout: '{"schema":1}\n',
      stderr: ''
    })
  })

  it('never cuts off a state-changing call at the read-only limit', async () => {
    repo = await mkdtemp(join(tmpdir(), 'git-city-limit-'))
    const tool = await fakeTool('0.6')
    setRehearsalReadLimitForTests(100)
    expect(await runRehearsalTool(tool, ['--json', 'apply', 'r1'], repo)).toMatchObject({
      code: 0,
      stdout: '{"schema":1}\n'
    })
  })
})

it('Stop immediately cancels preparation before any asynchronous launch work starts', async () => {
  repo = await mkdtemp(join(tmpdir(), 'git-city-pending-'))
  await runGit(repo, ['init', '-b', 'main'])
  const launch = vi.fn()
  const running = withRehearsalExecution(repo, async () => {
    launch()
    return { kind: 'error', message: 'unexpected launch' }
  })
  const stopped = await stopRehearsal(repo)
  expect(stopped.ok).toBe(true)
  expect(await running).toMatchObject({
    kind: 'error',
    message: expect.stringContaining('before launch')
  })
  expect(launch).not.toHaveBeenCalled()
})

it('Stop during queued preparation prevents launch and waits for the request to settle', async () => {
  repo = await mkdtemp(join(tmpdir(), 'git-city-pending-'))
  await runGit(repo, ['init', '-b', 'main'])
  const preparation = new Promise<void>((resolve) => {
    release = resolve
  })
  const entered = vi.fn()
  const launch = vi.fn()
  const running = withRehearsalExecution(repo, async (execution) => {
    entered()
    await preparation
    execution.check()
    launch()
    return { kind: 'error', message: 'unexpected launch' }
  })
  await vi.waitFor(() => expect(entered).toHaveBeenCalled())
  const stopped = stopRehearsal(repo)
  release!()
  expect((await stopped).ok).toBe(true)
  expect(await running).toMatchObject({
    kind: 'error',
    message: expect.stringContaining('before launch')
  })
  expect(launch).not.toHaveBeenCalled()
  expect((await stopRehearsal(repo)).ok).toBe(false)
})
