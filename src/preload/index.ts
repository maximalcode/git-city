import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { GitCityApi, ProgressInfo, RepoChangeReason } from '../shared/types'

const api: GitCityApi = {
  rehearsalMode: (repo, known, choice) =>
    ipcRenderer.invoke('git-city:rehearsal-mode', repo, known, choice),
  rehearsalList: (repo) => ipcRenderer.invoke('git-city:rehearsal-list', repo),
  rehearsalDiscard: (repo, identities) =>
    ipcRenderer.invoke('git-city:rehearsal-discard', repo, identities),
  rehearsalStop: (repo) => ipcRenderer.invoke('git-city:rehearsal-stop', repo),
  rehearsalAvailability: () => ipcRenderer.invoke('git-city:rehearsal-availability'),
  rehearse: (repo, action, target, plan) =>
    ipcRenderer.invoke('git-city:rehearse', repo, action, target, plan),
  rehearseMerge: (repo, target) => ipcRenderer.invoke('git-city:rehearse-merge', repo, target),
  rehearsalUndoStatus: (repo) => ipcRenderer.invoke('git-city:rehearsal-undo-status', repo),
  rehearsalUndo: (repo, identity) => ipcRenderer.invoke('git-city:rehearsal-undo', repo, identity),
  rehearsalApply: (request) => ipcRenderer.invoke('git-city:rehearsal-apply', request),
  rehearsalRecovery: (repo) => ipcRenderer.invoke('git-city:rehearsal-recovery', repo),
  rehearsalRecover: (repo, id, action) =>
    ipcRenderer.invoke('git-city:rehearsal-recover', repo, id, action),
  rehearsalConflictRead: (identity, path) =>
    ipcRenderer.invoke('git-city:rehearsal-conflict-read', identity, path),
  rehearsalConflictSave: (identity, path, revision, text) =>
    ipcRenderer.invoke('git-city:rehearsal-conflict-save', identity, path, revision, text),
  rehearsalDraftRead: (identity, path) =>
    ipcRenderer.invoke('git-city:rehearsal-draft-read', identity, path),
  rehearsalDraftList: (identity) => ipcRenderer.invoke('git-city:rehearsal-draft-list', identity),
  rehearsalDraftWrite: (identity, path, payload, expectedDraftRevision) =>
    ipcRenderer.invoke(
      'git-city:rehearsal-draft-write',
      identity,
      path,
      payload,
      expectedDraftRevision
    ),
  rehearsalDraftDiscard: (identity, path, expectedDraftRevision) =>
    ipcRenderer.invoke('git-city:rehearsal-draft-discard', identity, path, expectedDraftRevision),
  rehearsalContinue: (identity) => ipcRenderer.invoke('git-city:rehearsal-continue', identity),
  rehearsalComparison: (identity) => ipcRenderer.invoke('git-city:rehearsal-comparison', identity),
  rehearsalReviewSummary: (identity) =>
    ipcRenderer.invoke('git-city:rehearsal-review-summary', identity),
  rehearsalReviewFiles: (identity, revision, scopeId, cursor, filter) =>
    ipcRenderer.invoke(
      'git-city:rehearsal-review-files',
      identity,
      revision,
      scopeId,
      cursor,
      filter
    ),
  rehearsalReviewFile: (identity, revision, scopeId, entryId, view) =>
    ipcRenderer.invoke(
      'git-city:rehearsal-review-file',
      identity,
      revision,
      scopeId,
      entryId,
      view
    ),
  rehearsalShow: (identity) => ipcRenderer.invoke('git-city:rehearsal-show', identity),
  checkGit: () => ipcRenderer.invoke('git-city:check-git'),
  selectFolder: () => ipcRenderer.invoke('git-city:select-folder'),
  // Electron 35 removed File.path; webUtils is the supported way to resolve a dropped folder
  pathForFile: (file) => webUtils.getPathForFile(file),
  analyzeRepo: (repoPath) => ipcRenderer.invoke('git-city:analyze', repoPath),
  repoSize: (repoPath) => ipcRenderer.invoke('git-city:repo-size', repoPath),
  cloneRepo: (url) => ipcRenderer.invoke('git-city:clone', url),
  onProgress: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, p: ProgressInfo): void => cb(p)
    ipcRenderer.on('git-city:progress', listener)
    return () => ipcRenderer.removeListener('git-city:progress', listener)
  },

  // --- live repo state ---
  status: (repoPath) => ipcRenderer.invoke('git-city:status', repoPath),
  watchStart: (repoPath) => ipcRenderer.invoke('git-city:watch-start', repoPath),
  watchStop: () => ipcRenderer.invoke('git-city:watch-stop'),
  onRepoChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, reasons: RepoChangeReason[]): void =>
      cb(reasons)
    ipcRenderer.on('git-city:repo-changed', listener)
    return () => ipcRenderer.removeListener('git-city:repo-changed', listener)
  },

  // --- stage / commit ---
  stage: (repoPath, paths) => ipcRenderer.invoke('git-city:stage', repoPath, paths),
  unstage: (repoPath, paths) => ipcRenderer.invoke('git-city:unstage', repoPath, paths),
  discard: (repoPath, paths) => ipcRenderer.invoke('git-city:discard', repoPath, paths),
  commit: (repoPath, message, amend, sign) =>
    ipcRenderer.invoke('git-city:commit', repoPath, message, amend, sign),
  lastCommitMessage: (repoPath) => ipcRenderer.invoke('git-city:last-commit-message', repoPath),
  signingConfig: (repoPath) => ipcRenderer.invoke('git-city:signing-config', repoPath),

  // --- sync ---
  fetch: (repoPath) => ipcRenderer.invoke('git-city:fetch', repoPath),
  pull: (repoPath) => ipcRenderer.invoke('git-city:pull', repoPath),
  push: (repoPath, setUpstream) => ipcRenderer.invoke('git-city:push', repoPath, setUpstream),
  cancelOp: (repoPath) => ipcRenderer.invoke('git-city:cancel-op', repoPath),

  // --- branches ---
  branches: (repoPath) => ipcRenderer.invoke('git-city:branches', repoPath),
  switchBranch: (repoPath, name) => ipcRenderer.invoke('git-city:branch-switch', repoPath, name),
  createBranch: (repoPath, name, andSwitch) =>
    ipcRenderer.invoke('git-city:branch-create', repoPath, name, andSwitch),
  deleteBranch: (repoPath, name, force) =>
    ipcRenderer.invoke('git-city:branch-delete', repoPath, name, force),

  // --- merge + conflicts ---
  merge: (repoPath, branch) => ipcRenderer.invoke('git-city:merge', repoPath, branch),
  mergeAbort: (repoPath) => ipcRenderer.invoke('git-city:merge-abort', repoPath),
  mergeContinue: (repoPath) => ipcRenderer.invoke('git-city:merge-continue', repoPath),
  getFileDiff: (repoPath, path, rev) => ipcRenderer.invoke('git-city:diff', repoPath, path, rev),
  imageDiff: (repoPath, path, rev) =>
    ipcRenderer.invoke('git-city:image-diff', repoPath, path, rev),
  fileHunks: (repoPath, path, staged) =>
    ipcRenderer.invoke('git-city:file-hunks', repoPath, path, staged),
  applyHunk: (repoPath, path, header, mode) =>
    ipcRenderer.invoke('git-city:apply-hunk', repoPath, path, header, mode),
  applyLines: (repoPath, path, header, lineIndices, mode) =>
    ipcRenderer.invoke('git-city:apply-lines', repoPath, path, header, lineIndices, mode),
  fileHistory: (repoPath, path) => ipcRenderer.invoke('git-city:file-history', repoPath, path),
  blame: (repoPath, path, rev) => ipcRenderer.invoke('git-city:blame', repoPath, path, rev),
  commitGraph: (repoPath, limit) => ipcRenderer.invoke('git-city:commit-graph', repoPath, limit),
  searchCommits: (repoPath, query, scope) =>
    ipcRenderer.invoke('git-city:search-commits', repoPath, query, scope),
  grepWorkingTree: (repoPath, query) => ipcRenderer.invoke('git-city:grep-tree', repoPath, query),
  commitDetail: (repoPath, hash) => ipcRenderer.invoke('git-city:commit-detail', repoPath, hash),
  hostStatus: (repoPath) => ipcRenderer.invoke('git-city:host-status', repoPath),
  listPullRequests: (repoPath) => ipcRenderer.invoke('git-city:pr-list', repoPath),
  currentBranchPr: (repoPath) => ipcRenderer.invoke('git-city:pr-current', repoPath),
  checkoutPr: (repoPath, number) => ipcRenderer.invoke('git-city:pr-checkout', repoPath, number),
  createPr: (repoPath, base, title, body) =>
    ipcRenderer.invoke('git-city:pr-create', repoPath, base, title, body),
  openExternal: (url) => ipcRenderer.invoke('git-city:open-external', url),
  pullRequestFiles: (repoPath, number) => ipcRenderer.invoke('git-city:pr-files', repoPath, number),
  checkForUpdate: () => ipcRenderer.invoke('git-city:check-update'),
  submodules: (repoPath) => ipcRenderer.invoke('git-city:submodules', repoPath),
  updateSubmodules: (repoPath, path) =>
    ipcRenderer.invoke('git-city:submodule-update', repoPath, path),
  worktrees: (repoPath) => ipcRenderer.invoke('git-city:worktrees', repoPath),
  addWorktree: (repoPath, path, ref) =>
    ipcRenderer.invoke('git-city:worktree-add', repoPath, path, ref),
  removeWorktree: (repoPath, path, force) =>
    ipcRenderer.invoke('git-city:worktree-remove', repoPath, path, force),
  reflog: (repoPath, limit) => ipcRenderer.invoke('git-city:reflog', repoPath, limit),
  resetTo: (repoPath, ref, mode) => ipcRenderer.invoke('git-city:reset-to', repoPath, ref, mode),
  recoverToBranch: (repoPath, name, ref) =>
    ipcRenderer.invoke('git-city:reflog-recover', repoPath, name, ref),
  tags: (repoPath) => ipcRenderer.invoke('git-city:tags', repoPath),
  createTag: (repoPath, name, ref) =>
    ipcRenderer.invoke('git-city:tag-create', repoPath, name, ref),
  deleteTag: (repoPath, name) => ipcRenderer.invoke('git-city:tag-delete', repoPath, name),
  rebaseTodo: (repoPath, count) => ipcRenderer.invoke('git-city:rebase-todo', repoPath, count),
  rebaseInteractive: (repoPath, base, entries) =>
    ipcRenderer.invoke('git-city:rebase-interactive', repoPath, base, entries),
  conflictRead: (repoPath, path) => ipcRenderer.invoke('git-city:conflict-read', repoPath, path),
  conflictResolve: (repoPath, path, text) =>
    ipcRenderer.invoke('git-city:conflict-resolve', repoPath, path, text),
  conflictResolveWhole: (repoPath, path, side) =>
    ipcRenderer.invoke('git-city:conflict-resolve-whole', repoPath, path, side),
  openInEditor: (repoPath, path) => ipcRenderer.invoke('git-city:open-in-editor', repoPath, path),

  // --- stash ---
  stashList: (repoPath) => ipcRenderer.invoke('git-city:stash-list', repoPath),
  stashPush: (repoPath, message, includeUntracked) =>
    ipcRenderer.invoke('git-city:stash-push', repoPath, message, includeUntracked),
  stashPop: (repoPath, index) => ipcRenderer.invoke('git-city:stash-pop', repoPath, index),
  stashApply: (repoPath, index) => ipcRenderer.invoke('git-city:stash-apply', repoPath, index),
  stashDrop: (repoPath, index) => ipcRenderer.invoke('git-city:stash-drop', repoPath, index),

  // --- advanced ---
  cherryPick: (repoPath, hash) => ipcRenderer.invoke('git-city:cherry-pick', repoPath, hash),
  cherryPickContinue: (repoPath) => ipcRenderer.invoke('git-city:cherry-pick-continue', repoPath),
  cherryPickAbort: (repoPath) => ipcRenderer.invoke('git-city:cherry-pick-abort', repoPath),
  rebase: (repoPath, onto) => ipcRenderer.invoke('git-city:rebase', repoPath, onto),
  rebaseContinue: (repoPath) => ipcRenderer.invoke('git-city:rebase-continue', repoPath),
  rebaseAbort: (repoPath) => ipcRenderer.invoke('git-city:rebase-abort', repoPath)
}

contextBridge.exposeInMainWorld('gitCity', api)
