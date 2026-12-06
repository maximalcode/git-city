import { useEffect, useReducer, useRef, useState } from 'react'
import type { RehearsalUndoStatus } from '../../../shared/types'
import { useRepoQuery } from '../lib/repoQuery'
import { useStore } from '../store'
import {
  initialUndoSection,
  undoAvailabilityVerdict,
  undoMayProceed,
  undoSectionOwnsEscape,
  undoSectionReducer
} from './rehearsalUndoConfirmation'

function undoStatusKey(status: RehearsalUndoStatus | null): string {
  return status
    ? JSON.stringify([
        status.repository,
        status.rehearsal,
        status.worktree,
        status.applied_at_unix,
        status.available,
        status.reason
      ])
    : ''
}

export default function RehearsalUndo({
  repo,
  blocked
}: {
  repo: string
  blocked: boolean
}): React.JSX.Element {
  const [state, dispatch] = useReducer(
    undoSectionReducer<RehearsalUndoStatus>,
    undefined,
    initialUndoSection<RehearsalUndoStatus>
  )
  const { confirmation, changed, expanded } = state
  const [message, setMessage] = useState('')
  const [lastAttempt, setLastAttempt] = useState<RehearsalUndoStatus | null>(null)
  const busy = useStore((s) => s.rehearsalBusy)
  const undo = useStore((s) => s.undoRehearsal)
  const section = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const outcome = useRef<HTMLParagraphElement>(null)
  const mounted = useRef(true)
  const wasConfirming = useRef(false)
  const lastFocus = useRef<HTMLElement | null>(null)
  const {
    data: status,
    loading,
    error,
    reload
  } = useRepoQuery(busy ? null : ([repo, blocked] as const), (api, [origin]) =>
    api.rehearsalUndoStatus(origin)
  )
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])
  const verdict = undoAvailabilityVerdict(
    { busy, loading, error, status },
    confirmation,
    (current) => undoStatusKey(current)
  )
  useEffect(() => {
    // A reload only leaves the confirmation pending; a subject that really
    // changed becomes a notice the user dismisses (#221).
    dispatch({ type: 'availability', verdict })
  }, [verdict])
  useEffect(() => {
    if (confirmation) cancel.current?.focus()
    else if (wasConfirming.current) {
      // Undo Apply may be disabled now (availability changed, a reload or the
      // Undo itself running); focus must not fall out of the section.
      if (trigger.current && !trigger.current.disabled) trigger.current.focus()
      else if (!section.current?.contains(document.activeElement)) section.current?.focus()
    }
    wasConfirming.current = !!confirmation
  }, [confirmation])
  useEffect(() => {
    // Undo this Apply disappears when availability changes and turns disabled
    // while it is re-read. If it held focus, the browser drops focus to the
    // document; put it back on Cancel Undo so Escape still lands here.
    const last = lastFocus.current
    if (!confirmation || !last || (last.isConnected && !last.matches(':disabled'))) return
    const active = document.activeElement
    if (!active || active === document.body) cancel.current?.focus()
  }, [confirmation, changed, verdict, busy, blocked])
  useEffect(() => {
    if (message && section.current?.contains(document.activeElement)) outcome.current?.focus()
  }, [message])
  const dismiss = (): void => {
    dispatch({ type: 'cancel' })
  }
  const lastApply = status?.rehearsal ? status : lastAttempt
  const needsAttention = !!error || !!message || !!confirmation
  useEffect(() => {
    // Whatever forced the section open, closing it later must not collapse the
    // section under the user's focus.
    if (needsAttention) dispatch({ type: 'attention' })
  }, [needsAttention])
  return (
    <details
      hidden={!lastApply?.rehearsal && !needsAttention}
      open={expanded || needsAttention}
      onToggle={(event) => {
        dispatch({ type: 'toggle', open: event.currentTarget.open, attention: needsAttention })
      }}
    >
      <summary>Undo Apply{lastApply?.rehearsal ? ` · ${lastApply.rehearsal}` : ''}</summary>
      <section
        ref={section}
        tabIndex={-1}
        aria-label="Undo Apply"
        onFocus={(event) => {
          lastFocus.current = event.target
        }}
        onBlur={(event) => {
          if (!section.current?.contains(event.relatedTarget)) lastFocus.current = null
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && undoSectionOwnsEscape(state)) {
            event.preventDefault()
            event.stopPropagation()
            dismiss()
          }
        }}
      >
        <h3>Undo Apply</h3>
        {lastApply && (
          <p>
            Last Apply: <code>{lastApply.rehearsal ?? 'unknown'}</code>
            <br />
            Original worktree: {lastApply.worktree ?? 'unknown'}
          </p>
        )}
        <p>
          ⚠ Undo cannot overwrite local changes, including carried uncommitted work, changed refs or
          branches checked out elsewhere. No force option is available.
        </p>
        {error && <p role="alert">⚠ Could not inspect Undo availability: {error}</p>}
        {!status?.available && !error && (
          <p role="status">{status?.reason ?? 'Checking Undo availability…'}</p>
        )}
        {message && (
          <p ref={outcome} tabIndex={-1} role="status">
            {message}
          </p>
        )}
        {message && lastAttempt && (
          <p>
            Keep local work in place. Inspect the affected worktree and refs, then refresh Undo
            availability before trying again.
          </p>
        )}
        <button
          disabled={busy || loading}
          onClick={() => {
            dispatch({ type: 'close' })
            setMessage('')
            section.current?.focus()
            reload()
          }}
        >
          Refresh Undo availability
        </button>{' '}
        {confirmation ? (
          <section aria-label="Confirm Undo Apply">
            {changed ? (
              <p role="status">
                ⚠ Undo availability changed while it was being confirmed. Cancel, review the current
                status and confirm again.
              </p>
            ) : (
              <p>
                Undo Apply {confirmation.rehearsal} in {confirmation.worktree}? The backend will
                check the current state again.
              </p>
            )}
            <button ref={cancel} onClick={dismiss}>
              Cancel Undo
            </button>
            {!changed && (
              <>
                {' '}
                <button
                  disabled={busy || blocked || !undoMayProceed(state, verdict)}
                  onClick={async () => {
                    if (!undoMayProceed(state, verdict)) return
                    section.current?.focus()
                    setLastAttempt(confirmation)
                    dispatch({ type: 'close' })
                    setMessage('')
                    const result = await undo(confirmation)
                    if (mounted.current && result) {
                      setMessage(result.message)
                      reload()
                    }
                  }}
                >
                  Undo this Apply
                </button>
              </>
            )}
          </section>
        ) : (
          <button
            ref={trigger}
            disabled={busy || blocked || loading || !!error || !status?.available}
            onClick={() => {
              if (status) dispatch({ type: 'open', subject: status })
            }}
          >
            Undo Apply
          </button>
        )}
      </section>
    </details>
  )
}
