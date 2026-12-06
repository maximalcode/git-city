/** A single file's accumulated metrics at one point in history. */
export interface FileState {
  path: string
  loc: number
  commits: number
  /** unix ms of the last commit touching this file */
  lastTouched: number
  lastAuthor: string
  binary: boolean
}

/** The full repo state at one sampled commit, materialized for consumption. */
export interface Snapshot {
  hash: string
  /** unix ms */
  date: number
  author: string
  message: string
  /** 0-based index of this commit along first-parent history */
  index: number
  files: FileState[]
}

/**
 * The same capture, columnar: parallel typed arrays where entry i describes
 * the file `paths[pathId[i]]` (interning tables live on RepoAnalysis).
 *
 * This is the wire and resting format (#62). A monorepo's analysis holds
 * ~50 captures × every file as a JS object — over half a gigabyte resident,
 * twice (main-process cache + renderer copy). As columns the same data is
 * ~25 bytes per file entry, structured-clones cheaply over IPC, and one
 * materializeSnapshot call rebuilds the object form for the capture actually
 * being viewed.
 */
export interface CompactSnapshot {
  hash: string
  /** unix ms */
  date: number
  author: string
  message: string
  /** 0-based index of this commit along first-parent history */
  index: number
  /** index into RepoAnalysis.paths */
  pathId: Uint32Array
  loc: Uint32Array
  commits: Uint32Array
  /** unix ms of the last commit touching this file */
  lastTouched: Float64Array
  /** index into RepoAnalysis.authors */
  authorId: Uint32Array
  /** 0 | 1 — a boolean per entry */
  binary: Uint8Array
}

export interface RepoInfo {
  path: string
  name: string
  branch: string
  /** first-parent commit count */
  commitCount: number
}

export interface RepoAnalysis {
  info: RepoInfo
  /** interned path table — CompactSnapshot.pathId indexes into this */
  paths: string[]
  /** interned author table — CompactSnapshot.authorId indexes into this */
  authors: string[]
  /** ordered oldest → newest; the last snapshot is HEAD */
  snapshots: CompactSnapshot[]
}

/** Cheap size probe, read before committing to a full history replay. */
export interface RepoSize {
  commits: number
  files: number
}

export interface ProgressInfo {
  phase: 'counting' | 'reading-history' | 'cloning' | 'fetching' | 'pulling' | 'pushing'
  done: number
  total: number
}

/** One side of a porcelain v2 XY status pair, normalized. */
export type StatusCode =
  | 'unmodified'
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'typechange'
  | 'untracked'
  | 'conflicted'

export interface FileStatus {
  path: string
  /** rename source, when git detected a rename */
  origPath?: string
  /** staged side */
  index: StatusCode
  /** unstaged side */
  worktree: StatusCode
  conflicted: boolean
}

/** A multi-step git operation the repo is currently in the middle of. */
export type RepoOpState = 'none' | 'merge' | 'rebase' | 'cherry-pick' | 'revert'

export interface RemoteInfo {
  name: string
  url: string
}

export interface WorkingStatus {
  /** null when HEAD is detached */
  branch: string | null
  /** short hash when detached, else null */
  detachedAt: string | null
  upstream: string | null
  ahead: number
  /** -1 when the upstream ref is gone */
  behind: number
  files: FileStatus[]
  opState: RepoOpState
  /** current step / total steps while a rebase is underway */
  rebaseProgress?: { done: number; total: number }
  stashCount: number
  remotes: RemoteInfo[]
  /** full HEAD hash; empty string before the first commit */
  headHash: string
}

export interface BranchInfo {
  /** short name: local 'feature/sync', or remote-tracking 'origin/feature/sync' */
  name: string
  current: boolean
  /** true for a refs/remotes/* branch not yet checked out locally */
  isRemote: boolean
  upstream: string | null
  ahead: number
  behind: number
  lastCommitHash: string
  /** unix ms */
  lastCommitDate: number
  lastCommitSubject: string
}

export interface StashEntry {
  index: number
  message: string
  /** unix ms */
  date: number
}

export interface TagInfo {
  name: string
  /** short hash of the tagged commit */
  target: string
  /** unix ms */
  date: number
  subject: string
}

export interface RebaseEntry {
  hash: string
  shortHash: string
  subject: string
  action: 'pick' | 'squash' | 'drop'
}

/**
 * Uniform result of every mutating git operation. Expected git failures
 * (conflicts, auth, rejections) come back here — never as thrown errors,
 * which Electron IPC mangles.
 */
