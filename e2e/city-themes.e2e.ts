import { test, expect, type Page } from '@playwright/test'

// Count GPU draw calls in the page so a frozen render loop is observable.
// Patches getContext before any page script runs, so it wraps whatever WebGL
// context react-three-fiber creates.
const installDrawCounter = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const w = window as unknown as { __draws: number }
    w.__draws = 0
    const proto = HTMLCanvasElement.prototype
    const orig = proto.getContext
    proto.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ctx: any = (orig as any).call(this, type, ...rest)
      if (ctx && (type === 'webgl2' || type === 'webgl') && !ctx.__patched) {
        ctx.__patched = true
        const de = ctx.drawElements.bind(ctx)
        const da = ctx.drawArrays.bind(ctx)
        ctx.drawElements = (...a: unknown[]) => {
          w.__draws++
          return de(...a)
        }
        ctx.drawArrays = (...a: unknown[]) => {
          w.__draws++
          return da(...a)
        }
      }
      return ctx
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any
  })
}

const draws = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { __draws: number }).__draws)

/** draw calls counted over `ms` — 0 means the render loop is frozen */
const drawsOver = async (page: Page, ms: number): Promise<number> => {
  const before = await draws(page)
  await page.waitForTimeout(ms)
  return (await draws(page)) - before
}

/** draw calls made while `act` runs and for `ms` after it */
const drawsDuring = async (page: Page, act: () => Promise<void>, ms: number): Promise<number> => {
  const before = await draws(page)
  await act()
  await page.waitForTimeout(ms)
  return (await draws(page)) - before
}

/** the r3f camera position via the DEV probe CameraRig exposes, or null */
const camPos = (page: Page): Promise<[number, number, number] | null> =>
  page.evaluate(() => {
    const c = (
      window as unknown as { __gitCityCam?: { position: { x: number; y: number; z: number } } }
    ).__gitCityCam
    return c ? [c.position.x, c.position.y, c.position.z] : null
  })

// the r3f scene canvas is authored before the minimap's 2D canvas, so `.first()`
// disambiguates the two `.city-root canvas` matches
const sceneCanvas = (page: Page) => page.locator('.city-root canvas').first()

/** right-drag across the middle of the canvas — MapControls orbits on it */
const dragOrbit = async (page: Page): Promise<void> => {
  const b = await sceneCanvas(page).boundingBox()
  if (!b) throw new Error('no canvas box')
  const cx = b.x + b.width / 2
  const cy = b.y + b.height / 2
  await page.mouse.move(cx, cy)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(cx + 160, cy + 50, { steps: 10 })
  await page.mouse.up({ button: 'right' })
}

const maxDelta = (a: [number, number, number], b: [number, number, number]): number =>
  Math.max(...a.map((v, i) => Math.abs(v - b[i])))

/** Theme changes must keep the same camera controls attached. */
const rigDisposes = (page: Page): Promise<number> =>
  page.evaluate(
    () => (window as unknown as { __gitCityRigDisposes?: number }).__gitCityRigDisposes ?? 0
  )
const resetRigDisposes = (page: Page): Promise<void> =>
  page.evaluate(() => {
    ;(window as unknown as { __gitCityRigDisposes?: number }).__gitCityRigDisposes = 0
  })

const setTheme = (page: Page, id: string): Promise<void> =>
  page.evaluate((t) => {
    ;(
      window as unknown as {
        __gitCityMock: { store: { getState(): { setTheme(x: string): void } } }
      }
    ).__gitCityMock.store
      .getState()
      .setTheme(t)
  }, id)

