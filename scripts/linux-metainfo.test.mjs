import { mkdtemp, readFile, readlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { metainfoXml, writeMetainfo, ID, FILE } = require('./linux-metainfo.js')
const pkg = require('../package.json')

const dirs = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

it('names the file so the AppImage catalog lint finds it', () => {
  // the catalog only searches for '*appdata.xml'
  expect(FILE).toMatch(/appdata\.xml$/)
  expect(FILE.startsWith(ID)).toBe(true)
})

it('uses the app id electron-builder packages under', async () => {
  const yml = await readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  expect(yml).toMatch(new RegExp(`^appId: ${ID.replace(/\./g, '\\.')}$`, 'm'))
})

it('carries the version, date and desktop file it is given', () => {
  const xml = metainfoXml({ version: '1.2.3', date: '2026-12-06', desktopFile: 'git-city.desktop' })
  expect(xml).toContain('<release version="1.2.3" date="2026-12-06">')
  expect(xml).toContain('releases/tag/v1.2.3')
  expect(xml).toContain('<launchable type="desktop-id">git-city.desktop</launchable>')
  expect(xml.match(/<screenshot[ >]/g)).toHaveLength(5)
  expect(xml.match(/type="default"/g)).toHaveLength(1)
})

it('writes the package version under usr/share/metainfo in afterPack', async () => {
  const appOutDir = await mkdtemp(join(tmpdir(), 'metainfo-'))
  dirs.push(appOutDir)
  await writeMetainfo({
    appOutDir,
    packager: { appInfo: { version: pkg.version }, executableName: 'git-city' }
  })
  const xml = await readFile(join(appOutDir, 'usr', 'share', 'metainfo', FILE), 'utf8')
  expect(xml).toContain(`<release version="${pkg.version}"`)
  expect(xml).toMatch(/date="\d{4}-\d{2}-\d{2}"/)
  // validate-tree needs the launchable under usr/share/applications
  const link = join(appOutDir, 'usr', 'share', 'applications', 'git-city.desktop')
  expect(await readlink(link)).toBe(join('..', '..', '..', 'git-city.desktop'))
})