export interface OpResult {
  ok: boolean
  code?:
    | 'conflict'
    | 'auth'
    | 'no-upstream'
    | 'rejected'
    | 'dirty'
    | 'not-merged'
    | 'nothing-to-do'
    /** git has no user.name / user.email configured yet */
    | 'identity'
    | 'unknown'
  /** friendly one-liner for the UI */
  message?: string
  /**
   * `message` was written for this exact situation, so it beats the generic
   * per-code wording. Without it, a specific "you are not on a branch" would be
   * replaced by the generic no-upstream sentence (#26).
   */
  friendly?: boolean
  /** raw git output for the expandable details section */
  gitOutput?: string
  /** conflicted paths when code === 'conflict' */
  conflicts?: string[]
}

export interface ConflictFile {
  path: string
  /** binary files have no hunks; only whole-file ours/theirs applies */
  binary: boolean
  segments: ConflictSegment[]
}

export type ConflictSegment =
  | { kind: 'text'; text: string }
  | {
      kind: 'conflict'
      id: number
      ours: string
      theirs: string
      /** present when merge.conflictStyle=diff3 */
      base?: string
      oursLabel: string
      theirsLabel: string
    }

export type RepoChangeReason = 'worktree' | 'index' | 'head' | 'refs'

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx'
  text: string
}
export interface DiffHunk {
  header: string
  lines: DiffLine[]
}
export interface DiffFile {
  path: string
  /** human label for what this diff represents, e.g. "Uncommitted changes" */
  title: string
  binary: boolean
  hunks: DiffHunk[]
  additions: number
  deletions: number
}

/** One hunk offered for partial staging. `header` (the @@ line) is the apply key. */
export interface HunkInfo {
  index: number
  header: string
  additions: number
  deletions: number
  lines: DiffLine[]
}
export interface FileHunks {
  path: string
  /** true = hunks of the STAGED diff (index vs HEAD); false = unstaged (worktree vs index) */
  staged: boolean
  binary: boolean
  hunks: HunkInfo[]
}
export type HunkMode = 'stage' | 'unstage' | 'discard'

export interface FileCommit {
  hash: string
  shortHash: string
  author: string
  /** unix ms */
  date: number
  subject: string
}

export interface BlameLine {
  lineNo: number
  commitShort: string
  author: string
  /** unix ms */
  date: number
  text: string
}

/** One commit matched by a search (message / author / content / hash). */
export interface CommitHit {
  hash: string
  shortHash: string
  author: string
  /** unix ms */
  date: number
  subject: string
}
export interface CommitSearchResult {
  hits: CommitHit[]
  /** more matches existed than the returned limit */
  truncated: boolean
}
export type CommitSearchScope = 'auto' | 'message' | 'author' | 'content' | 'hash'

/** One `git grep` hit in the working tree. */
export interface GrepHit {
  path: string
  line: number
  text: string
}
export interface GrepResult {
  hits: GrepHit[]
  truncated: boolean
}

/** One file changed by a commit (numstat; additions/deletions are -1 for binary). */
export interface CommitFileChange {
  path: string
  additions: number
  deletions: number
  binary: boolean
}
/** Full detail for one commit, for the commit-detail panel. */
export interface CommitDetail {
  hash: string
  shortHash: string
  author: string
  email: string
  /** unix ms */
  date: number
  subject: string
  body: string
  /** GPG/SSH signature state from `%G?` */
  verification: 'good' | 'bad' | 'unknown' | 'none'
  files: CommitFileChange[]
}

export interface GraphRef {
  name: string
  kind: 'head' | 'branch' | 'remote' | 'tag'
}
export interface GraphCommit {
  hash: string
  shortHash: string
  parents: string[]
  author: string
  /** unix ms */
  date: number
  refs: GraphRef[]
  subject: string
  /** assigned column in the graph */
  lane: number
  /** row index (0 = newest) */
  row: number
}
export interface CommitGraph {
  commits: GraphCommit[]
  laneCount: number
  /** true when the log was capped at the limit */
  truncated: boolean
}

/** One HEAD movement from the reflog (git's undo/recovery history). */
export interface ReflogEntry {
  /** 0 = most recent (HEAD@{0}) */
  index: number
  /** e.g. 'HEAD@{2}' */
  selector: string
  hash: string
  shortHash: string
  /** action word(s) before the colon: commit, reset, checkout, merge, rebase, pull… */
  action: string
  /** reflog detail after the action, e.g. 'moving to HEAD~1' */
  message: string
  /** the target commit's own subject line */
  subject: string
  author: string
  /** unix ms */
  date: number
}

