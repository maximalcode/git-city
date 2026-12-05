<div align="center">

# Git City

**See your repository. Then work in it.**

[![CI](https://github.com/maximalcode/git-city/actions/workflows/ci.yml/badge.svg)](https://github.com/maximalcode/git-city/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/maximalcode/git-city?display_name=tag&sort=semver)](https://github.com/maximalcode/git-city/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![Git City replaying its own repository's history](docs/media/app-hero.gif)

### [⬇ Download for macOS, Windows or Linux](https://github.com/maximalcode/git-city/releases/latest)

</div>

---

## What you are looking at

- 🏢 **Buildings are files.** Taller means more lines of code.
- 🗺 **Districts are folders.** Nested plots follow your directory tree.
- 🎨 **Colour is yours to choose.** Six encodings, each with a legend.

![The city at night, coloured by language](docs/media/app-city-night.jpg)

Press play and the city grows commit by commit. A whole history replays in about
ten seconds. The sky tracks each commit's local hour, so scrubbing walks you from
a morning commit's light into a late-night one's dark.

Every scene and panel here is Git City open on its own source: real files,
commits and branches. Plot area uses the square root of each file's peak line
count, so a lockfile or generated bundle leaves more ground for the source
around it. Building height still follows the current line count.

## Colour it by the question you are asking

Language tells you what a repository is made of. Activity tells you where the
work is. A large red building is big and permanently in flux, often the one worth
splitting up.

![The same city in Neon, coloured by how often each file changes](docs/media/app-city-activity.jpg)

Author gives every person a colour. A district in one colour is code with one
owner. A speckled one is shared ground.

![The city in Golden Hour, coloured by who touched each file last](docs/media/app-city-author.jpg)

Recency, size and kind round out the six.
[What the colours mean](docs/colour-modes.md) explains them all.

## Or make it a farm

Press `V`. Files become fields whose crop rises and falls with the line count.
Folders become fenced parcels, each with a barn and silo. Herds graze across the
holding and a tractor works the tracks. After dark the steadings light up.

![The same repository as a farm](docs/media/app-farm.jpg)

![The farm after dark, its steadings lit](docs/media/app-farm-night.jpg)

## It is a real git client

Not a viewer with a commit button. Stage by file, by hunk, or by clicking
individual lines.

![The Changes panel over the city](docs/media/app-changes.png)

`Ctrl`/`Cmd`+`K` opens a command palette over everything: actions, files,
branches, stashes. Type `@` to search commits, `:` to grep code.

![The command palette](docs/media/app-palette.png)

The commit graph draws real branch topology, with ref chips and checkout or
cherry-pick from any row. Tab to a commit and press Enter or Space to reveal its actions.

![The commit graph](docs/media/app-graph.png)

Press `U` for the time machine. It lists every past position of HEAD, so you can
rewind a branch or recover a lost commit as a new one. It touches local refs
only, and it never force-pushes.

![The reflog panel](docs/media/app-reflog.png)

Also here: merge, rebase, cherry-pick, stash, tags, submodules, worktrees, signed
commits, an interactive rebase editor, and an in-app conflict resolver. Pull
requests come through `gh`, `glab`, or `az` (Azure DevOps). Pick one and its changed files light up
across the city, so you see its blast radius at a glance.

**[The complete feature list](docs/features.md)** has all of it.

## Rehearse before changing your checkout

Merge, Rebase (including interactive plans), and single Cherry-pick can run in a
retained sandbox. Inspect the complete changed-file list and frozen Changes,
Before and After views in a resizable workspace, with an optional linked city.
Resolve conflicts there and explicitly confirm **Apply** to adopt the result.
Conflict drafts and deliberate hunk decisions survive navigation and restart;
**Save and stage in sandbox** is a separate action.
**Automatic / Ask / Off** is shared across linked worktrees. New repositories use
Automatic; existing recent repositories receive a one-time choice.

![Rehearse workspace reviewing changes in the real repository](docs/media/app-rehearsal.png)

Keep results across restarts, stop previews, confirm discard, or use **Undo Apply**
when the original worktree still permits it. Interrupted Apply/Undo blocks writes
until checked recovery. Hooks are not run in rehearsal or Apply; signature presence
is shown separately from verification, and Git completion does not mean tests ran.
Apply names the displayed review revision and passes the tool's expected result
revision; a refreshed or changed result requires a new confirmation.
Git City bundles git-rehearse v1.4.0 for
Windows/Linux x64 and both macOS architectures. Read the [Rehearse guide](docs/rehearse.md)
for the exact guarantee, local-work handling, limits, keyboard controls and recovery.

## Install

Grab the latest build from
**[Releases](https://github.com/maximalcode/git-city/releases/latest)**. There is
a Windows installer, DMGs for Apple Silicon and Intel Macs, and an AppImage plus
`.deb` for Linux. The AppImage needs `chmod +x` and no install.

It runs on **macOS 13 (Ventura) or later**, **64-bit Windows 10 or later**, and
current 64-bit Linux distributions. Those are the floors of the Electron release
it is built on (Electron 45, Chromium 156); macOS 11 and 12 are no longer supported.

You also need **git on your PATH**, because the app drives the real thing. It
never asks for a token and stores nothing. Pull requests go through the `gh`,
`glab`, or `az` CLI, signing stays with gpg-agent or ssh-agent, and there is no telemetry.

> **The installers are unsigned.** Windows SmartScreen says "unknown publisher":
> choose _More info → Run anyway_. macOS is blunter and calls the app
> _"damaged"_. Right-click it and choose **Open**, or run
> `xattr -d com.apple.quarantine "/Applications/Git City.app"`. Signing needs a
> paid certificate and is on the roadmap. Linux has no equivalent gate.

Anything else that goes wrong on first run is in
**[Troubleshooting](docs/troubleshooting.md)**.

## Shortcuts

| Key                                 | Does                         |
| ----------------------------------- | ---------------------------- |
| `Ctrl`/`Cmd`+`K`                    | Command palette              |
| `V`                                 | Switch between city and farm |
| `Space`                             | Play or pause the timeline   |
| `Enter` / `Space` on a graph commit | Show or hide commit actions  |
| `/`                                 | Find a file and fly to it    |
| `,`                                 | Settings                     |
| `←` / `→` on the review divider     | Resize the review file list  |

More shortcuts are on [the shortcuts page](docs/shortcuts.md), and the command
palette lists every one of them without leaving the app.

## How it works

Git City runs a single streaming pass of
`git log --first-parent --reverse --no-renames --raw --numstat`.

Along first-parent history the diffs telescope. Cumulatively applying each
commit's added and deleted line counts reproduces the exact size of every file at
every mainline commit, with no checkouts and no per-file git calls. About 50
evenly spaced snapshots feed the timeline, re-spaced every time you commit from
inside the app so the stops never bunch up at the end. The treemap layout is
computed once over every file that ever existed, with city plots and farm fields
weighted by the square root of peak line count (at least one for empty files).
Buildings and crops rise, shrink and vanish, but never move while you scrub —
and the same layout survives a commit, unless it changes the peak sizes the
layout is built from. Existing repositories get a new layout once with this
compression; their building heights and crop classes keep the same scales.

Git operations run in the Electron main process behind a per-repo lock, so two of
our own commands never race for `index.lock`. A file watcher keeps the UI live
and mutes itself during operations.

### How big a repository can it take?

Most projects open instantly. The limits, measured:

| Repository size    | What to expect                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| up to ~5,000 files | opens in seconds, and the city reads clearly                                                              |
| ~20,000 files      | still fine. This is also the ceiling on how many buildings get drawn                                      |
| above 20,000 files | the 20,000 largest are drawn, and the top bar says so: `20,000 of 81,368 files`. History costs full price |

Git City checks the size before opening and tells you what you are in for, so you
can back out instead of watching a progress bar and wondering.

The draw ceiling exists because past it the scene stops being worth building. A
`microsoft/TypeScript` clone of 81,368 files took **212 seconds** to become
interactive with every file drawn, against about 25 with the cap. Above roughly
60,000 files the streets are not drawn at all, because the plots are too small to
fit a road between them.

The history pass is separate, and scales with commit count. 14,271 first-parent
commits takes about 133 seconds. The snapshots it keeps are stored columnar:
73 MB of typed arrays over interned path and author tables, against 541 MB as
per-file objects.

Collapsing deep directories, so a monorepo is genuinely _readable_ and not merely
fast, is still open. The cap keeps the app usable. It does not make an
80,000-file repository legible.

## Documentation

- [The complete feature list](docs/features.md)
- [Troubleshooting](docs/troubleshooting.md) — unsigned installers, git not on
  `PATH`, slow repositories, empty cities
- [What the colours mean](docs/colour-modes.md) — the six encodings
- [Keyboard shortcuts](docs/shortcuts.md)
- [Security](SECURITY.md) — what leaves your machine, what it executes, and how
  to report a vulnerability
- [Contributing](CONTRIBUTING.md) — setup, and the branch and PR flow
- [Releasing](RELEASING.md) — cutting a release
- [Git parity roadmap](docs/roadmap-git-parity.md) — the v9 to v12 milestones,
  all shipped

The architecture tour is in [CLAUDE.md](CLAUDE.md).

## Contributing

Development happens through GitHub issues. See
[CONTRIBUTING.md](CONTRIBUTING.md) for setup and the branch and PR flow. Bug
reports and feature requests are welcome, and there are issue templates for both.
Taking part means agreeing to the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) © maximalcode

Bundled textures are CC0 from [ambientCG](https://ambientcg.com). See
[ATTRIBUTION.md](src/renderer/src/assets/textures/ATTRIBUTION.md).
