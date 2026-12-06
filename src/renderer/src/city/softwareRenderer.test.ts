import { describe, expect, it } from 'vitest'
import {
  isSoftwareRenderer,
  readRendererString,
  renderModeFor,
  type RendererInfoSource
} from './softwareRenderer'

describe('isSoftwareRenderer', () => {
  it.each([
    // WARP, Electron 45 on the GPU-less windows-latest runner (#268)
    'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    // SwiftShader, Electron 35
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'Google SwiftShader',
    // Linux without a GPU (xvfb, VMs)
    'llvmpipe (LLVM 15.0.7, 256 bits)',
    'ANGLE (Mesa, llvmpipe (LLVM 15.0.7 256 bits), OpenGL 4.5)',
    'softpipe',
    'ANGLE (Mesa, lavapipe (LLVM 17.0.6, 256 bits), Vulkan 1.3)',
    'Software Rasterizer',
    'Mesa OffScreen',
    'GDI Generic'
  ])('treats %s as software', (renderer) => {
    expect(isSoftwareRenderer(renderer)).toBe(true)
    expect(renderModeFor(renderer)).toBe('software')
  })

  it.each([
    'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
    'Apple M1 Pro',
    // virtualised macOS on Apple silicon (e.g. hosted macOS runners): a
    // paravirtualised Metal device backed by the host GPU, not a CPU rasterizer
    'ANGLE (Apple, ANGLE Metal Renderer: Apple Paravirtual device, Unspecified Version)',
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (AMD, AMD Radeon RX 6700 XT (0x000073DF) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Intel, Mesa Intel(R) Xe Graphics (TGL GT2), OpenGL 4.6)',
    'Mesa DRI Intel(R) HD Graphics 520 (SKL GT2)',
    'AMD Radeon Pro 5500M OpenGL Engine',
    'WebKit WebGL'
  ])('treats %s as hardware', (renderer) => {
    expect(isSoftwareRenderer(renderer)).toBe(false)
    expect(renderModeFor(renderer)).toBe('hardware')
  })

  it('keeps the hardware path when the renderer is unknown', () => {
    expect(isSoftwareRenderer('')).toBe(false)
    expect(isSoftwareRenderer(null)).toBe(false)
    expect(isSoftwareRenderer(undefined)).toBe(false)
    expect(renderModeFor('')).toBe('hardware')
  })
})

const RENDERER = 0x1f01
const UNMASKED = 0x9246

const fakeGl = (opts: {
  extension: boolean
  unmasked?: unknown
  renderer?: unknown
  throws?: boolean
}): RendererInfoSource => ({
  RENDERER,
  getExtension: (name) => (opts.extension && name === 'WEBGL_debug_renderer_info' ? {} : null),
  getParameter: (pname) => {
    if (opts.throws) throw new Error('context lost')
    if (pname === UNMASKED) return opts.unmasked
    if (pname === RENDERER) return opts.renderer
    return null
  }
})

describe('readRendererString', () => {
  it('prefers the unmasked renderer from WEBGL_debug_renderer_info', () => {
    expect(
      readRendererString(
        fakeGl({ extension: true, unmasked: 'llvmpipe (LLVM 15)', renderer: 'WebKit WebGL' })
      )
    ).toBe('llvmpipe (LLVM 15)')
  })

  it('falls back to RENDERER without the extension', () => {
    expect(readRendererString(fakeGl({ extension: false, renderer: 'Google SwiftShader' }))).toBe(
      'Google SwiftShader'
    )
  })

  it('falls back to RENDERER when the unmasked value is empty', () => {
    expect(
      readRendererString(fakeGl({ extension: true, unmasked: '', renderer: 'Apple M2' }))
    ).toBe('Apple M2')
  })

  it('returns an empty string when nothing can be read', () => {
    expect(readRendererString(fakeGl({ extension: false, renderer: null }))).toBe('')
    expect(readRendererString(fakeGl({ extension: true, throws: true }))).toBe('')
  })
})
