# Releasing Git City

Installers are built in CI by the [`Release`](.github/workflows/release.yml) workflow: an NSIS
`.exe` on `windows-latest`, native DMGs on `macos-latest` (arm64) and
`macos-15-intel` (x64), and an AppImage + `.deb` on `ubuntu-latest`.

The app is built on Electron 45 (Chromium 156, Node 24), so the installers need
macOS 13 or later and 64-bit Windows 10 or later. The first release after the
move from Electron 35 ([#253](https://github.com/maximalcode/git-city/issues/253))
drops macOS 11 and 12; say so in its release notes.

The Linux packages carry AppStream metadata
([`scripts/linux-metainfo.js`](scripts/linux-metainfo.js), written in `afterPack`), which the
[AppImage catalog](https://github.com/AppImage/appimage.github.io/blob/master/data/Git_City) and software centres show as the
description, screenshots and release. Its release entry comes from `package.json`, so a version
bump needs nothing more. Its screenshots link to `docs/media/app-*` files on `main`, though, so
renaming or removing one of those breaks the listing; update the list in that script in the same
PR. The Linux release leg runs `appstreamcli validate-tree` on the extracted AppImage, the same
check the catalog fails an app on.

## v0.10.0 preparation

This preparation tracks [#272](https://github.com/maximalcode/git-city/issues/272). The version
metadata is prepared here; publishing and tagging happen only after the release is promoted to
`main`. v0.10.0 is the first release on Electron 45 and the first that ships git-rehearse v1.4.0.

The GitHub Release is published with auto-generated notes. Put this above them — it is what a
user upgrading from v0.9.2 needs to know before the PR list:

**Needs attention**

- **macOS 13 (Ventura) or later is required.** The move to Electron 45
  ([#253](https://github.com/maximalcode/git-city/issues/253)) drops macOS 11 and 12; v0.9.2 is
  the last release that runs there.
- **Farm mode is removed** ([#156](https://github.com/maximalcode/git-city/issues/156)). Git City
  opens only the city; a saved Farm preference falls back to it, and the `V` shortcut and the view
  picker are gone.

**New**

- **Rehearse review** ([#201](https://github.com/maximalcode/git-city/pull/201)): inspect a
  rehearsal's frozen Changes, Before and After before applying, and Apply is bound to the result
  you confirmed.
- **Machines without GPU acceleration** (VMs, Remote Desktop, blocklisted drivers) get a cheap
  scene: it draws on change, without shadows or effects, and ambient motion stands still, so git
  is no longer starved of CPU ([#268](https://github.com/maximalcode/git-city/issues/268)).

**Behaviour changes**

- A file path that leaves the repository, including through a symlink that points outside or
  nowhere, is refused in conflict resolution, image previews, untracked diffs and open-in-editor
  ([#257](https://github.com/maximalcode/git-city/pull/257)).
- Names that start with `-` are refused in direct git operations instead of being read by git as
  an option ([#234](https://github.com/maximalcode/git-city/pull/234)).
- If an operation finishes after you switched to another repository, its error is shown as a
  toast naming the repository it ran in, not in the one now open
  ([#256](https://github.com/maximalcode/git-city/pull/256)).
- A failed object read aborts the Rehearse review with an error instead of showing the file as
  missing ([#261](https://github.com/maximalcode/git-city/pull/261)).
- Read-only `git-rehearse` calls give up after 120 seconds instead of holding the write queue;
  Apply, Undo, Recover and Discard have no limit on purpose
  ([#247](https://github.com/maximalcode/git-city/pull/247)).
- With a broken `git-rehearse` and no recovery journal, ordinary git writes now proceed instead
  of being refused ([#238](https://github.com/maximalcode/git-city/pull/238)).
- The folder picker starts in the folder of the previous pick for the session; Electron 43 and
  later would otherwise open Downloads every time.
- Links opened from the app are limited to `http` and `https`
  ([#216](https://github.com/maximalcode/git-city/pull/216)).

**Fixes and speed**

- Roof gear stays on the roof across colour and timeline changes
  ([#219](https://github.com/maximalcode/git-city/pull/219)); hunks and the live diff refresh when
  the working tree changes ([#217](https://github.com/maximalcode/git-city/pull/217)); refresh
  answers for a repository that is no longer open are dropped
  ([#233](https://github.com/maximalcode/git-city/pull/233)); the interactive rebase todo lives in
  a private temp directory ([#236](https://github.com/maximalcode/git-city/pull/236)); the
  rehearsal and repository locks are taken in one order
  ([#218](https://github.com/maximalcode/git-city/pull/218)).
- After an operation only the views it can change are reloaded
  ([#262](https://github.com/maximalcode/git-city/pull/262)); the Rehearse review reads objects
  through one `git cat-file --batch` process
  ([#261](https://github.com/maximalcode/git-city/pull/261)); the recovery check no longer spawns
  the tool when no journal exists ([#238](https://github.com/maximalcode/git-city/pull/238)).
  None of these has a published before/after figure.
- `simple-git` 4.x for the argv-parser advisories
  ([#220](https://github.com/maximalcode/git-city/pull/220)).

**Before tagging**

- The suites for the changes in this release ran in CI only. Use the app by hand on the release
  build first: open a repository, stage, commit, switch repositories, run a rehearsal through
  Apply and Undo, pick a folder.
- The README's city screenshots were captured in September 2026, before the UI changes since;
  re-capture with `npm run media:app` or ship them knowingly.
- Not verified anywhere: the app on Windows hardware with a GPU under Electron 45, and that
  macOS 12 refuses the installer while macOS 13 runs it.
- [#240](https://github.com/maximalcode/git-city/pull/240) (`actions/download-artifact` 8) only
  runs in the `publish` job, so a tag build is its first real test.

## Cut a release

1. **Bump the version** in [`package.json`](package.json) and both root version fields in
   `package-lock.json` together. The installers are named after `package.json`.
2. Open the preparation PR against `develop`, then promote `develop` to `main` through a
   release PR after checks pass. Tag the accepted `main` commit, never the preparation branch.
3. **Tag and push the tag:**

   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```

Each build job verifies the tag matches `package.json`, runs the tests and builds its installer.
The publish job then collects every artifact into one **GitHub Release** at
`https://github.com/maximalcode/git-city/releases` with auto-generated notes. The build jobs
never create the Release themselves, so the platforms cannot race each other for it.

The same workflow also runs on every pull request, without publishing. There the build jobs skip
the typecheck, lint and unit tests that `ci` and `ci-windows` already ran, and still build,
package and smoke-test every installer. `ci` runs the unit suite with the pinned linux-x64
Rehearse tool (and the v1.3.0 predecessor), so the rehearsal tests are part of the required
check. The Apple Silicon job still runs the unit suite with the darwin-arm64 tool plus the
Electron acceptance run: it is the only unit run against the macOS build of the tool and a macOS
filesystem, and it also covers the plain unit suite on macOS. A tag build or a dry run always runs
every check, so a release never depends on an earlier run.

You get five files:

| File                             | For                                         |
| -------------------------------- | ------------------------------------------- |
| `git-city-1.0.0-setup.exe`       | Windows                                     |
| `git-city-1.0.0-arm64.dmg`       | Apple Silicon (M1 onward)                   |
| `git-city-1.0.0-x64.dmg`         | Intel Macs                                  |
| `git-city-1.0.0-x86_64.AppImage` | Any Linux (`chmod +x` and run — no install) |
| `git-city-1.0.0-amd64.deb`       | Debian / Ubuntu / Mint                      |

Linux needs no signing: there is no SmartScreen or Gatekeeper equivalent, so the unsigned-build
caveats below apply to Windows and macOS only.

> The tag must equal `v` + the `package.json` version, or the build fails on purpose.

### Dry run (build without releasing)

Use the **Run workflow** button on the Actions tab (`workflow_dispatch`). It builds and tests on
all three platforms, then uploads the installers as **run artifacts** (Actions run page, 90-day
retention) — no Release is created. Good for smoke-testing the packaged app before you commit to
a version tag.

The repository is public, so Actions minutes are free on standard runners. Dry-run as often as
you like.

---

## Code signing (not yet configured)

Right now the installer is **unsigned**. It runs fine, but Windows **SmartScreen** shows a
"Windows protected your PC / unknown publisher" warning on download, and users must click
"More info -> Run anyway". Fine for your own testing; not ideal for public distribution.

Signing is a **later** step because it requires buying a certificate. Nothing in the repo needs
to change structurally — `electron-builder` picks up signing from environment variables, so you
only add GitHub **secrets** and reference them in the workflow.

### 1. Get a certificate

Since June 2023, code-signing private keys **must live on FIPS hardware** (a USB token or a cloud
HSM) — you can no longer just email yourself a `.pfx`. Practical options:

| Option                                          | Cost         | SmartScreen                   | Notes                                                                                     |
| ----------------------------------------------- | ------------ | ----------------------------- | ----------------------------------------------------------------------------------------- |
| **Azure Trusted Signing**                       | ~$10/month   | Builds reputation over time   | Cheapest; needs a verified org **or** a 3+ year-old identity. Integrates cleanly with CI. |
| **OV certificate** (Sectigo, SSL.com, DigiCert) | ~$200–400/yr | Builds reputation over time   | Key on a cloud-signing service (eSigner / KeyLocker) so CI can use it.                    |
| **EV certificate**                              | ~$300–500/yr | **Instant** trust, no warning | Highest bar to obtain; hardware token or cloud HSM.                                       |

For a solo/indie launch, **Azure Trusted Signing** is usually the best value if you're eligible;
otherwise an **OV cert via a cloud-signing provider** (so it works in headless CI).

### 2. Store the secrets in GitHub

Repo -> **Settings -> Secrets and variables -> Actions**. Never commit these. For a classic
`.pfx`-style cert (older certs / cloud providers that expose one):

- `CSC_LINK` — base64 of the `.pfx`, or a URL electron-builder can fetch
- `CSC_KEY_PASSWORD` — the cert password

For **Azure Trusted Signing** or **eSigner**, follow the provider's electron-builder guide — they
use a custom sign step / dedicated action rather than `CSC_LINK`.

### 3. Wire the secrets into the build step

In [`release.yml`](.github/workflows/release.yml), add them to the "Build Windows installer" step:

```yaml
- name: Build Windows installer
  env:
    CSC_LINK: ${{ secrets.CSC_LINK }}
    CSC_KEY_PASSWORD: ${{ secrets.CSC_KEY_PASSWORD }}
  run: npm run dist:win
```

`electron-builder` auto-detects `CSC_LINK` / `CSC_KEY_PASSWORD` and signs the installer — no
config change in `electron-builder.yml` needed. Verify by right-clicking the downloaded `.exe` ->
**Properties -> Digital Signatures**.

---

## macOS notarization (not yet configured)

The DMGs are built but **unsigned**, and macOS treats that harder than Windows does: Gatekeeper
does not merely warn, it reports a downloaded unsigned app as _"damaged and can't be opened"_,
which reads like a corrupt download rather than a security prompt. The workaround is right-click
-> **Open** (or `xattr -d com.apple.quarantine`). The README says so next to the download link,
and [docs/troubleshooting.md](docs/troubleshooting.md) covers it at length, because otherwise Mac
users assume the build is broken.

Fixing it properly needs an **Apple Developer account ($99/yr)** for signing + notarization. Same
pattern as Windows: store `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / the signing certificate as
repository secrets and reference them from the macOS build step.

### Pinned Rehearse packages

Before a local `dist:*` build, run `npm run tool:prepare` (requires authenticated
`gh` and Python 3.10+). Pass a target such as `-- darwin-arm64` to prepare one target.
The build fails if any selected architecture lacks the exact executable and MIT
license checksums in `rehearse-toolchain.json`. No PATH tool or latest release is
accepted. [`rehearse-toolchain.json`](rehearse-toolchain.json) is the source of truth for
the pin: it currently records the published
[git-rehearse v1.4.0 release](https://github.com/maximalcode/git-rehearse/releases/tag/v1.4.0),
including its tag, source revision and exact archive names. Git City v0.9.1 and v0.9.2
shipped with git-rehearse v1.3.0; v0.10.0 is the first with v1.4.0. Preparation downloads those
release assets and verifies each archive before extracting files, then verifies the
executable and license. Missing assets or checksum mismatches fail the build; update
the reviewed pin in a PR rather than bypassing checks.

When updating the pin, download all four archives and their published `.sha256`
files. Compare each computed archive hash with both the checksum file and GitHub
release asset digest, then record the extracted executable and license hashes.
Run the preparation tests, real-tool acceptance and all four native package jobs.
The [v0.9.1 integration issue](https://github.com/maximalcode/git-city/issues/182) is
linked to [release tracking #175](https://github.com/maximalcode/git-city/issues/175);
merging preparation does not publish or tag a release.

The release workflow also runs on PRs without publishing. Each of Windows x64,
Linux x64, macOS arm64 and macOS x64 builds on its native runner and launches the
packaged executable for version, integrity, rehearsal/Apply and retained-metadata
upgrade checks. Intel macOS is tested natively rather than only cross-built.
`node scripts/smoke-package.mjs "<packaged executable>"` runs the same local check.
Pull-request installer artifacts are available for seven days. Download one within
that window if a review candidate must be retained longer, or use the existing
manual workflow run to build a fresh candidate: tag and `workflow_dispatch`
installer artifacts keep the repository's default retention, and diagnostic
artifacts keep their existing retention. Existing hosted artifacts and release
assets are unaffected.
Only tag builds publish installers, after all four package jobs succeed.

The current unsigned macOS distribution preserves the reviewed tool bytes using
`signIgnore` for `rehearse/`. Adding signing/notarization requires signed upstream
tool artifacts and a new reviewed digest pin; do not silently sign the binary after
hashing it. Tool updates are app updates, with no independent background updater.
