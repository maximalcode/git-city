/**
 * Pure roof-gear logic for RoofClutter.tsx: which buildings carry which gear,
 * where it sits on the roof, and where each item starts animating from when
 * the layout is rebuilt. No three.js here.
 */

export type ClutterKind = 'ac' | 'tank' | 'antenna'

export interface ClutterItem {
  /** plot index of the building the item stands on */
  building: number
  /** ordinal of this item among its building's items of the same kind */
  slot: number
  x: number
  z: number
  scale: number
  rot: number
  shade: number
}

/** one layer's items and their animated heights, index-aligned */
export interface LayerState {
  items: readonly ClutterItem[]
  heights: Float32Array
}

/** buildings shorter than this get no roof gear */
const MIN_H = 7
/** min footprint side for any clutter */
const MIN_SIDE = 1.2

function pseudo(i: number): number {
  const s = Math.sin(i * 12.9898) * 43758.5453
  return s - Math.floor(s)
}

/**
 * Deterministic layout: every item depends only on its own building's plot,
 * seed and height, so gear never moves because a different building gained
 * or lost gear.
 */
export function layoutRoofClutter(
  plots: readonly { rect: { x: number; y: number; w: number; h: number } }[],
  heights: ArrayLike<number>
): Record<ClutterKind, ClutterItem[]> {
  const out: Record<ClutterKind, ClutterItem[]> = { ac: [], tank: [], antenna: [] }
  for (let i = 0; i < plots.length; i++) {
    const h = heights[i]
    const { rect } = plots[i]
    const side = Math.min(rect.w, rect.h)
    if (h < MIN_H || side < MIN_SIDE) continue
    const seed = i * 7 + 3
    const s = Math.min(1, side * 0.42) // gear shrinks on narrow roofs
    const inset = 0.28 * s + 0.12
    // AC units placed on this roof so far; varies the position seed
    let placed = 0
    const px = (): number => rect.x + inset + pseudo(seed + placed * 13 + 1) * (rect.w - 2 * inset)
    const pz = (): number => rect.y + inset + pseudo(seed + placed * 17 + 2) * (rect.h - 2 * inset)
    // every qualifying roof gets 1-2 AC units
    const nAc = 1 + (pseudo(seed) > 0.55 ? 1 : 0)
    for (let a = 0; a < nAc; a++) {
      out.ac.push({
        building: i,
        slot: a,
        x: px(),
        z: pz(),
        scale: s * (0.8 + pseudo(seed + a) * 0.4),
        rot: Math.floor(pseudo(seed + a + 5) * 4) * (Math.PI / 2),
        shade: 0.85 + pseudo(seed + a + 9) * 0.3
      })
      placed++
    }
    // big + tall roofs sometimes carry a water tank
    if (h > 12 && side > 2 && pseudo(seed + 31) > 0.55) {
      out.tank.push({
        building: i,
        slot: 0,
        x: px(),
        z: pz(),
        scale: s,
        rot: pseudo(seed + 37) * Math.PI,
        shade: 0.9 + pseudo(seed + 41) * 0.2
      })
    }
    // tall towers get an antenna
    if (h > 10 && pseudo(seed + 51) > 0.35) {
      out.antenna.push({
        building: i,
        slot: 0,
        x: px(),
        z: pz(),
        scale: s * (0.9 + pseudo(seed + 53) * 0.6),
        rot: 0,
        shade: 1
      })
    }
  }
  return out
}

/**
 * Starting heights for a rebuilt layer, so a rebuild resumes the animation
 * instead of restarting it. Each new item takes, in order:
 *   1. the animated height of the same item (kind + building + slot) in `same`,
 *   2. the animated height of any gear already on its building in `all`,
 *   3. `fallback(building)`, e.g. the building's previous target height.
 * With no history everything starts at 0, so the city builds in on load.
 */
export function startHeights(
  next: readonly ClutterItem[],
  same: LayerState | undefined,
  all: readonly (LayerState | undefined)[],
  fallback: (building: number) => number
): Float32Array {
  const out = new Float32Array(next.length)
  if (next.length === 0) return out
  const exact = new Map<string, number>()
  if (same) {
    same.items.forEach((it, i) => exact.set(`${it.building}:${it.slot}`, same.heights[i]))
  }
  const roof = new Map<number, number>()
  for (const layer of all) {
    layer?.items.forEach((it, i) => {
      if (!roof.has(it.building)) roof.set(it.building, layer.heights[i])
    })
  }
  next.forEach((it, i) => {
    out[i] =
      exact.get(`${it.building}:${it.slot}`) ?? roof.get(it.building) ?? fallback(it.building)
  })
  return out
}
