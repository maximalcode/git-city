import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { makeTempRepo, type FixtureRepo } from './fixtures'
import { createTag, deleteTag, listTags } from './tags'
import { getRebaseTodo, runInteractiveRebase, shellQuotePath } from './rebaseInteractive'
import { getWorkingStatus } from './status'

const cleanups: string[] = []
afterAll(() => {
  for (const p of cleanups) rmSync(p, { recursive: true, force: true })
})
function repo(): FixtureRepo {
  const r = makeTempRepo()
  cleanups.push(r.path)
  return r
}

/** commits that each touch a DIFFERENT file → reordering never conflicts */
function fourCommits(): FixtureRepo {
  const r = repo()
  r.write('a.txt', 'a\n')
  r.commitAll('A')
  r.write('b.txt', 'b\n')
  r.commitAll('B')
  r.write('c.txt', 'c\n')
  r.commitAll('C')
  r.write('d.txt', 'd\n')
  r.commitAll('D')
  return r
}
const subjects = (r: FixtureRepo): string[] => r.git('log', '--format=%s').trim().split('\n')

/**
 * Run `fn` with the OS temp dir pointed at a fresh directory named `name`, and
 * return that directory so the test can check what was left in it.
 */
async function withTempDir<T>(
  name: string,
  fn: () => Promise<T>
): Promise<{ dir: string; result: T }> {
  const parent = mkdtempSync(join(tmpdir(), 'gitcity-test-226-'))
  cleanups.push(parent)
  const dir = join(parent, name)
  mkdirSync(dir)
  const keys = ['TMPDIR', 'TEMP', 'TMP'] as const
  const saved = keys.map((k) => process.env[k])
  for (const k of keys) process.env[k] = dir
  try {
    expect(tmpdir()).toBe(dir)
    return { dir, result: await fn() }
  } finally {
    keys.forEach((k, i) => {
      if (saved[i] === undefined) delete process.env[k]
      else process.env[k] = saved[i]
    })
  }
}

describe('tags', () => {
  it('creates, lists and deletes tags', async () => {
    const r = repo()
    r.write('a.txt', 'x\n')
    r.commitAll('init')

    expect((await createTag(r.path, 'v1.0')).ok).toBe(true)
    let tags = await listTags(r.path)
    expect(tags.map((t) => t.name)).toContain('v1.0')
    expect(tags[0].target).toMatch(/^[0-9a-f]{7}$/)

    expect((await deleteTag(r.path, 'v1.0')).ok).toBe(true)
    tags = await listTags(r.path)
    expect(tags.map((t) => t.name)).not.toContain('v1.0')
  })

  it('rejects an empty tag name', async () => {
    const r = repo()
    r.write('a.txt', 'x\n')
    r.commitAll('init')
    expect((await createTag(r.path, '  ')).ok).toBe(false)
  })

  it('rejects option-like names — a tag named "-d" with a ref must not delete', async () => {
    const r = repo()
    r.write('a.txt', 'x\n')
    r.commitAll('init')
    expect((await createTag(r.path, 'victim')).ok).toBe(true)

    // without the guard this would run `git tag -d victim`
    const res = await createTag(r.path, '-d', 'victim')
    expect(res.ok).toBe(false)
    expect((await listTags(r.path)).map((t) => t.name)).toContain('victim')

    expect((await deleteTag(r.path, '--delete')).ok).toBe(false)
  })
})

describe('getRebaseTodo', () => {
  it('reports the base commit and detects merges in range', async () => {
    const r = fourCommits()
    const { entries, base, hasMerges } = await getRebaseTodo(r.path, 2) // [D, C]
    expect(entries.map((e) => e.subject)).toEqual(['D', 'C'])
    expect(hasMerges).toBe(false)
    // base = parent of the oldest entry (C) = B
    expect(base).toBe(r.git('rev-parse', 'HEAD~2').trim())
  })

  it('reaches the root with a null base and flags merge commits', async () => {
    const r = repo()
    r.write('a.txt', 'a\n')
    r.commitAll('A')
    r.git('switch', '-c', 'side')
    r.write('s.txt', 's\n')
    r.commitAll('S')
    r.git('switch', 'main')
    r.write('m.txt', 'm\n')
    r.commitAll('M')
    r.git('merge', '--no-ff', 'side', '-m', 'merge side')

    const { base, hasMerges } = await getRebaseTodo(r.path, 100)
    expect(base).toBeNull() // range reaches the root commit
    expect(hasMerges).toBe(true)
  })
})

