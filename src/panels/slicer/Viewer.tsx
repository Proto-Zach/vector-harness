// The Vector Slicer 3D view: the print bed, the model before slicing, and the
// sliced toolpath, coloured by feature, up to a chosen layer.

import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { Toolpath } from '../../slicer/gcode.js'

export type Bed = { width: number; depth: number; height: number; origin: [number, number] }
export type ModelMesh = {
  positions: Float32Array
  min: [number, number, number]
  max: [number, number, number]
}

// Colours close to OrcaSlicer's feature legend, so the preview reads the same.
export const FEATURE_COLORS: Record<string, string> = {
  'Outer wall': '#ff7d38',
  'Inner wall': '#ffe74b',
  'Overhang wall': '#3d55ff',
  'Sparse infill': '#b03029',
  'Internal solid infill': '#9a4fd8',
  'Top surface': '#f04848',
  'Bottom surface': '#6f8ab0',
  Ironing: '#ff9e9e',
  Bridge: '#4d80ba',
  'Internal Bridge': '#5b9bd5',
  'Gap infill': '#ffffff',
  Skirt: '#00876e',
  Brim: '#00876e',
  Support: '#00ff00',
  'Support interface': '#80ff80',
  'Support transition': '#60c060',
  'Prime tower': '#b3b3b3',
  Custom: '#5ec9c9',
}
const FALLBACK = '#9aa4b2'
export function featureColor(name: string) {
  return FEATURE_COLORS[name] || FALLBACK
}

type Props = {
  bed: Bed
  mesh?: ModelMesh
  toolpath?: Toolpath
  // Show layers 0..layer (inclusive). Ignored without a toolpath.
  layer: number
  hidden: Set<string>
  // Receives a function that renders the view and returns it as a PNG data URL.
  capture?: { current?: () => string }
}