test('saved Farm preference opens the city and theme changes keep the camera working', async ({
  page
}) => {
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(String(e)))

  // The preview has no favicon; headed Chromium requests one automatically.
  await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }))
  await installDrawCounter(page)
  await page.addInitScript(() => localStorage.setItem('gitcity.view', 'farm'))
  await page.goto('/?mock')
  await sceneCanvas(page).waitFor({ state: 'visible', timeout: 30_000 })
  await page.waitForFunction(
    () =>
      (
        window as unknown as {
          __gitCityMock?: { store: { getState(): { screen: string } } }
        }
      ).__gitCityMock?.store.getState().screen === 'city'
  )

  // dismiss the first-run encoding guide (a real user clicks "Got it"); its
  // full-screen backdrop would otherwise intercept the camera drags below
  await page.evaluate(() =>
    (
      window as unknown as {
        __gitCityMock: { store: { getState(): { dismissOnboarding(): void } } }
      }
    ).__gitCityMock.store
      .getState()
      .dismissOnboarding()
  )

  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as { __gitCityMock: { store: { getState(): { viewMode: string } } } }
        ).__gitCityMock.store.getState().viewMode
    )
  ).toBe('city')
  await expect(page.getByTitle('View (V)', { exact: true })).toHaveCount(0)
  await page.keyboard.press('v')
  await page.keyboard.press(',')
  await expect(page.locator('.settings-panel')).toBeVisible()
  await expect(page.locator('.settings-panel').getByText('View', { exact: true })).toHaveCount(0)
  await expect(page.locator('.settings-panel select option')).toHaveCount(5)
  await page.locator('.settings-panel').getByRole('button', { name: 'Close', exact: true }).click()
  await page.keyboard.press('ControlOrMeta+k')
  await page.locator('.palette input').fill('farm')
  await expect(page.locator('.palette')).toContainText('No matching command')
  await page.keyboard.press('Escape')

  // On a software WebGL renderer (headless Chromium usually is one) the scene
  // draws on demand rather than every frame (#268), so "the loop is alive" means
  // "a change draws" there and "it draws at rest" on a GPU.
  await expect(page.locator('.city-root')).toHaveAttribute(
    'data-render-mode',
    /^(software|hardware)$/
  )
  const software =
    (await page.locator('.city-root').getAttribute('data-render-mode')) === 'software'

  // the render loop is alive at rest
  if (!software)
    await expect.poll(() => drawsOver(page, 500), { timeout: 30_000 }).toBeGreaterThan(0)

  // Cancel the intro auto-orbit up front with a real interaction (the controls
  // are connected in city mode). Now the camera only moves in response to input,
  // so the drag check at the end is attributable to the drag and not the orbit.
  await dragOrbit(page)
  await page.waitForTimeout(600) // let damping settle
  await resetRigDisposes(page) // count only switch-induced disposes from here

  // toggle across every theme — 4 of 5 have AO, the exact path that used to
  // mutate the EffectComposer child set and stall the loop
  const themes = ['realistic-day', 'realistic-night', 'neon', 'golden-hour', 'midnight-ink']
  for (const t of themes) {
    const drawn = await drawsDuring(page, () => setTheme(page, t), 450)
    if (software) expect(drawn, `switching to ${t} must draw on demand`).toBeGreaterThan(0)
  }

  // no error boundary tripped, and the loop is STILL drawing (would be 0 if frozen)
  expect(await page.locator('.scene-error').count()).toBe(0)
  await page.waitForTimeout(400)
  if (software)
    expect(
      await drawsDuring(page, () => dragOrbit(page), 300),
      'a camera drag must draw on demand'
    ).toBeGreaterThan(0)
  else await expect.poll(() => drawsOver(page, 600), { timeout: 30_000 }).toBeGreaterThan(0)

  expect(await rigDisposes(page), 'theme changes must not dispose the camera controls').toBe(0)

  // End-to-end sanity: the camera still responds to a drag after all the
  // switching (intro orbit was cancelled up front, so movement == input).
  const rest1 = await camPos(page)
  expect(rest1, 'DEV camera probe should be exposed').not.toBeNull()
  await page.waitForTimeout(400)
  const rest2 = await camPos(page)
  // with the intro orbit cancelled and no input, the camera is genuinely at rest
  expect(maxDelta(rest1!, rest2!), 'camera should be at rest before the drag').toBeLessThan(0.5)

  await dragOrbit(page)
  await page.waitForTimeout(300)
  const after = await camPos(page)
  expect(
    maxDelta(rest2!, after!),
    'camera should still respond to drag after a theme change'
  ).toBeGreaterThan(2)

  expect(errors, errors.join('\n')).toEqual([])
})