export type ResetMode = 'soft' | 'mixed' | 'keep' | 'hard'

/** Which forge a repository's `origin` points at. */
export type HostKind = 'github' | 'gitlab' | 'azure' | 'unknown'

/**
 * Forge CLI availability + auth state for this repo — `gh` for GitHub, `glab`
 * for GitLab, and `az` for Azure DevOps. Merge requests are surfaced as pull
 * requests throughout; only the
 * panel's wording follows the host.
 */
/**
 * What the panel should tell the user to do next, decided where the cause is
 * known rather than inferred from `available`/`authed` in the UI.
 *
 * Being offline looks exactly like being logged out from the outside, and the
 * panel used to say "run gh auth login" to someone whose wifi was off — which
 * fails too, and pushes them to re-authenticate a perfectly good token (#24).
 */
export type HostHint =
  /** the CLI isn't reachable — install it */
  | 'install'
  /** the CLI is there but logged out — log in */
  | 'login'
  /** nothing to do but wait or retry (offline, a 5xx, a timeout) */
  | 'retry'
  /** genuinely not a repository on this forge */
  | 'none'

export interface HostAuth {
  host: HostKind
  /** the host's CLI is present on PATH */
  available: boolean
  /** the CLI is logged in */
  authed: boolean
  /** the CLI recognizes this repo as one of its own */
  isRepo: boolean
  login: string | null
  /** why unavailable, for the UI (null when fully usable) */
  reason: string | null
  /** what to suggest; absent means fall back to the available/authed reading */
  hint?: HostHint
}

/**
 * A list of pull requests, or why there isn't one.
 *
 * Deliberately not `PullRequestInfo[]`. A failed call returning `[]` rendered
 * as "Open (0) — No open pull requests" for a repository with forty of them,
 * and nothing distinguished "we asked and there are none" from "we could not
 * ask" (#24).
 */
export type PrListResult =
  | { ok: true; prs: PullRequestInfo[]; /** more exist than we asked for */ more: boolean }
  | { ok: false; reason: string }

/** The files a PR changes, or why we could not find out. */
export type PrFilesResult = { ok: true; files: PrFileChange[] } | { ok: false; reason: string }

export interface PullRequestInfo {
  number: number
  title: string
  headRef: string
  baseRef: string
  state: string
  isDraft: boolean
  url: string
  author: string
  /** rolled-up CI state */
  ci: 'passing' | 'failing' | 'pending' | 'none'
}

/** A newer release found on GitHub, surfaced as an in-app update banner. */
export interface UpdateInfo {
  /** version without a leading "v", e.g. "0.6.0" */
  version: string
  /** release title */
  name: string
  /** release notes (markdown), truncated */
  notes: string
  /** the release's GitHub page (opened externally to download) */
  url: string
  publishedAt: string | null
}

/** One side of an image diff, as a base64 data URI plus its byte size. */
export interface ImageBlob {
  dataUri: string
  bytes: number
}

/** Before/after image bytes for a changed image file (either side may be null). */
export interface ImageDiff {
  old: ImageBlob | null
  new: ImageBlob | null
}

/** One file changed by a pull request (for lighting it up in the scene). */
export interface PrFileChange {
  path: string
  additions: number
  deletions: number
}

/** Repo commit-signing configuration (read-only; keys are never handled here). */
export interface SigningConfig {
  signByDefault: boolean
  format: 'openpgp' | 'ssh' | 'x509'
}

export interface SubmoduleInfo {
  path: string
  sha: string
  /** the `(describe)` suffix from `git submodule status`, if any */
  describe: string
  state: 'ok' | 'uninitialized' | 'modified' | 'conflict'
}

export interface WorktreeInfo {
  path: string
  head: string
  /** short branch name, or null when detached / bare */
  branch: string | null
  bare: boolean
  detached: boolean
  locked: boolean
}

/**
 * What the git on PATH is, and whether Git City can work with it.
 *
 * `supported` is false only when a version was parsed and is genuinely too old
 * to report merge diffs — the case that would otherwise draw a plausible but
 * wrong city rather than failing (#25).
 */
export interface GitVersion {
  /** verbatim `git --version` output, so the user sees what we saw */
  raw: string
  /** [major, minor], or null when the string was unrecognisable */
  parts: [number, number] | null
  supported: boolean
}

export interface RehearsalPlan {
  base: string | null
  entries: RebaseEntry[]
}

export type RehearsalAction = 'merge' | 'rebase' | 'cherry-pick'

/** Exact CLI identity; never substitute the implicitly latest rehearsal. */
export interface RehearsalIdentity {
  id: string
  repository: string
  origin_worktree: string
  repository_id: string
}

