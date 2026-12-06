import type { GitCityState } from './store'

/**
 * What the rehearsal calls started in one repository are doing right now.
 *
 * These used to be three store-wide fields, so a slow rehearsal call for
 * repository A blocked Rehearse in B and showed B as busy until it finished —
 * and its finish then cleared B's own busy state (#255). They are kept per
 * repository here; the old field names survive as the view of the repository
 * on screen (`rehearsalActivityView`), so panels read them unchanged.
 */
export interface RehearsalActivity {
  /** a rehearsal call started in this repository is running */
  busy?: true
  /** `routeRehearsal` is asking this repository's rehearsal mode */
  routing?: true
  /** the worktree a rehearsal started here is executing in — what Stop targets */
  execution?: string
}

export type RehearsalActivityMap = Readonly<Record<string, RehearsalActivity>>

export interface RehearsalActivityChange {
  busy?: boolean
  routing?: boolean
  /** a worktree to record, or null to clear it */
  execution?: string | null
}

/** `activity` with `repo`'s entry changed; an entry left empty is removed. */
export function changeRehearsalActivity(
  activity: RehearsalActivityMap,
  repo: string,
  change: RehearsalActivityChange
): RehearsalActivityMap {
  const entry: RehearsalActivity = { ...activity[repo] }
  if (change.busy !== undefined) {
    if (change.busy) entry.busy = true
    else delete entry.busy
  }
  if (change.routing !== undefined) {
    if (change.routing) entry.routing = true
    else delete entry.routing
  }
  if (change.execution !== undefined) {
    if (change.execution !== null) entry.execution = change.execution
    else delete entry.execution
  }
  const next = { ...activity }
  if (Object.keys(entry).length === 0) delete next[repo]
  else next[repo] = entry
  return next
}

/**
 * The store-wide fields the panels read, as the repository on screen sees
 * them. Busy and routing are that repository's own. The execution is its own
 * when it has one, otherwise any other repository's — the rehearsal panel says
 * "A rehearsal is running in …" for one started elsewhere.
 */
export function rehearsalActivityView(
  activity: RehearsalActivityMap,
  repoPath: string | null
): Pick<GitCityState, 'rehearsalBusy' | 'rehearsalRouting' | 'rehearsalExecutionRepo'> {
  const own = repoPath ? activity[repoPath] : undefined
  return {
    rehearsalBusy: own?.busy === true,
    rehearsalRouting: own?.routing === true,
    rehearsalExecutionRepo:
      own?.execution ?? Object.values(activity).find((a) => a.execution)?.execution ?? null
  }
}

/** Is a rehearsal call started in `repo` running? The guard every rehearsal action asks. */
export function rehearsalBusyIn(
  state: Pick<GitCityState, 'repoPath' | 'rehearsalBusy' | 'rehearsalActivity'>,
  repo: string | null
): boolean {
  // The repository on screen answers through the field its panels read, so
  // the two cannot disagree about whether Rehearse is allowed.
  if (repo === null || repo === state.repoPath) return state.rehearsalBusy
  return state.rehearsalActivity[repo]?.busy === true
}

/** Record `change` for `repo` and refresh the on-screen view in the same update. */
export function markRehearsal(
  set: (fn: (state: GitCityState) => Partial<GitCityState>) => void,
  repo: string,
  change: RehearsalActivityChange,
  extra?: (state: GitCityState) => Partial<GitCityState>
): void {
  set((state) => {
    const rehearsalActivity = changeRehearsalActivity(state.rehearsalActivity, repo, change)
    return {
      ...extra?.(state),
      rehearsalActivity,
      ...rehearsalActivityView(rehearsalActivity, state.repoPath)
    }
  })
}
