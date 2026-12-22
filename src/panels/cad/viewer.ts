// The CAD panel's 3D viewport: three.js with Z up like Fusion 360, renders on
// demand (no animation loop), black edge outlines over shaded faces. People
// click faces, edges, corners and bodies; agents' highlights, pinned notes and
// proposed changes (green added, red removed) are drawn over the part.

import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import type { EdgeInfo, FaceInfo } from '../../cad/names.js'
import type { Vec } from '../../cad/selectors.js'

type Range = { start: number; count: number }
export type WireMesh = {
  id: string
  vertices: string
  normals: string
  triangles: string
  edges: string
  faces: Range[]
  faceInfo: (FaceInfo & { nth?: number })[]
  edgeParts: Range[]
  edgeInfo: (EdgeInfo & { nth?: number })[]
  color?: string
}
export type WireGhost = { vertices: string; normals: string; triangles: string }
// index points into faceInfo or edgeInfo of the body.
export type Pick = { body: string; kind: 'face' | 'edge' | 'vertex' | 'body'; index: number; point?: Vec }
export type Filter = 'auto' | 'face' | 'edge' | 'vertex' | 'body'
export type ViewPreset = 'iso' | 'top' | 'bottom' | 'front' | 'back' | 'right' | 'left'
export type Section = { axis: 'X' | 'Y' | 'Z'; at: number; flip: boolean }
// An arrow that drags one length.
export type Handle = { id: string; at: Vec; dir: Vec; color?: number }
export type Pin = { id: string; at: Vec; label: string; title: string; kind: 'note' | 'agent' | 'size' }

const presets: Record<ViewPreset, Vec> = {
  iso: [1, -1, 0.8],
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [0, -1, 0],
  back: [0, 1, 0],
  right: [1, 0, 0],
  left: [-1, 0, 0],
}
const axisIndex = { X: 0, Y: 1, Z: 2 }
// Scene colors. Materials cannot read CSS variables, so they live here.
const colors = {
  background: 0x1c1d1f,
  body: 0xa9b4c2,
  cut: 0xd98a4e,
  line: 0x141414,
  select: 0x4f9dff,
  hover: 0x9cc8ff,
  agent: 0xffa94d,
  added: 0x4cc38a,
  removed: 0xf2555a,
}
// Bodies after the first get their own tint, so parts of an assembly read apart.
const tints = [0xa9b4c2, 0xc2b8a3, 0xa3c2b1, 0xb8a9c8, 0xc8a9ac, 0x9fbfcc]

function decode<T extends Float32Array | Uint32Array>(b64: string, Kind: { new (b: ArrayBuffer): T }): T {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Kind(bytes.buffer)
}
// Each edge of a body as a run of points.
export function edgePaths(m: WireMesh): Vec[][] {
  const p = decode(m.edges, Float32Array)
  const at = (k: number): Vec => [p[k * 3], p[k * 3 + 1], p[k * 3 + 2]]
  return m.edgeParts.map(({ start, count }) => {
    const path: Vec[] = []
    for (let k = start; k < start + count; k += 2) path.push(at(k))
    return count ? [...path, at(start + count - 1)] : path
  })
}
type Body = {
  data: WireMesh
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>
  inside: THREE.Mesh
  lines: THREE.LineSegments
  points: Float32Array
  // How far an exploded view moves it.
  offset: THREE.Vector3
}
const v3 = (v: Vec) => new THREE.Vector3(...v)

