import { describe, expect, it } from 'vitest'
import { layoutRoofClutter, startHeights, type ClutterItem, type LayerState } from './roofGear'

/** a row of square 4x4 plots */
const plots = Array.from({ length: 12 }, (_, i) => ({ rect: { x: i * 5, y: 0, w: 4, h: 4 } }))

function heights(values: number[]): Float32Array {
  return Float32Array.from(values)
}

const tall = heights(plots.map((_, i) => 14 + i))

/** a layer as it stands mid-animation: every item at `at(item)` */
function layer(items: ClutterItem[], at: (it: ClutterItem) => number): LayerState {
  return { items, heights: Float32Array.from(items.map(at)) }
}

describe('layoutRoofClutter', () => {
  it('gives every qualifying building AC units and nothing to short ones', () => {
    const h = heights(plots.map((_, i) => (i % 2 ? 3 : 20)))
    const out = layoutRoofClutter(plots, h)
    const withGear = new Set(out.ac.map((it) => it.building))
    expect([...withGear].sort((a, b) => a - b)).toEqual([0, 2, 4, 6, 8, 10])
    for (const kind of ['tank', 'antenna'] as const) {
      for (const it of out[kind]) expect(withGear.has(it.building)).toBe(true)
    }
  })

  it('leaves the same layout for the same heights', () => {
    expect(layoutRoofClutter(plots, tall)).toEqual(layoutRoofClutter(plots, new Float32Array(tall)))
  })

  it("does not move a building's gear when another building gains or loses gear", () => {
    const before = layoutRoofClutter(plots, tall)
    const shrunk = new Float32Array(tall)
    shrunk[0] = 2 // building 0 drops below the gear threshold
    shrunk[3] = 2
    const after = layoutRoofClutter(plots, shrunk)
    for (const kind of ['ac', 'tank', 'antenna'] as const) {
      const kept = before[kind].filter((it) => it.building !== 0 && it.building !== 3)
      expect(after[kind]).toEqual(kept)
    }
  })

  it('numbers items within a building per kind', () => {
    const out = layoutRoofClutter(plots, tall)
    for (const kind of ['ac', 'tank', 'antenna'] as const) {
      const seen = new Map<number, number>()
      for (const it of out[kind]) {
        const n = seen.get(it.building) ?? 0
        expect(it.slot).toBe(n)
        seen.set(it.building, n + 1)
      }
    }
  })
})

describe('startHeights', () => {
  const items = layoutRoofClutter(plots, tall)

  it('keeps every item where it is when the items are unchanged', () => {
    const prev = layer(items.ac, (it) => 3 + it.building * 0.5 + it.slot * 0.01)
    const start = startHeights(items.ac, prev, [prev], () => 0)
    expect(Array.from(start)).toEqual(Array.from(prev.heights))
  })

  it('carries heights by building and slot when other items come and go', () => {
    const prev = layer(items.ac, (it) => 10 + it.building)
    const shrunk = new Float32Array(tall)
    shrunk[1] = 2
    const next = layoutRoofClutter(plots, shrunk).ac
    expect(next.length).toBeLessThan(items.ac.length)
    const start = startHeights(next, prev, [prev], () => 0)
    next.forEach((it, i) => expect(start[i]).toBeCloseTo(10 + it.building))
  })

  it("starts new gear on a building at that building's other gear", () => {
    const acs = layer(items.ac, (it) => 20 + it.building)
    const fresh: ClutterItem[] = [{ building: 4, slot: 0, x: 0, z: 0, scale: 1, rot: 0, shade: 1 }]
    const start = startHeights(fresh, undefined, [acs], () => 0)
    expect(start[0]).toBeCloseTo(24)
  })

  it('starts gear on a newly qualifying building at the fallback, not the ground', () => {
    const fresh: ClutterItem[] = [{ building: 7, slot: 0, x: 0, z: 0, scale: 1, rot: 0, shade: 1 }]
    const start = startHeights(fresh, undefined, [], (b) => (b === 7 ? 6.5 : 0))
    expect(start[0]).toBeCloseTo(6.5)
  })

  it('starts at the ground with no history (first load builds in)', () => {
    const start = startHeights(items.ac, undefined, [], () => 0)
    expect(start.length).toBe(items.ac.length)
    expect(Array.from(start).every((h) => h === 0)).toBe(true)
  })
})
