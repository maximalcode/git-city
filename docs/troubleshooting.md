# Troubleshooting

If something here doesn't cover your problem,
[open an issue](https://github.com/maximalcode/git-city/issues/new/choose) —
include your OS, the Git City version, and what the screen said.

## "Git City is damaged and can't be opened" (macOS)

Nothing is damaged. **The installers are unsigned**, so macOS refuses to run
them and words it alarmingly. Signing needs a paid Apple Developer ID; it is on
the roadmap ([#7](https://github.com/maximalcode/git-city/issues/7)).

Two ways past it:

1. Right-click (or Control-click) **Git City** in Applications → **Open** → the
   dialog now has an **Open** button. You only do this once.
2. Or, in Terminal:

   ```bash
   xattr -d com.apple.quarantine "/Applications/Git City.app"
   ```

If the app is still refused after step 1, check **System Settings → Privacy &
Security** — there is usually an "Open anyway" button near the bottom for a
few minutes after a blocked launch.

## "You can't use this version of the application" (macOS 11 or 12)

The app needs **macOS 13 (Ventura) or later**. It is built on Electron 45,
which dropped macOS 11 and 12, so on those versions macOS refuses to start it
before any of Git City's own code runs. Updating macOS is the only fix; the
last release built on Electron 35 still runs on macOS 11 and 12.

## "Windows protected your PC" / unknown publisher

Same cause: the installer is unsigned, so SmartScreen has no reputation for it.
Choose **More info → Run anyway**.

Both installers are built in public by
[the release workflow](../.github/workflows/release.yml) from the tagged commit,
so you can check what went into the file you downloaded.

## "Git is not installed, or not on your PATH"

Git City drives the real `git` binary — it does not bundle one. Installing the
`.exe` or `.dmg` does not install git.

- **macOS** — `xcode-select --install`, or `brew install git`
- **Windows** — [git-scm.com](https://git-scm.com/download/win)
- **Linux** — your package manager (`apt install git`, `dnf install git`, …)

Then **restart Git City** — it reads `PATH` at launch.

**Git 2.31 or newer.** Older versions report merge commits differently, and the
city comes out silently wrong — files that only ever arrived through a merge are
missing, and heights are off — rather than visibly broken. Check yours with
`git --version`.

## The Pull Requests panel says a CLI is missing

Git City never stores a token. Pull requests go through the official CLIs, using
whatever login you already have:

- **GitHub** — install [`gh`](https://cli.github.com), then `gh auth login`
- **GitLab** — install [`glab`](https://gitlab.com/gitlab-org/cli), then
  `glab auth login`
- **Azure DevOps** — install the [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli),
  add its `azure-devops` extension with `az extension add --name azure-devops`,
  then run `az devops login` (or `az login` for Microsoft Entra authentication)

If you installed the CLI while Git City was open, press **↻** in the panel.

## Opening a repository takes minutes

Git City replays the entire history to know each file's size at every commit.
That cost scales with commits × files: a normal repository opens in seconds, but
a monorepo genuinely takes minutes (measured: 14,271 commits → about 130
seconds). Above roughly 20,000 files you get a warning with the real numbers and
a way out before the wait starts.

## The repository keeps refreshing itself

If Git City repeatedly refreshes after a Git operation, update to v0.9.2. A transient top-level
`.git/index.lock` created during a background status read could previously be treated as a refs
change and start a refresh loop ([#185](https://github.com/maximalcode/git-city/issues/185), fixed
in [#186](https://github.com/maximalcode/git-city/pull/186)). Real `HEAD`, index, refs and
worktree changes still refresh the UI.

## "20,000 of 81,368 files" in the top bar

Not a bug — the scene is showing a subset, and that chip is Git City telling you
so. Above 20,000 files it draws the **20,000 largest** (by peak line count) and
leaves the rest out.

The reason is blunt: drawing all 81,368 files of a TypeScript-sized repository
took **212 seconds** before the scene became usable, against about 25 with the
cap. Above roughly 60,000 files the streets stop being drawn regardless — the
plots are too small for a road to fit between them — so those extra buildings
were costing minutes to render something that had stopped looking like a city.

The kept set is the same for every frame of the timeline, so scrubbing history
never makes buildings appear or vanish unexpectedly.

Making a monorepo genuinely _readable_ — collapsing deep directories rather than
dropping files — is still open:
[#12](https://github.com/maximalcode/git-city/issues/12).

## Git City won't open a folder

Git City renders a **working tree**, so it needs the folder that _contains_
`.git` — not `.git` itself, and not a `--bare` clone. It will say which of those
you picked. For a bare repository, clone it first
(`git clone <path> <dest>`) and open the clone.

**"Git City does not have permission to read …"** means exactly that: check the
folder's permissions and ownership. If git itself is refusing over ownership,
Git City passes git's own advice through, including the
`git config --global --add safe.directory …` line you need to run.

**"The selected folder is not a git repository"** now only appears when it
genuinely isn't one.

## The city looks empty, or the scene is dark

- **A repository with no commits** shows a "No commits yet" screen by design —
  there is no history to grow a city from. Make a commit and it fills in.
- **Everything one colour** on a very new repository is expected for the
  Activity, Recency and Size encodings: with one commit there is no spread to
  show. See [colour modes](colour-modes.md).
- **Try another theme** — `,` opens Settings. Some themes are deliberately dark.

## Performance is poor / the fans spin up

Git City renders a real 3D scene, so it uses the GPU like a game does. _Reduce
motion_ in Settings (`,`) stops the intro orbit, the wind and the traffic.

A minimised window draws nothing, so it costs no GPU time while it is out of
sight; traffic carries on from where it was when you bring it back.

## The city looks plainer and stands still (no GPU acceleration)

On a machine where WebGL has no usable GPU — a virtual machine, a Remote
Desktop session, a CI runner, a blocklisted graphics driver — Chromium draws the
scene on the CPU with a software rasterizer (SwiftShader, Windows' _Microsoft
Basic Render Driver_, or Mesa's llvmpipe on Linux). Drawing the full scene
continuously that way takes the whole CPU, and every git command the app runs
then waits for it: a rehearsal merge measured 41–84 s instead of 2.5 s.

So when Git City detects a software renderer it switches the scene to a cheap
mode:

- it draws only when something changes — you move the camera, hover or select
  a file, the timeline moves, the repository changes, the theme changes —
  instead of every frame;
- shadows and the post-processing effects (bloom, ambient occlusion, vignette)
  are off;
- ambient motion — traffic, swaying trees, the intro orbit, pulsing markers —
  stands still.

Machines with GPU acceleration are unaffected. If you expected acceleration,
check your graphics driver, or whether the session is virtualised. The scene
element carries `data-render-mode="software"` or `"hardware"` if you need to
see which mode it picked.

## Where is my data?

Nowhere but your machine. Git City has no telemetry and no accounts. Its only
outbound request is a version check against GitHub's public releases API at
launch — see [SECURITY.md](../SECURITY.md) for exactly what it sends.

## Rehearse mode

If Automatic reports a missing, broken or incompatible tool, repair or reinstall Git City with its compatible bundled tool. For source development,
repair the configured `GIT_CITY_REHEARSE_BIN` executable. Failed rehearsals never retry as
direct Git actions. You can explicitly select Off to restore direct supported
actions, but mandatory recovery blocks still apply across all worktrees. Pull is
not part of rehearsal routing. See the [Rehearse guide](rehearse.md#choose-a-mode).

If a status check says `git-rehearse did not finish within 120 s and was ended`,
the tool stopped answering a read-only request (listing, showing a result, or
checking recovery or Undo), for example on a stalled network drive. Git City
ends such a request after two minutes so later actions in that repository are
not held behind it. Nothing was changed and retained rehearsal data is still on
disk; refresh once the drive or tool responds again. Apply, Undo, recovery
actions and Discard have no time limit, because ending one part-way could leave
the repository needing manual recovery. If one of those never finishes, restart
Git City and follow the recovery status it reports for the repository.

If the Rehearse panel says it is waiting for the current operation in one
repository but not in another, a rehearsal call started in the first one has not
finished yet. Each repository is busy only with its own calls; the panel of
another repository names where a rehearsal is running.

Modes are stored in `rehearsal-modes.json` under Electron's app user-data directory.
If that file is corrupt or from an incompatible version, preserve it before
repairing the installation; the app will not overwrite it with defaults.