/** Validated subset of the public git-rehearse schema, never private metadata. */
export interface RehearsalReport extends RehearsalIdentity {
  schema: 1
  repository_hooks?: 'disabled'
  rerere_resolution_transfer?: 'sandbox_only'
  /** Presence is object metadata, not cryptographic verification or trust. */
  signatures?: {
    sha: string
    present: boolean
    verification: 'not_checked'
    trust: 'not_checked'
  }[]
  /** App-session snapshot of the submitted interactive plan, bound to this report ID. */
  plan?: RehearsalPlan
  sandbox?: string
  can_apply?: boolean
  command: string[]
  checkout: { kind: 'branch' | 'detached'; target: string }
  pre_state: Record<string, string>
  lifecycle: 'kept'
  /** Bounded process diagnostics for a failed or stopped Git command, not persisted metadata. */
  diagnostics?: string
  outcome: 'clean' | 'stopped' | 'failed' | 'incomplete'
  conflicted: boolean
  refs: { name: string; before?: string; after?: string }[]
  conflicts: { path: string; hunks: number }[]
  drift: {
    reference: string
    files: { status: string; path: string }[]
    commits_before: number
    commits_after: number
    replay: { changed: string[]; dropped: string[]; added: string[]; compared: boolean }
  }[]
  drift_unexpected: boolean
  carried?: { paths: string[]; status: string; conflicts: string[]; reason?: string }
  /** Opaque git-rehearse revision for the exact frozen result, when available. */
  result_revision?: string
  /** Authoritative immutable endpoints published by compatible git-rehearse. */
  result_endpoints?: RehearsalResultEndpoints
  /** Explicit reason the tool could not publish authoritative result endpoints. */
  result_unavailable?: string
}

/** Public git-rehearse v1 result endpoint descriptor. */
export interface RehearsalResultEndpoints {
  version: number
  origin: {
    rehearsal: string
    repository: string
    repository_id: string
    common_dir: string
    git_dir: string
  }
  action: string[]
  checkout: { kind: 'branch' | 'detached'; target: string }
  pre_state: Record<string, string>
  results: Record<string, string>
  carried?: {
    snapshot: string
    snapshot_ref: string | null
    snapshot_ref_status: 'present' | 'missing' | 'not_produced' | 'not_needed' | 'unexpected'
    replay: string | null
    replay_ref: string | null
    replay_ref_status: 'present' | 'missing' | 'not_produced' | 'not_needed' | 'unexpected'
    paths: string[]
  }
}

/** Two immutable endpoints sharing one layout and string table. */
export interface RehearsalComparison {
  reportKey: string
  identity: RehearsalIdentity
  analysis: RepoAnalysis
  afterAvailable: boolean
  notice: string
}

/** Opaque identity/version values used by the frozen Rehearse review reads. */
export type RehearsalReviewIdentity = RehearsalIdentity
export type RehearsalReviewRevision = string
export type RehearsalReviewCursor = string

export type RehearsalReviewScopeKind = 'tracked-worktree' | 'committed-reference'
export type RehearsalReviewChange = 'added' | 'modified' | 'deleted' | 'renamed' | 'typechange'
export type RehearsalReviewAvailability =
  'available' | 'absent' | 'binary' | 'mode-only' | 'too-large' | 'unavailable'

export interface RehearsalReviewEndpoint {
  kind: 'commit' | 'empty'
  commit: string | null
  provenance: 'original' | 'carried' | 'synthetic-empty'
}

export interface RehearsalReviewReplay {
  reference: string
  changed: string[]
  dropped: string[]
  added: string[]
  compared: boolean
}

export interface RehearsalReviewScope {
  scopeId: string
  kind: RehearsalReviewScopeKind
  label: string
  refAliases: string[]
  before: RehearsalReviewEndpoint | null
  after: RehearsalReviewEndpoint | null
  available: boolean
  unavailableReason?: string
  replay?: RehearsalReviewReplay
  renameDetectionLimited?: boolean
}

export interface RehearsalReviewSide {
  present: boolean
  mode: string | null
  objectId: string | null
}

export interface RehearsalReviewEntry {
  entryId: string
  change: RehearsalReviewChange
  oldPath: string | null
  newPath: string | null
  old: RehearsalReviewSide
  new: RehearsalReviewSide
  binary: boolean
  type: 'text' | 'binary' | 'mode' | 'symlink' | 'gitlink' | 'unknown'
  /** Rename detection is bounded; limited means complete add/delete identity is retained. */
  rename?: 'detected' | 'not-detected' | 'limited' | 'not-applicable'
  text: {
    changes: RehearsalReviewAvailability
    before: RehearsalReviewAvailability
    after: RehearsalReviewAvailability
  }
  lines: {
    before: number | null
    after: number | null
    additions: number | null
    deletions: number | null
  }
}

