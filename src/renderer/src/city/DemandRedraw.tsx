import { useEffect } from 'react'
import { useThree } from '@react-three/fiber'
import { useStore, type GitCityState } from '../store'

// A stream, not a scene change: fetch/pull/analysis progress arrives many times
// a second, exactly while git most needs the CPU.
const IGNORED: ReadonlySet<keyof GitCityState> = new Set(['progress'])

function sceneMayHaveChanged(next: GitCityState, prev: GitCityState): boolean {
  for (const key of Object.keys(next) as (keyof GitCityState)[]) {
    if (next[key] !== prev[key] && !IGNORED.has(key)) return true
  }
  return false
}

/**
 * Cheap-mode companion (#268): with `frameloop="demand"` a frame is drawn only
 * when something asks for one. R3F already does for prop changes on scene
 * objects and for resizes, the camera rig and the running tweens ask for their
 * own; this covers the rest — imperative updates made in effects (instance
 * matrices, uniforms) and state the scene reads straight from the store.
 *
 * Mount it as the LAST child of the Canvas: its effect re-runs on every render
 * and, being last, after the effects of every sibling in the same commit, so
 * the frame it requests sees their writes.
 */
export default function DemandRedraw(): null {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    invalidate()
  })
  useEffect(
    () =>
      useStore.subscribe((next, prev) => {
        if (sceneMayHaveChanged(next, prev)) invalidate()
      }),
    [invalidate]
  )
  return null
}
