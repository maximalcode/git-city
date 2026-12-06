import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Vector3 } from 'three'
import { MapControls } from 'three/examples/jsm/controls/MapControls.js'
import { useStore } from '../store'
import { cameraHeading } from '../lib/cameraHeading'
import { useSoftwareRendering } from './renderMode'

const UP = new Vector3(0, 1, 0)
const offsetScratch = new Vector3() // reused every frame during the intro orbit

interface CameraView {
  position: Vector3
  target: Vector3
}

// The live canvas is intentionally unmounted while a frozen review owns the
// single WebGL surface. Keep its view outside React/R3F so returning to live
// restores the user's framing rather than starting another intro/fly-to.
const cameraViews = new Map<string, CameraView>()

/**
 * Thin wrapper around three's own MapControls (pan/zoom/orbit above the scene).
 * Used instead of @react-three/drei's version so the app has no dependency on
 * troika-three-text — its embedded base64 WASM blob is a notorious antivirus
 * false-positive trigger once bundled.
 *
 * View-mode agnostic: the host scene supplies `resolveFocus` to map a selected
 * file path to a world position (building plot, ship, …) for the fly-to.
 *
 * Adds two cinematic touches, both hand-rolled (no tween lib):
 *  - a slow intro orbit when a scene first loads, cancelled on any interaction
 *  - a smooth fly-to that frames the selected object
 *
 * Under `frameloop="demand"` (software WebGL, #268) nothing moves the camera
 * unless a frame is asked for, so the rig asks: on every controls change (input
 * and damping), on every fly-to step until it settles, and after a jump. The
 * intro orbit is ambient motion with no end, so it does not run there.
 */