/**
 * Blob-free identity and path metadata for one frozen changed entry.
 *
 * The summary carries this complete map so consumers such as the city can
 * resolve a rendered path without loading a paged content inventory. Content
 * availability and line counts remain owned by RehearsalReviewEntry, which is
 * loaded only for the selected entry.
 */
export interface RehearsalReviewEntrySummary {
  entryId: string
  change: RehearsalReviewChange
  oldPath: string | null
  newPath: string | null
  old: RehearsalReviewSide
  new: RehearsalReviewSide
  rename?: 'detected' | 'not-detected' | 'limited' | 'not-applicable'
}

export interface RehearsalReviewSummary {
  identity: RehearsalReviewIdentity
  reviewRevision: RehearsalReviewRevision
  toolResultRevision: string | null
  complete: boolean
  afterAvailable: boolean
  afterReason: string | null
  scopes: RehearsalReviewScope[]
  defaultScopeId: string | null
  notices: string[]
  replayWarnings: RehearsalReviewReplay[]
  carried: { status: string; paths: string[]; included: boolean; reason?: string } | null
  /** Complete blob-free changed-entry maps, keyed by scope ID. */
  changeMap: Record<string, RehearsalReviewEntrySummary[]>
}

export interface RehearsalReviewFilesResult {
  identity: RehearsalReviewIdentity
  reviewRevision: RehearsalReviewRevision
  scopeId: string
  entries: RehearsalReviewEntry[]
  nextCursor: RehearsalReviewCursor | null
  /** Null means the retained result was incomplete, so no total was established. */
  total: number | null
  complete: boolean
  filter: string | null
}

export type RehearsalReviewFileView = 'changes' | 'before' | 'after'
export interface RehearsalReviewFileResult {
  identity: RehearsalReviewIdentity
  reviewRevision: RehearsalReviewRevision
  scopeId: string
  entryId: string
  view: RehearsalReviewFileView
  availability: RehearsalReviewAvailability
  text: string | null
  hunks: DiffHunk[]
  entry: RehearsalReviewEntry
}

/** Inventory belongs to one canonical original worktree. Byte counts are logical,
 * including shared Git objects; they are not a prediction of freed disk space. */
export interface RehearsalEntry extends RehearsalIdentity {
  command: string[]
  checkout: RehearsalReport['checkout']
  pre_state: Record<string, string>
  created_unix: number
  execution: RehearsalReport['outcome']
  lifecycle: 'kept' | 'fresh'
  active: boolean
  stale: boolean
  bytes: number | null
  freeBytes: number | null
}

export interface RehearsalInventory {
  repository: string
  entries: RehearsalEntry[]
  bytes: number | null
  freeBytes: number | null
  lowSpace: boolean
  protected: boolean
  warning?: string
}

export interface RehearsalDiscardResult {
  discarded: string[]
  failures: { id: string; message: string }[]
}

export interface RehearsalConflict {
  file: ConflictFile
  /** Original conflict-marker content when the editor was opened. */
  base_content?: string
  external?: boolean
  revision: string
}

/** The durable owner of an in-progress conflict editor draft. */
export interface RehearsalDraftKey {
  repository: string
  origin_worktree: string
  repository_id: string
  rehearsal_id: string
  path: string
}

export type RehearsalDraftMode = 'hunks' | 'whole-file'
export type RehearsalDraftChoice = 'ours' | 'theirs' | 'both' | 'edit'

/** User editing state only; saving a draft never writes the rehearsal sandbox. */
export interface RehearsalDraftRecord {
  schema: 1
  key: RehearsalDraftKey
  /** Sandbox revision when this draft was based. It is data, not part of ownership. */
  base_revision: string
  /** Content shown when the draft was opened, retained for deliberate reconciliation. */
  base_content: string
  mode: RehearsalDraftMode
  whole_file_text: string | null
  choices: Record<string, RehearsalDraftChoice>
  edits: Record<string, string>
  /** Hunk ids explicitly considered by the user; absent choices stay unreviewed. */
  acknowledged_hunks: string[]
  draft_revision: number
  saved_at_unix: number
}

export type RehearsalDraftStatus =
  'absent' | 'saved' | 'pending' | 'error' | 'conflict' | 'obsolete' | 'unknown'

