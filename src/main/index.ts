import { app, BrowserWindow, shell } from 'electron'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { requireBundledRehearsal, resolveRehearsalTool } from './rehearsalBundle'
import { registerIpc } from './ipc'
import { isAppUrl, isExternalWebUrl } from './appUrl'

// experiment #253: temporary Chromium switches and scene toggle for the Windows
// CI slowdown investigation. Reverted before the PR leaves draft.
const experiment253 = (process.env['GIT_CITY_EXPERIMENT_253'] ?? '').split(',').filter(Boolean)
for (const flag of experiment253) {
  if (flag.startsWith('scene:')) continue
  const [name, value] = flag.split('=')
  if (value === undefined) app.commandLine.appendSwitch(name)
  else app.commandLine.appendSwitch(name, value)
}

function createWindow(): void {
  const devUrl =
    !app.isPackaged && process.env['ELECTRON_RENDERER_URL']
      ? process.env['ELECTRON_RENDERER_URL']
      : null
  const indexFile = join(__dirname, '../renderer/index.html')
  const appUrl = devUrl ?? pathToFileURL(indexFile).href

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b0e14',
    title: 'Git City',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // These two are Electron's defaults, spelled out because they are the
      // whole reason the renderer cannot reach Node: the security posture
      // should not rest on a default nobody wrote down (#42).
      contextIsolation: true,
      nodeIntegration: false,
      // The one deliberate exception. A sandboxed preload cannot require our
      // own modules, and the bridge in src/preload needs ipcRenderer.
      sandbox: false
    }
  })

  win.on('ready-to-show', () => win.show())

  // A link out of the app opens in the user's real browser; the window itself
  // never leaves the bundled UI. Without the second handler a top-level
  // navigation would replace the app with a remote page still sitting behind
  // the preload bridge (#42).
  // Only web links go out; anything else is denied without opening (#207).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalWebUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url, appUrl)) return
    event.preventDefault()
    // An http(s) link that got here without a target is still a link the user
    // clicked, so honour it the same way the window-open handler does. Anything
    // else (file:, custom schemes) is simply refused.
    if (isExternalWebUrl(url)) void shell.openExternal(url)
  })

  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(
      indexFile,
      experiment253.some((f) => f.startsWith('scene:'))
        ? {
            query: {
              exp253: experiment253
                .filter((f) => f.startsWith('scene:'))
                .map((f) => f.slice(6))
                .join(',')
            }
          }
        : undefined
    )
  }
}

app.whenReady().then(() => {
  if (app.isPackaged) requireBundledRehearsal(resolveRehearsalTool(true, process.resourcesPath)!)
  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
