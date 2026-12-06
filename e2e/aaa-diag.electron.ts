// experiment (#271): measure what the darwin-arm64 runner renders and how
// fast. Not for merge.
import { test, expect, _electron as electron } from '@playwright/test'
import { appWindow } from './electron-window'
import { execFileSync } from 'child_process'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

test('diag: renderer string, render mode, frame rate, main-thread load', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'city-diag-user-'))
  const root = await mkdtemp(join(tmpdir(), 'city-diag-'))
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'commit.gpgSign', 'false')
  for (let i = 0; i < 40; i++) await writeFile(join(root, `f${i}.txt`), 'x\n'.repeat(i + 1))
  git('add', '.')
  git('commit', '-m', 'base')
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${userData}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: 'http://localhost:5199' }
  })
  try {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, root)
    const gpu = await app.evaluate(async ({ app }) => {
      const info = (await app.getGPUInfo('basic')) as { gpuDevice?: unknown }
      return { feature: app.getGPUFeatureStatus(), device: info.gpuDevice }
    })
    console.log('[diag] gpu feature status', JSON.stringify(gpu))
    const page = await appWindow(app)
    await page.getByRole('button', { name: 'Open a local repository…' }).click()
    await expect(page.locator('.city-root canvas').first()).toBeVisible()
    const t0 = Date.now()
    await page.getByRole('button', { name: 'Got it', exact: true }).click()
    console.log('[diag] got-it click ms', Date.now() - t0)
    const measure = (label: string) =>
      page.evaluate(async (label) => {
        const c = document.createElement('canvas')
        const gl = (c.getContext('webgl2') || c.getContext('webgl')) as WebGLRenderingContext | null
        const ext = gl?.getExtension('WEBGL_debug_renderer_info')
        const renderer = gl
          ? ext
            ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
            : gl.getParameter(gl.RENDERER)
          : null
        const root = document.querySelector('.city-root') as HTMLElement | null
        let longTasks = 0
        let longTaskMs = 0
        const obs = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            longTasks++
            longTaskMs += e.duration
          }
        })
        try {
          obs.observe({ type: 'longtask', buffered: false })
        } catch {
          /* unsupported */
        }
        const frames: number[] = []
        let last = performance.now()
        const end = last + 5000
        while (performance.now() < end) {
          await new Promise<void>((r) => requestAnimationFrame(() => r()))
          const now = performance.now()
          frames.push(now - last)
          last = now
        }
        // Main-thread latency: how late does a 0 ms timer fire?
        const lags: number[] = []
        for (let i = 0; i < 50; i++) {
          const s = performance.now()
          await new Promise<void>((r) => setTimeout(r, 0))
          lags.push(performance.now() - s)
        }
        obs.disconnect()
        frames.sort((a, b) => a - b)
        lags.sort((a, b) => a - b)
        const q = (xs: number[], p: number) => +xs[Math.floor((xs.length - 1) * p)].toFixed(1)
        return {
          label,
          renderer,
          renderMode: root?.dataset.renderMode ?? null,
          sceneReadyMs: (window as unknown as { __gitCitySceneReadyMs?: number })
            .__gitCitySceneReadyMs,
          fps: +(frames.length / 5).toFixed(1),
          frameMs: { p50: q(frames, 0.5), p90: q(frames, 0.9), max: q(frames, 1) },
          timerLagMs: { p50: q(lags, 0.5), p90: q(lags, 0.9), max: q(lags, 1) },
          longTasks,
          longTaskMs: Math.round(longTaskMs),
          dpr: devicePixelRatio,
          size: [innerWidth, innerHeight],
          hidden: document.hidden,
          hasFocus: document.hasFocus()
        }
      }, label)
    console.log('[diag]', JSON.stringify(await measure('idle-city')))
    // Same measurement with the window blurred (another app in front).
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].blur())
    console.log('[diag]', JSON.stringify(await measure('blurred')))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus())
    const metrics = await app.evaluate(({ app }) =>
      app.getAppMetrics().map((m) => ({ type: m.type, name: m.name, cpu: m.cpu.percentCPUUsage }))
    )
    console.log('[diag] app metrics', JSON.stringify(metrics))
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
    await rm(userData, { recursive: true, force: true })
  }
})
