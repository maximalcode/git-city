import { rm } from 'fs/promises'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, expect, it, vi } from 'vitest'
import { makeTempRepo } from './git/fixtures'
import { runGit, runGitBuffer } from './git/exec'
import { openObjectReader, type ObjectReader } from './git/catFileBatch'
import {
  REHEARSAL_REVIEW_BLOB_LIMIT,
  rehearsalReviewFile,
  rehearsalReviewFiles,
  rehearsalReviewSummary
} from './rehearsalReview'
import { rehearsalShow } from './rehearsal'
import { resolveRehearsalEndpoints } from './rehearsalComparison'
import type { RehearsalReport, RehearsalReviewFileView } from '../shared/types'

vi.mock('./rehearsal', () => ({ rehearsalShow: vi.fn() }))
vi.mock('./rehearsalComparison', () => ({ resolveRehearsalEndpoints: vi.fn() }))
vi.mock('./git/catFileBatch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./git/catFileBatch')>()
  return { ...actual, openObjectReader: vi.fn(actual.openObjectReader) }
})

/** The per-object commands the batch reader replaced (#252), one spawn per read. */
function perObjectReader(root: string): ObjectReader {
  return {
    info: async (objectId) => {
      const size = Number(
        (await runGit(root, ['--no-replace-objects', 'cat-file', '-s', objectId])).trim()
      )
      return { type: 'blob', size }
    },
    blob: (objectId, maxBytes) =>
      runGitBuffer(root, ['--no-replace-objects', 'cat-file', 'blob', objectId], maxBytes),
    close: () => {}
  }
}

const sandbox = makeTempRepo('git-city-review-batch-')
const origin = makeTempRepo('git-city-review-batch-origin-')
const identity = {
  id: 'batch-equivalence',
  repository: origin.path,
  repository_id: 'batch-repo',
  origin_worktree: origin.path
}
afterAll(async () => {
  await rm(sandbox.path, { recursive: true, force: true })
  await rm(origin.path, { recursive: true, force: true })
})

