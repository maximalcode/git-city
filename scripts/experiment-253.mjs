// experiment #253: temporary Windows CI measurement harness. Reverted with the
// rest of the experiment commits. Launches the app once per variant, measures
// spawn latency, CPU and rendering before and after a repository is open, and
// times one rehearsal merge.
import { _electron as electron } from '@playwright/test'
import { execFile, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const packagedExe = resolve(process.argv[2])
const e35Dir = process.env.E35_DIR
const devTool = resolve(process.env.DEV_REHEARSE_BIN ?? '')
const only = (process.env.EXP_VARIANTS ?? '').split(',').filter(Boolean)
const outDir = join(process.cwd(), 'test-results', 'exp253')
await mkdir(outDir, { recursive: true })

const variants = [
  { name: 'e45-default', exe: packagedExe, flags: '' },
  { name: 'e45-noscene', exe: packagedExe, flags: 'scene:noscene' },
  { name: 'e45-demand', exe: packagedExe, flags: 'scene:demand' },
  { name: 'e45-cap10', exe: packagedExe, flags: 'scene:cap10' },
  { name: 'e45-noeffects', exe: packagedExe, flags: 'scene:noeffects' },
  { name: 'e45-cap10-noeffects', exe: packagedExe, flags: 'scene:cap10,scene:noeffects' },
  {
    name: 'e45-swiftshader',
    exe: packagedExe,
    flags: 'use-angle=swiftshader,enable-unsafe-swiftshader'
  },
  { name: 'e45-ignore-blocklist', exe: packagedExe, flags: 'ignore-gpu-blocklist' },
  { name: 'e45-disable-gpu', exe: packagedExe, flags: 'disable-gpu' },
  { name: 'e45-unpackaged', exe: 'e45', flags: '' },
  { name: 'e35-unpackaged', exe: 'e35', flags: '' }
].filter((v) => only.length === 0 || only.includes(v.name))

const electronBinary = (which) => {
  if (which === 'e45') return createRequire(join(process.cwd(), 'package.json'))('electron')
  return createRequire(join(e35Dir, 'package.json'))('electron')
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => performance.now()

function timedExec(file, args, cwd) {
  return new Promise((done) => {
    const t = now()
    execFile(file, args, { cwd, windowsHide: true }, (error) =>
      done({ ms: Math.round(now() - t), ok: !error })
    )
  })
}

function cpuTotals() {
  return cpus().map((c) => ({ ...c.times }))
}
function cpuBusy(before, after) {
  let busy = 0
  let total = 0
  after.forEach((a, i) => {
    const b = before[i]
    const t = Object.keys(a).reduce((s, k) => s + (a[k] - b[k]), 0)
    busy += t - (a.idle - b.idle)
    total += t
  })
  return Math.round((busy / total) * 1000) / 10
}

function topProcesses() {
  if (process.platform !== 'win32') return []
  try {
    return JSON.parse(
      execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          'Get-Process | Sort-Object CPU -Descending | Select-Object -First 15 Name,Id,CPU,PriorityClass | ConvertTo-Json -Compress'
        ],
        { encoding: 'utf8', timeout: 30_000 }
      )
    )
  } catch (error) {
    return [{ error: String(error?.message ?? error) }]
  }
}

async function probe(app, page, repo, tool, label) {
  const cpuBefore = cpuTotals()
  await app.evaluate(({ app }) => app.getAppMetrics())
  const fps = await page.evaluate(
    () =>
      new Promise((done) => {
        let frames = 0
        const start = performance.now()
        const tick = () => {
          frames++
          if (performance.now() - start < 3000) requestAnimationFrame(tick)
          else done(Math.round((frames * 10000) / (performance.now() - start)) / 10)
        }
        requestAnimationFrame(tick)
      })
  )
  const metrics = await app.evaluate(({ app }) =>
    app.getAppMetrics().map((m) => ({
      type: m.type,
      pid: m.pid,
      cpu: Math.round(m.cpu.percentCPUUsage * 10) / 10,
      priority: m.priority,
      serviceName: m.serviceName
    }))
  )
  const systemBusy = cpuBusy(cpuBefore, cpuTotals())
  // Spawns from Electron's main process.
  const main = await app.evaluate(
    async (_, { repo, tool }) => {
      const cp = process.getBuiltinModule('node:child_process')
      const run = (file, args) =>
        new Promise((done) => {
          const t = performance.now()
          cp.execFile(file, args, { cwd: repo, windowsHide: true }, (error) =>
            done({ ms: Math.round(performance.now() - t), ok: !error })
          )
        })
      const out = { rehearseVersion: [], gitRevParse: [], cpuLoopMs: 0 }
      for (let i = 0; i < 4; i++) out.rehearseVersion.push((await run(tool, ['--version'])).ms)
      for (let i = 0; i < 4; i++) out.gitRevParse.push((await run('git', ['rev-parse', 'HEAD'])).ms)
      const t = performance.now()
      let x = 0
      for (let i = 0; i < 2e7; i++) x = (x + i * 7) % 1000003
      out.cpuLoopMs = Math.round(performance.now() - t) + (x < 0 ? 1 : 0)
      return out
    },
    { repo, tool }
  )
  // Same spawns from this unrelated Node process, while the app is running.
  const outside = { rehearseVersion: [], gitRevParse: [], cpuLoopMs: 0 }
  for (let i = 0; i < 4; i++)
    outside.rehearseVersion.push((await timedExec(tool, ['--version'], repo)).ms)
  for (let i = 0; i < 4; i++)
    outside.gitRevParse.push((await timedExec('git', ['rev-parse', 'HEAD'], repo)).ms)
  const t = now()
  let x = 0
  for (let i = 0; i < 2e7; i++) x = (x + i * 7) % 1000003
  outside.cpuLoopMs = Math.round(now() - t) + (x < 0 ? 1 : 0)
  const result = { label, fps, systemBusy, metrics, main, outside }
  console.log(`[exp253] ${JSON.stringify(result)}`)
  return result
}