export default function CameraRig({
  worldSize,
  resolveFocus,
  maxPolarAngle = Math.PI * 0.47,
  focusDistance,
  selectedPath,
  cacheKey
}: {
  worldSize: number
  resolveFocus: (path: string) => Vector3 | null
  maxPolarAngle?: number
  focusDistance?: number
  selectedPath?: string | null
  cacheKey?: string
}): null {
  const camera = useThree((s) => s.camera)
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  const liveSelected = useStore((s) => s.selected)
  const selected = selectedPath === undefined ? liveSelected : selectedPath
  const reduceMotion = useStore((s) => s.reduceMotion)
  const software = useSoftwareRendering()
  const invalidate = useThree((s) => s.invalidate)

  const controls = useMemo(() => new MapControls(camera, gl.domElement), [camera, gl])

  // "Reduce motion" skips the cinematic intro orbit entirely
  const intro = useRef(!reduceMotion && !software)
  const tween = useRef<{ target: Vector3; pos: Vector3 } | null>(null)
  const restoredView = useRef(false)

  // Create once. dispose() detaches the DOM listeners, so it must run ONLY on
  // unmount — never when worldSize or cacheKey changes (a scene size change
  // changes the first, when a repository gains files). If it ran on every
  // switch the memoized controls would be disposed and never reconnected,
  // leaving the camera dead. Size/angle limits and camera cache state live in
  // separate effects below.
  useEffect(() => {
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.minDistance = 8
    const stopAuto = (): void => {
      intro.current = false
      tween.current = null
    }
    // Input and damping both report through 'change'; a demand frameloop
    // needs it to draw them (a no-op when the loop runs every frame anyway).
    const redraw = (): void => invalidate()
    controls.addEventListener('start', stopAuto)
    controls.addEventListener('change', redraw)
    return () => {
      controls.removeEventListener('start', stopAuto)
      controls.removeEventListener('change', redraw)
      controls.dispose()
      // DEV probe: a scene size change must NOT reach here (see e2e). If this
      // increments on a switch, the controls were torn down and the camera dies.
      if (import.meta.env.DEV) {
        const w = window as unknown as { __gitCityRigDisposes?: number }
        w.__gitCityRigDisposes = (w.__gitCityRigDisposes ?? 0) + 1
      }
    }
  }, [camera, controls, invalidate])

  // Save and restore the active scene's view independently of the controls'
  // DOM-listener lifetime. The key changes when the repository changes, but
  // the same MapControls instance must remain connected through that transition.
  useEffect(() => {
    const cached = cacheKey ? cameraViews.get(cacheKey) : undefined
    if (cached) {
      camera.position.copy(cached.position)
      controls.target.copy(cached.target)
      intro.current = false
      restoredView.current = true
      invalidate()
    } else {
      controls.target.set(0, 0, 0)
    }
    return () => {
      if (cacheKey) {
        cameraViews.set(cacheKey, {
          position: camera.position.clone(),
          target: controls.target.clone()
        })
      }
    }
  }, [cacheKey, camera, controls, invalidate])

  // Someone reacting to the motion they can see, by ticking "Reduce motion",
  // was watching the camera keep orbiting: the flag was only read when the rig
  // was created, and the orbit has no time limit, so it did not stop on its
  // own either. The setting looked broken until the next repo open (#30).
  // The same goes for software WebGL, which is only known once the context
  // exists — after this rig may already have started the orbit.
  useEffect(() => {
    if (reduceMotion || software) intro.current = false
  }, [reduceMotion, software])

  // Update limits that depend on the active world size / mode without tearing
  // the controls down.
  useEffect(() => {
    controls.maxPolarAngle = maxPolarAngle
    controls.maxDistance = worldSize * 4
    controls.update()
    invalidate()
  }, [controls, worldSize, maxPolarAngle, invalidate])

  // DEV only: expose the camera so the preview/e2e can assert it still responds
  // to input after a scene size change (the regression this rig guards against).
  useEffect(() => {
    if (import.meta.env.DEV) {
      const w = window as unknown as {
        __gitCityCam?: unknown
        __gitCityScene?: unknown
        __gitCitySceneCanvas?: HTMLCanvasElement
        __gitCitySceneReadyMs?: number
      }
      w.__gitCityCam = camera
      // The scene root too: it is what lets a headless probe ask "which
      // instanced meshes actually moved this second?" — the only sound way to
      // verify animation from outside the canvas (#58).
      w.__gitCityScene = scene
      w.__gitCitySceneCanvas = gl.domElement
      // Milliseconds from navigation start to the scene being interactive.
      // The scale work in #12 needed this and had to infer it from a polling
      // probe, which is not sound — the rig does not remount when the model
      // changes, so the sentinel never resets. One timestamp makes the cost
      // directly readable instead.
      w.__gitCitySceneReadyMs = performance.now()
      return () => {
        if (w.__gitCityScene === scene) {
          delete w.__gitCityCam
          delete w.__gitCityScene
          delete w.__gitCitySceneCanvas
        }
      }
    }
  }, [camera, gl, scene])

  // fly-to when the selection changes to something the scene can locate
  useEffect(() => {
    if (restoredView.current) {
      restoredView.current = false
      return
    }
    if (!selected) return
    const center = resolveFocus(selected)
    if (!center) return
    // keep the current view direction, just re-frame at a closer distance
    const dir = new Vector3().subVectors(camera.position, controls.target).normalize()
    const dist = focusDistance ?? Math.max(22, worldSize * 0.28)
    if (reduceMotion) {
      controls.target.copy(center)
      camera.position.copy(center).addScaledVector(dir, dist)
      tween.current = null
      invalidate()
      return
    }
    intro.current = false
    tween.current = { target: center, pos: new Vector3().copy(center).addScaledVector(dir, dist) }
    invalidate()
  }, [selected, resolveFocus, worldSize, focusDistance, camera, controls, reduceMotion, invalidate])

  useFrame((_, dt) => {
    if (intro.current) {
      // orbit by rotating the camera around the target (MapControls has no azimuth setter)
      const offset = offsetScratch.subVectors(camera.position, controls.target)
      offset.applyAxisAngle(UP, Math.min(dt, 0.05) * 0.12)
      camera.position.copy(controls.target).add(offset)
    } else if (tween.current) {
      const k = 1 - Math.exp(-Math.min(dt, 0.05) * 4)
      controls.target.lerp(tween.current.target, k)
      camera.position.lerp(tween.current.pos, k)
      if (
        camera.position.distanceTo(tween.current.pos) < 0.5 &&
        controls.target.distanceTo(tween.current.target) < 0.5
      ) {
        tween.current = null
      }
    }
    // keep a demand loop running until the orbit stops or the fly-to settles
    if (intro.current || tween.current) invalidate()
    controls.update()

    // publish the view target + horizontal look direction for the minimap/compass
    cameraHeading.tx = controls.target.x
    cameraHeading.tz = controls.target.z
    cameraHeading.dx = controls.target.x - camera.position.x
    cameraHeading.dz = controls.target.z - camera.position.z
  })

  return null
}