export interface RehearsalDraftReadResult {
  status: RehearsalDraftStatus
  record: RehearsalDraftRecord | null
  message?: string
}

export interface RehearsalDraftListResult {
  status: 'saved' | 'unknown'
  records: RehearsalDraftRecord[]
  message?: string
}

export interface RehearsalDraftPayload {
  base_revision: string
  base_content: string
  mode: RehearsalDraftMode
  whole_file_text: string | null
  choices: Record<string, RehearsalDraftChoice>
  edits: Record<string, string>
  acknowledged_hunks: string[]
}

export interface RehearsalDraftWriteResult {
  status: RehearsalDraftStatus
  record: RehearsalDraftRecord | null
  message?: string
}

export interface RehearsalDraftDiscardResult {
  status: RehearsalDraftStatus
  draft_revision: number | null
  message?: string
}

export type RehearsalResult =
  | { kind: 'report'; report: RehearsalReport }
  | { kind: 'unavailable' | 'refused' | 'error'; message: string }

/** Recovery permissions are issued by the CLI, never inferred from the phase. */
export interface RehearsalRecovery {
  state:
    | 'none'
    | 'before_ref_change'
    | 'after_ref_change'
    | 'complete'
    | 'rolling_back'
    | 'ambiguous'
    | 'unknown'
  repository: string
  rehearsal?: string
  operation?: 'apply' | 'undo'
  can_complete: boolean
  can_rollback: boolean
  message: string
}

export interface RehearsalUndoStatus {
  repository: string
  rehearsal: string | null
  worktree: string | null
  applied_at_unix: number | null
  available: boolean
  reason: string | null
}

export interface RehearsalUndoResult {
  kind: 'undone' | 'refused' | 'uncertain'
  message: string
  recovery: RehearsalRecovery
}

export interface RehearsalApplyResult {
  kind: 'applied' | 'refused' | 'uncertain'
  message: string
  recovery: RehearsalRecovery
}

/** Apply is bound to the complete result that was displayed for confirmation. */
export interface RehearsalApplyRequest {
  report: RehearsalReport
  reviewRevision: RehearsalReviewRevision
  expectedResultRevision: string
}

/** API exposed to the renderer via the preload bridge. */
export type RehearsalMode = 'automatic' | 'ask' | 'off'
export interface RehearsalModeSetting {
  repository: string
  /** Existing repositories require an explicit one-time choice. */
  mode: RehearsalMode | null
}

export interface GitCityApi {
  rehearsalMode(
    repo: string,
    known: string[],
    choice?: RehearsalMode
  ): Promise<RehearsalModeSetting | null>
  rehearsalAvailability(): Promise<{ available: boolean; configured: boolean; message: string }>
  rehearse(
    repoPath: string,
    action: RehearsalAction,
    target: string,
    plan?: RehearsalPlan
  ): Promise<RehearsalResult>
  rehearseMerge(repoPath: string, target: string): Promise<RehearsalResult>
  rehearsalUndoStatus(repo: string): Promise<RehearsalUndoStatus>
  rehearsalUndo(repo: string, identity: RehearsalUndoStatus): Promise<RehearsalUndoResult>
  rehearsalApply(request: RehearsalApplyRequest): Promise<RehearsalApplyResult>
  rehearsalRecovery(repo: string): Promise<RehearsalRecovery>
  rehearsalRecover(
    repo: string,
    id: string,
    action: 'complete' | 'rollback'
  ): Promise<RehearsalRecovery>
  rehearsalConflictRead(identity: RehearsalIdentity, path: string): Promise<RehearsalConflict>
  rehearsalConflictSave(
    identity: RehearsalIdentity,
    path: string,
    revision: string,
    text: string | { side: 'ours' | 'theirs' }
  ): Promise<void>
  rehearsalDraftRead(identity: RehearsalIdentity, path: string): Promise<RehearsalDraftReadResult>
  rehearsalDraftList(identity: RehearsalIdentity): Promise<RehearsalDraftListResult>
  rehearsalDraftWrite(
    identity: RehearsalIdentity,
    path: string,
    payload: RehearsalDraftPayload,
    expectedDraftRevision: number | null
  ): Promise<RehearsalDraftWriteResult>
  rehearsalDraftDiscard(
    identity: RehearsalIdentity,
    path: string,
    expectedDraftRevision: number | null
  ): Promise<RehearsalDraftDiscardResult>
  rehearsalContinue(identity: RehearsalIdentity): Promise<RehearsalResult>
  rehearsalComparison(identity: RehearsalIdentity): Promise<RehearsalComparison>
  rehearsalReviewSummary(identity: RehearsalReviewIdentity): Promise<RehearsalReviewSummary>
  rehearsalReviewFiles(
    identity: RehearsalReviewIdentity,
    reviewRevision: RehearsalReviewRevision,
    scopeId: string,
    cursor?: RehearsalReviewCursor,
    filter?: string
  ): Promise<RehearsalReviewFilesResult>
  rehearsalReviewFile(
    identity: RehearsalReviewIdentity,
    reviewRevision: RehearsalReviewRevision,
    scopeId: string,
    entryId: string,
    view: RehearsalReviewFileView
  ): Promise<RehearsalReviewFileResult>
  rehearsalShow(identity: RehearsalIdentity): Promise<RehearsalResult>
  rehearsalList(repo: string): Promise<RehearsalInventory>
  rehearsalDiscard(repo: string, identities: RehearsalIdentity[]): Promise<RehearsalDiscardResult>
  /** Stops only the app-owned preview/Continue process for this exact worktree. */
  rehearsalStop(repo: string): Promise<OpResult>

