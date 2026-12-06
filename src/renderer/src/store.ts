import { createRehearsalComparison, type RehearsalComparisonState } from './rehearsalComparison'
import type { RehearsalUndoStatus, RehearsalUndoResult } from '../../shared/types'
import {
  createRehearsalManagement,
  rememberRehearsal,
  reconcileRehearsal,
  type RehearsalManagementState
} from './rehearsalManagement'
import { create } from 'zustand'
import {
  markRehearsal,
  rehearsalActivityView,
  rehearsalBusyIn,
  type RehearsalActivityMap
} from './rehearsalActivity'
import type {
  RehearsalMode,
  RehearsalModeSetting,
  RehearsalPlan,
  RehearsalAction,
  RehearsalResult,
  RehearsalRecovery,
  RehearsalApplyResult,
  RehearsalApplyRequest,
  RehearsalReport,
  BranchInfo,
  GitCityApi,
  GitVersion,
  HostAuth,
  OpResult,
  ProgressInfo,
  HunkMode,
  PullRequestInfo,
  RebaseEntry,
  RepoAnalysis,
  RepoOpState,
  ResetMode,
  StashEntry,
  SubmoduleInfo,
  TagInfo,
  UpdateInfo,
  WorkingStatus,
  WorktreeInfo
} from '../../shared/types'
import { DEFAULT_THEME_ID } from './city/themes'
import { DEFAULT_MODE, isViewMode, type ViewMode } from './city/modes'
import { bridge, cleanError } from './lib/bridge'
import { requestRehearsalNavigation } from './panels/rehearsalNavigation'
import { repoWarning, type RepoWarning } from './lib/repoScale'
import { opMessage } from '../../shared/opMessages'
import { snapshotAtCommit } from '../../shared/snapshots'
import type { ColorMode } from './city/colorModes'

export type { ColorMode }

const THEME_KEY = 'gitcity.theme'
function loadTheme(): string {
  try {
    return localStorage.getItem(THEME_KEY) ?? DEFAULT_THEME_ID
  } catch {
    return DEFAULT_THEME_ID
  }
}
function saveTheme(id: string): void {
  try {
    localStorage.setItem(THEME_KEY, id)
  } catch {
    /* private mode / no storage — theme just won't persist */
  }
}

export type { ViewMode }
const VIEW_KEY = 'gitcity.view'
function loadViewMode(): ViewMode {
  try {
    // validated against the registry, so a mode removed in a later version
    // falls back instead of persisting a value nothing can render
    const v = localStorage.getItem(VIEW_KEY)
    return isViewMode(v) ? v : DEFAULT_MODE
  } catch {
    return DEFAULT_MODE
  }
}
const TOD_KEY = 'gitcity.tod'
function loadTimeOfDay(): number {
  try {
    const raw = localStorage.getItem(TOD_KEY)
    const n = raw == null ? NaN : Number(raw)
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5
  } catch {
    return 0.5
  }
}
function saveTimeOfDay(t: number): void {
  try {
    localStorage.setItem(TOD_KEY, String(t))
  } catch {
    /* ignore */
  }
}

const SUNFOLLOW_KEY = 'gitcity.sunfollow'
function loadSunFollows(): boolean {
  try {
    // default ON: the sky tracking the commit clock is the intended first look
    return localStorage.getItem(SUNFOLLOW_KEY) !== '0'
  } catch {
    return true
  }
}
function saveSunFollows(on: boolean): void {
  try {
    localStorage.setItem(SUNFOLLOW_KEY, on ? '1' : '0')
  } catch {
    /* ignore */
  }
}

const HOTSPOTS_KEY = 'gitcity.hotspots'
function loadShowHotspots(): boolean {
  try {
    return localStorage.getItem(HOTSPOTS_KEY) !== 'off'
  } catch {
    return true
  }
}
function saveShowHotspots(on: boolean): void {
  try {
    localStorage.setItem(HOTSPOTS_KEY, on ? 'on' : 'off')
  } catch {
    /* ignore */
  }
}

const DIFFSPLIT_KEY = 'gitcity.diffsplit'
function loadDiffSplit(): boolean {
  try {
    return localStorage.getItem(DIFFSPLIT_KEY) === 'on'
  } catch {
    return false
  }
}
function saveDiffSplit(on: boolean): void {
  try {
    localStorage.setItem(DIFFSPLIT_KEY, on ? 'on' : 'off')
  } catch {
    /* ignore */
  }
}

const REDUCEMOTION_KEY = 'gitcity.reducemotion'
/**
 * Defaults to the OS setting until the user says otherwise. Someone who has
 * asked their whole system for less motion should not have to find a checkbox
 * in here as well — and once they do touch it, their choice is what persists.
 */
function loadReduceMotion(): boolean {
  try {
    const stored = localStorage.getItem(REDUCEMOTION_KEY)
    if (stored !== null) return stored === 'on'
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  } catch {
    return false
  }
}
function saveReduceMotion(on: boolean): void {
  try {
    localStorage.setItem(REDUCEMOTION_KEY, on ? 'on' : 'off')
  } catch {
    /* ignore */
  }
}

const ONBOARD_KEY = 'gitcity.onboarded'
function loadOnboarded(): boolean {
  try {
    return localStorage.getItem(ONBOARD_KEY) === '1'
  } catch {
    return false
  }
}
function saveOnboarded(): void {
  try {
    localStorage.setItem(ONBOARD_KEY, '1')
  } catch {
    /* ignore */
  }
}

const RECENT_KEY = 'gitcity.recent'
const RECENT_MAX = 8
function loadRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    const list = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : []
  } catch {
    return []
  }
}
// Snapshot before this session adds new repositories to the recent list.
const legacyRehearsalRepos = loadRecent()
function saveRecent(paths: string[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(paths.slice(0, RECENT_MAX)))
  } catch {
    /* ignore */
  }
}
export type Panel = 'none' | 'changes' | 'branches' | 'stashes'

export interface ConfirmRequest {
  title: string
  body: string
  confirmLabel: string
  danger: boolean
  onConfirm: () => void
}

export interface MergeViewState {
  active: string | null
  source: RepoOpState
}

export type EffectKind = 'commit-settle' | 'push' | 'pull' | 'rewind'

/**
 * Everything scoped to one open repo. Applied on BOTH leaving the city and
 * loading a repo, so stale panels/dialogs/effects can never leak between repos
 * no matter which path a future feature takes.
 */
const REPO_STATE_RESET: Partial<GitCityState> = {
  selected: null,
  hovered: null,
  playing: false,
  searchOpen: false,
  workingStatus: null,
  statusError: null,
  branches: [],
  stashes: [],
  tags: [],
  submodules: [],
  worktrees: [],
  hostAuth: null,
  pullRequests: [],
  prsTruncated: false,
  hostError: null,
  currentPr: null,
  prPanelOpen: false,
  prLoading: false,
  rebaseOpen: false,
  reflogOpen: false,
  panel: 'none',
  // An op or a reanalysis still running for the repository being left keeps
  // running, but its spinner is not the next repository's to show (#229).
  opInProgress: null,
  reanalyzing: false,
  opError: null,
  confirm: null,
  mergeView: null,
  historyStale: false,
  effect: null,
  diffOpen: false,
  diffRev: null,
  fileView: 'none',
  graphOpen: false,
  paletteOpen: false,
  helpOpen: false,
  commitDetailHash: null
}

/**
 * The fields that change whenever the repository on screen does: the path, a
 * new visit, and the rehearsal flags as `path` sees them — its own still-running
 * call shows as busy again, another repository's no longer does (#255).
 */
function enterRepo(
  s: Pick<GitCityState, 'repoVisit' | 'rehearsalActivity'>,
  path: string | null
): Partial<GitCityState> {
  return {
    repoPath: path,
    repoVisit: s.repoVisit + 1,
    ...rehearsalActivityView(s.rehearsalActivity, path)
  }
}

/**
 * Capture the repository visit open now; the returned check says whether it is
 * still the one on screen. Path equality alone cannot tell A from A reopened
 * after a detour through B, so a late answer for the first visit landed in the
 * second and cleared a spinner it had started (#255). The path is compared too,
 * so a test that swaps `repoPath` directly still reads as a switch.
 */
export function sameVisit(get: () => Pick<GitCityState, 'repoPath' | 'repoVisit'>): () => boolean {
  const { repoPath, repoVisit } = get()
  return () => get().repoPath === repoPath && get().repoVisit === repoVisit
}

/** Cheap fingerprint so identical statuses (editor atomic-save churn) don't re-render.
 *  Must cover every field the HUD renders: omitting one (e.g. upstream) makes ops whose
 *  only effect is that field (publish) invisible to refreshStatus. Exported for tests. */
/**
 * Has HEAD actually moved away from the commit the current analysis was built
 * from? Exported for tests.
 *
 * The watcher reports 'refs' for anything in .git that is not HEAD or the index
 * (watcher.ts), and the app's own reaction to an event — refreshing branches,
 * stashes, tags, and the host — runs git commands that touch .git again. So
 * raising the reload pill on the bare event made it re-arm the moment it was
 * cleared, and it never went down again (#98). The main process re-analysis
 * compares the same two hashes to decide whether there is anything to replay.
 *
 * Unknown either side means "assume it moved": a pill that should not be there
 * costs a click, and a missing one silently shows history that is out of date.
 *
 * Compared by prefix, like isLiveState, because a snapshot hash can be
 * abbreviated where headHash is full. Comparing them strictly would report
 * every event as a move and leave the pill permanently up — the bug this fixes.
 */