const results = []
for (const variant of variants) {
  const profile = await mkdtemp(join(tmpdir(), 'exp253-profile-'))
  const cache = await mkdtemp(join(tmpdir(), 'exp253-cache-'))
  const repo = join(profile, 'repo')
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  execFileSync('git', ['init', '-b', 'main', repo])
  git('config', 'user.name', 'Experiment')
  git('config', 'user.email', 'exp@example.invalid')
  git('config', 'commit.gpgSign', 'false')
  await writeFile(join(repo, 'file.txt'), 'base\n')
  git('add', '.')
  git('commit', '-m', 'base')
  git('checkout', '-b', 'topic')
  await writeFile(join(repo, 'file.txt'), 'topic\n')
  git('commit', '-am', 'topic')
  git('checkout', 'main')

  const packaged = variant.exe !== 'e45' && variant.exe !== 'e35'
  const record = { variant: variant.name, flags: variant.flags }
  results.push(record)
  let app
  try {
    const executablePath = packaged ? variant.exe : electronBinary(variant.exe)
    const tool = packaged
      ? join(resolve(variant.exe, '..'), 'resources', 'rehearse', 'git-rehearse.exe')
      : devTool
    const env = {
      ...process.env,
      GIT_REHEARSE_CACHE_DIR: cache,
      GIT_CITY_EXPERIMENT_253: variant.flags
    }
    delete env.ELECTRON_RENDERER_URL
    env.GIT_CITY_REHEARSE_BIN = packaged ? '/must-not-use-development-override' : devTool
    app = await electron.launch({
      executablePath,
      args: [...(packaged ? [] : [process.cwd()]), `--user-data-dir=${profile}`, '--no-sandbox'],
      env,
      timeout: 90_000
    })
    record.electron = await app.evaluate(() => ({
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node
    }))
    const page = await app.firstWindow()
    page.setDefaultTimeout(90_000)
    await page.waitForLoadState('load')
    await sleep(3000)
    record.gpuFeatureStatus = await app.evaluate(({ app }) => app.getGPUFeatureStatus())
    record.gpuInfoBasic = await app.evaluate(({ app }) =>
      Promise.race([
        app.getGPUInfo('basic'),
        new Promise((r) => setTimeout(() => r('timeout'), 15000))
      ])
    )
    record.webgl = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
      if (!gl) return { context: null }
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      const info = {
        context: gl instanceof WebGL2RenderingContext ? 'webgl2' : 'webgl',
        vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : null,
        renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null
      }
      gl.getExtension('WEBGL_lose_context')?.loseContext()
      return info
    })
    console.log(
      `[exp253] ${variant.name} ${JSON.stringify({ electron: record.electron, webgl: record.webgl, gpuFeatureStatus: record.gpuFeatureStatus })}`
    )
    record.welcome = await probe(app, page, repo, tool, `${variant.name}/welcome`)

    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, repo)
    await page.getByRole('button', { name: 'Open a local repository…' }).click()
    await page.getByRole('button', { name: 'Play history' }).waitFor()
    await sleep(5000)
    record.canvasCount = await page.evaluate(() => document.querySelectorAll('canvas').length)
    record.processesBefore = topProcesses()
    record.open = await probe(app, page, repo, tool, `${variant.name}/open`)
    const t = now()
    const merge = await Promise.race([
      page.evaluate(
        (path) => window.gitCity.rehearseMerge(path, 'topic').then((r) => r.kind),
        repo
      ),
      sleep(150_000).then(() => 'timeout-150s')
    ])
    record.merge = { ms: Math.round(now() - t), kind: merge }
    record.processesAfter = topProcesses()
    record.after = await probe(app, page, repo, tool, `${variant.name}/after-merge`)
    console.log(`[exp253] ${variant.name} merge ${JSON.stringify(record.merge)}`)
  } catch (error) {
    record.error = String(error?.stack ?? error)
    console.log(`[exp253] ${variant.name} error ${record.error}`)
  } finally {
    if (app) {
      await Promise.race([app.close().catch(() => {}), sleep(15_000)])
      try {
        app.process().kill()
      } catch {
        // already gone
      }
    }
    await writeFile(join(outDir, 'results.json'), JSON.stringify(results, null, 2))
  }
}

const median = (xs) =>
  xs?.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null
console.log('\n[exp253] SUMMARY')
for (const r of results) {
  const row = (p) =>
    p
      ? `fps=${p.fps} sysCPU=${p.systemBusy}% mainRehearse=${median(p.main.rehearseVersion)}ms mainGit=${median(p.main.gitRevParse)}ms outRehearse=${median(p.outside.rehearseVersion)}ms outGit=${median(p.outside.gitRevParse)}ms mainLoop=${p.main.cpuLoopMs}ms outLoop=${p.outside.cpuLoopMs}ms gpuProcCPU=${p.metrics.filter((m) => m.type === 'GPU').map((m) => m.cpu)} rendererCPU=${p.metrics.filter((m) => m.type === 'Tab').map((m) => m.cpu)}`
      : 'n/a'
  console.log(
    `${r.variant} electron=${r.electron?.electron} webgl=${r.webgl?.renderer} canvases=${r.canvasCount}`
  )
  console.log(`  welcome: ${row(r.welcome)}`)
  console.log(`  open:    ${row(r.open)}`)
  console.log(`  merge:   ${JSON.stringify(r.merge)}`)
  console.log(`  after:   ${row(r.after)}`)
  if (r.error) console.log(`  error: ${r.error.split('\n')[0]}`)
}