export function Viewer({ bed, mesh, toolpath, layer, hidden, capture }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const three = useRef<{
    renderer: THREE.WebGLRenderer
    scene: THREE.Scene
    camera: THREE.PerspectiveCamera
    controls: OrbitControls
    bed: THREE.Group
    model: THREE.Group
    paths: THREE.Group
    render: () => void
  }>(undefined)

  // One renderer per panel, kept for its lifetime.
  useEffect(() => {
    const el = host.current!
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true })
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.setClearColor(0x1b1d21)
    el.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(40, 1, 1, 10000)
    camera.up.set(0, 0, 1)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = false
    scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 2.2))
    const sun = new THREE.DirectionalLight(0xffffff, 1.6)
    sun.position.set(1, -1.5, 2)
    scene.add(sun)
    const groups = { bed: new THREE.Group(), model: new THREE.Group(), paths: new THREE.Group() }
    scene.add(groups.bed, groups.model, groups.paths)
    // The panel can pop out into its own window, which moves this element to
    // another document. Frames, resizes and observers follow the element's
    // current window.
    let win: Window = el.ownerDocument.defaultView || window
    let frame = 0
    const render = () => {
      if (frame) return
      frame = win.requestAnimationFrame(() => {
        frame = 0
        renderer.render(scene, camera)
      })
    }
    controls.addEventListener('change', render)
    const resize = () => {
      const w = Math.max(1, el.clientWidth)
      const h = Math.max(1, el.clientHeight)
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      render()
    }
    let observer = new (win as typeof window).ResizeObserver(resize)
    observer.observe(el)
    const follow = setInterval(() => {
      const now = el.ownerDocument.defaultView
      if (!now || now === win) return
      win.cancelAnimationFrame(frame)
      frame = 0
      observer.disconnect()
      win = now
      observer = new (win as typeof window).ResizeObserver(resize)
      observer.observe(el)
      resize()
    }, 500)
    if (capture)
      capture.current = () => {
        renderer.render(scene, camera)
        return renderer.domElement.toDataURL('image/png')
      }
    three.current = { renderer, scene, camera, controls, ...groups, render }
    resize()
    return () => {
      clearInterval(follow)
      observer.disconnect()
      win.cancelAnimationFrame(frame)
      if (capture) capture.current = undefined
      controls.dispose()
      scene.traverse((o) => {
        const any = o as THREE.Mesh
        any.geometry?.dispose()
        const m = any.material
        if (Array.isArray(m)) m.forEach((x) => x.dispose())
        else m?.dispose()
      })
      renderer.dispose()
      renderer.domElement.remove()
      three.current = undefined
    }
  }, [])

  // Bed plate, grid and camera framing.
  useEffect(() => {
    const t = three.current
    if (!t) return
    clear(t.bed)
    const { width, depth, origin } = bed
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(width, depth),
      new THREE.MeshStandardMaterial({ color: 0x2a2e35, roughness: 0.95 }),
    )
    plate.position.set(origin[0] + width / 2, origin[1] + depth / 2, -0.05)
    t.bed.add(plate)
    const pts: number[] = []
    const step = width > 400 || depth > 400 ? 50 : 10
    for (let x = 0; x <= width + 1e-6; x += step) pts.push(x, 0, 0, x, depth, 0)
    for (let y = 0; y <= depth + 1e-6; y += step) pts.push(0, y, 0, width, y, 0)
    const grid = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)),
      new THREE.LineBasicMaterial({ color: 0x3c424c }),
    )
    grid.position.set(origin[0], origin[1], 0)
    t.bed.add(grid)
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(width, depth, 0.01)),
      new THREE.LineBasicMaterial({ color: 0x6b7480 }),
    )
    edge.position.set(origin[0] + width / 2, origin[1] + depth / 2, 0)
    t.bed.add(edge)
    const cx = origin[0] + width / 2
    const cy = origin[1] + depth / 2
    const span = Math.max(width, depth)
    t.camera.position.set(cx, cy - span * 1.25, span * 0.95)
    t.controls.target.set(cx, cy, Math.min(bed.height, span) * 0.12)
    t.controls.update()
    t.render()
  }, [bed.width, bed.depth, bed.origin[0], bed.origin[1], bed.height])

  // The model, centred on the bed and resting on it (Orca arranges it the same way).
  useEffect(() => {
    const t = three.current
    if (!t) return
    clear(t.model)
    if (mesh && !toolpath) {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
      g.computeVertexNormals()
      const m = new THREE.Mesh(
        g,
        new THREE.MeshStandardMaterial({
          color: 0x4f9dff,
          roughness: 0.55,
          metalness: 0.05,
          flatShading: true,
        }),
      )
      const cx = (mesh.min[0] + mesh.max[0]) / 2
      const cy = (mesh.min[1] + mesh.max[1]) / 2
      m.position.set(bed.origin[0] + bed.width / 2 - cx, bed.origin[1] + bed.depth / 2 - cy, -mesh.min[2])
      t.model.add(m)
    }
    t.render()
  }, [mesh, toolpath, bed.width, bed.depth, bed.origin[0], bed.origin[1]])

  // Frame the part when a model loads, so small parts are not lost on a big bed.
  useEffect(() => {
    const t = three.current
    if (!t || !mesh) return
    const size = Math.max(mesh.max[0] - mesh.min[0], mesh.max[1] - mesh.min[1], mesh.max[2] - mesh.min[2])
    const span = Math.min(Math.max(bed.width, bed.depth), Math.max(60, size * 2.4))
    const cx = bed.origin[0] + bed.width / 2
    const cy = bed.origin[1] + bed.depth / 2
    const h = mesh.max[2] - mesh.min[2]
    t.controls.target.set(cx, cy, h * 0.35)
    t.camera.position.set(cx, cy - span * 1.2, h * 0.35 + span * 0.9)
    t.controls.update()
    t.render()
  }, [mesh, bed.width, bed.depth, bed.origin[0], bed.origin[1]])

  // Toolpath lines, rebuilt when the toolpath or hidden features change.
  useEffect(() => {
    const t = three.current
    if (!t) return
    clear(t.paths)
    if (toolpath && toolpath.stats.segments) {
      const n = toolpath.types.length
      const colors = new Float32Array(n * 6)
      const palette = toolpath.typeNames.map((name) => new THREE.Color(featureColor(name)))
      const visible = toolpath.typeNames.map((name) => !hidden.has(name))
      let kept = 0
      const positions = new Float32Array(n * 6)
      // Keep the segment order so a layer is a prefix of the buffer.
      const layerEnds: number[] = []
      let nextLayer = 1
      for (let i = 0; i < n; i++) {
        while (nextLayer < toolpath.layers.length && toolpath.layers[nextLayer].start === i) {
          layerEnds.push(kept)
          nextLayer++
        }
        const ty = toolpath.types[i]
        if (!visible[ty]) continue
        positions.set(toolpath.positions.subarray(i * 6, i * 6 + 6), kept * 6)
        const c = palette[ty]
        colors.set([c.r, c.g, c.b, c.r, c.g, c.b], kept * 6)
        kept++
      }
      while (layerEnds.length < toolpath.layers.length) layerEnds.push(kept)
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, kept * 6), 3))
      g.setAttribute('color', new THREE.BufferAttribute(colors.subarray(0, kept * 6), 3))
      const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true }))
      lines.userData.layerEnds = layerEnds
      t.paths.add(lines)
    }
    t.render()
  }, [toolpath, hidden])

  // Layer slider: draw a prefix of the buffer.
  useEffect(() => {
    const t = three.current
    const lines = t?.paths.children[0] as THREE.LineSegments | undefined
    if (!t || !lines) return
    const ends: number[] = lines.userData.layerEnds
    const upto = ends[Math.max(0, Math.min(layer, ends.length - 1))] ?? 0
    lines.geometry.setDrawRange(0, upto * 2)
    t.render()
  }, [layer, toolpath, hidden])

  return <div className="vs-viewer" ref={host} />
}

function clear(g: THREE.Group) {
  for (const child of [...g.children]) {
    g.remove(child)
    child.traverse((o) => {
      const any = o as THREE.Mesh
      any.geometry?.dispose()
      const m = any.material
      if (Array.isArray(m)) m.forEach((x) => x.dispose())
      else m?.dispose()
    })
  }
}
