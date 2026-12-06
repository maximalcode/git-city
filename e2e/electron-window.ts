import type { ElectronApplication, Page } from '@playwright/test'

/**
 * The app's window, once it is showing the app.
 *
 * `firstWindow()` resolves when Electron creates the BrowserWindow. Under
 * Electron 45 that is before the main process's single `loadURL`/`loadFile`
 * has committed, so the page is still the initial about:blank. Every load state
 * of that empty document has already fired, which makes `waitForLoadState`
 * return at once, and the next `evaluate` dies with "Execution context was
 * destroyed" when the app's own document replaces it (#253).
 *
 * The preload bridge only exists on the app's document, so wait for that
 * instead. `waitForFunction` keeps polling across the navigation.
 */
export async function appWindow(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow()
  await page.waitForFunction(
    () => location.protocol !== 'about:' && typeof window.gitCity === 'object'
  )
  await page.waitForLoadState('domcontentloaded')
  return page
}
