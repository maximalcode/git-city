import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
  BoxGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  InstancedMesh,
  Object3D,
  type BufferGeometry
} from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { CityModel, Targets } from './cityData'
import { useStore } from '../store'
import { getTheme } from './themes'
import {
  layoutRoofClutter,
  startHeights,
  type ClutterItem,
  type ClutterKind,
  type LayerState
} from './roofGear'

/**
 * Rooftop clutter — AC units, water tanks, antennas — the "silhouette noise"
 * real skylines have. Placed deterministically per building (hash of its plot),
 * only on buildings tall and wide enough, and animated to ride the same
 * height-lerp as the buildings so gear never floats above a rising tower.
 */

const dummy = new Object3D()
const colorScratch = new Color()

let acGeo: BufferGeometry | null = null
let tankGeo: BufferGeometry | null = null
let antennaGeo: BufferGeometry | null = null

/** module-cached geometries (shared; never disposed by consumers) */
function geometryFor(kind: ClutterKind): BufferGeometry {
  if (kind === 'ac') {
    if (!acGeo) {
      const body = new BoxGeometry(0.72, 0.34, 0.55)
      body.translate(0, 0.17, 0)
      const fan = new CylinderGeometry(0.19, 0.19, 0.06, 10)
      fan.translate(0, 0.37, 0)
      acGeo = mergeGeometries([body.toNonIndexed(), fan.toNonIndexed()])!
      body.dispose()
      fan.dispose()
    }
    return acGeo
  }
  if (kind === 'tank') {
    if (!tankGeo) {
      const legs = new BoxGeometry(0.5, 0.28, 0.5)
      legs.translate(0, 0.14, 0)
      const drum = new CylinderGeometry(0.34, 0.34, 0.72, 10)
      drum.translate(0, 0.64, 0)
      const cap = new ConeGeometry(0.36, 0.22, 10)
      cap.translate(0, 1.11, 0)
      tankGeo = mergeGeometries([legs.toNonIndexed(), drum.toNonIndexed(), cap.toNonIndexed()])!
      legs.dispose()
      drum.dispose()
      cap.dispose()
    }
    return tankGeo
  }
  if (!antennaGeo) {
    const mast = new CylinderGeometry(0.025, 0.045, 1.5, 5)
    mast.translate(0, 0.75, 0)
    const cross = new BoxGeometry(0.34, 0.03, 0.03)
    cross.translate(0, 1.18, 0)
    antennaGeo = mergeGeometries([mast.toNonIndexed(), cross.toNonIndexed()])!
    mast.dispose()
    cross.dispose()
  }
  return antennaGeo
}

const KIND_COLOR: Record<ClutterKind, string> = {
  ac: '#8f96a3',
  tank: '#8a7360',
  antenna: '#5d6470'
}

/**
 * Animation memory the layers share, so a rebuilt (or remounted) layer resumes
 * from where its gear stands. Fresh per model, as Buildings restarts per model.
 */
interface Memory {
  layers: Partial<Record<ClutterKind, LayerState>>
  /** target heights of the previous `targets`, for gear on a newly qualifying roof */
  lastHeights: Float32Array | null
}

export default function RoofClutter({
  model,
  targets
}: {
  model: CityModel
  targets: Targets
}): React.JSX.Element {
  const theme = getTheme(useStore((s) => s.themeId))

  // deterministic layout: which buildings get what, where on the roof
  const items = useMemo(
    () => layoutRoofClutter(model.layout.plots, targets.heights),
    [model, targets]
  )

  const memory = useMemo<Memory>(
    () => ({ layers: {}, lastHeights: null }),
    // a new model starts the animation memory afresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model]
  )
  useEffect(() => {
    memory.lastHeights = targets.heights
  }, [memory, targets])

  return (
    <group>
      {(Object.keys(items) as ClutterKind[]).map((kind) =>
        items[kind].length > 0 ? (
          <ClutterLayer
            key={`${kind}:${items[kind].length}`}
            kind={kind}
            items={items[kind]}
            targets={targets}
            memory={memory}
            lerpSpeed={theme.lerpSpeed}
          />
        ) : null
      )}
    </group>
  )
}

function ClutterLayer({
  kind,
  items,
  targets,
  memory,
  lerpSpeed
}: {
  kind: ClutterKind
  items: ClutterItem[]
  targets: Targets
  memory: Memory
  lerpSpeed: number
}): React.JSX.Element {
  const meshRef = useRef<InstancedMesh>(null!)
  const geometry = geometryFor(kind)
  const base = useMemo(() => new Color(KIND_COLOR[kind]), [kind])
  const invalidate = useThree((s) => s.invalidate)

  // mirror the buildings' height lerp so gear rides the roof up; a rebuilt
  // layer starts from where its gear stands, not from the ground (#209)
  const anim = useMemo(
    () => ({
      heights: startHeights(
        items,
        memory.layers[kind],
        Object.values(memory.layers),
        (b) => memory.lastHeights?.[b] ?? 0
      ),
      settled: false
    }),
    [items, kind, memory]
  )
  useEffect(() => {
    const own: LayerState = { items, heights: anim.heights }
    memory.layers[kind] = own
    return () => {
      if (memory.layers[kind] === own) delete memory.layers[kind]
    }
  }, [memory, kind, items, anim])
  useEffect(() => {
    anim.settled = false
    invalidate()
  }, [targets, anim, invalidate])

  useFrame((_, dt) => {
    if (anim.settled) return
    const mesh = meshRef.current
    if (!mesh) return
    // rides the buildings' tween: keep a demand loop drawing until it settles
    invalidate()
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * lerpSpeed)
    let maxDelta = 0
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const th = targets.heights[it.building]
      const ch = anim.heights[i]
      const nh = ch + (th - ch) * k
      anim.heights[i] = nh
      const d = Math.abs(th - nh)
      if (d > maxDelta) maxDelta = d
      dummy.position.set(it.x, nh, it.z)
      dummy.scale.setScalar(it.scale)
      dummy.rotation.set(0, it.rot, 0)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
    }
    mesh.instanceMatrix.needsUpdate = true
    if (maxDelta < 0.002) anim.settled = true
  })

  // per-instance shade variation, set once
  useEffect(() => {
    const mesh = meshRef.current
    if (!mesh) return
    for (let i = 0; i < items.length; i++) {
      mesh.setColorAt(i, colorScratch.copy(base).multiplyScalar(items[i].shade))
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }, [items, base])

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, items.length]}
      geometry={geometry}
      castShadow
      frustumCulled={false}
    >
      <meshStandardMaterial roughness={0.75} metalness={0.35} />
    </instancedMesh>
  )
}