it('serves byte-identical review output through the batch reader and per-object reads', async () => {
  origin.write('origin.txt', 'origin\n')
  origin.commitAll('origin')
  const writeBytes = (rel: string, bytes: Uint8Array): void =>
    writeFileSync(join(sandbox.path, rel), bytes)
  const big = (fill: string): string => fill.repeat(REHEARSAL_REVIEW_BLOB_LIMIT + 1)
  sandbox.write('modified.txt', 'one\ntwo\nthree\n')
  sandbox.write('deleted.txt', 'gone\n')
  sandbox.write('renamed-old.txt', 'kept across a rename\nsecond line\n')
  sandbox.write('mode.sh', 'echo mode\n')
  sandbox.write('big.txt', big('a'))
  sandbox.write('crlf.txt', 'a\r\nb\r\n')
  writeBytes('binary.dat', Buffer.from([0, 1, 2, 3]))
  writeBytes('latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]))
  sandbox.commitAll('before')
  const nestedBefore = sandbox.git('rev-parse', 'HEAD').trim()
  sandbox.git('update-index', '--add', '--cacheinfo', `160000,${nestedBefore},module`)
  sandbox.git('commit', '-m', 'gitlink')
  const before = sandbox.git('rev-parse', 'HEAD').trim()

  sandbox.write('modified.txt', 'one\n2\nthree\nfour\n')
  sandbox.git('rm', '-q', '--', 'deleted.txt')
  sandbox.git('mv', 'renamed-old.txt', 'renamed-new.txt')
  sandbox.write('added.txt', 'brand new\n')
  sandbox.write('big.txt', big('b'))
  sandbox.write('crlf.txt', 'a\r\nB\r\n')
  writeBytes('binary.dat', Buffer.from([0, 9, 9, 3]))
  writeBytes('latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xe8, 0x0a]))
  sandbox.write('empty.txt', '')
  sandbox.git('add', '-A')
  sandbox.git('update-index', '--chmod=+x', '--', 'mode.sh')
  // Stage the symlink through the index so hosts without symlinks run this too.
  const linkTarget = join(origin.path, 'link-target')
  writeFileSync(linkTarget, '../modified.txt')
  const link = sandbox.git('hash-object', '-w', '--', linkTarget).trim()
  sandbox.git('update-index', '--add', '--cacheinfo', `120000,${link},link`)
  sandbox.git('update-index', '--add', '--cacheinfo', `160000,${before},module`)
  sandbox.git('commit', '-m', 'after')
  const after = sandbox.git('rev-parse', 'HEAD').trim()

  const report: RehearsalReport = {
    schema: 1,
    ...identity,
    sandbox: sandbox.path,
    command: ['merge', 'topic'],
    checkout: { kind: 'branch', target: 'main' },
    pre_state: { HEAD: before },
    lifecycle: 'kept',
    outcome: 'clean',
    conflicted: false,
    conflicts: [],
    refs: [{ name: 'HEAD', before, after }],
    drift: [],
    drift_unexpected: false
  }
  vi.mocked(rehearsalShow).mockResolvedValue({ kind: 'report', report })
  vi.mocked(resolveRehearsalEndpoints).mockResolvedValue([before, after])

  const review = async () => {
    const summary = await rehearsalReviewSummary('/tool', identity)
    const files = await rehearsalReviewFiles(
      '/tool',
      identity,
      summary.reviewRevision,
      'tracked-worktree'
    )
    // The page already classifies and diffs every entry; the content views
    // add bytes and hunks, so read those for a representative few. Every
    // request repeats the frozen-state checks, which dominate its cost.
    const reads: Array<[string, RehearsalReviewFileView]> = [
      ['modified.txt', 'changes'],
      ['crlf.txt', 'changes'],
      ['crlf.txt', 'after'],
      ['latin1.txt', 'before'],
      ['link', 'after'],
      ['module', 'changes']
    ]
    const contents = []
    for (const [path, view] of reads) {
      const entry = files.entries.find((candidate) => candidate.newPath === path)!
      contents.push(
        await rehearsalReviewFile(
          '/tool',
          identity,
          summary.reviewRevision,
          'tracked-worktree',
          entry.entryId,
          view
        )
      )
    }
    return { summary, files, contents }
  }

  const batched = await review()
  vi.mocked(openObjectReader).mockImplementation(perObjectReader)
  const perObject = await review()
  vi.mocked(openObjectReader).mockReset()

  expect(batched).toEqual(perObject)
  // Prove the fixture reaches every classification the reader feeds.
  const entries = batched.files.entries
  expect(new Set(entries.map((entry) => entry.type))).toEqual(
    new Set(['text', 'binary', 'symlink', 'gitlink', 'mode'])
  )
  expect(entries.find((entry) => entry.newPath === 'big.txt')?.text.changes).toBe('too-large')
  expect(entries.find((entry) => entry.newPath === 'latin1.txt')?.binary).toBe(true)
  expect(entries.find((entry) => entry.newPath === 'renamed-new.txt')?.change).toBe('renamed')
  expect(
    batched.contents.find((file) => file.entry.newPath === 'crlf.txt' && file.view === 'after')
      ?.text
  ).toBe('a\r\nB\r\n')
})

// Runs on the fixture and mocked report the test above left in place.
it('fails the page when the blob process fails, instead of marking files missing', async () => {
  const actual = await vi.importActual<typeof import('./git/catFileBatch')>('./git/catFileBatch')
  const outside = mkdtempSync(join(tmpdir(), 'git-city-review-not-a-repo-'))
  // Sizes come from the sandbox; every blob read goes to a git that exits at once.
  vi.mocked(openObjectReader).mockImplementation((root) => {
    const sizes = actual.openObjectReader(root)
    const broken = actual.openObjectReader(outside)
    return {
      info: (objectId) => sizes.info(objectId),
      blob: (objectId, maxBytes) => broken.blob(objectId, maxBytes),
      close: () => {
        sizes.close()
        broken.close()
      }
    }
  })
  const unhandled: unknown[] = []
  const record = (reason: unknown): void => void unhandled.push(reason)
  process.on('unhandledRejection', record)
  try {
    const summary = await rehearsalReviewSummary('/tool', identity)
    await expect(
      rehearsalReviewFiles('/tool', identity, summary.reviewRevision, 'tracked-worktree')
    ).rejects.toThrow()
    const entry = summary.changeMap['tracked-worktree'].find(
      (candidate) => candidate.newPath === 'modified.txt'
    )!
    await expect(
      rehearsalReviewFile(
        '/tool',
        identity,
        summary.reviewRevision,
        'tracked-worktree',
        entry.entryId,
        'after'
      )
    ).rejects.toThrow()
    // Let any waiter rejected after its caller gave up surface.
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(unhandled).toEqual([])
  } finally {
    process.off('unhandledRejection', record)
    vi.mocked(openObjectReader).mockReset()
    await rm(outside, { recursive: true, force: true })
  }
})
