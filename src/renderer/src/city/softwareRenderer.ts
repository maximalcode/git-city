/**
 * Is WebGL running on a software rasterizer? (#268)
 *
 * Without usable GPU acceleration (CI runners, VMs, Remote Desktop, blocklisted
 * drivers) Chromium falls back to a CPU rasterizer: SwiftShader, or WARP — the
 * "Microsoft Basic Render Driver" — on Windows from Electron 45, and Mesa's
 * llvmpipe/softpipe on Linux. Drawing the scene continuously there takes the
 * whole CPU and starves every git process the app spawns, so the scene switches
 * to a cheap mode. Everything else, including an unknown or empty string, counts
 * as hardware: that keeps today's behaviour where the answer is unclear.
 *
 * Pure apart from the thin reader at the bottom; no three.js imports.
 */

export type RenderMode = 'software' | 'hardware'

/**
 * Substrings that only ever appear in software renderer strings. Matched
 * case-insensitively against the whole string, so they work both on the raw
 * driver name (`llvmpipe (LLVM 15.0.7, 256 bits)`) and wrapped in ANGLE's
 * `ANGLE (vendor, renderer, backend)` form.
 */
const SOFTWARE_MARKERS = [
  'swiftshader', // Chromium's own CPU fallback (ANGLE on Vulkan/SwiftShader)
  'basic render driver', // WARP: "Microsoft Basic Render Driver"
  'llvmpipe', // Mesa
  'softpipe', // Mesa
  'lavapipe', // Mesa's Vulkan CPU driver
  'software rasterizer', // Mesa/X11 and Chromium's generic name
  'software renderer',
  'mesa offscreen', // OSMesa
  'gdi generic' // Windows' built-in OpenGL 1.1 renderer
]

export function isSoftwareRenderer(renderer: string | null | undefined): boolean {
  if (!renderer) return false
  const text = renderer.toLowerCase()
  return SOFTWARE_MARKERS.some((marker) => text.includes(marker))
}

export function renderModeFor(renderer: string | null | undefined): RenderMode {
  return isSoftwareRenderer(renderer) ? 'software' : 'hardware'
}

/** The slice of a WebGL context the reader needs; a fake satisfies it in tests. */
export interface RendererInfoSource {
  readonly RENDERER: number
  getExtension(name: string): unknown
  getParameter(pname: number): unknown
}

/** `WEBGL_debug_renderer_info.UNMASKED_RENDERER_WEBGL` */
const UNMASKED_RENDERER_WEBGL = 0x9246

/**
 * The renderer string of a live context: the unmasked one when the debug
 * extension is exposed (Electron does), otherwise `RENDERER` — which current
 * Chromium also fills with the real renderer. Never throws; '' when unknown.
 */
export function readRendererString(gl: RendererInfoSource): string {
  try {
    if (gl.getExtension('WEBGL_debug_renderer_info')) {
      const unmasked = gl.getParameter(UNMASKED_RENDERER_WEBGL)
      if (typeof unmasked === 'string' && unmasked) return unmasked
    }
    const masked = gl.getParameter(gl.RENDERER)
    return typeof masked === 'string' ? masked : ''
  } catch {
    return ''
  }
}