export function headMoved(s: Pick<GitCityState, 'analysis' | 'workingStatus'>): boolean {
  const analysed = s.analysis?.snapshots[s.analysis.snapshots.length - 1]?.hash
  const head = s.workingStatus?.headHash
  if (!analysed || !head) return true
  return !head.startsWith(analysed)
}

export function statusFingerprint(s: WorkingStatus | null): string {
  if (!s) return ''
  return `${s.headHash}|${s.opState}|${s.ahead},${s.behind}|${s.branch}|${s.upstream ?? ''}|${
    s.stashCount
  }|${s.files.map((f) => `${f.path}:${f.index}${f.worktree}${f.conflicted ? 'C' : ''}`).join(',')}`
}

/**
 * The staleness trigger for the live working-tree diff (#205): the revision
 * when no `rev` pins the diff to history, and nothing when one does — a commit
 * that already happened does not change because the working tree did.
 */
export function liveDiffTrigger(rev: string | null, worktreeRevision: number): number | null {
  return rev === null ? worktreeRevision : null
}

/**
 * May the diff panel show `data` for the file and rev now selected? Only when
 * it was read for exactly those. The live diff refetches in the background on
 * every working-tree change (#205), and blanking it to "Loading diff…" each
 * time flickered and lost the scroll position — so the diff on screen stays
 * while a refetch runs, but never under another file's or rev's name.
 */
export function diffIsCurrent(
  data: { path: string; at: string | null } | null,
  selected: string,
  rev: string | null
): boolean {
  return data !== null && data.path === selected && data.at === rev
}

export interface GitCityState extends RehearsalManagementState, RehearsalComparisonState {
  screen: 'welcome' | 'loading' | 'city'
  /** a repo big enough to be worth warning about, awaiting the user's go-ahead */
  pendingRepo: { path: string; warning: RepoWarning } | null
  analysis: RepoAnalysis | null
  snapshotIndex: number
  playing: boolean
  hovered: string | null
  selected: string | null
  colorMode: ColorMode
  themeId: string
  viewMode: ViewMode
  progress: ProgressInfo | null
  error: string | null
  /** 'checking' until the probe answers; null means git is not on PATH at all */
  gitVersion: GitVersion | null | 'checking'
  /** the repository being size-probed before opening, so Welcome can say so */
  pendingProbe: string | null
  recentRepos: string[]
  searchOpen: boolean

  rehearsalRecovery: Record<string, RehearsalRecovery>
  rehearsalApplications: Record<string, Record<string, RehearsalApplyResult>>
  checkRehearsalRecovery(): Promise<void>
  saveRehearsalConflict(
    identity: RehearsalReport,
    path: string,
    revision: string,
    text: string | { side: 'ours' | 'theirs' }
  ): Promise<OpResult>
  refreshRehearsal(
    identity: RehearsalReport,
    resume?: boolean
  ): Promise<RehearsalResult | undefined>
  undoRehearsal(identity: RehearsalUndoStatus): Promise<RehearsalUndoResult | undefined>
  applyRehearsal(request: RehearsalApplyRequest): Promise<void>
  recoverRehearsal(id: string, action: 'complete' | 'rollback'): Promise<void>
  rehearsalOpen: boolean
  /** per repository: what its rehearsal calls are doing (#255) — see rehearsalActivity.ts */
  rehearsalActivity: RehearsalActivityMap
  /** the repository on screen has a rehearsal call running — a view of `rehearsalActivity` */
  rehearsalBusy: boolean
  rehearsalResults: Record<string, RehearsalResult>
  rehearsalModeSetting: RehearsalModeSetting | null
  rehearsalModeError: string | null
  refreshRehearsalMode(choice?: RehearsalMode): Promise<void>
  /** the repository on screen is asking its rehearsal mode — a view of `rehearsalActivity` */
  rehearsalRouting: boolean
  routeRehearsal(action: RehearsalAction, target: string, plan?: RehearsalPlan): Promise<boolean>
  rehearsalConfigured: boolean
  rehearsalRequest: {
    repo: string
    action: RehearsalAction
    target: string
    plan?: RehearsalPlan
  } | null
  openRehearsal(request?: { action: RehearsalAction; target: string; plan?: RehearsalPlan }): void
  rehearse(action: RehearsalAction, target: string, plan?: RehearsalPlan): Promise<void>
  closeRehearsal(): void
  rehearseMerge(target: string): Promise<void>

  // --- live repo state ---
  repoPath: string | null
  /**
   * Bumped every time `repoPath` is set, opened or left. The path alone cannot
   * tell A from A reopened after a detour through B, so a late answer for the
   * first visit would land in the second (#255). See `sameVisit`.
   */
  repoVisit: number
  workingStatus: WorkingStatus | null
  branches: BranchInfo[]
  stashes: StashEntry[]
  tags: TagInfo[]
  submodules: SubmoduleInfo[]
  worktrees: WorktreeInfo[]
  hostAuth: HostAuth | null
  pullRequests: PullRequestInfo[]
  /** more open PRs exist than the panel asked for */
  prsTruncated: boolean
  /** why the PR list could not be fetched — never confused with "there are none" */
  hostError: string | null
  currentPr: PullRequestInfo | null
  prPanelOpen: boolean
  prLoading: boolean
  /** a newer release found on GitHub, or null; dismissed for the session once closed */
  update: UpdateInfo | null
  /**
   * State of a user-initiated update check. It exists only so the button can
   * say something: pressing it was a silent no-op when you were already
   * current or offline, so you could not tell whether the check ran (#26).
   */
  updateCheck: 'idle' | 'checking' | 'checked'
  /**
   * PR being visually reviewed in the scene (its changed files glow), or null.
   * `error` set means the file list could not be fetched — the banner says so
   * instead of claiming the PR changes nothing (#24).
   */
  review: { number: number; title: string; paths: string[]; error: string | null } | null
  reviewLoading: boolean
  /** time-lapse recording in progress */
  exporting: boolean
  /** last export error message (e.g. unsupported), shown briefly */
  exportError: string | null
  rebaseOpen: boolean
  reflogOpen: boolean
  panel: Panel
  /**
   * The running op. `cancellable` is only true for the network ops that
   * actually honour cancelCurrentOp — the HUD used to offer Cancel for every
   * op, and clicking it during a submodule update or a rebase did precisely
   * nothing while the whole UI stayed disabled (#26).
   */
  opInProgress: { label: string; cancellable: boolean } | null
  /**
   * Why the working tree could not be read. Never confused with "the tree is
   * clean" — the panel shows an error with a Retry instead of an empty list.
   */
  statusError: string | null
  /**
   * Bumped whenever file contents may have changed: after every operation
   * through `runOp`, and on a watcher-reported working-tree or index change.
   * Reads of contents (hunks, the live diff) put it in their query key.
   * The status fingerprint is not enough for them: staging one more hunk of an
   * `MM` file changes no status letter, so a list keyed on the letters kept
   * headers git no longer has (#205). Monotonic; never reset.
   */
  worktreeRevision: number
  opError: { message: string; code?: OpResult['code']; gitOutput?: string } | null
  confirm: ConfirmRequest | null
  mergeView: MergeViewState | null
  historyStale: boolean
  effect: { kind: EffectKind; nonce: number } | null
  reanalyzing: boolean
  diffOpen: boolean
  /** Explicit revision to diff (set when opened from a history commit); null = context-derived. */
  diffRev: string | null
  fileView: 'none' | 'history' | 'blame'
  graphOpen: boolean
  /** command palette (Ctrl/Cmd-K) overlay */
  paletteOpen: boolean
  /** time-of-day for the sun, 0..1 (0/1 = midnight, 0.5 = noon); global pref */
  timeOfDay: number
  /** when true, the sun tracks the current commit's local hour instead of the
   *  manual slider; moving the slider turns this off. Global pref, default on. */
  sunFollowsCommit: boolean
  /** pulse the repo's current hotspots (most-churned recent files); global pref */
  showHotspots: boolean
  /** diff viewer layout: split (side-by-side) vs unified; global pref */
  diffSplit: boolean
  /** damp the cinematic intro orbit (and other flourishes); global pref */
  reduceMotion: boolean
  /** settings panel open */
  settingsOpen: boolean
  /** whether the first-run "what am I seeing?" overlay has been dismissed */
  onboarded: boolean
  /** transient: the encoding guide re-opened from the "?" button */
  helpOpen: boolean
  /** commit whose detail panel is open (from a search hit), or null */
  commitDetailHash: string | null