export class Viewer {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100000)
  private controls: OrbitControls
  private model = new THREE.Group()
  private marks = new THREE.Group()
  private ghosts = new THREE.Group()
  private arrows = new THREE.Group()
  private grid?: THREE.GridHelper
  private axes = new THREE.AxesHelper(10)
  private bodies: Body[] = []
  private explode = 0
  private observer?: ResizeObserver
  // The window the panel is in now. A popped-out panel moves its DOM into
  // another window, which has its own frames, pixel ratio and observers.
  private win: Window = window
  private frame = 0
  private bounds = new THREE.Box3(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 20))
  private lineMaterial = new THREE.LineBasicMaterial({ color: colors.line })
  private planes: THREE.Plane[] = []
  private down?: { x: number; y: number }
  private drag?: { handle: Handle; from: number }
  private hovered?: Pick
  private selected: Pick[] = []
  private pointed: Pick[] = []
  private hidden = new Set<string>()
  private layer: HTMLDivElement
  private pins: { pin: Pin; el: HTMLButtonElement }[] = []
  showEdges = true
  filter: Filter = 'auto'
  onPick?: (p: Pick | undefined, add: boolean) => void
  onHandle?: (id: string, moved: number, done: boolean) => void
  onPin?: (id: string) => void

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    this.renderer.setClearColor(colors.background)
    this.renderer.localClippingEnabled = true
    host.appendChild(this.renderer.domElement)
    this.layer = host.ownerDocument.createElement('div')
    this.layer.className = 'cad-pins'
    host.appendChild(this.layer)
    this.camera.up.set(0, 0, 1)
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404048, 1.6))
    const key = new THREE.DirectionalLight(0xffffff, 1.6)
    key.position.set(0.4, -0.6, 1)
    this.camera.add(key)
    this.scene.add(this.camera, this.model, this.marks, this.ghosts, this.arrows, this.axes)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = false
    this.controls.zoomToCursor = true
    this.controls.addEventListener('change', () => this.render())
    const el = this.renderer.domElement
    // Before OrbitControls, so dragging an arrow does not orbit.
    el.addEventListener('pointerdown', (e) => this.press(e), { capture: true })
    el.addEventListener('pointermove', (e) => this.move(e))
    el.addEventListener('pointerup', (e) => this.release(e))
    el.addEventListener('pointerleave', () => this.hover(undefined))
    this.adopt()
    this.setGrid()
    this.view('iso')
  }

  // Follows the panel into whichever window holds it.
  private adopt() {
    const win = this.host.ownerDocument.defaultView ?? window
    if (this.observer && win === this.win) return
    this.observer?.disconnect()
    this.win.cancelAnimationFrame(this.frame)
    this.win = win
    this.renderer.setPixelRatio(win.devicePixelRatio)
    this.observer = new win.ResizeObserver(() => this.resize())
    this.observer.observe(this.host)
    this.resize()
  }
  private resize() {
    const w = Math.max(1, this.host.clientWidth)
    const h = Math.max(1, this.host.clientHeight)
    this.renderer.setSize(w, h)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.render()
  }
  render() {
    this.adopt()
    this.win.cancelAnimationFrame(this.frame)
    this.frame = this.win.requestAnimationFrame(() => this.draw())
  }
  private draw() {
    this.scaleArrows()
    this.renderer.render(this.scene, this.camera)
    this.placePins()
  }

  private setGrid() {
    if (this.grid) (this.scene.remove(this.grid), this.grid.dispose())
    const size = this.bounds.getSize(new THREE.Vector3())
    const span = Math.max(size.x, size.y, 20) * 2
    const step = Math.pow(10, Math.floor(Math.log10(span / 10)))
    const cells = Math.ceil(span / step / 2) * 2
    this.grid = new THREE.GridHelper(cells * step, cells, 0x4a4d52, 0x2c2e31)
    this.grid.rotation.x = Math.PI / 2
    this.scene.add(this.grid)
    this.axes.scale.setScalar(Math.max(size.x, size.y, size.z, 10) * 0.25)
  }

  // ---- The part

  private clear(group: THREE.Group) {
    for (const c of [...group.children]) {
      group.remove(c)
      c.traverse((o) => {
        const m = o as THREE.Mesh
        // Overlays share the body's vertex buffers; disposing a geometry only
        // frees what this renderer uploaded for it.
        m.geometry?.dispose()
        const materials = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : []
        for (const x of materials) if (x !== this.lineMaterial) x.dispose()
      })
    }
  }
  setMeshes(meshes: WireMesh[]) {
    const first = !this.bodies.length
    this.clear(this.model)
    this.bodies = meshes.map((m, k) => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(decode(m.vertices, Float32Array), 3))
      g.setAttribute('normal', new THREE.BufferAttribute(decode(m.normals, Float32Array), 3))
      g.setIndex(new THREE.BufferAttribute(decode(m.triangles, Uint32Array), 1))
      const mesh = new THREE.Mesh(
        g,
        new THREE.MeshStandardMaterial({
          color: m.color ? new THREE.Color(m.color) : tints[k % tints.length],
          metalness: 0.05,
          roughness: 0.55,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
          clippingPlanes: this.planes,
        }),
      )
      // The inside, seen only where a section cuts the body: a flat colour
      // reads as the cut face.
      const inside = new THREE.Mesh(
        g,
        new THREE.MeshBasicMaterial({ color: colors.cut, side: THREE.BackSide, clippingPlanes: this.planes }),
      )
      const points = decode(m.edges, Float32Array)
      const lg = new THREE.BufferGeometry()
      lg.setAttribute('position', new THREE.BufferAttribute(points, 3))
      const lines = new THREE.LineSegments(lg, this.lineMaterial)
      this.model.add(mesh, inside, lines)
      return { data: m, mesh, inside, lines, points, offset: new THREE.Vector3() }
    })
    this.showBodies()
    const box = new THREE.Box3()
    for (const b of this.bodies) box.expandByObject(b.mesh)
    if (!box.isEmpty()) this.bounds = box
    this.spread()
    this.setGrid()
    this.hovered = undefined
    this.selected = []
    this.pointed = []
    this.paint()
    if (first && meshes.length) this.view('iso')
    this.render()
  }
  private showBodies() {
    for (const b of this.bodies) {
      const on = !this.hidden.has(b.data.id)
      b.mesh.visible = on
      b.inside.visible = on && this.planes.length > 0
      b.lines.visible = on && this.showEdges
    }
  }
  setHidden(ids: Iterable<string>) {
    this.hidden = new Set(ids)
    this.showBodies()
    this.paint()
  }
  // Moves bodies apart from the middle of the assembly, to see inside. Only
  // the view changes: 0 is assembled, 1 twice as far out.
  setExplode(by: number) {
    this.explode = by
    this.spread()
    this.paint()
  }
  private spread() {
    const middle = this.bounds.getCenter(new THREE.Vector3())
    const size = this.bounds.getSize(new THREE.Vector3()).length()
    for (const b of this.bodies) {
      const g = b.mesh.geometry
      if (!g.boundingBox) g.computeBoundingBox()
      const out = g.boundingBox!.getCenter(new THREE.Vector3()).sub(middle)
      // Parts stacked on the same centre still come apart, upward.
      if (out.length() < size * 0.02) out.set(0, 0, size * 0.02 * (this.bodies.indexOf(b) + 1))
      b.offset.copy(out).multiplyScalar(this.explode * 1.5)
      for (const o of [b.mesh, b.inside, b.lines]) {
        o.position.copy(b.offset)
        o.updateMatrixWorld()
      }
    }
  }
  setEdges(on: boolean) {
    this.showEdges = on
    this.showBodies()
    this.render()
  }
  setSection(s: Section | undefined) {
    this.planes = []
    if (s) {
      const n = new THREE.Vector3()
      n.setComponent(axisIndex[s.axis], s.flip ? 1 : -1)
      this.planes = [new THREE.Plane(n, s.flip ? -s.at : s.at)]
    }
    for (const b of this.bodies) {
      b.mesh.material.clippingPlanes = this.planes
      ;(b.inside.material as THREE.Material).clippingPlanes = this.planes
      b.mesh.material.needsUpdate = true
      ;(b.inside.material as THREE.Material).needsUpdate = true
    }
    this.lineMaterial.clippingPlanes = this.planes
    this.lineMaterial.needsUpdate = true
    this.showBodies()
    this.paint()
  }

  // ---- Selection, hover and highlights

  select(picks: Pick[]) {
    this.selected = picks
    this.paint()
  }
  point(picks: Pick[]) {
    this.pointed = picks
    this.paint()
  }
  private paint() {
    this.clear(this.marks)
    for (const p of this.pointed) this.mark(p, colors.agent, 4)
    if (this.hovered) this.mark(this.hovered, colors.hover, 3)
    for (const p of this.selected) this.mark(p, colors.select, 4)
    this.render()
  }
  private mark(p: Pick, color: number, width: number) {
    const b = this.bodies.find((x) => x.data.id === p.body)
    if (!b || this.hidden.has(p.body)) return
    if (p.kind === 'vertex') {
      if (!p.point) return
      const g = new THREE.BufferGeometry().setFromPoints([v3(p.point).add(b.offset)])
      const m = new THREE.PointsMaterial({ color, size: 10, sizeAttenuation: false, depthTest: false })
      const dot = new THREE.Points(g, m)
      dot.renderOrder = 3
      return void this.marks.add(dot)
    }
    if (p.kind === 'edge') {
      const part = b.data.edgeParts[p.index]
      if (!part) return
      const g = new LineSegmentsGeometry()
      g.setPositions(b.points.slice(part.start * 3, (part.start + part.count) * 3))
      const m = new LineMaterial({ color, linewidth: width, depthTest: false })
      const line = new LineSegments2(g, m)
      line.renderOrder = 2
      line.position.copy(b.offset)
      return void this.marks.add(line)
    }
    const range =
      p.kind === 'face' ? b.data.faces[p.index] : { start: 0, count: b.mesh.geometry.getIndex()!.count }
    if (!range) return
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', b.mesh.geometry.getAttribute('position'))
    g.setAttribute('normal', b.mesh.geometry.getAttribute('normal'))
    g.setIndex(b.mesh.geometry.getIndex())
    g.setDrawRange(range.start, range.count)
    const m = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.5,
      transparent: true,
      opacity: p.kind === 'body' ? 0.45 : 0.75,
      side: THREE.DoubleSide,
      clippingPlanes: this.planes,
    })
    const patch = new THREE.Mesh(g, m)
    patch.position.copy(b.offset)
    this.marks.add(patch)
  }
  private hover(p: Pick | undefined) {
    const same = (a?: Pick, b?: Pick) =>
      a?.body === b?.body &&
      a?.kind === b?.kind &&
      a?.index === b?.index &&
      String(a?.point) === String(b?.point)
    if (same(p, this.hovered)) return
    this.hovered = p
    this.paint()
  }

  // ---- Pointer

  private ray(e: PointerEvent) {
    const r = this.renderer.domElement.getBoundingClientRect()
    const ray = new THREE.Raycaster()
    ray.setFromCamera(
      new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1),
      this.camera,
    )
    return ray
  }
  // Millimetres one screen pixel covers at a point.
  private pixel(at: THREE.Vector3) {
    const d = at.clone().sub(this.camera.position).dot(this.camera.getWorldDirection(new THREE.Vector3()))
    return (2 * Math.max(d, 1e-6) * Math.tan((this.camera.fov * Math.PI) / 360)) / this.host.clientHeight
  }
  private cut = (p: THREE.Vector3) => this.planes.some((q) => q.distanceToPoint(p) < -1e-6)
  private find(e: PointerEvent): Pick | undefined {
    const ray = this.ray(e)
    const shown = this.bodies.filter((b) => !this.hidden.has(b.data.id))
    const hit = ray
      .intersectObjects(
        shown.map((b) => b.mesh),
        false,
      )
      .find((h) => !this.cut(h.point))
    const filter = this.filter
    if (filter !== 'face' && filter !== 'body') {
      // Edges and corners near the pointer, unless a face hides them.
      const reach = this.pixel(hit?.point ?? this.controls.target) * 7
      ray.params.Line.threshold = reach
      const near = ray
        .intersectObjects(
          shown.map((b) => b.lines),
          false,
        )
        .filter((h) => !this.cut(h.point) && (!hit || h.distance <= hit.distance + reach * 1.5))
        .sort((a, b) => ray.ray.distanceSqToPoint(a.point) - ray.ray.distanceSqToPoint(b.point))[0]
      if (near && near.index !== undefined) {
        const body = shown.find((b) => b.lines === near.object)!
        const index = body.data.edgeParts.findIndex(
          (p) => near.index! >= p.start && near.index! < p.start + p.count,
        )
        const ends = body.data.edgeInfo[index]?.ends ?? []
        const corner = ends.find((q) => ray.ray.distanceToPoint(v3(q).add(body.offset)) < reach)
        if (corner && filter !== 'edge') return { body: body.data.id, kind: 'vertex', index, point: corner }
        if (index >= 0 && filter !== 'vertex') return { body: body.data.id, kind: 'edge', index }
      }
      if (filter !== 'auto') return
    }
    if (!hit || hit.faceIndex == null) return
    const body = shown.find((b) => b.mesh === hit.object)!
    if (filter === 'body') return { body: body.data.id, kind: 'body', index: 0 }
    const at = hit.faceIndex * 3
    const index = body.data.faces.findIndex((f) => at >= f.start && at < f.start + f.count)
    return index < 0
      ? undefined
      : {
          body: body.data.id,
          kind: 'face',
          index,
          point: hit.point.clone().sub(body.offset).toArray() as Vec,
        }
  }
  private press(e: PointerEvent) {
    if (e.button !== 0) return
    const hit = this.ray(e).intersectObjects(this.arrows.children, true)[0]
    const handle = hit?.object.parent?.userData.handle as Handle | undefined
    if (handle) {
      e.stopImmediatePropagation()
      this.renderer.domElement.setPointerCapture(e.pointerId)
      this.drag = { handle, from: this.along(e, handle) }
      return
    }
    this.down = { x: e.clientX, y: e.clientY }
  }
  private move(e: PointerEvent) {
    if (this.drag)
      return this.onHandle?.(this.drag.handle.id, this.along(e, this.drag.handle) - this.drag.from, false)
    if (e.buttons) return
    const overArrow = this.ray(e).intersectObjects(this.arrows.children, true).length > 0
    this.renderer.domElement.style.cursor = overArrow ? 'grab' : ''
    this.hover(overArrow ? undefined : this.find(e))
  }
  private release(e: PointerEvent) {
    if (this.drag) {
      const { handle, from } = this.drag
      this.drag = undefined
      return this.onHandle?.(handle.id, this.along(e, handle) - from, true)
    }
    // A click, not the end of an orbit drag.
    if (e.button !== 0 || !this.down || Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 4)
      return
    this.onPick?.(this.find(e), e.shiftKey || e.ctrlKey || e.metaKey)
  }

  // ---- Arrows that drag a length

  setHandles(handles: Handle[]) {
    // Keep the arrow being dragged alive while its feature rebuilds.
    this.clear(this.arrows)
    for (const h of handles) {
      const color = h.color ?? colors.select
      const g = new THREE.Group()
      const material = () =>
        new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 })
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.05, 0.05, 1, 10).translate(0, 0.5, 0),
        material(),
      )
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.45, 18).translate(0, 1.2, 0), material())
      // A wider invisible sleeve makes the arrow easy to grab.
      const sleeve = new THREE.Mesh(
        new THREE.CylinderGeometry(0.28, 0.28, 1.6, 8).translate(0, 0.8, 0),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
      )
      shaft.renderOrder = head.renderOrder = 5
      g.add(shaft, head, sleeve)
      g.position.copy(v3(h.at))
      g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v3(h.dir).normalize())
      g.userData.handle = h
      this.arrows.add(g)
    }
    this.render()
  }
  private scaleArrows() {
    for (const g of this.arrows.children) g.scale.setScalar(this.pixel(g.position) * 45)
  }
  // Where the pointer is along a handle's axis.
  private along(e: PointerEvent, h: Handle) {
    const { origin: o, direction: d } = this.ray(e).ray
    const p = v3(h.at)
    const a = v3(h.dir).normalize()
    const w = p.clone().sub(o)
    const b = a.dot(d)
    const den = 1 - b * b
    if (den < 1e-4) return 0
    return (b * d.dot(w) - a.dot(w)) / den
  }

  // ---- Previews and notes

  setGhosts(added: WireGhost[], removed: WireGhost[]) {
    this.clear(this.ghosts)
    const add = (m: WireGhost, color: number) => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(decode(m.vertices, Float32Array), 3))
      g.setAttribute('normal', new THREE.BufferAttribute(decode(m.normals, Float32Array), 3))
      g.setIndex(new THREE.BufferAttribute(decode(m.triangles, Uint32Array), 1))
      const mesh = new THREE.Mesh(
        g,
        new THREE.MeshStandardMaterial({
          color,
          transparent: true,
          opacity: 0.55,
          depthWrite: false,
          side: THREE.DoubleSide,
          // Drawn just in front of the faces it lies on.
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
      )
      mesh.renderOrder = 1
      this.ghosts.add(mesh)
    }
    for (const m of added) add(m, colors.added)
    for (const m of removed) add(m, colors.removed)
    this.render()
  }
  setPins(pins: Pin[]) {
    this.layer.replaceChildren()
    this.pins = pins.map((pin) => {
      const el = this.host.ownerDocument.createElement('button')
      el.className = 'cad-pin ' + pin.kind
      el.textContent = pin.label
      el.title = pin.title
      el.setAttribute('aria-label', pin.title)
      el.addEventListener('click', () => this.onPin?.(pin.id))
      this.layer.appendChild(el)
      return { pin, el }
    })
    this.render()
  }
  private placePins() {
    for (const { pin, el } of this.pins) {
      const p = v3(pin.at).project(this.camera)
      const on = p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05
      el.style.display = on ? '' : 'none'
      el.style.left = ((p.x + 1) / 2) * this.host.clientWidth + 'px'
      el.style.top = ((1 - p.y) / 2) * this.host.clientHeight + 'px'
    }
  }

  // ---- Camera

  view(preset: ViewPreset) {
    this.aim(presets[preset])
  }
  aim(direction: Vec) {
    const dir = v3(direction).normalize()
    const center = this.bounds.getCenter(new THREE.Vector3())
    const radius = Math.max(this.bounds.getSize(new THREE.Vector3()).length() / 2, 5)
    const distance = (radius / Math.sin((this.camera.fov * Math.PI) / 360)) * 1.1
    // Looking straight down Z needs a different up vector.
    this.camera.up.set(0, 0, 1)
    if (Math.abs(dir.z) > 0.99) this.camera.up.set(0, 1, 0)
    this.camera.position.copy(center).addScaledVector(dir, distance)
    this.camera.near = distance / 100
    this.camera.far = distance * 100
    this.camera.updateProjectionMatrix()
    this.controls.target.copy(center)
    this.controls.update()
    this.render()
  }

  // Turns to a point without changing the distance or direction.
  lookAt(at: Vec) {
    const offset = this.camera.position.clone().sub(this.controls.target)
    this.controls.target.copy(v3(at))
    this.camera.position.copy(v3(at)).add(offset)
    this.controls.update()
    this.render()
  }

  // A PNG of the viewport, for agents that want to look at the part.
  snapshot() {
    this.draw()
    return this.renderer.domElement.toDataURL('image/png')
  }
  // Four labelled views in one image, without moving the person's camera.
  sheet(only?: ViewPreset[]) {
    const names: ViewPreset[] = only?.length ? only.slice(0, 6) : ['front', 'top', 'right', 'iso']
    const [w, h] = [640, 480]
    const cols = names.length > 1 ? 2 : 1
    const canvas = this.host.ownerDocument.createElement('canvas')
    canvas.width = w * cols
    canvas.height = h * Math.ceil(names.length / cols)
    const c = canvas.getContext('2d')!
    const saved = {
      position: this.camera.position.clone(),
      up: this.camera.up.clone(),
      target: this.controls.target.clone(),
      near: this.camera.near,
      far: this.camera.far,
    }
    const arrows = this.arrows.visible
    this.arrows.visible = false
    const ratio = this.renderer.getPixelRatio()
    try {
      this.renderer.setPixelRatio(1)
      this.renderer.setSize(w, h, false)
      this.camera.aspect = w / h
      names.forEach((name, k) => {
        this.view(name)
        this.renderer.render(this.scene, this.camera)
        const [x, y] = [(k % cols) * w, Math.floor(k / cols) * h]
        c.drawImage(this.renderer.domElement, x, y, w, h)
        c.fillStyle = '#fff'
        c.font = '600 18px sans-serif'
        c.fillText(name === 'iso' ? 'angled' : name, x + 12, y + 26)
      })
    } finally {
      this.arrows.visible = arrows
      this.renderer.setPixelRatio(ratio)
      this.camera.position.copy(saved.position)
      this.camera.up.copy(saved.up)
      this.camera.near = saved.near
      this.camera.far = saved.far
      this.controls.target.copy(saved.target)
      this.controls.update()
      this.resize()
    }
    return canvas.toDataURL('image/png')
  }

  dispose() {
    this.win.cancelAnimationFrame(this.frame)
    this.observer?.disconnect()
    this.controls.dispose()
    for (const g of [this.model, this.marks, this.ghosts, this.arrows]) this.clear(g)
    this.lineMaterial.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
    this.layer.remove()
  }
}