  /** The installed git, or null if there isn't one on PATH. */
  checkGit(): Promise<GitVersion | null>
  selectFolder(): Promise<string | null>
  /** Resolve a dropped File to its absolute path (File.path is gone in Electron 35). */
  pathForFile(file: File): string
  /**
   * Open a repository's history: a full replay on first open, a splice of the
   * commits made since the cached analysis afterwards. The
   * incremental-versus-full decision lives behind this call (#112) — it
   * depends on main-process cache state the renderer cannot see.
   */
  analyzeRepo(repoPath: string): Promise<RepoAnalysis>
  /** Clones a public repo URL, returns the local path. */
  cloneRepo(url: string): Promise<string>
  /** Subscribe to progress events; returns an unsubscribe function. */
  onProgress(cb: (p: ProgressInfo) => void): () => void

  // --- live repo state ---
  status(repoPath: string): Promise<WorkingStatus>
  watchStart(repoPath: string): Promise<void>
  watchStop(): Promise<void>
  onRepoChanged(cb: (reasons: RepoChangeReason[]) => void): () => void

  // --- stage / commit ---
  stage(repoPath: string, paths: string[]): Promise<OpResult>
  unstage(repoPath: string, paths: string[]): Promise<OpResult>
  discard(repoPath: string, paths: string[]): Promise<OpResult>
  commit(repoPath: string, message: string, amend: boolean, sign?: boolean): Promise<OpResult>
  lastCommitMessage(repoPath: string): Promise<string>
  /** Read commit-signing config to default the "Sign" toggle. */
  signingConfig(repoPath: string): Promise<SigningConfig>

  // --- sync ---
  fetch(repoPath: string): Promise<OpResult>
  pull(repoPath: string): Promise<OpResult>
  push(repoPath: string, setUpstream?: boolean): Promise<OpResult>
  /** Abort the fetch/pull/push running in `repoPath`; another repository's is left alone (#255). */
  cancelOp(repoPath: string): Promise<void>

  // --- branches ---
  branches(repoPath: string): Promise<BranchInfo[]>
  switchBranch(repoPath: string, name: string): Promise<OpResult>
  createBranch(repoPath: string, name: string, andSwitch: boolean): Promise<OpResult>
  deleteBranch(repoPath: string, name: string, force: boolean): Promise<OpResult>

  // --- merge + conflicts ---
  merge(repoPath: string, branch: string): Promise<OpResult>
  mergeAbort(repoPath: string): Promise<OpResult>
  mergeContinue(repoPath: string): Promise<OpResult>
  /** Unified diff for a file: working changes (no rev) or a commit's change (rev). */
  getFileDiff(repoPath: string, path: string, rev?: string): Promise<DiffFile>
  /** Before/after bytes for a changed image file (null for non-images). */
  imageDiff(repoPath: string, path: string, rev?: string): Promise<ImageDiff | null>
  /** Hunks of a file's staged or unstaged diff, for partial staging. */
  fileHunks(repoPath: string, path: string, staged: boolean): Promise<FileHunks>
  /** Stage / unstage / discard a single hunk, keyed by its @@ header line. */
  applyHunk(repoPath: string, path: string, hunkHeader: string, mode: HunkMode): Promise<OpResult>
  /** Stage/unstage/discard only the selected content-line indices within a hunk. */
  applyLines(
    repoPath: string,
    path: string,
    hunkHeader: string,
    lineIndices: number[],
    mode: HunkMode
  ): Promise<OpResult>
  /** Commit history for a file (follows renames). */
  fileHistory(repoPath: string, path: string): Promise<FileCommit[]>
  /** Per-line blame for a file. */
  blame(repoPath: string, path: string, rev?: string): Promise<BlameLine[]>
  /** Full commit graph across all refs (branch/merge topology). */
  commitGraph(repoPath: string, limit?: number): Promise<CommitGraph>

