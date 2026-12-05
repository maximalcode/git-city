import { configDefaults, defineConfig } from 'vitest/config'

/**
 * The git-op suites spawn hundreds of real git processes; running many test
 * files in parallel on Windows (with Defender scanning every temp repo) makes
 * individual commands crawl past vitest's 5s default. Longer timeout + capped
 * workers keeps the suite deterministic.
 */
export default defineConfig({
  test: {
    // agent worktrees under .claude/worktrees are whole copies of this
    // repository; their tests run from their own root, not from here (#230)
    exclude: [...configDefaults.exclude, '.claude/**'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    pool: 'threads',
    poolOptions: { threads: { maxThreads: 2, minThreads: 1 } }
  }
})
