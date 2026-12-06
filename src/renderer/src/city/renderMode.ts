import { create } from 'zustand'
import { NoToneMapping, type WebGLRenderer } from 'three'
import { renderModeFor, readRendererString, type RenderMode } from './softwareRenderer'

/**
 * Which way the scene draws, shared by the live canvas and the rehearsal
 * comparison canvas (#268). `null` until the first GL context has been asked;
 * until then both canvases take the hardware path, which is today's.
 *
 * "software" is the cheap mode: frames are drawn on demand rather than every
 * vsync, without shadows or post-processing, and ambient motion stands still.
 */
export const useRenderModeStore = create<{ mode: RenderMode | null }>(() => ({ mode: null }))

export const useRenderMode = (): RenderMode | null => useRenderModeStore((s) => s.mode)

/** True only when the current GL context is known to be a software rasterizer. */
export const useSoftwareRendering = (): boolean => useRenderModeStore((s) => s.mode === 'software')

type Frameloop = 'always' | 'demand' | 'never'

/**
 * Ask a freshly created GL context what it runs on and set it up for that.
 * Call from the Canvas's `onCreated`: R3F runs it in a layout effect, after the
 * scene graph exists and before its first animation frame, so no material has
 * compiled and nothing has been drawn yet. Applying the renderer settings here
 * directly — not only through the re-rendered Canvas props that follow — means
 * the very first frame of a software context is already cheap, and no shader
 * compiled against a shadow map that is then switched off.
 */
export function detectRenderMode(state: {
  gl: WebGLRenderer
  frameloop: Frameloop
  setFrameloop(frameloop: Frameloop): void
}): RenderMode {
  const mode = renderModeFor(readRendererString(state.gl.getContext()))
  const { gl } = state
  if (mode === 'software') {
    if (gl.shadowMap.enabled) {
      gl.shadowMap.enabled = false
      gl.shadowMap.needsUpdate = true
    }
    // The composer (absent here) renders without renderer tone mapping; match
    // it so the cheap scene keeps the same colours, minus the effects.
    gl.toneMapping = NoToneMapping
    if (state.frameloop !== 'demand') state.setFrameloop('demand')
  } else {
    // Only does anything when an earlier context answered "software" and this
    // canvas was therefore configured cheap; on the usual path both are no-ops.
    if (!gl.shadowMap.enabled) {
      gl.shadowMap.enabled = true
      gl.shadowMap.needsUpdate = true
    }
    if (state.frameloop !== 'always') state.setFrameloop('always')
  }
  if (useRenderModeStore.getState().mode !== mode) useRenderModeStore.setState({ mode })
  return mode
}
