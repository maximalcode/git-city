const { mkdir, rm, symlink, writeFile } = require('node:fs/promises')
const { join } = require('node:path')

// AppStream metadata for the Linux packages (#266). The AppImage catalog and
// software centres read it for the description, screenshots and releases.
//
// The file name ends in .appdata.xml, not .metainfo.xml: the catalog's lint
// (AppImage/appimage.github.io code/appdir-lint.sh) only looks for
// '*appdata.xml', and appstreamcli accepts either.
const ID = 'com.maximalcode.gitcity'
const FILE = `${ID}.appdata.xml`
const MEDIA = 'https://raw.githubusercontent.com/maximalcode/git-city/main/docs/media'

// Screenshots point at main, which only moves on release, so the URLs stay
// valid for every version that can be downloaded.
const SCREENSHOTS = [
  ['app-city-night.jpg', 'The city at night, coloured by language'],
  ['app-city-activity.jpg', 'The same city coloured by how often each file changes'],
  ['app-changes.png', 'Staging changes by file, hunk or line over the city'],
  ['app-graph.png', 'The commit graph'],
  ['app-rehearsal.png', 'Rehearsing a change before touching the real checkout']
]

/**
 * @param {{ version: string, date: string, desktopFile: string }} opts
 *   date is YYYY-MM-DD; desktopFile is the .desktop file name the package ships.
 */
function metainfoXml({ version, date, desktopFile }) {
  const screenshots = SCREENSHOTS.map(
    ([file, caption], i) =>
      `    <screenshot${i === 0 ? ' type="default"' : ''}>
      <caption>${caption}</caption>
      <image>${MEDIA}/${file}</image>
    </screenshot>`
  ).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<component type="desktop-application">
  <id>${ID}</id>
  <name>Git City</name>
  <summary>Watch your git repository come alive as a 3D city</summary>
  <metadata_license>MIT</metadata_license>
  <project_license>MIT</project_license>
  <developer id="io.github.maximalcode">
    <name>maximalcode</name>
  </developer>
  <description>
    <p>
      Git City renders a git repository as a 3D city and puts a full git client
      on top of it. Buildings are files, taller means more lines of code, and
      districts follow your folder tree.
    </p>
    <ul>
      <li>Replay the whole history commit by commit and watch the city grow</li>
      <li>Colour the city by language, activity, author, recency, size or kind</li>
      <li>Stage by file, hunk or line, commit, branch, merge, rebase and stash</li>
      <li>Rehearse a change in a separate workspace before touching your checkout</li>
    </ul>
  </description>
  <launchable type="desktop-id">${desktopFile}</launchable>
  <categories>
    <category>Development</category>
  </categories>
  <url type="homepage">https://github.com/maximalcode/git-city</url>
  <url type="bugtracker">https://github.com/maximalcode/git-city/issues</url>
  <url type="vcs-browser">https://github.com/maximalcode/git-city</url>
  <screenshots>
${screenshots}
  </screenshots>
  <content_rating type="oars-1.1" />
  <releases>
    <release version="${version}" date="${date}">
      <url type="details">https://github.com/maximalcode/git-city/releases/tag/v${version}</url>
    </release>
  </releases>
</component>
`
}

// Called from afterPack on Linux. The AppImage target copies the whole
// unpacked app directory into its AppDir, so usr/share/metainfo here ends up
// at the AppDir path the catalog and appstreamcli look in.
async function writeMetainfo(context) {
  const { packager, appOutDir } = context
  const date = new Date(
    process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) * 1000 : Date.now()
  )
  const desktopFile = `${packager.executableName}.desktop`
  const xml = metainfoXml({
    version: packager.appInfo.version,
    date: date.toISOString().slice(0, 10),
    desktopFile
  })
  const dir = join(appOutDir, 'usr', 'share', 'metainfo')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, FILE), xml)

  // electron-builder writes the .desktop file only at the AppDir root, but
  // appstreamcli validate-tree looks for the launchable in
  // usr/share/applications and fails on 'desktop-file-not-found' otherwise.
  // A relative link reaches the root copy once the AppImage target has
  // written it. (In the deb this link dangles under /opt; the deb installs
  // its own copy at /usr/share/applications.)
  const apps = join(appOutDir, 'usr', 'share', 'applications')
  await mkdir(apps, { recursive: true })
  await rm(join(apps, desktopFile), { force: true })
  await symlink(join('..', '..', '..', desktopFile), join(apps, desktopFile))
}

module.exports = { metainfoXml, writeMetainfo, ID, FILE }
