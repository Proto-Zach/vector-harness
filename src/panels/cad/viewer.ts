// The CAD panel's 3D viewport: three.js with Z up like Fusion 360, renders on
// demand (no animation loop), black edge outlines over shaded faces, and face
// picking so a person can point at a face and get a selector for it.

import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

export type WireMesh = {
  id: string
  vertices: string
  normals: string
  triangles: string
  edges: string
  faces: { start: number; count: number }[]
}
export type Picked = { body: string; face: number }
export type ViewPreset = 'iso' | 'top' | 'bottom' | 'front' | 'back' | 'right' | 'left'

const presets: Record<ViewPreset, [number, number, number]> = {
  iso: [1, -1, 0.8],
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [0, -1, 0],
  back: [0, 1, 0],
  right: [1, 0, 0],
  left: [-1, 0, 0],
}

function decode<T extends Float32Array | Uint32Array>(b64: string, Kind: { new (b: ArrayBuffer): T }): T {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Kind(bytes.buffer)
}

export class Viewer {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100000)
  private controls: OrbitControls
  private model = new THREE.Group()
  private grid?: THREE.GridHelper
  private axes = new THREE.AxesHelper(10)
  private bodies: { id: string; mesh: THREE.Mesh; faces: WireMesh['faces'] }[] = []
  private observer?: ResizeObserver
  // The window the panel is in now. A popped-out panel moves its DOM into
  // another window, which has its own frames, pixel ratio and observers.
  private win: Window = window
  private frame = 0
  private bounds = new THREE.Box3(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 20))
  private shaded = new THREE.MeshStandardMaterial({
    color: 0xa9b4c2,
    metalness: 0.05,
    roughness: 0.55,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  })
  private highlight = new THREE.MeshStandardMaterial({
    color: 0x78b5fc,
    metalness: 0.05,
    roughness: 0.5,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  })
  private lines = new THREE.LineBasicMaterial({ color: 0x141414 })
  private down?: { x: number; y: number }
  showEdges = true
  onPick?: (p: Picked | undefined) => void

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    this.renderer.setClearColor(0x1c1d1f)
    host.appendChild(this.renderer.domElement)
    this.camera.up.set(0, 0, 1)
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404048, 1.6))
    const key = new THREE.DirectionalLight(0xffffff, 1.6)
    key.position.set(0.4, -0.6, 1)
    this.camera.add(key)
    this.scene.add(this.camera, this.model, this.axes)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = false
    this.controls.zoomToCursor = true
    this.controls.addEventListener('change', () => this.render())
    const el = this.renderer.domElement
    el.addEventListener('pointerdown', (e) => (this.down = { x: e.clientX, y: e.clientY }))
    el.addEventListener('pointerup', (e) => {
      // A click, not the end of an orbit drag.
      if (e.button !== 0 || !this.down || Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 4)
        return
      this.pick(e)
    })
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
    this.frame = this.win.requestAnimationFrame(() => this.renderer.render(this.scene, this.camera))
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

  setMeshes(meshes: WireMesh[]) {
    const first = !this.bodies.length
    for (const c of [...this.model.children]) {
      this.model.remove(c)
      if (c instanceof THREE.Mesh || c instanceof THREE.LineSegments) c.geometry.dispose()
    }
    this.bodies = []
    for (const m of meshes) {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(decode(m.vertices, Float32Array), 3))
      g.setAttribute('normal', new THREE.BufferAttribute(decode(m.normals, Float32Array), 3))
      g.setIndex(new THREE.BufferAttribute(decode(m.triangles, Uint32Array), 1))
      const mesh = new THREE.Mesh(g, [this.shaded, this.highlight])
      this.groups(g, m.faces, -1)
      mesh.userData.body = m.id
      this.model.add(mesh)
      this.bodies.push({ id: m.id, mesh, faces: m.faces })
      const lg = new THREE.BufferGeometry()
      lg.setAttribute('position', new THREE.BufferAttribute(decode(m.edges, Float32Array), 3))
      const lines = new THREE.LineSegments(lg, this.lines)
      lines.visible = this.showEdges
      this.model.add(lines)
    }
    const box = new THREE.Box3().setFromObject(this.model)
    if (!box.isEmpty()) this.bounds = box
    this.setGrid()
    if (first && meshes.length) this.view('iso')
    this.render()
  }
  private groups(g: THREE.BufferGeometry, faces: WireMesh['faces'], chosen: number) {
    g.clearGroups()
    faces.forEach((f, k) => g.addGroup(f.start, f.count, k === chosen ? 1 : 0))
  }
  select(p: Picked | undefined) {
    for (const b of this.bodies) this.groups(b.mesh.geometry, b.faces, p && p.body === b.id ? p.face : -1)
    this.render()
  }
  setEdges(on: boolean) {
    this.showEdges = on
    for (const c of this.model.children) if (c instanceof THREE.LineSegments) c.visible = on
    this.render()
  }

  private pick(e: PointerEvent) {
    const r = this.renderer.domElement.getBoundingClientRect()
    const ray = new THREE.Raycaster()
    ray.setFromCamera(
      new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1),
      this.camera,
    )
    const hit = ray.intersectObjects(
      this.bodies.map((b) => b.mesh),
      false,
    )[0]
    if (!hit || hit.faceIndex == null) return this.onPick?.(undefined)
    const body = this.bodies.find((b) => b.mesh === hit.object)!
    const index = hit.faceIndex * 3
    const face = body.faces.findIndex((f) => index >= f.start && index < f.start + f.count)
    this.onPick?.(face < 0 ? undefined : { body: body.id, face })
  }

  view(preset: ViewPreset) {
    const dir = new THREE.Vector3(...presets[preset]).normalize()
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

  // A PNG of the viewport, for agents that want to look at the part.
  snapshot() {
    this.renderer.render(this.scene, this.camera)
    return this.renderer.domElement.toDataURL('image/png')
  }

  dispose() {
    this.win.cancelAnimationFrame(this.frame)
    this.observer?.disconnect()
    this.controls.dispose()
    this.setMeshes([])
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
