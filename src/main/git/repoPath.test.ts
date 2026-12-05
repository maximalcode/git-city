import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertInsideRepo, containedRepoPath, lexicalRepoPath, repoPathOrRefusal } from './repoPath'
import { FriendlyError } from './result'

/**
 * #232: the one containment check for renderer paths the main process reads,
 * writes or opens itself. A temp folder holds `repo/` and a sibling
 * `repo-evil/` (a bare prefix check would admit it) plus `outside/`.
 */

let base: string
let repo: string
let outside: string
const noSymlinks = process.platform === 'win32'

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'git-city-contain-'))
  repo = join(base, 'repo')
  outside = join(base, 'outside')
  mkdirSync(join(repo, 'src', 'deep'), { recursive: true })
  mkdirSync(outside)
  mkdirSync(join(base, 'repo-evil'))
  writeFileSync(join(repo, 'a.txt'), 'a')
  writeFileSync(join(repo, 'src', 'deep', 'b.txt'), 'b')
  writeFileSync(join(outside, 'secret.txt'), 'secret')
  if (!noSymlinks) {
    symlinkSync('a.txt', join(repo, 'link-in'))
    symlinkSync(join(outside, 'secret.txt'), join(repo, 'link-out'))
    symlinkSync(outside, join(repo, 'dir-out'))
    symlinkSync(join(repo, 'src'), join(repo, 'dir-in'))
    symlinkSync(join(outside, 'not-there.txt'), join(repo, 'dangling-out'))
  }
})

afterAll(() => {
  rmSync(base, { recursive: true, force: true })
})

describe('lexicalRepoPath', () => {
  it.each([
    ['a.txt', ['a.txt']],
    ['src/deep/b.txt', ['src', 'deep', 'b.txt']],
    ['src/../a.txt', null],
    ['../outside/secret.txt', null],
    ['..', null],
    ['../repo-evil/x', null],
    ['/etc/passwd', null],
    ['C:\\Windows\\win.ini', null],
    ['C:relative.txt', null],
    ['c:/x', null],
    ['\\\\server\\share\\x', null],
    ['src\\..\\..\\outside\\secret.txt', null],
    ['..\\outside', null],
    ['nul\0byte', null],
    ['..foo/bar..', ['..foo', 'bar..']]
  ])('%j', (rel, parts) => {
    const root = '/some/repo'
    expect(lexicalRepoPath(root, rel)).toBe(parts === null ? null : resolve(root, ...parts))
  })
})

describe('containedRepoPath', () => {
  it('admits a plain relative file and returns its absolute path', async () => {
    expect(await containedRepoPath(repo, 'a.txt')).toBe(resolve(repo, 'a.txt'))
  })

  it('admits a nested file', async () => {
    expect(await containedRepoPath(repo, 'src/deep/b.txt')).toBe(resolve(repo, 'src/deep/b.txt'))
  })

  it('admits a file that does not exist yet in an existing folder', async () => {
    expect(await containedRepoPath(repo, 'src/new.txt')).toBe(resolve(repo, 'src/new.txt'))
  })

  it('admits a file under folders that do not exist yet', async () => {
    expect(await containedRepoPath(repo, 'x/y/z.txt')).toBe(resolve(repo, 'x/y/z.txt'))
  })

  it('refuses `..`, absolute and Windows-shaped escapes', async () => {
    for (const rel of [
      '../outside/secret.txt',
      join(outside, 'secret.txt'),
      '..\\outside\\secret.txt',
      'C:\\x.txt'
    ]) {
      expect(await containedRepoPath(repo, rel)).toBeNull()
    }
  })

  it.skipIf(noSymlinks)('admits a symlink inside the repo that points inside it', async () => {
    expect(await containedRepoPath(repo, 'link-in')).toBe(resolve(repo, 'link-in'))
    expect(await containedRepoPath(repo, 'dir-in/deep/b.txt')).toBe(
      resolve(repo, 'dir-in/deep/b.txt')
    )
  })

  it.skipIf(noSymlinks)('refuses a symlink inside the repo that points outside', async () => {
    expect(await containedRepoPath(repo, 'link-out')).toBeNull()
    expect(await containedRepoPath(repo, 'dir-out/secret.txt')).toBeNull()
    expect(await containedRepoPath(repo, 'dir-out/new/file.txt')).toBeNull()
  })

  it.skipIf(noSymlinks)('refuses a dangling symlink, since a write would follow it', async () => {
    expect(await containedRepoPath(repo, 'dangling-out')).toBeNull()
  })

  it.skipIf(noSymlinks)('without followLink, checks only the folders leading to it', async () => {
    expect(await containedRepoPath(repo, 'link-out', { followLink: false })).toBe(
      resolve(repo, 'link-out')
    )
    expect(await containedRepoPath(repo, 'dir-out/secret.txt', { followLink: false })).toBeNull()
  })

  it.skipIf(noSymlinks)(
    'accepts a repository path that is itself reached via a symlink',
    async () => {
      const alias = join(base, 'alias')
      symlinkSync(repo, alias)
      expect(await containedRepoPath(alias, 'a.txt')).toBe(resolve(alias, 'a.txt'))
      expect(await containedRepoPath(alias, 'src/new.txt')).toBe(resolve(alias, 'src/new.txt'))
    }
  )
})

describe('refusal shapes', () => {
  it('repoPathOrRefusal returns the uniform friendly failure', async () => {
    expect(await repoPathOrRefusal(repo, 'a.txt')).toEqual({ abs: resolve(repo, 'a.txt') })
    const r = await repoPathOrRefusal(repo, '../outside/secret.txt')
    expect('refusal' in r && r.refusal).toMatchObject({
      ok: false,
      code: 'unknown',
      friendly: true
    })
  })

  it('assertInsideRepo throws a FriendlyError', async () => {
    await expect(assertInsideRepo(repo, '../outside/secret.txt')).rejects.toBeInstanceOf(
      FriendlyError
    )
    await expect(assertInsideRepo(repo, 'a.txt')).resolves.toBe(resolve(repo, 'a.txt'))
  })
})
