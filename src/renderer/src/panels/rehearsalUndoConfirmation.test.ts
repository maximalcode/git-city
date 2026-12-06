import { describe, expect, it } from 'vitest'
import {
  initialUndoSection,
  undoAvailabilityVerdict,
  undoMayProceed,
  undoSectionOwnsEscape,
  undoSectionReducer,
  type UndoSectionEvent,
  type UndoSectionState
} from './rehearsalUndoConfirmation'

interface Status {
  rehearsal: string
  available: boolean
}
const key = (status: Status): string => `${status.rehearsal}:${status.available}`
const subject: Status = { rehearsal: 'r1', available: true }

const run = (...events: UndoSectionEvent<Status>[]): UndoSectionState<Status> =>
  events.reduce(undoSectionReducer, initialUndoSection<Status>())
const attention = (state: UndoSectionState<Status>): boolean => state.confirmation !== null
const disclosureOpen = (state: UndoSectionState<Status>): boolean =>
  state.expanded || attention(state)

describe('Undo Apply confirmation (#221)', () => {
  it('keeps the section expanded when Enter beats the disclosure toggle event', () => {
    // The CI failure: the summary click's toggle event arrived after Enter had
    // opened the confirmation, so it was ignored; Escape then collapsed the
    // section and the Undo Apply button it was meant to focus disappeared.
    const opened = run({ type: 'open', subject })
    const lateToggle = undoSectionReducer(opened, {
      type: 'toggle',
      open: true,
      attention: attention(opened)
    })
    const cancelled = undoSectionReducer(lateToggle, { type: 'cancel' })
    expect(cancelled.confirmation).toBeNull()
    expect(disclosureOpen(cancelled)).toBe(true)
  })

  it('does not dismiss itself when a reload starts, so Escape still cancels it', () => {
    const reloading = run({ type: 'open', subject }, { type: 'availability', verdict: 'pending' })
    expect(reloading.confirmation).toBe(subject)
    expect(undoSectionOwnsEscape(reloading)).toBe(true)
    expect(undoMayProceed(reloading, 'pending')).toBe(false)

    const settled = undoSectionReducer(reloading, { type: 'availability', verdict: 'same' })
    expect(settled.changed).toBe(false)
    expect(undoMayProceed(settled, 'same')).toBe(true)
  })

  it('turns a really changed subject into a notice that only the user dismisses', () => {
    const changed = run({ type: 'open', subject }, { type: 'availability', verdict: 'changed' })
    expect(changed.confirmation).toBe(subject)
    expect(changed.changed).toBe(true)
    expect(undoSectionOwnsEscape(changed)).toBe(true)
    // Sticky: a later read that matches again does not re-arm the confirmation.
    const reread = undoSectionReducer(changed, { type: 'availability', verdict: 'same' })
    expect(undoMayProceed(reread, 'same')).toBe(false)

    const acknowledged = undoSectionReducer(reread, { type: 'cancel' })
    expect(acknowledged.confirmation).toBeNull()
    expect(acknowledged.changed).toBe(false)
    expect(disclosureOpen(acknowledged)).toBe(true)
    // With nothing left to cancel, Escape belongs to the Rehearse panel again.
    expect(undoSectionOwnsEscape(acknowledged)).toBe(false)
  })

  it('lets the user collapse the section only while nothing needs attention', () => {
    const expanded = run({ type: 'toggle', open: true, attention: false })
    expect(expanded.expanded).toBe(true)
    const forced = undoSectionReducer(expanded, { type: 'toggle', open: false, attention: true })
    expect(forced.expanded).toBe(true)
    const collapsed = undoSectionReducer(forced, { type: 'toggle', open: false, attention: false })
    expect(collapsed.expanded).toBe(false)
    expect(undoSectionReducer(collapsed, { type: 'attention' }).expanded).toBe(true)
  })

  it('closes for a started Undo or an explicit refresh', () => {
    const started = run({ type: 'open', subject }, { type: 'close' })
    expect(started.confirmation).toBeNull()
    expect(started.expanded).toBe(true)
  })
})

describe('undoAvailabilityVerdict', () => {
  const read = { busy: false, loading: false, error: null, status: subject }

  it('is pending while a read is in flight or the query was reset', () => {
    expect(undoAvailabilityVerdict({ ...read, loading: true }, subject, key)).toBe('pending')
    expect(undoAvailabilityVerdict({ ...read, busy: true, status: null }, subject, key)).toBe(
      'pending'
    )
    expect(undoAvailabilityVerdict({ ...read, status: null }, subject, key)).toBe('pending')
  })

  it('compares the settled read with the subject', () => {
    expect(undoAvailabilityVerdict(read, { ...subject }, key)).toBe('same')
    expect(
      undoAvailabilityVerdict({ ...read, status: { ...subject, available: false } }, subject, key)
    ).toBe('changed')
    expect(undoAvailabilityVerdict({ ...read, error: 'boom' }, subject, key)).toBe('changed')
  })
})