  // --- search ---
  /** Search commits across all refs by message / author / content (pickaxe) / hash. */
  searchCommits(
    repoPath: string,
    query: string,
    scope: CommitSearchScope
  ): Promise<CommitSearchResult>
  /** Search tracked working-tree file contents (git grep). */
  grepWorkingTree(repoPath: string, query: string): Promise<GrepResult>
  /** Full detail (header, signature, changed files) for one commit. */
  commitDetail(repoPath: string, hash: string): Promise<CommitDetail>

  /** Commit + file counts without replaying history, to warn before a slow open. */
  repoSize(repoPath: string): Promise<RepoSize>

  // --- Pull/merge requests (GitHub via gh, GitLab via glab, Azure via az) ---
  hostStatus(repoPath: string): Promise<HostAuth>
  listPullRequests(repoPath: string): Promise<PrListResult>
  currentBranchPr(repoPath: string): Promise<PullRequestInfo | null>
  checkoutPr(repoPath: string, number: number): Promise<OpResult>
  /** Pass an empty `base` to let the forge use the repository's default branch. */
  createPr(repoPath: string, base: string, title: string, body: string): Promise<OpResult>
  /** The files a PR changes, for highlighting them in the scene. */
  pullRequestFiles(repoPath: string, number: number): Promise<PrFilesResult>
  /** Open an external https URL in the default browser. */
  openExternal(url: string): Promise<void>

  // --- app updates ---
  /** Check GitHub Releases for a newer version; null if up to date or offline. */
  checkForUpdate(): Promise<UpdateInfo | null>

  // --- submodules ---
  submodules(repoPath: string): Promise<SubmoduleInfo[]>
  updateSubmodules(repoPath: string, path?: string): Promise<OpResult>

  // --- worktrees ---
  worktrees(repoPath: string): Promise<WorktreeInfo[]>
  addWorktree(repoPath: string, path: string, ref: string): Promise<OpResult>
  removeWorktree(repoPath: string, path: string, force: boolean): Promise<OpResult>

  // --- reflog (undo / recover) ---
  reflog(repoPath: string, limit?: number): Promise<ReflogEntry[]>
  /** Move the current branch to a reflog point (local ref only — never a remote). */
  resetTo(repoPath: string, ref: string, mode: ResetMode): Promise<OpResult>
  /** Non-destructively recover: create a new branch at a reflog point. */
  recoverToBranch(repoPath: string, name: string, ref: string): Promise<OpResult>

  // --- tags ---
  tags(repoPath: string): Promise<TagInfo[]>
  createTag(repoPath: string, name: string, ref?: string): Promise<OpResult>
  deleteTag(repoPath: string, name: string): Promise<OpResult>

  // --- interactive rebase ---
  rebaseTodo(
    repoPath: string,
    count: number
  ): Promise<{ entries: RebaseEntry[]; base: string | null; hasMerges: boolean }>
  rebaseInteractive(
    repoPath: string,
    base: string | null,
    entries: RebaseEntry[]
  ): Promise<OpResult>
  conflictRead(repoPath: string, path: string): Promise<ConflictFile>
  conflictResolve(repoPath: string, path: string, text: string): Promise<OpResult>
  conflictResolveWhole(repoPath: string, path: string, side: 'ours' | 'theirs'): Promise<OpResult>
  openInEditor(repoPath: string, path: string): Promise<void>

  // --- stash ---
  stashList(repoPath: string): Promise<StashEntry[]>
  stashPush(repoPath: string, message: string, includeUntracked: boolean): Promise<OpResult>
  stashPop(repoPath: string, index: number): Promise<OpResult>
  stashApply(repoPath: string, index: number): Promise<OpResult>
  stashDrop(repoPath: string, index: number): Promise<OpResult>

  // --- advanced ---
  cherryPick(repoPath: string, hash: string): Promise<OpResult>
  cherryPickContinue(repoPath: string): Promise<OpResult>
  cherryPickAbort(repoPath: string): Promise<OpResult>
  rebase(repoPath: string, onto: string): Promise<OpResult>
  rebaseContinue(repoPath: string): Promise<OpResult>
  rebaseAbort(repoPath: string): Promise<OpResult>
}