  init(): void
  openLocal(): Promise<void>
  openPath(path: string): Promise<void>
  confirmPendingRepo(): Promise<void>
  cancelPendingRepo(): void
  openUrl(url: string): Promise<void>
  setSearchOpen(open: boolean): void
  clearRecent(): void
  setSnapshotIndex(i: number): void
  setPlaying(playing: boolean): void
  setHovered(path: string | null): void
  setSelected(path: string | null): void
  setColorMode(mode: ColorMode): void
  setTheme(id: string): void
  setDiffOpen(open: boolean, rev?: string): void
  setFileView(view: 'none' | 'history' | 'blame'): void
  setGraphOpen(open: boolean): void
  setPaletteOpen(open: boolean): void
  setTimeOfDay(t: number): void
  toggleSunFollowsCommit(): void
  toggleHotspots(): void
  toggleDiffSplit(): void
  toggleReduceMotion(): void
  setSettingsOpen(open: boolean): void
  resetPreferences(): void
  dismissOnboarding(): void
  setHelpOpen(open: boolean): void
  openCommit(hash: string): void
  closeCommit(): void
  backToWelcome(): Promise<void>

  // live actions
  setPanel(panel: Panel): void
  refreshStatus(): Promise<void>
  /** Reload the views the repository just invalidated; all of them by default. */
  resync(views?: readonly RepoView[]): Promise<void>
  updateSubmodules(path?: string): Promise<OpResult>
  addWorktree(path: string, ref: string): Promise<OpResult>
  removeWorktree(path: string, force: boolean): Promise<OpResult>
  setPrPanelOpen(open: boolean): void
  refreshHost(): Promise<void>
  checkoutPr(number: number): Promise<OpResult>
  createPr(base: string, title: string, body: string): Promise<OpResult>
  reviewPrInCity(number: number, title: string): Promise<void>
  clearReview(): void
  openExternal(url: string): void
  /** `manual` = the user pressed the button, so the result is worth showing. */
  checkForUpdate(manual?: boolean): Promise<void>
  dismissUpdate(): void
  startExport(): void
  endExport(error?: string | null): void
  setRebaseOpen(open: boolean): void
  setReflogOpen(open: boolean): void
  createTag(name: string, ref?: string): Promise<OpResult>
  deleteTag(name: string): Promise<OpResult>
  /** Undo the last thing that moved HEAD (reset --keep HEAD@{1}) — never loses uncommitted work. */
  undoLast(): Promise<OpResult>
  resetToReflog(ref: string, mode: ResetMode): Promise<OpResult>
  recoverBranch(name: string, ref: string): Promise<OpResult>
  runInteractiveRebase(base: string | null, entries: RebaseEntry[]): Promise<OpResult>
  refreshAnalysis(): Promise<void>
  jumpToNow(): void
  dismissError(): void
  askConfirm(req: ConfirmRequest): void
  resolveConfirm(go: boolean): void

  stage(paths: string[]): Promise<OpResult>
  unstage(paths: string[]): Promise<OpResult>
  discard(paths: string[]): Promise<OpResult>
  applyHunk(path: string, header: string, mode: HunkMode): Promise<OpResult>
  applyLines(path: string, header: string, lineIndices: number[], mode: HunkMode): Promise<OpResult>
  commit(message: string, amend: boolean, sign?: boolean): Promise<OpResult>
  fetch(): Promise<OpResult>
  pull(): Promise<OpResult>
  push(setUpstream: boolean): Promise<OpResult>
  cancelOp(): Promise<void>
  switchBranch(name: string): Promise<OpResult>
  createBranch(name: string, andSwitch: boolean): Promise<OpResult>
  deleteBranch(name: string, force: boolean): Promise<OpResult>
  merge(name: string): Promise<OpResult>
  rebaseOnto(name: string): Promise<OpResult>
  cherryPick(hash: string): Promise<OpResult>
  stashPush(message: string, includeUntracked: boolean): Promise<OpResult>
  stashPop(index: number): Promise<OpResult>
  stashApply(index: number): Promise<OpResult>
  stashDrop(index: number): Promise<OpResult>
  openMergeView(): void
  closeMergeView(): void
  setMergeActive(path: string | null): void
  resolveConflict(path: string, text: string): Promise<OpResult>
  resolveWhole(path: string, side: 'ours' | 'theirs'): Promise<OpResult>
  abortOp(): Promise<OpResult>
  continueOp(): Promise<OpResult>
}

async function readRehearsalRecovery(api: GitCityApi, repo: string): Promise<RehearsalRecovery> {
  try {
    return await api.rehearsalRecovery(repo)
  } catch (error) {
    return {
      state: 'unknown',
      repository: repo,
      can_complete: false,
      can_rollback: false,
      message: `Repository writes are blocked. ${cleanError(error)}`
    }
  }
}

let lastFingerprint = ''

