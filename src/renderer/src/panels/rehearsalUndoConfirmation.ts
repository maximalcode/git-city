/**
 * The Undo Apply section's confirmation and disclosure, as a pure reducer.
 *
 * Two things used to change under a keyboard user's feet (#221):
 *
 * - The disclosure only remembered being expanded through its native `toggle`
 *   event, which arrives asynchronously and was ignored while a confirmation
 *   held the section open. Expanding the section and pressing Enter at once
 *   lost the expansion, so cancelling the confirmation collapsed the section
 *   and took the focused Undo Apply button with it.
 * - Any reload of Undo availability (window focus, busy or blocked changing)
 *   closed the confirmation by itself. Focus fell to the document and the
 *   Escape meant for the confirmation went somewhere else.
 *
 * Here a confirmation never closes itself. A reload leaves it pending; a
 * subject that really changed turns it into a "changed" notice that only the
 * user dismisses, with Cancel or Escape. Anything that opens a confirmation
 * also latches the disclosure open, so closing it never collapses the section.
 */

/** What the latest availability read says about the subject being confirmed. */
export type UndoAvailabilityVerdict = 'pending' | 'same' | 'changed'

export interface UndoSectionState<S> {
  /** The status the user is confirming, or null when no confirmation is shown. */
  confirmation: S | null
  /** The confirmed subject no longer matches; only Cancel/Escape remain. */
  changed: boolean
  /** Whether the user wants the disclosure expanded. */
  expanded: boolean
}

export type UndoSectionEvent<S> =
  /** The native disclosure toggled; `attention` is true while it is forced open. */
  | { type: 'toggle'; open: boolean; attention: boolean }
  /** Something needs the user's attention; keep the disclosure open afterwards. */
  | { type: 'attention' }
  /** The user asked to confirm Undo of this status. */
  | { type: 'open'; subject: S }
  /** Undo availability was read (or is being read) again. */
  | { type: 'availability'; verdict: UndoAvailabilityVerdict }
  /** Cancel Undo, or Escape inside the section. */
  | { type: 'cancel' }
  /** The confirmed Undo started, or the user refreshed availability. */
  | { type: 'close' }

export function initialUndoSection<S>(): UndoSectionState<S> {
  return { confirmation: null, changed: false, expanded: false }
}

export function undoSectionReducer<S>(
  state: UndoSectionState<S>,
  event: UndoSectionEvent<S>
): UndoSectionState<S> {
  switch (event.type) {
    case 'toggle':
      if (event.attention || state.expanded === event.open) return state
      return { ...state, expanded: event.open }
    case 'attention':
      return state.expanded ? state : { ...state, expanded: true }
    case 'open':
      return { confirmation: event.subject, changed: false, expanded: true }
    case 'availability':
      if (!state.confirmation || state.changed || event.verdict !== 'changed') return state
      return { ...state, changed: true }
    case 'cancel':
    case 'close':
      if (!state.confirmation) return state
      return { ...state, confirmation: null, changed: false }
  }
}

/**
 * Whether the section owns an Escape pressed inside it. It does whenever a
 * confirmation (or its changed notice) is visible; otherwise Escape belongs to
 * the Rehearse panel, which closes.
 */
export function undoSectionOwnsEscape<S>(state: UndoSectionState<S>): boolean {
  return state.confirmation !== null
}

/** Whether the confirmed subject may be undone right now. */
export function undoMayProceed<S>(
  state: UndoSectionState<S>,
  verdict: UndoAvailabilityVerdict
): boolean {
  return !!state.confirmation && !state.changed && verdict === 'same'
}

/**
 * Compare the latest read with the subject being confirmed. A read in flight,
 * or none yet (the query resets while a rehearsal operation is busy), is
 * pending rather than changed: the subject is unknown, not different.
 */
export function undoAvailabilityVerdict<S>(
  read: { busy: boolean; loading: boolean; error: string | null; status: S | null },
  subject: S | null,
  key: (status: S) => string
): UndoAvailabilityVerdict {
  if (read.busy || read.loading) return 'pending'
  if (read.error) return 'changed'
  if (!read.status || !subject) return 'pending'
  return key(read.status) === key(subject) ? 'same' : 'changed'
}
