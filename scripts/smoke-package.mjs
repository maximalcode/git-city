import { expect as baseExpect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import assert from 'node:assert/strict'
import { waitForPackagedApply } from './smoke-package-apply.mjs'
import {
  bestEffort,
  collectFailureDiagnostics,
  installMainSpawnDiagnostics,
  printProcessDiagnostics,
  readMainSpawnDiagnostics,
  snapshotRepo,
  writeDiagnostics
} from './smoke-package-diagnostics.mjs'

const executablePath = resolve(process.argv[2])
const restarts = Number(process.env.GIT_CITY_SMOKE_RESTARTS ?? 2)
assert.ok(Number.isInteger(restarts) && restarts >= 2 && restarts <= 10)
const profile = await mkdtemp(join(tmpdir(), 'git-city-package-profile-'))
// Keep retained Git rehearsals outside Chromium's recursively cleaned cache tree.
const cache = await mkdtemp(join(tmpdir(), 'git-city-package-rehearsal-cache-'))
const repo = join(profile, 'repo')
const isWithin = (parent, candidate) => {
  const pathFromParent = relative(parent, candidate)
  return (
    pathFromParent === '' ||
    (!isAbsolute(pathFromParent) &&
      !pathFromParent.startsWith(`..${sep}`) &&
      pathFromParent !== '..')
  )
}
const diagnosticsGraceMs = Math.min(
  180_000,
  Math.max(0, Number(process.env.GIT_CITY_SMOKE_DIAGNOSTICS_GRACE_MS ?? 180_000) || 0)
)
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
execFileSync('git', ['init', '-b', 'main', repo])
git('config', 'user.name', 'Package smoke')
git('config', 'user.email', 'smoke@example.invalid')
git('config', 'commit.gpgSign', 'false')
git('config', 'core.autocrlf', 'false')
await writeFile(join(repo, 'file.txt'), 'base\n')
git('add', '.')
git('commit', '-m', 'base')
git('branch', 'topic')
const expect = baseExpect.configure({ timeout: 90_000 })
try {
  // Restart the actual packaged executable with the same user profile.
  for (let restart = 0; restart < restarts; restart++) {
    git('checkout', 'topic')
    await writeFile(join(repo, 'file.txt'), `preview ${restart}\n`)
    git('commit', '-am', `topic ${restart}`)
    const target = git('rev-parse', 'HEAD')
    git('checkout', 'main')
    const before = git('rev-parse', 'HEAD')
    const diagnosticsDir = join(
      process.cwd(),
      'test-results',
      'package-smoke',
      `${process.platform}-${restart}`
    )
    await rm(diagnosticsDir, { recursive: true, force: true })
    const expectedFile = `preview ${restart}\n`
    await writeDiagnostics(join(diagnosticsDir, 'manifest.json'), {
      platform: process.platform,
      restart,
      target,
      before,
      expectedFile: {
        path: 'file.txt',
        bytes: Buffer.byteLength(expectedFile),
        sha256: createHash('sha256').update(expectedFile).digest('hex')
      }
    })
    let app
    let page
    let failure
    let applyRequested = false
    let finalDiagnosticDeadline
    try {
      app = await electron.launch({
        executablePath,
        args: [`--user-data-dir=${profile}`, '--no-sandbox'],
        env: {
          ...process.env,
          GIT_CITY_REHEARSE_BIN: '/must-not-use-development-override',
          GIT_REHEARSE_CACHE_DIR: cache
        },
        timeout: 90_000
      })
      const mainDiagnosticsInstall = await installMainSpawnDiagnostics(app)
      const context = await app.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        resources: process.resourcesPath,
        platform: process.platform,
        arch: process.arch,
        sessionData: app.getPath('sessionData')
      }))
      assert.equal(context.packaged, true)
      const [sessionDataPath, toolCachePath] = await Promise.all([
        realpath(context.sessionData),
        realpath(cache)
      ])
      assert.equal(
        isWithin(sessionDataPath, toolCachePath),
        false,
        `Rehearsal cache ${toolCachePath} must be outside Electron sessionData ${sessionDataPath}`
      )
      page = await app.firstWindow()
      // firstWindow() can still be the initial about:blank that the app's own
      // document is about to replace; wait for the bridge (see e2e/electron-window.ts)
      await page.waitForFunction(
        () => location.protocol !== 'about:' && typeof window.gitCity === 'object',
        undefined,
        { timeout: 90_000 }
      )
      await writeDiagnostics(join(diagnosticsDir, 'diagnostics-install.json'), {
        main: mainDiagnosticsInstall,
        graceMs: diagnosticsGraceMs
      })
      page.setDefaultTimeout(90_000)
      const available = await page.evaluate(() => window.gitCity.rehearsalAvailability())
      assert.equal(available.available, true, available.message)
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      }, repo)
      await page.getByRole('button', { name: 'Open a local repository…' }).click()
      const done = page.getByRole('button', { name: 'Done', exact: true })
      await expect(page.getByRole('combobox', { name: /Rehearse mode/ })).toHaveValue('automatic')
      if (await done.isVisible()) await done.click()
      await page.getByRole('button', { name: 'Rehearse panel', exact: true }).focus()
      await page.keyboard.press('Enter')
      const targetInput = page.getByLabel('Branch or commit to merge into the current checkout')
      await expect(
        page.getByRole('complementary', { name: 'Rehearse merge', exact: true })
      ).toBeVisible()
      const again = page.getByText('Rehearse again', { exact: true })
      if (await again.isVisible()) await again.click()
      await targetInput.fill('topic')
      await page.getByRole('button', { name: 'Rehearse', exact: true }).focus()
      await page.keyboard.press('Enter')
      await expect(page.getByRole('heading', { name: 'Merge preview completed' })).toBeVisible()
      assert.equal(git('rev-parse', 'HEAD'), before)
      const applyButton = page.getByRole('button', { name: 'Apply', exact: true })
      await expect(applyButton).toBeEnabled()
      await applyButton.focus()
      await expect(applyButton).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(page.getByRole('button', { name: 'Cancel Apply', exact: true })).toBeFocused()
      const reviewedRevision = await page
        .getByRole('dialog', { name: 'Confirm Apply', exact: true })
        .getByText('Displayed review revision:', { exact: false })
        .locator('code')
        .innerText()
      assert.ok(reviewedRevision.length > 0, 'Confirmation must identify its displayed review')
      await page.keyboard.press('Tab')
      await expect(page.getByRole('button', { name: 'Apply rehearsal', exact: true })).toBeFocused()
      applyRequested = true
      await page.keyboard.press('Enter')
      await waitForPackagedApply(page)
      applyRequested = false
      assert.equal(git('rev-parse', 'HEAD'), target)
      assert.equal(await readFile(join(repo, 'file.txt'), 'utf8'), expectedFile)
      const admission = await readMainSpawnDiagnostics(app)
      const confirmed = admission.ipcRecords.filter((record) => record.phase === 'start')
      assert.equal(confirmed.length, 1, 'Apply must not be retried')
      assert.equal(confirmed[0].reviewRevision, reviewedRevision)
      assert.match(confirmed[0].expectedResultRevision, /^rr1:[0-9a-f]{40,64}$/)
      const applyProcesses = admission.records.filter((record) => record.args.includes('apply'))
      assert.equal(applyProcesses.length, 1, 'Exactly one conditional tool Apply must run')
      const expectedArgument = applyProcesses[0].args.indexOf('--expected-result-revision')
      assert.ok(expectedArgument >= 0, 'Packaged Apply must pass the expected result revision')
      assert.equal(
        applyProcesses[0].args[expectedArgument + 1],
        confirmed[0].expectedResultRevision
      )
      await writeDiagnostics(join(diagnosticsDir, 'conditional-apply.json'), admission)
      await writeDiagnostics(
        join(diagnosticsDir, 'post-apply-repo.json'),
        await snapshotRepo(repo, 'post-apply')
      )
      const binary = join(
        context.resources,
        'rehearse',
        context.platform === 'win32' ? 'git-rehearse.exe' : 'git-rehearse'
      )
      execFileSync('python3', ['scripts/smoke-rehearse.py', binary], {
        stdio: 'inherit',
        timeout: 180_000
      })
      const license = join(context.resources, 'rehearse', 'LICENSE')
      const original = await readFile(license)
      try {
        await writeFile(license, 'damaged license')
        const damaged = await page.evaluate(() => window.gitCity.rehearsalAvailability())
        assert.equal(damaged.available, false)
        assert.match(damaged.message, /Repair or reinstall/)
        const result = await page.evaluate(
          (path) => window.gitCity.rehearseMerge(path, 'topic'),
          repo
        )
        assert.notEqual(result.kind, 'report')
        assert.equal(git('rev-parse', 'HEAD'), target)
        assert.equal(
          (await page.evaluate((path) => window.gitCity.rehearsalMode(path, []), repo)).mode,
          'automatic'
        )
      } finally {
        await writeFile(license, original)
      }
      assert.equal(
        (await page.evaluate(() => window.gitCity.rehearsalAvailability())).available,
        true
      )
      console.log(JSON.stringify({ ...context, restart, smoke: 'passed' }))
    } catch (error) {
      failure = error
      const diagnostics = await collectFailureDiagnostics({
        app,
        page,
        repo,
        profile,
        directory: diagnosticsDir,
        error,
        graceMs: diagnosticsGraceMs,
        applyRequested
      })
      finalDiagnosticDeadline = diagnostics.deadlines.finalDeadline
    } finally {
      if (app) {
        const finalDeadline = finalDiagnosticDeadline ?? Date.now() + 10_000
        const mainDiagnostics = await bestEffort(
          () => readMainSpawnDiagnostics(app, finalDeadline),
          { installed: false, records: [], ipcRecords: [] },
          finalDeadline
        )
        await bestEffort(
          () => writeDiagnostics(join(diagnosticsDir, 'process-timing.json'), mainDiagnostics),
          undefined,
          finalDeadline
        )
        printProcessDiagnostics(restart, mainDiagnostics)
        const closed = await bestEffort(
          async () => {
            await app.close()
            return true
          },
          false,
          finalDeadline
        )
        if (!closed) {
          try {
            app.process().kill()
          } catch {
            // The bounded close is best effort; the original assertion remains authoritative.
          }
        }
      }
    }
    if (failure) throw failure
  }
} finally {
  await rm(profile, { recursive: true, force: true })
  await rm(cache, { recursive: true, force: true })
}