export const useStore = create<GitCityState>((set, get, api) => ({
  ...createRehearsalManagement(set, get, api),
  ...createRehearsalComparison(set, get, api),
  rehearsalRecovery: {},
  rehearsalApplications: {},
  checkRehearsalRecovery: async () => {
    const api = bridge()
    const repo = get().repoPath
    if (!api?.rehearsalRecovery || !repo) return
    const recovery = await readRehearsalRecovery(api, repo)
    set((state) => ({ rehearsalRecovery: { ...state.rehearsalRecovery, [repo]: recovery } }))
  },
  saveRehearsalConflict: async (identity, path, revision, text) => {
    const api = bridge()
    const repo = get().repoPath ?? identity.origin_worktree
    if (!api || rehearsalBusyIn(get(), repo))
      return { ok: false, message: 'Rehearsal is busy or unavailable.' }
    get().clearRehearsalComparison()
    markRehearsal(set, repo, { busy: true })
    try {
      await api.rehearsalConflictSave(identity, path, revision, text)
    } catch (error) {
      return { ok: false, message: cleanError(error) }
    } finally {
      markRehearsal(set, repo, { busy: false })
    }
    const refreshed = await get().refreshRehearsal(identity)
    return {
      ok: true,
      message:
        refreshed && refreshed.kind !== 'report'
          ? `Saved and staged in the sandbox. Refresh the report: ${refreshed.message}`
          : 'Saved and staged in the sandbox. Continue to finish the rehearsal.'
    }
  },
  refreshRehearsal: async (identity, resume = false) => {
    const api = bridge()
    const repo = get().repoPath ?? identity.origin_worktree
    if (!api || rehearsalBusyIn(get(), repo)) return
    get().clearRehearsalComparison()
    markRehearsal(
      set,
      repo,
      resume ? { busy: true, execution: identity.origin_worktree } : { busy: true }
    )
    try {
      const result = await (resume ? api.rehearsalContinue(identity) : api.rehearsalShow(identity))
      if (result.kind === 'report')
        set((state) => {
          const repo = identity.origin_worktree
          // A late response cannot replace a newer selected rehearsal.
          const entry = Object.entries(state.rehearsalResults).find(
            ([key, value]) =>
              (key === repo ||
                (value?.kind === 'report' && value.report.origin_worktree === repo)) &&
              value?.kind === 'report' &&
              value.report.id === identity.id
          )
          return entry
            ? {
                rehearsalResults: {
                  ...state.rehearsalResults,
                  [entry[0]]: reconcileRehearsal(result, entry[1])
                }
              }
            : {}
        })
      return result
    } catch (error) {
      return { kind: 'error', message: cleanError(error) }
    } finally {
      markRehearsal(set, repo, { busy: false, execution: null })
      await get()
        .loadRehearsals(get().repoPath ?? identity.origin_worktree, resume)
        .catch(() => undefined)
    }
  },
  undoRehearsal: async (identity) => {
    const api = bridge()
    const repo = get().repoPath
    if (!api || !repo || rehearsalBusyIn(get(), repo)) return
    get().clearRehearsalComparison()
    markRehearsal(set, repo, { busy: true })
    let result: RehearsalUndoResult
    try {
      result = await api.rehearsalUndo(repo, identity)
    } catch (error) {
      result = {
        kind: 'uncertain',
        message: `Undo response lost; status queried without retry. ${cleanError(error)}`,
        recovery: await readRehearsalRecovery(api, repo)
      }
    }
    markRehearsal(set, repo, { busy: false }, (state) => ({
      rehearsalRecovery: { ...state.rehearsalRecovery, [repo]: result.recovery }
    }))
    if (get().repoPath === repo) {
      await get().resync()
      if (get().repoPath === repo && result.recovery.state === 'none') await get().refreshAnalysis()
      await get().loadRehearsals(repo, true)
    }
    return result
  },
  applyRehearsal: async (request) => {
    const { report, expectedResultRevision, reviewRevision } = request
    const api = bridge()
    const repo = get().repoPath
    if (
      !api ||
      !repo ||
      rehearsalBusyIn(get(), repo) ||
      get().rehearsalApplications[repo]?.[report.id] ||
      !reviewRevision ||
      !expectedResultRevision ||
      report.result_revision !== expectedResultRevision
    )
      return
    const selected = get().rehearsalResults[repo]
    if (selected?.kind !== 'report' || selected.report !== report) {
      set((state) => ({
        rehearsalManagementMessages: {
          ...state.rehearsalManagementMessages,
          [repo]:
            'The selected rehearsal changed before Apply. Review its current result and confirm it again.'
        }
      }))
      return
    }
    get().clearRehearsalComparison()
    markRehearsal(set, repo, { busy: true })
    let result: RehearsalApplyResult
    try {
      result = await api.rehearsalApply(request)
    } catch (error) {
      const recovery = await readRehearsalRecovery(api, repo)
      result = {
        kind: 'uncertain',
        message: `Apply response lost; status queried without retry. ${cleanError(error)}`,
        recovery
      }
    }
    markRehearsal(set, repo, { busy: false }, (state) => ({
      rehearsalApplications: {
        ...state.rehearsalApplications,
        [repo]: { ...state.rehearsalApplications[repo], [report.id]: result }
      },
      rehearsalRecovery: { ...state.rehearsalRecovery, [repo]: result.recovery }
    }))
    if (get().repoPath === repo) {
      await get().resync()
      if (get().repoPath === repo && result.recovery.state === 'none') await get().refreshAnalysis()
    }
  },
  recoverRehearsal: async (id, action) => {
    const api = bridge()
    const repo = get().repoPath
    if (!api || !repo || rehearsalBusyIn(get(), repo)) return
    get().clearRehearsalComparison()
    markRehearsal(set, repo, { busy: true })
    try {
      const recovery = await api.rehearsalRecover(repo, id, action)
      set((state) => ({ rehearsalRecovery: { ...state.rehearsalRecovery, [repo]: recovery } }))
    } catch {
      const recovery = await readRehearsalRecovery(api, repo)
      set((state) => ({ rehearsalRecovery: { ...state.rehearsalRecovery, [repo]: recovery } }))
    } finally {
      markRehearsal(set, repo, { busy: false })
    }
    if (get().repoPath === repo) {
      await get().resync()
      if (get().repoPath === repo && get().rehearsalRecovery[repo]?.state === 'none')
        await get().refreshAnalysis()
    }
  },
  rehearsalOpen: false,
  rehearsalActivity: {},
  rehearsalBusy: false,
  rehearsalResults: {},
  rehearsalModeSetting: null,
  rehearsalModeError: null,
  rehearsalRouting: false,
  refreshRehearsalMode: async (choice) => {
    const api = bridge()
    const repo = get().repoPath
    if (!api?.rehearsalMode || !repo) return
    try {
      const setting = await api.rehearsalMode(repo, legacyRehearsalRepos, choice)
      if (get().repoPath === repo) set({ rehearsalModeSetting: setting, rehearsalModeError: null })
    } catch (error) {
      if (get().repoPath === repo)
        set({ rehearsalModeSetting: null, rehearsalModeError: cleanError(error) })
    }
  },
  routeRehearsal: async (action, target, plan) => {
    const api = bridge()
    const repo = get().repoPath
    if (!api?.rehearsalMode || !repo) return false
    if (get().rehearsalRouting || get().rehearsalBusy || get().opInProgress) return true
    markRehearsal(set, repo, { routing: true })
    try {
      const setting = await api.rehearsalMode(repo, legacyRehearsalRepos)
      if (get().repoPath !== repo) return true
      set({ rehearsalModeSetting: setting, rehearsalModeError: null })
      if (setting?.mode === null) return true
      if (setting?.mode !== 'automatic') return false
      get().openRehearsal({ action, target, plan })
      await get().rehearse(action, target, plan)
      return true
    } catch (error) {
      if (get().repoPath === repo) set({ rehearsalModeError: cleanError(error) })
      return true
    } finally {
      markRehearsal(set, repo, { routing: false })
    }
  },
  rehearsalConfigured: false,
  rehearsalRequest: null,
  openRehearsal: (request) => {
    const repo = get().repoPath
    if (!repo || (request && get().rehearsalBusy)) return
    const results = { ...get().rehearsalResults }
    if (request) delete results[repo]
    set({
      rehearsalResults: results,
      rehearsalOpen: true,
      rehearsalRequest: request
        ? { ...request, repo }
        : get().rehearsalBusy
          ? get().rehearsalRequest
          : null
    })
  },
  closeRehearsal: () => set({ rehearsalOpen: false }),
  rehearseMerge: (target) => get().rehearse('merge', target),
  rehearse: async (action, target, plan) => {
    const api = bridge()
    const repo = get().repoPath
    if (!api || !repo || rehearsalBusyIn(get(), repo)) return
    get().clearRehearsalComparison()
    markRehearsal(set, repo, { busy: true, execution: repo })
    let result: RehearsalResult
    try {
      result =
        action === 'merge'
          ? await api.rehearseMerge(repo, target)
          : plan
            ? await api.rehearse(repo, action, target, plan)
            : await api.rehearse(repo, action, target)
    } catch (error) {
      result = { kind: 'error', message: cleanError(error) }
    }
    // Keep ownership even if the user switched repositories while the CLI ran:
    // the result, and the busy state it ends, are this repository's (#255).
    markRehearsal(set, repo, { busy: false, execution: null }, (state) => ({
      rehearsalResults: { ...state.rehearsalResults, [repo]: result },
      rehearsalCurrent:
        result.kind === 'report'
          ? { ...state.rehearsalCurrent, [repo]: result.report.id }
          : state.rehearsalCurrent
    }))
    if (result.kind === 'report') rememberRehearsal(result.report.origin_worktree, result.report.id)
    await get()
      .loadRehearsals(repo, false)
      .catch(() => undefined)
  },
  screen: 'welcome',
  pendingRepo: null,
  analysis: null,
  snapshotIndex: 0,
  playing: false,
  hovered: null,
  selected: null,
  colorMode: 'language',
  themeId: loadTheme(),
  viewMode: loadViewMode(),
  progress: null,
  error: null,
  gitVersion: 'checking',
  pendingProbe: null,
  recentRepos: loadRecent(),
  searchOpen: false,

  repoPath: null,
  repoVisit: 0,
  workingStatus: null,
  branches: [],
  stashes: [],
  tags: [],
  submodules: [],
  worktrees: [],
  hostAuth: null,
  pullRequests: [],
  prsTruncated: false,
  hostError: null,
  currentPr: null,
  prPanelOpen: false,
  prLoading: false,
  rebaseOpen: false,
  reflogOpen: false,
  panel: 'none',
  opInProgress: null,
  statusError: null,
  worktreeRevision: 0,
  opError: null,
  confirm: null,
  mergeView: null,
  historyStale: false,
  effect: null,
  reanalyzing: false,
  diffOpen: false,
  diffRev: null,
  fileView: 'none',
  graphOpen: false,
  paletteOpen: false,
  timeOfDay: loadTimeOfDay(),
  sunFollowsCommit: loadSunFollows(),
  showHotspots: loadShowHotspots(),
  diffSplit: loadDiffSplit(),
  reduceMotion: loadReduceMotion(),
  settingsOpen: false,
  update: null,
  updateCheck: 'idle',
  review: null,
  reviewLoading: false,
  exporting: false,
  exportError: null,
  onboarded: loadOnboarded(),
  helpOpen: false,
  commitDetailHash: null,

  init: () => {
    // absent when the renderer runs in a plain browser (vite preview) instead of Electron
    const api = bridge()
    if (!api) return
    api.onProgress((p) => set({ progress: p }))
    api.onRepoChanged(async (reasons) => {
      // awaited, not fired and forgotten, because the reload pill below is
      // decided by comparing the HEAD this brings back against the analysis
      await get().refreshStatus()
      if (reasons.includes('worktree') || reasons.includes('index')) bumpWorktreeRevision(set, get)
      if (reasons.includes('head') || reasons.includes('refs')) {
        // status is already current, and submodules/worktrees don't move on a
        // ref change — this is the one caller that resyncs less than everything
        void resync(set, get, ['branches', 'stashes', 'tags'])
        // "This branch" otherwise keeps showing the PR of the branch just
        // left — and that PR is filtered out of the Open list, so it appears
        // in the wrong place and nowhere else. Conversely, after checking out
        // a PR's branch the stale null offered "Create PR" for a branch that
        // already has one (#24). Only for users who have opened the panel;
        // nobody else should pay for a gh spawn on every checkout.
        const st = get()
        if (st.prPanelOpen || st.hostAuth !== null) void st.refreshHost()
        // external HEAD move: don't surprise-reanalyze; offer a reload pill
        const s = get()
        if (s.opInProgress === null && s.reanalyzing === false) {
          // ...unless there is no scene to disturb. A repo with no commits
          // renders EmptyRepoView, which carries no reload affordance, so a
          // first commit made outside the app left "No commits yet" on screen
          // indefinitely while the Changes panel beside it showed a clean tree.
          // Only closing and reopening the repository fixed it (#29).
          if ((s.analysis?.snapshots.length ?? 0) === 0) void s.refreshAnalysis()
          else if (headMoved(s)) set({ historyStale: true })
        }
      }
    })
    api
      .checkGit()
      .then((v) => set({ gitVersion: v }))
      .catch(() => set({ gitVersion: null }))
    // one-shot update check at startup (fails soft when offline)
    void get().checkForUpdate()
  },

  openLocal: async () => {
    const api = bridge()
    if (!api) return
    const path = await api.selectFolder()
    if (!path) return
    await get().openPath(path)
  },

  openPath: async (path: string) => {
    const api = bridge()
    if (!api) return
    if (get().repoPath && get().repoPath !== path) {
      const action = get().worktrees.some((worktree) => worktree.path === path)
        ? 'switch worktrees'
        : 'open another repository'
      if (!(await requestRehearsalNavigation(action))) return
    }
    // Probe the size first: a monorepo can take minutes to replay, and a
    // progress bar with no sense of scale reads as a hang (#12). Cheap enough
    // (two counting calls) that the common case is unaffected.
    //
    // pendingProbe is what Welcome shows during it. The counting is fast on a
    // normal repo and slow on exactly the repos this exists to warn about, and
    // with nothing on screen the user clicked Open a second time and got a
    // second folder dialog (#25).
    set({ pendingProbe: path, error: null })
    try {
      const warning = repoWarning(await api.repoSize(path))
      if (warning) {
        set({ pendingRepo: { path, warning } })
        return
      }
    } catch {
      // if sizing fails, just open — never block on the advisory path
    } finally {
      set({ pendingProbe: null })
    }
    await loadRepo(set, get, () => api.analyzeRepo(path), path)
  },

  confirmPendingRepo: async () => {
    const api = bridge()
    const pending = get().pendingRepo
    if (!api || !pending) return
    if (!(await requestRehearsalNavigation('switch repositories'))) return
    set({ pendingRepo: null })
    await loadRepo(set, get, () => api.analyzeRepo(pending.path), pending.path)
  },

  cancelPendingRepo: () => set({ pendingRepo: null }),

  setSearchOpen: (searchOpen) => set({ searchOpen }),

  clearRecent: () => {
    saveRecent([])
    set({ recentRepos: [] })
  },

  openUrl: async (url: string) => {
    const api = bridge()
    if (!api) return
    if (!(await requestRehearsalNavigation('open the cloned repository'))) return
    set({ screen: 'loading', error: null, progress: null })
    try {
      const path = await api.cloneRepo(url)
      await loadRepo(set, get, () => api.analyzeRepo(path), path)
    } catch (err) {
      set({ screen: 'welcome', error: cleanError(err) })
    }
  },

  setSnapshotIndex: (i) => set({ snapshotIndex: i, playing: false }),
  setPlaying: (playing) => {
    const { analysis, snapshotIndex } = get()
    if (playing && analysis && snapshotIndex >= analysis.snapshots.length - 1) {
      set({ playing, snapshotIndex: 0 })
    } else {
      set({ playing })
    }
  },
  setHovered: (hovered) => set({ hovered }),
  setSelected: (selected) => set({ selected }),
  setColorMode: (colorMode) => set({ colorMode }),
  setTheme: (themeId) => {
    saveTheme(themeId)
    set({ themeId })
  },
  // Opening without an explicit rev replaces the history/blame panel (they share
  // the same spot); opening WITH a rev (from a history commit) keeps history
  // underneath so closing the diff returns to it.
  setDiffOpen: (diffOpen, rev) =>
    set((s) => ({
      diffOpen,
      diffRev: diffOpen ? (rev ?? null) : null,
      fileView: diffOpen && rev === undefined ? 'none' : s.fileView
    })),
  setFileView: (fileView) =>
    set({ fileView, diffOpen: fileView !== 'none' ? false : get().diffOpen }),
  setGraphOpen: (graphOpen) => set({ graphOpen }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  setTimeOfDay: (t) => {
    const timeOfDay = Math.min(1, Math.max(0, t))
    saveTimeOfDay(timeOfDay)
    // grabbing the slider means "I want manual control" — stop tracking commits
    saveSunFollows(false)
    set({ timeOfDay, sunFollowsCommit: false })
  },
  toggleSunFollowsCommit: () => {
    const sunFollowsCommit = !get().sunFollowsCommit
    saveSunFollows(sunFollowsCommit)
    set({ sunFollowsCommit })
  },
  toggleHotspots: () => {
    const showHotspots = !get().showHotspots
    saveShowHotspots(showHotspots)
    set({ showHotspots })
  },
  toggleDiffSplit: () => {
    const diffSplit = !get().diffSplit
    saveDiffSplit(diffSplit)
    set({ diffSplit })
  },
  toggleReduceMotion: () => {
    const reduceMotion = !get().reduceMotion
    saveReduceMotion(reduceMotion)
    set({ reduceMotion })
  },
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  resetPreferences: () => {
    // wipe every persisted appearance/behaviour pref and return to defaults.
    // Recent repos are deliberately kept — they're data, not a preference,
    // and have their own "Clear" action.
    for (const key of [
      THEME_KEY,
      VIEW_KEY,
      TOD_KEY,
      SUNFOLLOW_KEY,
      HOTSPOTS_KEY,
      DIFFSPLIT_KEY,
      REDUCEMOTION_KEY,
      ONBOARD_KEY
    ]) {
      try {
        localStorage.removeItem(key)
      } catch {
        /* ignore */
      }
    }
    set({
      themeId: DEFAULT_THEME_ID,
      viewMode: 'city',
      timeOfDay: 0.5,
      sunFollowsCommit: true,
      showHotspots: true,
      diffSplit: false,
      reduceMotion: false,
      onboarded: false
    })
  },
  dismissOnboarding: () => {
    saveOnboarded()
    set({ onboarded: true, helpOpen: false })
  },
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  openCommit: (hash) => set({ commitDetailHash: hash, paletteOpen: false }),
  closeCommit: () => set({ commitDetailHash: null }),
  backToWelcome: async () => {
    if (!(await requestRehearsalNavigation('return to the welcome screen'))) return
    void bridge()?.watchStop()
    lastFingerprint = ''
    set({
      ...REPO_STATE_RESET,
      ...enterRepo(get(), null),
      screen: 'welcome',
      analysis: null
    })
  },

  setPanel: (panel) => set((s) => ({ panel: s.panel === panel ? 'none' : panel })),

  refreshStatus: async () => {
    const api = bridge()
    const { repoPath } = get()
    if (!api || !repoPath) return
    const stillHere = sameVisit(get)
    try {
      const status = await api.status(repoPath)
      // Another repository was opened while this one was being read: its
      // answer, and its fingerprint, belong to a view that is gone (#224) —
      // and so does one for an earlier visit of this same repository (#255).
      if (!stillHere()) return
      const fp = statusFingerprint(status)
      if (get().statusError !== null) set({ statusError: null })
      if (fp === lastFingerprint) return
      lastFingerprint = fp
      set({ workingStatus: status })
      // conflicts appeared while a merge view is open → nothing to do; gone → maybe close
    } catch (err) {
      // Swallowed entirely before, so a corrupt index or a repo folder that
      // went away mid-session left the Changes panel showing "Staged (0) /
      // Changes (0)" with a blank list — which reads as a clean tree (#26).
      if (stillHere()) set({ statusError: cleanError(err) })
    }
  },

  resync: (views) => resync(set, get, views),

  updateSubmodules: (path) =>
    runOp(set, get, 'updateSubmodules', 'Updating submodules…', (run, repo) => run(repo, path)),
  addWorktree: (path, ref) =>
    runOp(set, get, 'addWorktree', 'Adding worktree…', (run, repo) => run(repo, path, ref)),
  removeWorktree: (path, force) =>
    runOp(set, get, 'removeWorktree', 'Removing worktree…', (run, repo) => run(repo, path, force)),

  setPrPanelOpen: (prPanelOpen) => {
    set({ prPanelOpen })
    if (prPanelOpen) void get().refreshHost()
  },
  refreshHost: async () => {
    const api = bridge()
    const { repoPath } = get()
    if (!api || !repoPath) return
    set({ prLoading: true, hostError: null })
    // A slow gh call from the previous repository could otherwise land in the
    // new one's panel, offering "Check out" for a PR number that doesn't exist
    // there (#29).
    const stillHere = sameVisit(get)
    try {
      const auth = await api.hostStatus(repoPath)
      if (!stillHere()) return
      if (!auth.authed || !auth.isRepo) {
        set({ hostAuth: auth, pullRequests: [], currentPr: null, prsTruncated: false })
        return
      }
      const [list, currentPr] = await Promise.all([
        api.listPullRequests(repoPath),
        api.currentBranchPr(repoPath)
      ])
      if (!stillHere()) return
      // A failed list is not an empty list. Rendering it as "No open pull
      // requests" was a confident lie about a repo with forty of them (#24).
      if (!list.ok) {
        set({ hostAuth: auth, currentPr, hostError: list.reason })
        return
      }
      set({
        hostAuth: auth,
        pullRequests: list.prs,
        prsTruncated: list.more,
        currentPr,
        hostError: null
      })
    } catch (err) {
      // Swallowing this left the panel completely blank — no message, no empty
      // state, and a ↻ that visibly did nothing (#24).
      if (stillHere()) set({ hostError: cleanError(err) })
    } finally {
      if (stillHere()) set({ prLoading: false })
    }
  },
  checkoutPr: (number) =>
    runOp(set, get, 'checkoutPr', `Checking out PR #${number}…`, (run, repo) => run(repo, number), {
      reanalyze: true
    }),
  createPr: async (base, title, body) => {
    const result = await runOp(set, get, 'createPr', 'Creating pull request…', (run, repo) =>
      run(repo, base, title, body)
    )
    // was `if (!get().opError)` — the same opError-as-return-value idiom (#107)
    if (result.ok) await get().refreshHost()
    return result
  },
  reviewPrInCity: async (number, title) => {
    const api = bridge()
    const { repoPath } = get()
    if (!api || !repoPath) return
    set({ reviewLoading: true, prPanelOpen: false })
    const stillHere = sameVisit(get)
    try {
      const res = await api.pullRequestFiles(repoPath, number)
      if (!stillHere()) return
      // "Reviewing #42 — 0 files" was asserted whenever the fetch failed: a
      // confident claim that the PR changes nothing (#24).
      set(
        res.ok
          ? { review: { number, title, paths: res.files.map((f) => f.path), error: null } }
          : { review: { number, title, paths: [], error: res.reason } }
      )
    } catch (err) {
      if (stillHere()) set({ review: { number, title, paths: [], error: cleanError(err) } })
    } finally {
      if (stillHere()) set({ reviewLoading: false })
    }
  },
  clearReview: () => set({ review: null }),
  openExternal: (url) => {
    void bridge()?.openExternal(url)
  },
  checkForUpdate: async (manual = false) => {
    const api = bridge()
    if (!api) return
    // Only a check the user asked for reports itself. The startup one is
    // deliberately invisible — it must not make the Settings button read
    // "No update found" before anyone has pressed it.
    if (manual) set({ updateCheck: 'checking' })
    try {
      const update = await api.checkForUpdate()
      if (update) set({ update })
    } catch {
      /* offline / rate-limited — the main process already fails soft */
    } finally {
      if (manual) set({ updateCheck: 'checked' })
    }
  },
  dismissUpdate: () => set({ update: null }),
  startExport: () => {
    if (!get().exporting) set({ exporting: true, exportError: null })
  },
  endExport: (error = null) => set({ exporting: false, exportError: error }),

  setRebaseOpen: (rebaseOpen) => set({ rebaseOpen }),
  setReflogOpen: (reflogOpen) => set({ reflogOpen }),

  createTag: (name, ref) =>
    runOp(set, get, 'createTag', 'Creating tag…', (run, repo) => run(repo, name, ref)),
  deleteTag: (name) =>
    runOp(set, get, 'deleteTag', 'Deleting tag…', (run, repo) => run(repo, name)),

  // HEAD@{1} is the position before the last HEAD move; --keep refuses rather
  // than clobber uncommitted work, so one-click undo is always safe.
  undoLast: () =>
    runOp(set, get, 'resetTo', 'Undoing…', (run, repo) => run(repo, 'HEAD@{1}', 'keep'), {
      reanalyze: true,
      effect: 'rewind'
    }),
  resetToReflog: (ref, mode) =>
    runOp(set, get, 'resetTo', 'Restoring…', (run, repo) => run(repo, ref, mode), {
      reanalyze: true,
      effect: 'rewind'
    }),
  recoverBranch: (name, ref) =>
    runOp(set, get, 'recoverToBranch', 'Recovering…', (run, repo) => run(repo, name, ref), {
      reanalyze: true
    }),

  // Was a line-for-line copy of runOp, and had drifted three ways: it resynced
  // two views of six, it showed git's raw text where every other operation
  // shows the curated sentence, and it re-inlined shouldSurfaceError. It
  // existed only because runOp returned void and this had to report an
  // outcome (#107).
  runInteractiveRebase: async (base, entries) => {
    if (await get().routeRehearsal('rebase', base ?? 'root', { base, entries }))
      return { ok: false, message: 'Action routed to Rehearse.' }
    const result = await runOp(
      set,
      get,
      'rebaseInteractive',
      'Rebasing…',
      (run, repo) => run(repo, base, entries),
      { conflictsOpenMerge: true, effect: 'commit-settle', reanalyze: true }
    )
    // stopping on a conflict hands the user to the merge view, so the todo
    // list they were editing is finished with either way
    if (result.ok || result.code === 'conflict') set({ rebaseOpen: false })
    return result
  },

  refreshAnalysis: async () => {
    const api = bridge()
    const { repoPath } = get()
    if (!api || !repoPath) return
    const stillHere = sameVisit(get)
    // Decided up front, and from the timeline alone.
    //
    // isLiveState() also compares the working tree's headHash against the newest
    // snapshot, which is right for its other callers and guaranteed wrong here:
    // runOp refreshes the status before it reanalyses, so by this point headHash
    // is already the commit we are about to add. Asked afterwards it answered
    // "not live" for every commit, and left the user one snapshot in the past —
    // timeline a notch short, "Viewing history" banner up, live working-tree
    // layer switched off, immediately after committing.
    const before = get()
    const wasLive =
      !before.analysis ||
      before.analysis.snapshots.length === 0 ||
      before.snapshotIndex === before.analysis.snapshots.length - 1
    // Which commit they were looking at, asked of the analysis that index still
    // belongs to. Held by commit rather than by array position because
    // re-sampling moves where the timeline's stops fall, so afterwards the same
    // index names a different commit — or nothing at all, the array having got
    // shorter (#71).
    const viewingCommit = before.analysis?.snapshots[before.snapshotIndex]?.index
    set({ reanalyzing: true, historyStale: false })
    try {
      // One call (#112): the main process splices or replays as its cache
      // allows — a decision the renderer cannot make, the cache state being
      // invisible to it.
      const analysis = await api.analyzeRepo(repoPath)
      // a late replay of the repository that was open before must not
      // replace the city of the one open now (#224), nor of this one reopened (#255)
      if (!stillHere()) return
      set({
        analysis,
        // watching the latest state (or nowhere in particular) → stay at the tip
        snapshotIndex:
          wasLive || viewingCommit === undefined
            ? analysis.snapshots.length - 1
            : snapshotAtCommit(analysis, viewingCommit)
      })
    } catch (err) {
      if (stillHere()) set({ opError: { message: cleanError(err) } })
    } finally {
      // The repository reset clears this flag on a switch, so a late finish
      // here would only clear the next repository's own reanalysis (#229).
      if (stillHere()) set({ reanalyzing: false })
    }
  },

  jumpToNow: () => {
    const { analysis } = get()
    if (analysis) set({ snapshotIndex: analysis.snapshots.length - 1, playing: false })
  },

  dismissError: () => set({ opError: null }),
  askConfirm: (req) => set({ confirm: req }),
  resolveConfirm: (go) => {
    const req = get().confirm
    set({ confirm: null })
    if (go && req) req.onConfirm()
  },

  // --- mutating actions (all funnel through runOp) ---
  stage: (paths) => runOp(set, get, 'stage', 'Staging…', (run, repo) => run(repo, paths)),
  unstage: (paths) => runOp(set, get, 'unstage', 'Unstaging…', (run, repo) => run(repo, paths)),
  discard: (paths) => runOp(set, get, 'discard', 'Discarding…', (run, repo) => run(repo, paths)),
  applyHunk: (path, header, mode) => {
    const label =
      mode === 'stage'
        ? 'Staging hunk…'
        : mode === 'unstage'
          ? 'Unstaging hunk…'
          : 'Discarding hunk…'
    return runOp(set, get, 'applyHunk', label, (run, repo) => run(repo, path, header, mode))
  },
  applyLines: (path, header, lineIndices, mode) => {
    const n = lineIndices.length
    const label =
      mode === 'stage'
        ? `Staging ${n} line${n === 1 ? '' : 's'}…`
        : mode === 'unstage'
          ? `Unstaging ${n} line${n === 1 ? '' : 's'}…`
          : `Discarding ${n} line${n === 1 ? '' : 's'}…`
    return runOp(set, get, 'applyLines', label, (run, repo) =>
      run(repo, path, header, lineIndices, mode)
    )
  },
  commit: (message, amend, sign) =>
    runOp(
      set,
      get,
      'commit',
      amend ? 'Amending…' : 'Committing…',
      (run, repo) => run(repo, message, amend, sign),
      { reanalyze: true, effect: 'commit-settle' }
    ),
  // fetch never moves HEAD — it only updates remote refs, so no re-analysis;
  // the payoff is the branches view (reloaded after a fetch) surfacing updated remotes
  // cancellable: these three go through simple-git with an AbortSignal, so
  // cancelCurrentOp actually stops them. Nothing else does (#26).
  fetch: () =>
    runOp(set, get, 'fetch', 'Fetching…', (run, repo) => run(repo), { cancellable: true }),
  pull: () =>
    runOp(set, get, 'pull', 'Pulling…', (run, repo) => run(repo), {
      cancellable: true,
      reanalyze: true,
      effect: 'pull',
      conflictsOpenMerge: true
    }),
  push: (setUpstream) =>
    runOp(set, get, 'push', 'Pushing…', (run, repo) => run(repo, setUpstream), {
      cancellable: true,
      effect: 'push'
    }),
  cancelOp: async () => {
    // Cancel is pressed in the repository on screen, and only its op may stop:
    // another repository's push can still be finishing in the background (#255).
    const { repoPath } = get()
    if (repoPath) await bridge()?.cancelOp(repoPath)
  },
  switchBranch: (name) =>
    runOp(set, get, 'switchBranch', `Switching to ${name}…`, (run, repo) => run(repo, name), {
      reanalyze: true
    }),
  createBranch: (name, andSwitch) =>
    runOp(set, get, 'createBranch', 'Creating branch…', (run, repo) => run(repo, name, andSwitch), {
      reanalyze: andSwitch
    }),
  deleteBranch: (name, force) =>
    runOp(set, get, 'deleteBranch', 'Deleting branch…', (run, repo) => run(repo, name, force)),
  merge: async (name) => {
    if (await get().routeRehearsal('merge', name))
      return { ok: false, message: 'Action routed to Rehearse.' }
    return runOp(set, get, 'merge', `Merging ${name}…`, (run, repo) => run(repo, name), {
      reanalyze: true,
      conflictsOpenMerge: true
    })
  },
  rebaseOnto: async (name) => {
    if (await get().routeRehearsal('rebase', name))
      return { ok: false, message: 'Action routed to Rehearse.' }
    return runOp(set, get, 'rebase', `Rebasing onto ${name}…`, (run, repo) => run(repo, name), {
      reanalyze: true,
      conflictsOpenMerge: true
    })
  },
  cherryPick: async (hash) => {
    if (await get().routeRehearsal('cherry-pick', hash))
      return { ok: false, message: 'Action routed to Rehearse.' }
    return runOp(set, get, 'cherryPick', 'Cherry-picking…', (run, repo) => run(repo, hash), {
      reanalyze: true,
      conflictsOpenMerge: true
    })
  },
  stashPush: (message, includeUntracked) =>
    runOp(set, get, 'stashPush', 'Stashing…', (run, repo) => run(repo, message, includeUntracked)),
  stashPop: (index) =>
    runOp(set, get, 'stashPop', 'Applying stash…', (run, repo) => run(repo, index), {
      conflictsOpenMerge: true
    }),
  stashApply: (index) =>
    runOp(set, get, 'stashApply', 'Applying stash…', (run, repo) => run(repo, index), {
      conflictsOpenMerge: true
    }),
  stashDrop: (index) =>
    runOp(set, get, 'stashDrop', 'Dropping stash…', (run, repo) => run(repo, index)),

  openMergeView: () => {
    const st = get().workingStatus
    set({ mergeView: { active: null, source: st?.opState ?? 'merge' } })
  },
  closeMergeView: () => set({ mergeView: null }),
  setMergeActive: (path) =>
    set((s) => (s.mergeView ? { mergeView: { ...s.mergeView, active: path } } : {})),
  resolveConflict: (path, text) =>
    runOp(set, get, 'conflictResolve', 'Marking resolved…', (run, repo) => run(repo, path, text)),
  resolveWhole: (path, side) =>
    runOp(set, get, 'conflictResolveWhole', 'Marking resolved…', (run, repo) =>
      run(repo, path, side)
    ),
  abortOp: () => {
    const source = get().workingStatus?.opState ?? 'merge'
    return runOp(set, get, abortFor(source), 'Aborting…', (run, repo) => run(repo), {
      reanalyze: true,
      closeMerge: true
    })
  },
  continueOp: () => {
    const source = get().workingStatus?.opState ?? 'merge'
    return runOp(set, get, continueFor(source), 'Continuing…', (run, repo) => run(repo), {
      reanalyze: true,
      conflictsOpenMerge: true,
      closeMergeOnSuccess: true,
      effect: 'commit-settle'
    })
  }
}))

// ---------- helpers ----------

/** Which abort an in-progress operation needs. */
function abortFor(source: RepoOpState): 'rebaseAbort' | 'cherryPickAbort' | 'mergeAbort' {
  if (source === 'rebase') return 'rebaseAbort'
  if (source === 'cherry-pick') return 'cherryPickAbort'
  return 'mergeAbort'
}

/** ...and which continue. */
function continueFor(
  source: RepoOpState
): 'rebaseContinue' | 'cherryPickContinue' | 'mergeContinue' {
  if (source === 'rebase') return 'rebaseContinue'
  if (source === 'cherry-pick') return 'cherryPickContinue'
  return 'mergeContinue'
}

/**
 * "The repository changed, reload what that invalidated."
 *
 * One list, and one way to refresh an entry in it. This was written out four
 * times at four different widths, over five byte-for-byte copies of the same
 * eight-line refresher — so an interactive rebase that dropped a stashed
 * commit left the stash list still showing it (#107). Adding a view is one
 * entry here, not a line in four places.
 *
 * The key is the state field it fills.
 */
const REPO_VIEWS = {
  branches: (api: GitCityApi, repo: string) => api.branches(repo),
  stashes: (api: GitCityApi, repo: string) => api.stashList(repo),
  tags: (api: GitCityApi, repo: string) => api.tags(repo),
  submodules: (api: GitCityApi, repo: string) => api.submodules(repo),
  worktrees: (api: GitCityApi, repo: string) => api.worktrees(repo)
} as const

/** A view that goes stale when the repository changes. */
type RepoView = 'status' | keyof typeof REPO_VIEWS

const ALL_VIEWS: readonly RepoView[] = [
  'status',
  'branches',
  'stashes',
  'tags',
  'submodules',
  'worktrees'
]

/**
 * A bridge method that changes the repository and answers with an `OpResult`
 * — what `runOp` runs. Derived from the bridge, so a new one is an `OpName`
 * the moment it is declared, and `OP_VIEWS` below stops compiling until it
 * has a decision.
 */
export type OpName = {
  [K in keyof GitCityApi]-?: NonNullable<GitCityApi[K]> extends (
    ...args: never[]
  ) => Promise<infer R>
    ? // exactly OpResult: a read whose answer merely has an `ok` field is not an op
      [R] extends [OpResult]
      ? [OpResult] extends [R]
        ? K
        : never
      : never
    : never
}[keyof GitCityApi]

/**
 * Which views each op can leave stale, besides `status` (always reloaded).
 *
 * `'all'` is the default answer, and the answer for anything that runs hooks
 * (commit, push, checkout, merge, rebase…) or rewrites the index and working
 * tree wholesale: a hook can do anything, so only a full reload is honest
 * there. The narrow entries are the frequent index ops and single-ref writes:
 * staging a file reloads two views instead of six (#251).
 *
 * What each view reads: `branches` refs/heads, refs/remotes, upstream track and
 * the current branch; `stashes` refs/stash's reflog; `tags` refs/tags;
 * `submodules` `git submodule status` — index gitlinks vs. the checked-out
 * commit, plus .gitmodules; `worktrees` `git worktree list`.
 */
export const OP_VIEWS: Record<OpName, readonly Exclude<RepoView, 'status'>[] | 'all'> = {
  // `git add` / `restore --staged` / `git apply` touch only the index and the
  // working tree. Submodules stay: staging a submodule path moves its gitlink,
  // which flips `git submodule status`'s in-sync flag, and .gitmodules is a
  // path like any other. No refs move and no hooks run.
  stage: ['submodules'],
  unstage: ['submodules'],
  // `restore --worktree` (or deleting an untracked file). Submodules stay:
  // with submodule.recurse set, restoring a submodule path checks out the
  // index's commit inside it; restoring .gitmodules changes the list.
  discard: ['submodules'],
  // a hunk can be a gitlink change ("Subproject commit …"); otherwise as stage
  applyHunk: ['submodules'],
  applyLines: ['submodules'],
  // `git add` of the resolved path (after `checkout --ours/--theirs`); a
  // conflicted submodule is listed with its own 'U' state until then
  conflictResolve: ['submodules'],
  conflictResolveWhole: ['submodules'],
  // Moves remote-tracking refs (and so ahead/behind) and auto-follows tags.
  // Submodules stay: fetch recurses into them on demand, and a newly fetched
  // tag there changes the describe text the view shows. No client hook runs
  // on fetch; refs/stash and the worktree list are local.
  fetch: ['branches', 'tags', 'submodules'],
  // `git tag` / `git tag -d`: one ref under refs/tags, no hooks
  createTag: ['tags'],
  deleteTag: ['tags'],
  // `git branch -d/-D`: one ref under refs/heads. git refuses a branch that is
  // checked out in any worktree, so the worktree list cannot change.
  deleteBranch: ['branches'],
  // `git branch <name> <ref>`: creates one ref, does not switch to it
  recoverToBranch: ['branches'],
  // `git stash drop`: rewrites refs/stash's reflog only (the count is in status)
  stashDrop: ['stashes'],

  commit: 'all', // hooks (pre-commit, commit-msg, post-commit) can do anything
  push: 'all', // pre-push hook
  pull: 'all',
  switchBranch: 'all',
  createBranch: 'all', // may switch to it
  checkoutPr: 'all',
  createPr: 'all', // gh may push the branch first
  merge: 'all',
  mergeAbort: 'all',
  mergeContinue: 'all',
  rebase: 'all',
  rebaseAbort: 'all',
  rebaseContinue: 'all',
  rebaseInteractive: 'all',
  cherryPick: 'all',
  cherryPickAbort: 'all',
  cherryPickContinue: 'all',
  resetTo: 'all',
  stashPush: 'all', // resets index and working tree, gitlinks included
  stashPop: 'all',
  stashApply: 'all',
  updateSubmodules: 'all',
  addWorktree: 'all',
  removeWorktree: 'all',
  rehearsalStop: 'all' // not run through runOp today
}

/** The views `runOp` reloads after `op`: status, then the op's entry. */
export function viewsAfter(op: OpName): readonly RepoView[] {
  // `?? 'all'`: the type rules out a missing entry, but a safe default costs nothing
  const views = OP_VIEWS[op] ?? 'all'
  return views === 'all' ? ALL_VIEWS : ['status', ...views]
}

/**
 * Reload the given views (all of them by default).
 *
 * `status` goes first and is awaited on its own, because what comes after
 * depends on it: `refreshAnalysis` reads the HEAD it brings back, and the
 * reload pill is decided by comparing that against the analysis. The rest are
 * independent read-only commands, so they run together rather than queueing six
 * git spawns end to end behind a click on "Stage".
 *
 * A view that fails to load is left as it was rather than surfaced: these run
 * after every operation, and a `git worktree list` that failed is not worth
 * replacing the outcome of what the user actually did. `status` is the
 * exception — it has its own error state, because an unreadable working tree
 * rendered as an empty one reads as "clean" (#26).
 */
async function resync(
  set: (partial: Partial<GitCityState>) => void,
  get: () => GitCityState,
  views: readonly RepoView[] = ALL_VIEWS
): Promise<void> {
  // read before the status await: asked afterwards, a resync for the
  // repository just left reloaded every view of the one just opened (#229)
  const { repoPath } = get()
  const stillHere = sameVisit(get)
  if (views.includes('status')) await get().refreshStatus()
  const api = bridge()
  if (!api || !repoPath || !stillHere()) return
  await Promise.all(
    views
      .filter((v): v is keyof typeof REPO_VIEWS => v !== 'status')
      .map(async (view) => {
        try {
          const value = await REPO_VIEWS[view](api, repoPath)
          // dropped if another repository was opened meanwhile (#224)
          if (stillHere()) set({ [view]: value } as Partial<GitCityState>)
        } catch {
          /* see above: a view that won't load is not worth a toast */
        }
      })
  )
}

/** What `runOp` returns when there is no repository open, so it never ran. */
const NOT_RUN: OpResult = { ok: false, message: 'No repository is open.' }

interface RunOpts {
  /** the op honours cancelCurrentOp — fetch/pull/push only */
  cancellable?: boolean
  reanalyze?: boolean
  effect?: EffectKind
  conflictsOpenMerge?: boolean
  closeMerge?: boolean
  closeMergeOnSuccess?: boolean
}

/**
 * Shared plumbing for every mutating op: guard, spinner, error surfacing, resync.
 *
 * `op` names the bridge method, and `fn` is handed that method (bound) rather
 * than the whole bridge, so the name that decides what is reloaded
 * (`viewsAfter`) cannot drift from the call that ran (#251).
 *
 * Returns the `OpResult` it already had. Callers that need to know whether the
 * op worked ask the result — before this they compared `opError` before and
 * after, which is a state field standing in for a return value, and two of
 * them then had to `dismissError()` the thing they had just read (#107).
 */
async function runOp<K extends OpName>(
  set: (partial: Partial<GitCityState>) => void,
  get: () => GitCityState,
  op: K,
  label: string,
  fn: (call: GitCityApi[K], repoPath: string) => Promise<OpResult>,
  opts: RunOpts = {}
): Promise<OpResult> {
  const api = bridge()
  const { repoPath } = get()
  if (!api || !repoPath) return NOT_RUN
  // Another repository may be opened while the op runs (a slow push). What the
  // op leaves behind belongs to the one it ran in, so from then on it writes
  // nothing — except a failure, reported under that repository's name (#229).
  // A → B → A counts as a switch too: the visit, not the path, owns the op (#255).
  const stillHere = sameVisit(get)
  set({ opInProgress: { label, cancellable: opts.cancellable === true }, opError: null })
  let result: OpResult
  try {
    const method = api[op] as unknown as (...args: unknown[]) => Promise<OpResult>
    result = await fn(method.bind(api) as unknown as GitCityApi[K], repoPath)
  } catch (err) {
    const failure: OpResult = { ok: false, message: cleanError(err) }
    if (stillHere())
      set({ opInProgress: null, opError: { message: failure.message ?? '', code: failure.code } })
    else reportElsewhere(set, repoPath, failure)
    return failure
  }
  if (!stillHere()) return reportElsewhere(set, repoPath, result)
  set({ opInProgress: null })

  await get().checkRehearsalRecovery()
  await resync(set, get, viewsAfter(op))
  if (!stillHere()) return reportElsewhere(set, repoPath, result)
  // even a failed op may have half-applied, so bump either way
  bumpWorktreeRevision(set, get)

  if (!result.ok) {
    if (result.code === 'conflict' && opts.conflictsOpenMerge) {
      const src = get().workingStatus?.opState ?? 'merge'
      set({ mergeView: { active: result.conflicts?.[0] ?? null, source: src } })
    }
    if (shouldSurfaceError(result.code, opts.conflictsOpenMerge === true)) {
      // opMessage, not result.message: for the codes we recognise, git's own
      // first line is written for someone mid-task in a terminal and reads
      // badly in a toast with no context (#26).
      set({
        opError: { message: opMessage(result), code: result.code, gitOutput: result.gitOutput }
      })
    }
    return result
  }

  if (opts.closeMerge || opts.closeMergeOnSuccess) set({ mergeView: null })
  if (opts.effect) triggerEffect(set, get, opts.effect)
  if (opts.reanalyze) await get().refreshAnalysis()
  return result
}

/**
 * The op's outcome, once the repository it ran in is no longer open.
 *
 * Success has nothing left to do here. A failure is still said — a push that
 * failed silently reads as a push that worked — but under the repository's
 * folder name, since the toast now sits over another one (or the welcome
 * screen). A conflict is said too: the merge view that would have handled it
 * belongs to the repository that is gone. Returns the result unchanged.
 */
function reportElsewhere(
  set: (partial: Partial<GitCityState>) => void,
  repoPath: string,
  result: OpResult
): OpResult {
  if (!result.ok) {
    const name =
      repoPath
        .replace(/[\\/]+$/, '')
        .split(/[\\/]/)
        .pop() || repoPath
    set({
      opError: {
        message: `In ${name}: ${opMessage(result)}`,
        code: result.code,
        gitOutput: result.gitOutput
      }
    })
  }
  return result
}

function bumpWorktreeRevision(
  set: (partial: Partial<GitCityState>) => void,
  get: () => GitCityState
): void {
  set({ worktreeRevision: get().worktreeRevision + 1 })
}

function triggerEffect(
  set: (partial: Partial<GitCityState>) => void,
  get: () => GitCityState,
  kind: EffectKind
): void {
  set({ effect: { kind, nonce: (get().effect?.nonce ?? 0) + 1 } })
}

async function loadRepo(
  set: (partial: Partial<GitCityState>) => void,
  get: () => GitCityState,
  analyze: () => Promise<RepoAnalysis>,
  path: string
): Promise<void> {
  set({ screen: 'loading', error: null, progress: null })
  try {
    const analysis = await analyze()
    lastFingerprint = ''
    // remember it, most-recent first, no duplicates
    const recent = [path, ...get().recentRepos.filter((p) => p !== path)].slice(0, RECENT_MAX)
    saveRecent(recent)
    set({
      ...REPO_STATE_RESET,
      ...enterRepo(get(), path),
      recentRepos: recent,
      analysis,
      rehearsalModeSetting: null,
      rehearsalModeError: null,
      snapshotIndex: Math.max(0, analysis.snapshots.length - 1),
      // a commit-less repo lands on the Changes panel — the only useful next step
      panel: analysis.snapshots.length === 0 ? 'changes' : 'none',
      review: null,
      reviewLoading: false,
      screen: 'city'
    })
    const api = bridge()
    if (api) {
      await api.watchStart(path)
      await resync(set, get)
      // GitHub is a network call — populate the PR/CI state in the background
      void get().refreshHost()
    }
  } catch (err) {
    set({ screen: 'welcome', error: cleanError(err) })
  }
}

/**
 * Should a failed operation put a message on screen?
 *
 * A 'conflict' failure is only *handled* when the merge view opens to deal
 * with it. Swallowing every conflict-coded failure made Commit a spinner that
 * appeared, disappeared and changed nothing, and let "Stash & switch" promise
 * a stash it had never made (#26).
 */
export function shouldSurfaceError(code: OpResult['code'], conflictsOpenMerge: boolean): boolean {
  return !(code === 'conflict' && conflictsOpenMerge)
}

/** Derived: are we viewing HEAD with a status that matches the analyzed head? */
export function isLiveState(s: GitCityState): boolean {
  const { analysis, snapshotIndex, workingStatus } = s
  if (!analysis) return false
  // A repository with no commits has no history to browse, so it is always at
  // "now" — answering false put a "Viewing history — Jump to now" banner on the
  // Changes panel of a fresh `git init`, offering to jump to a snapshot that
  // does not exist (#27).
  if (analysis.snapshots.length === 0) return true
  if (snapshotIndex !== analysis.snapshots.length - 1) return false
  const headSnap = analysis.snapshots[analysis.snapshots.length - 1]
  if (!workingStatus) return true
  if (!workingStatus.headHash) return true
  return workingStatus.headHash.startsWith(headSnap.hash)
}