describe('shellQuotePath', () => {
  it('single-quotes, escapes embedded single quotes and uses forward slashes', () => {
    expect(shellQuotePath('/tmp/a b/todo')).toBe(`'/tmp/a b/todo'`)
    expect(shellQuotePath(`/tmp/it's "$x" \`y\``)).toBe(`'/tmp/it'\\''s "$x" \`y\`'`)
    expect(shellQuotePath('C:\\Users\\Jo Do\\AppData\\Local\\Temp\\gitcity-rebase-x\\todo')).toBe(
      `'C:/Users/Jo Do/AppData/Local/Temp/gitcity-rebase-x/todo'`
    )
  })
})

describe('interactive rebase', () => {
  it('drops a commit (and leaves nothing behind in the temp dir)', async () => {
    const r = fourCommits()
    const { entries, base } = await getRebaseTodo(r.path, 3) // D, C, B (newest first)
    const marked = entries.map((e) => (e.subject === 'C' ? { ...e, action: 'drop' as const } : e))
    const { dir, result: res } = await withTempDir('tmp', () =>
      runInteractiveRebase(r.path, base, marked)
    )
    expect(res.ok).toBe(true)
    expect(subjects(r)).toEqual(['D', 'B', 'A'])
    expect(existsSync(join(r.path, 'c.txt'))).toBe(false)
    expect((await getWorkingStatus(r.path)).opState).toBe('none')
    // the private todo directory must be gone
    expect(readdirSync(dir)).toEqual([])
  })

  it('works when the temp path holds spaces and shell metacharacters', async () => {
    const r = fourCommits()
    const { entries, base } = await getRebaseTodo(r.path, 3)
    const marked = entries.map((e) => (e.subject === 'C' ? { ...e, action: 'drop' as const } : e))
    // every character that would break a double-quoted `cp "…"`, plus a single
    // quote. Windows does not allow `"` in a file name, so it is left out there.
    const name =
      process.platform === 'win32' ? `my tmp $HOME \`id\` it's` : `my tmp "q" $HOME \`id\` it's`
    const { dir, result: res } = await withTempDir(name, () =>
      runInteractiveRebase(r.path, base, marked)
    )
    expect(res.ok).toBe(true)
    expect(subjects(r)).toEqual(['D', 'B', 'A'])
    expect(readdirSync(dir)).toEqual([])
  })

  it('reorders commits', async () => {
    const r = fourCommits()
    const { entries, base } = await getRebaseTodo(r.path, 2) // [D, C]
    // swap → [C, D] newest-first  ⇒ history top becomes C
    const swapped = [entries[1], entries[0]]
    const res = await runInteractiveRebase(r.path, base, swapped)
    expect(res.ok).toBe(true)
    expect(subjects(r).slice(0, 2)).toEqual(['C', 'D'])
  })

  it('squashes a commit into the one below it', async () => {
    const r = fourCommits()
    const { entries, base } = await getRebaseTodo(r.path, 2) // [D, C]
    // squash D into C → one combined commit; total count drops by one
    const marked = entries.map((e) => (e.subject === 'D' ? { ...e, action: 'squash' as const } : e))
    const before = subjects(r).length
    const res = await runInteractiveRebase(r.path, base, marked)
    expect(res.ok).toBe(true)
    expect(subjects(r).length).toBe(before - 1)
    // both files survive the squash
    expect(existsSync(join(r.path, 'c.txt'))).toBe(true)
    expect(existsSync(join(r.path, 'd.txt'))).toBe(true)
  })

  it('stops on conflict and leaves the repo mid-rebase', async () => {
    const r = repo()
    r.write('f.txt', 'base\n')
    r.commitAll('base')
    r.write('f.txt', 'one\n')
    r.commitAll('one')
    r.write('f.txt', 'two\n')
    r.commitAll('two')
    // reorder the two conflicting edits to force a conflict
    const { entries, base } = await getRebaseTodo(r.path, 2)
    const swapped = [entries[1], entries[0]]
    const { dir, result: res } = await withTempDir('tmp', () =>
      runInteractiveRebase(r.path, base, swapped)
    )
    expect(res.ok).toBe(false)
    expect(res.code).toBe('conflict')
    expect((await getWorkingStatus(r.path)).opState).toBe('rebase')
    // a failed rebase still removes its private todo directory
    expect(readdirSync(dir)).toEqual([])
    // clean up so afterAll can remove the dir
    r.git('rebase', '--abort')
  })
})
