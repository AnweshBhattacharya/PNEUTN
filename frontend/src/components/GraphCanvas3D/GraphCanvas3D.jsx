/**
 * GraphCanvas3D — Three.js 3D surface renderer with full 2D parity & calculus features:
 *
 * Features:
 * - Interactive limit settings: X range, Y range, and Z range [zMin, zMax]
 * - Tangent plane disk + gradient tangent vectors fx, fy at hover / marked point
 * - Derivative cross-section slices fx = ∂f/∂x and fy = ∂f/∂y (B7)
 * - Bold cylinder axes with +X, -X, +Y, -Y, +Z, -Z labels & arrow cones
 * - 3D ground plane grid (toggleable)
 * - 3D Volume under surface: translucent skirt walls + floor quad enclosing region
 * - Riemann resolution / sub-intervals (n) and sample points strategy (left/midpoint/right)
 * - Marked point (x0, y0) with vertical indicator pole + sphere marker
 * - Auto-rotation, raycasting hover coordinate badge, and fullscreen expand
 * - NaN error overlay (U9)
 * - In-place buffer mutation architecture (ARCHITECTURE.md §1)
 */
import React, { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { sample2DGrid, evalAt, compileExpr } from '../../lib/mathEval'
import styles from './GraphCanvas3D.module.css'

const DEFAULT_ROT = { phi: Math.PI / 5, theta: Math.PI / 7, radius: 13 }
const AUTO_ROT_SPEED = 0.003

function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark' }
function themeColors() {
  const dark = isDark()
  return {
    bg:   dark ? 0x111110 : 0xfafaf9,
    axis: dark ? 0xa8a29e : 0x57534e,
    grid: dark ? 0x2c2b28 : 0xe4e1dc,
  }
}

/** Map height value (0-1) to cool-to-warm RGB color. */
function heightColor(t) {
  const stops = [
    [0.0,  0,   0,   1],
    [0.25, 0,   1,   1],
    [0.5,  0,   1,   0],
    [0.75, 1,   1,   0],
    [1.0,  1,   0,   0],
  ]
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0] = stops[i]
    const [t1, r1, g1, b1] = stops[i + 1]
    if (t >= t0 && t <= t1) {
      const f = (t - t0) / (t1 - t0)
      return new THREE.Color(r0 + f*(r1-r0), g0 + f*(g1-g0), b0 + f*(b1-b0))
    }
  }
  return new THREE.Color(1, 0, 0)
}

function makeBoldAxis(from, to, color) {
  const dir = new THREE.Vector3().subVectors(to, from)
  const len = dir.length()
  const geo = new THREE.CylinderGeometry(0.04, 0.04, len, 8)
  const mat = new THREE.MeshBasicMaterial({ color })
  const mesh = new THREE.Mesh(geo, mat)
  const mid = new THREE.Vector3().addVectors(from, to).multiplyScalar(0.5)
  mesh.position.copy(mid)
  const axis = new THREE.Vector3(0, 1, 0)
  mesh.quaternion.setFromUnitVectors(axis, dir.normalize())
  return mesh
}

function makeLabel(scene, text, position, dark) {
  const canvas = document.createElement('canvas')
  canvas.width = 128; canvas.height = 128
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = dark ? '#d4d0cc' : '#1a1917'
  ctx.font = 'bold 58px monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 64, 64)
  const tex = new THREE.CanvasTexture(canvas)
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true })
  const sprite = new THREE.Sprite(mat)
  sprite.scale.set(0.85, 0.85, 1)
  sprite.position.set(...position)
  scene.add(sprite)
  return sprite
}

// ── ODE RK4 Solver Helper for 3D Curves ────────────────────────────────────
function solveOdeRk4_3D(rhsStr, x0, y0, xL, xR, yB, yT, steps = 140, extraVars = {}) {
  const comp = compileExpr(rhsStr)
  if (!comp) return []
  const f = (x, y) => {
    try {
      const v = evalAt(comp, { x, y, t: x, ...extraVars })
      return isFinite(v) ? v : 0
    } catch {
      return 0
    }
  }

  const stepSizeForward = (xR - x0) / steps
  const forwardPts = [{ x: x0, y: y0 }]
  let curX = x0
  let curY = y0

  for (let i = 0; i < steps; i++) {
    const k1 = f(curX, curY)
    const k2 = f(curX + stepSizeForward / 2, curY + (stepSizeForward * k1) / 2)
    const k3 = f(curX + stepSizeForward / 2, curY + (stepSizeForward * k2) / 2)
    const k4 = f(curX + stepSizeForward, curY + stepSizeForward * k3)
    const nextY = curY + (stepSizeForward / 6) * (k1 + 2 * k2 + 2 * k3 + k4)
    curX += stepSizeForward
    curY = nextY
    if (!isFinite(curY) || Math.abs(curY) > (yT - yB) * 4) break
    forwardPts.push({ x: curX, y: curY })
  }

  const stepSizeBackward = (x0 - xL) / steps
  const backwardPts = []
  curX = x0
  curY = y0

  for (let i = 0; i < steps; i++) {
    const h = -stepSizeBackward
    const k1 = f(curX, curY)
    const k2 = f(curX + h / 2, curY + (h * k1) / 2)
    const k3 = f(curX + h / 2, curY + (h * k2) / 2)
    const k4 = f(curX + h, curY + h * k3)
    const nextY = curY + (h / 6) * (k1 + 2 * k2 + 2 * k3 + k4)
    curX += h
    curY = nextY
    if (!isFinite(curY) || Math.abs(curY) > (yT - yB) * 4) break
    backwardPts.unshift({ x: curX, y: curY })
  }

  return [...backwardPts, ...forwardPts]
}

export default function GraphCanvas3D({
  exprStr = 'sin(x) * cos(y)',
  xMin = -4, xMax = 4,
  yMin = -4, yMax = 4,
  zMinLimit = null, zMaxLimit = null,
  n = 40,
  samplePoint = 'midpoint',
  extraVars = {},
  showVolume = true,
  showGrid = true,
  showWireframe = true,
  showTangent = true,
  showDerivative = false,
  markedX = null,
  markedY = null,
  onVolumeCalculated = null,
  // 3D Riemann bars
  riemannRects = [],
  showRiemannBars = false,
  riemannError: _riemannError = null,
  onToggleRiemannBars = null,
  onRequestRiemann = null,
  // Settings callbacks for toolbar dropdown
  onShowVolumeChange = null,
  onShowGridChange = null,
  onShowWireframeChange = null,
  onShowTangentChange = null,
  onShowDerivativeChange = null,
  // Vector & ODE
  vectorVisConfig = null,
  odeVisConfig = null,
  operationMode: _operationMode = 'scalar',
}) {
  const mountRef     = useRef(null)
  const sceneRef     = useRef(null)
  const cameraRef    = useRef(null)
  const rendererRef  = useRef(null)
  const meshRef      = useRef(null)
  const wireMeshRef  = useRef(null)
  const skirtMeshRef = useRef(null)
  const floorMeshRef = useRef(null)
  const riemannBarPoolRef = useRef([])  // pre-allocated BoxGeometry pool (200 entries)
  const posAttrRef   = useRef(null)
  const colAttrRef   = useRef(null)
  const skirtPosRef  = useRef(null)
  const floorPosRef  = useRef(null)

  // 3D Vector arrows pool (160 entries) & 3D ODE solution curves pool (14 entries)
  const vectorArrowPoolRef = useRef([])
  const odeLinesPoolRef    = useRef([])
  const [showVectorArrows, setShowVectorArrows] = useState(true)
  const [showOdeCurves,    setShowOdeCurves]    = useState(true)

  // Tangent & Derivative Objects
  const tangentPlaneRef = useRef(null)
  const derivCurveXRef  = useRef(null)
  const derivCurveYRef  = useRef(null)
  const markedPoleRef   = useRef(null)
  const markedDotRef    = useRef(null)
  const hoverMarkerRef  = useRef(null)

  const axisGroupRef = useRef([])
  const gridRef      = useRef(null)
  const animRef      = useRef(null)
  const rotRef       = useRef({ ...DEFAULT_ROT })
  const autoRotateRef= useRef(true)
  const isDragging   = useRef(false)
  const isInteracting= useRef(false)
  const lastPtr      = useRef({ x: 0, y: 0 })
  const lastPinch    = useRef(null)
  const interactTimer= useRef(null)

  const [hoverCoord, setHoverCoord] = useState(null)
  const [isExpanded, setIsExpanded] = useState(false)
  const [controlsOpen, setControlsOpen] = useState(false)
  const [autoRotate, setAutoRotate] = useState(true)
  const [volumeEst,  setVolumeEst]  = useState(null)
  const [hasError,   setHasError]   = useState(false)

  const segments = Math.max(8, Math.min(60, n || 40))

  // Determine effective expression for surface manifold:
  // For ODE: derivative manifold z = f(x, y)
  // For Gradient: scalar field z = f(x, y)
  // For Scalar: active expression
  const effectiveExprStr = odeVisConfig?.rhs
    || (vectorVisConfig?.operation === 'gradient' && vectorVisConfig.expr)
    || exprStr

  const exprStrRef   = useRef(effectiveExprStr)
  const extraVarsRef = useRef(extraVars)
  useEffect(() => { exprStrRef.current = effectiveExprStr }, [effectiveExprStr])
  useEffect(() => { extraVarsRef.current = extraVars }, [extraVars])

  useEffect(() => {
    autoRotateRef.current = autoRotate
  }, [autoRotate])

  // Escape key to close expanded view
  useEffect(() => {
    if (!isExpanded) return
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setIsExpanded(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isExpanded])

  // ── Scene init ──────────────────────────────────────────────────────────
  useEffect(() => {
    const mount = mountRef.current
    const rect = mount.getBoundingClientRect()
    const W = Math.max(rect.width || mount.clientWidth || 600, 1)
    const H = Math.max(rect.height || mount.clientHeight || 400, 1)

    const scene = new THREE.Scene()
    const c = themeColors()
    scene.background = new THREE.Color(c.bg)
    sceneRef.current = scene

    const camera = new THREE.PerspectiveCamera(45, W / H, 0.1, 100)
    cameraRef.current = camera

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(window.devicePixelRatio)
    renderer.setSize(W, H)
    mount.appendChild(renderer.domElement)
    rendererRef.current = renderer
    const el = renderer.domElement

    // Lights
    const ambient = new THREE.AmbientLight(0xffffff, 0.7)
    scene.add(ambient)
    const dir = new THREE.DirectionalLight(0xffffff, 0.8)
    dir.position.set(5, 10, 7)
    scene.add(dir)

    // Axes
    const axGroup = []
    const xAx = makeBoldAxis(new THREE.Vector3(-6, 0, 0), new THREE.Vector3(6, 0, 0), c.axis)
    const yAx = makeBoldAxis(new THREE.Vector3(0, 0, -6), new THREE.Vector3(0, 0, 6), c.axis)
    const zAx = makeBoldAxis(new THREE.Vector3(0, -6, 0), new THREE.Vector3(0, 6, 0), c.axis)
    scene.add(xAx); scene.add(yAx); scene.add(zAx)
    axGroup.push(xAx, yAx, zAx)

    // Arrow cones
    const coneGeo = new THREE.ConeGeometry(0.12, 0.3, 16)
    const coneMat = new THREE.MeshBasicMaterial({ color: c.axis })
    const makeCone = (pos, rot) => {
      const m = new THREE.Mesh(coneGeo, coneMat)
      m.position.set(...pos); m.rotation.set(...rot)
      scene.add(m); axGroup.push(m)
      return m
    }
    makeCone([6.15, 0, 0], [0, 0, -Math.PI / 2])
    makeCone([-6.15, 0, 0], [0, 0, Math.PI / 2])
    makeCone([0, 0, 6.15], [Math.PI / 2, 0, 0])
    makeCone([0, 0, -6.15], [-Math.PI / 2, 0, 0])
    makeCone([0, 6.15, 0], [0, 0, 0])
    makeCone([0, -6.15, 0], [Math.PI, 0, 0])

    const dark = isDark()
    makeLabel(scene, '+X', [6.8, 0, 0], dark)
    makeLabel(scene, '-X', [-6.8, 0, 0], dark)
    makeLabel(scene, '+Y', [0, 0, 6.8], dark)
    makeLabel(scene, '-Y', [0, 0, -6.8], dark)
    makeLabel(scene, '+Z', [0, 6.8, 0], dark)
    makeLabel(scene, '-Z', [0, -6.8, 0], dark)
    axisGroupRef.current = axGroup

    // Ground Grid
    const grid = new THREE.GridHelper(12, 12, c.grid, c.grid)
    grid.position.y = 0; scene.add(grid); gridRef.current = grid

    // Main Surface Mesh
    const geo = new THREE.PlaneGeometry(8, 8, segments, segments)
    geo.rotateX(-Math.PI / 2)
    const posAttr = geo.getAttribute('position')
    posAttr.setUsage(THREE.DynamicDrawUsage)
    posAttrRef.current = posAttr

    const count = (segments + 1) * (segments + 1)
    const colAttr = new THREE.Float32BufferAttribute(new Float32Array(count * 3), 3)
    colAttr.setUsage(THREE.DynamicDrawUsage)
    geo.setAttribute('color', colAttr)
    colAttrRef.current = colAttr

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, side: THREE.DoubleSide, roughness: 0.45, metalness: 0.1,
    })
    const mesh = new THREE.Mesh(geo, mat)
    scene.add(mesh); meshRef.current = mesh

    // Surface Wireframe
    const wireMat = new THREE.MeshBasicMaterial({
      color: dark ? 0x3c3a36 : 0xd0cdc6, wireframe: true, transparent: true, opacity: 0.35,
    })
    const wireMesh = new THREE.Mesh(geo, wireMat)
    scene.add(wireMesh); wireMeshRef.current = wireMesh

    // Volume Skirt
    const skirtVertCount = (segments + 1) * 4 * 2
    const skirtGeo = new THREE.BufferGeometry()
    const skirtPosAttr = new THREE.BufferAttribute(new Float32Array(skirtVertCount * 3), 3)
    skirtPosAttr.setUsage(THREE.DynamicDrawUsage)
    skirtGeo.setAttribute('position', skirtPosAttr)
    skirtPosRef.current = skirtPosAttr

    const skirtIndices = []
    let vOffset = 0
    for (let side = 0; side < 4; side++) {
      for (let i = 0; i < segments; i++) {
        const a = vOffset + i * 2, b = a + 1, c = a + 2, d = a + 3
        skirtIndices.push(a, b, c, b, d, c)
      }
      vOffset += (segments + 1) * 2
    }
    skirtGeo.setIndex(skirtIndices)
    const skirtMat = new THREE.MeshBasicMaterial({
      color: 0x2563eb, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false,
    })
    const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat)
    scene.add(skirtMesh); skirtMeshRef.current = skirtMesh

    // Volume Floor
    const floorGeo = new THREE.PlaneGeometry(8, 8, 1, 1)
    floorGeo.rotateX(-Math.PI / 2)
    const floorPosAttr = floorGeo.getAttribute('position')
    floorPosAttr.setUsage(THREE.DynamicDrawUsage)
    floorPosRef.current = floorPosAttr
    const floorMat = new THREE.MeshBasicMaterial({
      color: 0x2563eb, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false,
    })
    const floorMesh = new THREE.Mesh(floorGeo, floorMat)
    scene.add(floorMesh); floorMeshRef.current = floorMesh

    // Tangent Plane Disk
    const tpGeo = new THREE.CircleGeometry(0.7, 24)
    tpGeo.rotateX(-Math.PI / 2)
    const tpMat = new THREE.MeshBasicMaterial({
      color: 0x2563eb, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false
    })
    const tpMesh = new THREE.Mesh(tpGeo, tpMat)
    tpMesh.visible = false
    scene.add(tpMesh); tangentPlaneRef.current = tpMesh

    // Derivative Cross-Section Overlay Lines (B7)
    const makeDerivCurve = (col) => {
      const g = new THREE.BufferGeometry()
      const p = new THREE.BufferAttribute(new Float32Array((segments + 1) * 3), 3)
      p.setUsage(THREE.DynamicDrawUsage)
      g.setAttribute('position', p)
      const m = new THREE.LineDashedMaterial({ color: col, dashSize: 0.15, gapSize: 0.08, linewidth: 2 })
      const l = new THREE.Line(g, m)
      l.visible = false
      scene.add(l)
      return l
    }
    derivCurveXRef.current = makeDerivCurve(0xfbbf24)
    derivCurveYRef.current = makeDerivCurve(0x38bdf8)

    // Marked point pole + sphere
    const poleGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 5, 0)])
    const poleMat = new THREE.LineDashedMaterial({ color: 0xdc2626, dashSize: 0.15, gapSize: 0.1 })
    const poleLine = new THREE.Line(poleGeo, poleMat)
    poleLine.visible = false
    scene.add(poleLine); markedPoleRef.current = poleLine

    const dotGeo = new THREE.SphereGeometry(0.12, 16, 16)
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xdc2626 })
    const dotMesh = new THREE.Mesh(dotGeo, dotMat)
    dotMesh.visible = false
    scene.add(dotMesh); markedDotRef.current = dotMesh

    // Hover marker
    const hoverSphereGeo = new THREE.SphereGeometry(0.10, 16, 16)
    const hoverSphereMat = new THREE.MeshStandardMaterial({
      color: 0x2563eb, emissive: 0x2563eb, emissiveIntensity: 0.6,
    })
    const hoverSphere = new THREE.Mesh(hoverSphereGeo, hoverSphereMat)
    hoverSphere.visible = false
    scene.add(hoverSphere); hoverMarkerRef.current = hoverSphere

    function pauseAutoRotate() {
      isInteracting.current = true
      clearTimeout(interactTimer.current)
      interactTimer.current = setTimeout(() => { isInteracting.current = false }, 2500)
    }

    function orbit(dx, dy) {
      rotRef.current.phi   += dx * 0.010
      rotRef.current.theta = Math.max(0.05, Math.min(Math.PI / 2 - 0.05,
        rotRef.current.theta + dy * 0.010))
    }

    el.addEventListener('mousedown', e => {
      isDragging.current = true
      lastPtr.current = { x: e.clientX, y: e.clientY }
      el.style.cursor = 'grabbing'
      pauseAutoRotate()
    })
    const onWindowMouseUp = () => {
      isDragging.current = false
      if (el) el.style.cursor = 'grab'
    }
    window.addEventListener('mouseup', onWindowMouseUp)
    el.addEventListener('mousemove', e => {
      if (isDragging.current) {
        orbit(e.clientX - lastPtr.current.x, e.clientY - lastPtr.current.y)
        lastPtr.current = { x: e.clientX, y: e.clientY }
        return
      }
      const r = el.getBoundingClientRect()
      const mouse = new THREE.Vector2(
        ((e.clientX - r.left) / r.width) * 2 - 1,
        -((e.clientY - r.top) / r.height) * 2 + 1,
      )
      const raycaster = new THREE.Raycaster()
      raycaster.setFromCamera(mouse, camera)
      const hits = raycaster.intersectObject(mesh)
      if (hits.length) {
        const p = hits[0].point
        const xVal = p.x
        const yVal = p.z
        const zVal = p.y

        const comp = compileExpr(exprStrRef.current)
        const h = 0.005
        const currentVars = extraVarsRef.current
        const z_xp = evalAt(comp, { x: xVal + h, y: yVal, ...currentVars }) ?? zVal
        const z_xm = evalAt(comp, { x: xVal - h, y: yVal, ...currentVars }) ?? zVal
        const z_yp = evalAt(comp, { x: xVal, y: yVal + h, ...currentVars }) ?? zVal
        const z_ym = evalAt(comp, { x: xVal, y: yVal - h, ...currentVars }) ?? zVal
        const fx = (z_xp - z_xm) / (2 * h)
        const fy = (z_yp - z_ym) / (2 * h)

        setHoverCoord({
          x: xVal.toFixed(2),
          y: yVal.toFixed(2),
          z: zVal.toFixed(2),
          fx: fx.toFixed(2),
          fy: fy.toFixed(2),
          grad: Math.hypot(fx, fy).toFixed(2),
        })

        if (hoverMarkerRef.current) {
          hoverMarkerRef.current.position.copy(p)
          hoverMarkerRef.current.visible = true
        }

        if (tangentPlaneRef.current && showTangent) {
          const normal = new THREE.Vector3(-fx, 1, -fy).normalize()
          const up = new THREE.Vector3(0, 1, 0)
          tangentPlaneRef.current.position.copy(p)
          tangentPlaneRef.current.quaternion.setFromUnitVectors(up, normal)
          tangentPlaneRef.current.visible = true
        }
      } else {
        setHoverCoord(null)
        if (hoverMarkerRef.current) hoverMarkerRef.current.visible = false
        if (tangentPlaneRef.current) tangentPlaneRef.current.visible = false
      }
    })

    el.addEventListener('mouseleave', () => {
      setHoverCoord(null)
      if (hoverMarkerRef.current) hoverMarkerRef.current.visible = false
      if (tangentPlaneRef.current) tangentPlaneRef.current.visible = false
    })

    el.addEventListener('wheel', e => {
      e.preventDefault()
      rotRef.current.radius = Math.max(4, Math.min(35,
        rotRef.current.radius * (e.deltaY > 0 ? 1.08 : 0.92)))
      pauseAutoRotate()
    }, { passive: false })

    el.addEventListener('dblclick', () => {
      rotRef.current = { ...DEFAULT_ROT }
    })

    el.addEventListener('touchstart', e => {
      if (e.touches.length === 1) {
        isDragging.current = true
        lastPtr.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
        pauseAutoRotate()
      } else if (e.touches.length === 2) {
        isDragging.current = false
        lastPinch.current = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        )
      }
    }, { passive: true })

    el.addEventListener('touchmove', e => {
      if (e.touches.length === 1 && isDragging.current) {
        orbit(e.touches[0].clientX - lastPtr.current.x, e.touches[0].clientY - lastPtr.current.y)
        lastPtr.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
      } else if (e.touches.length === 2 && lastPinch.current !== null) {
        const d = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        )
        rotRef.current.radius = Math.max(4, Math.min(35,
          rotRef.current.radius * (lastPinch.current / d)))
        lastPinch.current = d
      }
    }, { passive: true })

    el.addEventListener('touchend', () => {
      isDragging.current = false; lastPinch.current = null
    })

    const animate = () => {
      animRef.current = requestAnimationFrame(animate)
      if (autoRotateRef.current && !isInteracting.current && !isDragging.current) {
        rotRef.current.phi += AUTO_ROT_SPEED
      }
      const { phi, theta, radius } = rotRef.current
      camera.position.set(
        radius * Math.cos(theta) * Math.sin(phi),
        radius * Math.sin(theta),
        radius * Math.cos(theta) * Math.cos(phi),
      )
      camera.lookAt(0, 0, 0)
      renderer.render(scene, camera)
    }
    animate()

    // ── Pre-allocate Riemann bar pool (200 unit cubes, all hidden) ──────────
    const RIEMANN_POOL_SIZE = 200
    const barGeo = new THREE.BoxGeometry(1, 1, 1)
    const barMat = new THREE.MeshPhongMaterial({
      color: isDark() ? 0x60a5fa : 0x2563eb,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    })
    for (let i = 0; i < RIEMANN_POOL_SIZE; i++) {
      const mesh = new THREE.Mesh(barGeo, barMat.clone())
      mesh.visible = false
      scene.add(mesh)
      riemannBarPoolRef.current.push(mesh)
    }

    // ── Pre-allocate 3D Vector Arrow Pool (up to 160 arrows) ──
    const arrowPool = []
    const ARROW_POOL_SIZE = 160
    for (let i = 0; i < ARROW_POOL_SIZE; i++) {
      const arr = new THREE.ArrowHelper(
        new THREE.Vector3(0, 1, 0),
        new THREE.Vector3(0, 0, 0),
        1,
        0x2563eb,
        0.28,
        0.16
      )
      arr.visible = false
      scene.add(arr)
      arrowPool.push(arr)
    }
    vectorArrowPoolRef.current = arrowPool

    // ── Pre-allocate 3D ODE Solution Curve Pool (14 lines: 7 manifold + 7 floor) ──
    const odeLines = []
    const ODE_CURVES_COUNT = 14
    const ODE_PTS = 140
    for (let i = 0; i < ODE_CURVES_COUNT; i++) {
      const geo = new THREE.BufferGeometry()
      const posAttr = new THREE.BufferAttribute(new Float32Array(ODE_PTS * 3), 3)
      posAttr.setUsage(THREE.DynamicDrawUsage)
      geo.setAttribute('position', posAttr)
      const isFloor = i >= 7
      const mat = new THREE.LineBasicMaterial({
        color: isFloor ? (dark ? 0x64748b : 0x94a3b8) : (i % 2 === 0 ? 0x06b6d4 : 0xf59e0b),
        transparent: true,
        opacity: isFloor ? 0.35 : 0.95,
      })
      const l = new THREE.Line(geo, mat)
      l.visible = false
      scene.add(l)
      odeLines.push({ line: l, posAttr })
    }
    odeLinesPoolRef.current = odeLines

    const ro = new ResizeObserver(() => {
      const nW = Math.max(mount.clientWidth || 1, 1)
      const nH = Math.max(mount.clientHeight || 1, 1)
      renderer.setSize(nW, nH)
      camera.aspect = nW / nH
      camera.updateProjectionMatrix()
    })
    ro.observe(mount)

    return () => {
      window.removeEventListener('mouseup', onWindowMouseUp)
      cancelAnimationFrame(animRef.current)
      clearTimeout(interactTimer.current)
      ro.disconnect()
      renderer.dispose()
      riemannBarPoolRef.current = []
      vectorArrowPoolRef.current = []
      odeLinesPoolRef.current = []
      if (mount.contains(renderer.domElement)) mount.removeChild(renderer.domElement)
    }
  }, [segments]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Theme sync ──────────────────────────────────────────────────────────
  useEffect(() => {
    const apply = () => {
      if (!sceneRef.current) return
      const c = themeColors()
      sceneRef.current.background = new THREE.Color(c.bg)
      if (wireMeshRef.current) wireMeshRef.current.material.color.set(isDark() ? 0x3c3a36 : 0xd0cdc6)
      if (gridRef.current) gridRef.current.material.color?.set(c.grid)
      axisGroupRef.current.forEach(obj => {
        if (obj.material) obj.material.color?.set(c.axis)
      })
    }
    const obs = new MutationObserver(apply)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [])

  // ── Visibility Toggles ──────────────────────────────────────────────────
  useEffect(() => {
    if (skirtMeshRef.current) skirtMeshRef.current.visible = showVolume
    if (floorMeshRef.current) floorMeshRef.current.visible = showVolume
  }, [showVolume])

  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = showGrid
  }, [showGrid])

  useEffect(() => {
    if (wireMeshRef.current) wireMeshRef.current.visible = showWireframe
  }, [showWireframe])

  useEffect(() => {
    if (tangentPlaneRef.current && !showTangent) {
      tangentPlaneRef.current.visible = false
    }
  }, [showTangent])

  // ── Update surface Z + vertex positions/colours + skirt + floor ────────
  useEffect(() => {
    if (!posAttrRef.current || !colAttrRef.current) return

    const isSpatialVector = vectorVisConfig && (vectorVisConfig.operation === 'divergence' || vectorVisConfig.operation === 'curl')
    if (meshRef.current) meshRef.current.visible = !isSpatialVector
    if (wireMeshRef.current) wireMeshRef.current.visible = !isSpatialVector && showWireframe
    if (skirtMeshRef.current) skirtMeshRef.current.visible = !isSpatialVector && showVolume
    if (floorMeshRef.current) floorMeshRef.current.visible = !isSpatialVector && showVolume

    if (isSpatialVector) {
      setHasError(false)
      return
    }

    const comp = compileExpr(effectiveExprStr)
    if (!comp) {
      setHasError(true)
      return
    }

    const zVals = sample2DGrid(effectiveExprStr, xMin, xMax, yMin, yMax, segments, extraVars, { preserveNaN: true, zClamp: 10 })
    const pos = posAttrRef.current.array
    const col = colAttrRef.current.array
    const nTotal = (segments + 1) ** 2
    const validMask = new Uint8Array(nTotal)

    let zMin = Infinity, zMax = -Infinity
    let validCount = 0

    for (let i = 0; i < nTotal; i++) {
      let z = zVals[i]
      if (isFinite(z)) {
        if (zMinLimit != null) z = Math.max(zMinLimit, z)
        if (zMaxLimit != null) z = Math.min(zMaxLimit, z)
        zVals[i] = z
        validMask[i] = 1
        zMin = Math.min(zMin, z)
        zMax = Math.max(zMax, z)
        validCount++
      }
    }
    if (validCount === 0 || !isFinite(zMin) || !isFinite(zMax)) {
      setHasError(true)
      zMin = -1; zMax = 1
    } else {
      setHasError(false)
    }

    const zRange = (zMax === zMin || zMax - zMin === 0) ? 1 : (zMax - zMin)
    const xStep = (xMax - xMin) / segments
    const yStep = (yMax - yMin) / segments
    const dA = xStep * yStep

    let approxVolume = 0
    for (let j = 0; j < segments; j++) {
      let ySample = yMin + (j + 0.5) * yStep
      if (samplePoint === 'left') ySample = yMin + j * yStep
      else if (samplePoint === 'right') ySample = yMin + (j + 1) * yStep
      for (let i = 0; i < segments; i++) {
        let xSample = xMin + (i + 0.5) * xStep
        if (samplePoint === 'left') xSample = xMin + i * xStep
        else if (samplePoint === 'right') xSample = xMin + (i + 1) * xStep
        const zSample = evalAt(comp, { x: xSample, y: ySample, ...extraVars })
        if (zSample !== null && isFinite(zSample)) {
          approxVolume += Math.max(-10, Math.min(10, zSample)) * dA
        }
      }
    }
    setVolumeEst(approxVolume)
    onVolumeCalculated?.({ volume: approxVolume, zMin, zMax })

    let idx = 0
    for (let j = 0; j <= segments; j++) {
      const yCoord = yMin + j * yStep
      for (let i = 0; i <= segments; i++) {
        const xCoord = xMin + i * xStep
        const z = validMask[idx] ? zVals[idx] : 0
        pos[idx * 3]     = xCoord
        pos[idx * 3 + 1] = z
        pos[idx * 3 + 2] = yCoord

        const t = (zMax === zMin) ? 0.5 : Math.max(0, Math.min(1, (z - zMin) / zRange))
        const clr = heightColor(t)
        col[idx * 3]     = clr.r
        col[idx * 3 + 1] = clr.g
        col[idx * 3 + 2] = clr.b
        idx++
      }
    }

    posAttrRef.current.needsUpdate = true
    colAttrRef.current.needsUpdate = true

    // In-place triangle masking for domain holes (NaN) & vertical asymptote poles
    const geo = meshRef.current?.geometry
    const indexAttr = geo?.getIndex()
    if (geo && indexAttr) {
      const idxArr = indexAttr.array
      const S = segments + 1
      const jumpCap = 12
      let writePos = 0

      for (let j = 0; j < segments; j++) {
        for (let i = 0; i < segments; i++) {
          const a = j * S + i
          const b = a + 1
          const c = (j + 1) * S + i
          const d = c + 1

          // Triangle (a, c, b)
          if (validMask[a] && validMask[c] && validMask[b]) {
            const za = zVals[a], zc = zVals[c], zb = zVals[b]
            if (Math.abs(za - zc) <= jumpCap && Math.abs(zc - zb) <= jumpCap && Math.abs(za - zb) <= jumpCap) {
              idxArr[writePos++] = a
              idxArr[writePos++] = c
              idxArr[writePos++] = b
            }
          }

          // Triangle (b, c, d)
          if (validMask[b] && validMask[c] && validMask[d]) {
            const zb = zVals[b], zc = zVals[c], zd = zVals[d]
            if (Math.abs(zb - zc) <= jumpCap && Math.abs(zc - zd) <= jumpCap && Math.abs(zb - zd) <= jumpCap) {
              idxArr[writePos++] = b
              idxArr[writePos++] = c
              idxArr[writePos++] = d
            }
          }
        }
      }
      indexAttr.needsUpdate = true
      geo.setDrawRange(0, writePos)
    }

    meshRef.current?.geometry.computeVertexNormals()

    // ── Update skirt ──
    if (skirtPosRef.current) {
      const sp = skirtPosRef.current.array
      const S = segments + 1
      let vi = 0
      function setVert(wx, wy, wz) {
        sp[vi * 3]     = wx
        sp[vi * 3 + 1] = wy
        sp[vi * 3 + 2] = wz
        vi++
      }

      for (let i = 0; i < S; i++) {
        const wx = xMin + i * xStep; const wz = yMin
        const wy = isFinite(zVals[i]) ? zVals[i] : 0
        setVert(wx, wy, wz); setVert(wx, 0, wz)
      }
      for (let i = 0; i < S; i++) {
        const wx = xMin + i * xStep; const wz = yMax
        const wy = isFinite(zVals[segments * S + i]) ? zVals[segments * S + i] : 0
        setVert(wx, wy, wz); setVert(wx, 0, wz)
      }
      for (let j = 0; j < S; j++) {
        const wx = xMin; const wz = yMin + j * yStep
        const wy = isFinite(zVals[j * S]) ? zVals[j * S] : 0
        setVert(wx, wy, wz); setVert(wx, 0, wz)
      }
      for (let j = 0; j < S; j++) {
        const wx = xMax; const wz = yMin + j * yStep
        const wy = isFinite(zVals[j * S + segments]) ? zVals[j * S + segments] : 0
        setVert(wx, wy, wz); setVert(wx, 0, wz)
      }
      skirtPosRef.current.needsUpdate = true
    }

    // ── Update Floor ──
    if (floorPosRef.current) {
      const fp = floorPosRef.current.array
      fp[0] = xMin; fp[1] = 0; fp[2] = yMin
      fp[3] = xMax; fp[4] = 0; fp[5] = yMin
      fp[6] = xMin; fp[7] = 0; fp[8] = yMax
      fp[9] = xMax; fp[10] = 0; fp[11] = yMax
      floorPosRef.current.needsUpdate = true
    }
  }, [effectiveExprStr, vectorVisConfig, extraVars, xMin, xMax, yMin, yMax, zMinLimit, zMaxLimit, segments, samplePoint, onVolumeCalculated, showVolume, showWireframe])

  // ── B7: 3D Derivative Cross-Section Overlay Lines ───────────────────────
  useEffect(() => {
    const curX = derivCurveXRef.current
    const curY = derivCurveYRef.current
    if (!curX || !curY) return

    if (!showDerivative) {
      curX.visible = false
      curY.visible = false
      return
    }

    const x0 = markedX ?? 0
    const y0 = markedY ?? 0
    const comp = compileExpr(effectiveExprStr)
    if (!comp) {
      curX.visible = false
      curY.visible = false
      return
    }

    const S = segments + 1
    const xStep = (xMax - xMin) / segments
    const yStep = (yMax - yMin) / segments

    // X slice curve (y = y0, x varies)
    const posX = curX.geometry.getAttribute('position')
    for (let i = 0; i <= segments; i++) {
      const x = xMin + i * xStep
      const z = evalAt(comp, { x, y: y0, ...extraVars })
      const clampedZ = z !== null && isFinite(z) ? Math.max(-10, Math.min(10, z)) : 0
      posX.setXYZ(i, x, clampedZ + 0.03, y0)
    }
    posX.needsUpdate = true
    curX.geometry.setDrawRange(0, S)
    curX.computeLineDistances()
    curX.visible = true

    // Y slice curve (x = x0, y varies)
    const posY = curY.geometry.getAttribute('position')
    for (let j = 0; j <= segments; j++) {
      const y = yMin + j * yStep
      const z = evalAt(comp, { x: x0, y, ...extraVars })
      const clampedZ = z !== null && isFinite(z) ? Math.max(-10, Math.min(10, z)) : 0
      posY.setXYZ(j, x0, clampedZ + 0.03, y)
    }
    posY.needsUpdate = true
    curY.geometry.setDrawRange(0, S)
    curY.computeLineDistances()
    curY.visible = true
  }, [showDerivative, effectiveExprStr, xMin, xMax, yMin, yMax, markedX, markedY, segments, extraVars])

  // ── Marked Point (x0, y0) in 3D ──────────────────────────────────────────
  useEffect(() => {
    const pole = markedPoleRef.current
    const dot  = markedDotRef.current
    if (!pole || !dot) return

    if (markedX == null || markedY == null) {
      pole.visible = false; dot.visible = false; return
    }

    const comp = compileExpr(effectiveExprStr)
    const zVal = evalAt(comp, { x: markedX, y: markedY, ...extraVars }) ?? 0

    const pos = pole.geometry.getAttribute('position')
    pos.setXYZ(0, markedX, 0, markedY)
    pos.setXYZ(1, markedX, zVal, markedY)
    pos.needsUpdate = true
    pole.computeLineDistances()
    pole.visible = true

    dot.position.set(markedX, zVal, markedY)
    dot.visible = true
  }, [markedX, markedY, effectiveExprStr, extraVars])

  // ── 3D Riemann bars pool update ─────────────────────────────────────────
  useEffect(() => {
    const pool = riemannBarPoolRef.current
    const rects = showRiemannBars ? (riemannRects ?? []) : []
    const BAR_DEPTH = 0.5

    rects.forEach(({ x0, x1, height }, i) => {
      if (i >= pool.length) return
      const mesh = pool[i]
      const w = x1 - x0
      const h = Math.abs(height)
      const cx = (x0 + x1) / 2
      const cy = height / 2
      mesh.scale.set(w || 0.01, h || 0.01, BAR_DEPTH)
      mesh.position.set(cx, cy, 0)
      mesh.visible = true
    })

    // Hide unused pool entries — no dispose
    for (let i = rects.length; i < pool.length; i++) {
      pool[i].visible = false
    }
  }, [riemannRects, showRiemannBars])

  // ── 3D Vector Field Pool Update ──────────────────────────────────────────
  useEffect(() => {
    const pool = vectorArrowPoolRef.current
    if (!pool || pool.length === 0) return

    if (!vectorVisConfig || !showVectorArrows) {
      pool.forEach(a => { a.visible = false })
      return
    }

    if (vectorVisConfig.operation === 'gradient') {
      const gExpr = vectorVisConfig.expr || effectiveExprStr
      const comp = compileExpr(gExpr)
      if (!comp) {
        pool.forEach(a => { a.visible = false })
        return
      }

      const GRID_N = 11 // 11x11 = 121 arrows
      const xStep = (xMax - xMin) / (GRID_N - 1)
      const yStep = (yMax - yMin) / (GRID_N - 1)
      const h = 1e-4
      let arrowIdx = 0

      // First pass to find max magnitude for dynamic normalization
      const samples = []
      let maxM = 1e-6

      for (let j = 0; j < GRID_N; j++) {
        const wy = yMin + j * yStep
        for (let i = 0; i < GRID_N; i++) {
          const wx = xMin + i * xStep
          try {
            const z = evalAt(comp, { x: wx, y: wy, ...extraVars }) ?? 0
            if (!isFinite(z)) continue
            const z_xp = evalAt(comp, { x: wx + h, y: wy, ...extraVars }) ?? z
            const z_xm = evalAt(comp, { x: wx - h, y: wy, ...extraVars }) ?? z
            const z_yp = evalAt(comp, { x: wx, y: wy + h, ...extraVars }) ?? z
            const z_ym = evalAt(comp, { x: wx, y: wy - h, ...extraVars }) ?? z
            const fx = (z_xp - z_xm) / (2 * h)
            const fy = (z_yp - z_ym) / (2 * h)
            const m = Math.hypot(fx, fy)
            if (isFinite(m) && m > 1e-7) {
              if (m > maxM) maxM = m
              samples.push({ wx, wy, z, fx, fy, m })
            }
          } catch {}
        }
      }

      samples.forEach(s => {
        if (arrowIdx >= pool.length) return
        const arrow = pool[arrowIdx++]
        // Math coordinates: (wx, wy), height z
        // Three.js coordinates: X = wx, Y = z, Z = wy
        // Tangent vector along steepest ascent: (fx, m * 0.8, fy)
        const dir = new THREE.Vector3(s.fx, s.m * 0.8, s.fy)
        if (dir.lengthSq() < 1e-12) return  // skip near-zero vectors — normalize() → NaN
        dir.normalize()
        const norm = Math.min(Math.sqrt(s.m) / Math.sqrt(maxM || 1), 1)
        const len = 0.35 + norm * 0.95
        const clr = heightColor(norm)

        arrow.position.set(s.wx, s.z + 0.04, s.wy)
        arrow.setDirection(dir)
        arrow.setLength(len, len * 0.28, len * 0.16)
        arrow.setColor(clr)
        arrow.visible = true
      })

      for (let k = arrowIdx; k < pool.length; k++) pool[k].visible = false

    } else if (vectorVisConfig.operation === 'divergence' || vectorVisConfig.operation === 'curl') {
      const byVar = {}
      for (const c of (vectorVisConfig.components || [])) byVar[c.var] = c.expr
      const Pcomp = compileExpr(byVar['x'] ?? '0')
      const Qcomp = compileExpr(byVar['y'] ?? '0')
      const Rcomp = compileExpr(byVar['z'] ?? '0')

      const GRID_3D = 5 // 5x5x5 = 125 arrows
      const xStep = (xMax - xMin) / (GRID_3D - 1)
      const yStep = (yMax - yMin) / (GRID_3D - 1)
      const zLow = -3, zHigh = 3
      const zStep = (zHigh - zLow) / (GRID_3D - 1)

      const samples = []
      let maxM = 1e-6

      for (let k = 0; k < GRID_3D; k++) {
        const wz = zLow + k * zStep
        for (let j = 0; j < GRID_3D; j++) {
          const wy = yMin + j * yStep
          for (let i = 0; i < GRID_3D; i++) {
            const wx = xMin + i * xStep
            try {
              const vx = evalAt(Pcomp, { x: wx, y: wy, z: wz }) ?? 0
              const vy = evalAt(Qcomp, { x: wx, y: wy, z: wz }) ?? 0
              const vz = evalAt(Rcomp, { x: wx, y: wy, z: wz }) ?? 0
              const m = Math.hypot(vx, vy, vz)
              if (isFinite(m) && m > 1e-6) {
                if (m > maxM) maxM = m
                samples.push({ wx, wy, wz, vx, vy, vz, m })
              }
            } catch {}
          }
        }
      }

      let arrowIdx = 0
      samples.forEach(s => {
        if (arrowIdx >= pool.length) return
        const arrow = pool[arrowIdx++]
        // Three.js coords: X = wx, Y = wz (up), Z = wy
        const dir = new THREE.Vector3(s.vx, s.vz, s.vy)
        if (dir.lengthSq() < 1e-12) return  // skip near-zero vectors — normalize() → NaN
        dir.normalize()
        const norm = Math.min(Math.sqrt(s.m) / Math.sqrt(maxM || 1), 1)
        const len = 0.35 + norm * 0.9
        const clr = heightColor(norm)

        arrow.position.set(s.wx, s.wz, s.wy)
        arrow.setDirection(dir)
        arrow.setLength(len, len * 0.28, len * 0.16)
        arrow.setColor(clr)
        arrow.visible = true
      })

      for (let k = arrowIdx; k < pool.length; k++) pool[k].visible = false
    }
  }, [vectorVisConfig, showVectorArrows, effectiveExprStr, xMin, xMax, yMin, yMax, extraVars])

  // ── 3D ODE Solution Curves & Trajectories Update ─────────────────────────
  useEffect(() => {
    const pool = odeLinesPoolRef.current
    if (!pool || pool.length === 0) return

    if (!odeVisConfig || !odeVisConfig.rhs || !showOdeCurves) {
      pool.forEach(item => { item.line.visible = false })
      return
    }

    const rhsStr = odeVisConfig.rhs
    const comp = compileExpr(rhsStr)
    if (!comp) {
      pool.forEach(item => { item.line.visible = false })
      return
    }

    const ODE_PTS = 140
    const ySpan = yMax - yMin
    const seedsY = [-0.35, -0.22, -0.10, 0, 0.10, 0.22, 0.35].map(frac => frac * ySpan)
    const x0 = (xMin + xMax) / 2

    seedsY.forEach((y0, idx) => {
      const manifoldItem = pool[idx]
      const floorItem = pool[idx + 7]
      if (!manifoldItem || !floorItem) return

      const pts = solveOdeRk4_3D(rhsStr, x0, y0, xMin, xMax, yMin, yMax, Math.floor(ODE_PTS / 2), extraVars)
      if (pts.length < 2) {
        manifoldItem.line.visible = false
        floorItem.line.visible = false
        return
      }

      // Populate position buffers
      const mPos = manifoldItem.posAttr
      const fPos = floorItem.posAttr
      const count = Math.min(pts.length, ODE_PTS)

      for (let k = 0; k < count; k++) {
        const px = pts[k].x
        const py = pts[k].y
        const pz = evalAt(comp, { x: px, y: py, t: px, ...extraVars }) ?? 0

        // Manifold line: (x, z+0.05, y) in Three.js coordinates
        mPos.setXYZ(k, px, isFinite(pz) ? pz + 0.05 : 0, py)
        // Floor line: (x, 0.02, y) on ground plane
        fPos.setXYZ(k, px, 0.02, py)
      }

      mPos.needsUpdate = true
      fPos.needsUpdate = true
      manifoldItem.line.geometry.setDrawRange(0, count)
      floorItem.line.geometry.setDrawRange(0, count)
      manifoldItem.line.computeLineDistances?.()
      floorItem.line.computeLineDistances?.()
      manifoldItem.line.visible = true
      floorItem.line.visible = true
    })
  }, [odeVisConfig, showOdeCurves, xMin, xMax, yMin, yMax, extraVars])

  return (
    <div className={`${styles.wrapper} ${isExpanded ? styles.expanded : ''}`}>
      <div className={styles.toolbar}>
        <span className={styles.label}>3D Surface</span>
        <div className={styles.toolbarCenter}>
          <button
            className={styles.toolBtn}
            onClick={() => setAutoRotate(r => !r)}
            title={autoRotate ? 'Stop auto-rotation' : 'Start auto-rotation'}
            aria-pressed={autoRotate}
            type="button"
          >
            {autoRotate ? '⟳' : '⏸'}
          </button>
          {autoRotate && !isExpanded && (
            <span className={styles.rotateBadge}>auto-rotating</span>
          )}
          {vectorVisConfig && (
            <span style={{
              fontFamily: 'var(--font-mono)',
              fontSize: '11px',
              color: 'var(--accent, #2563eb)',
              fontWeight: 600,
              background: 'var(--surface-raised)',
              padding: '2px 8px',
              border: '1px solid var(--border-color)',
            }}>
              ∇ {vectorVisConfig.operation === 'gradient' ? 'Gradient Field' : vectorVisConfig.operation === 'divergence' ? 'Divergence Field' : 'Curl Field'}
            </span>
          )}
          {odeVisConfig && (
            <span style={{
              fontFamily: 'var(--font-mono)',
              fontSize: '11px',
              color: 'var(--accent, #2563eb)',
              fontWeight: 600,
              background: 'var(--surface-raised)',
              padding: '2px 8px',
              border: '1px solid var(--border-color)',
            }}>
              dy/dx = {odeVisConfig.rhs} · 3D Trajectories
            </span>
          )}
        </div>
        <div className={styles.toolbarRight}>
          {showVolume && volumeEst != null && (
            <span className={styles.volumeBadge} title="Approximate volume under surface (double integral ∬ z dA)">
              ∬ Volume ≈ {volumeEst.toFixed(2)}
            </span>
          )}
          {hoverCoord && (
            <span className={styles.coordBadge}>
              <span>x={hoverCoord.x}</span>
              <span>y={hoverCoord.y}</span>
              <span>z={hoverCoord.z}</span>
              {showDerivative && (
                <>
                  <span style={{ color: '#d97706', fontWeight: 700 }}>fx={hoverCoord.fx}</span>
                  <span style={{ color: '#0284c7', fontWeight: 700 }}>fy={hoverCoord.fy}</span>
                </>
              )}
            </span>
          )}
          {/* 3D controls dropdown button */}
          <div className={styles.ctrlWrap}>
            <button
              className={`${styles.toolBtn} ${controlsOpen ? styles.toolBtnActive : ''}`}
              onClick={() => setControlsOpen(o => !o)}
              title="3D surface controls"
              aria-label="Toggle 3D controls"
              aria-expanded={controlsOpen}
              type="button"
            >
              <span className="material-symbols-outlined">settings</span>
            </button>
            {controlsOpen && (
              <>
                <div className={styles.ctrlOverlay} onClick={() => setControlsOpen(false)} />
                <div className={styles.ctrlDropdown}>
                  {[
                    { label: 'Surface Grid',              value: showGrid,          cb: onShowGridChange },
                    { label: 'Wireframe Mesh',            value: showWireframe,     cb: onShowWireframeChange },
                    { label: 'Tangent Plane & ∇',         value: showTangent,       cb: onShowTangentChange },
                    { label: 'Derivative Slices (fx,fy)', value: showDerivative,    cb: onShowDerivativeChange },
                    { label: 'Volume Under Surface',      value: showVolume,        cb: onShowVolumeChange },
                    {
                      label: 'Riemann Bars (3D)',
                      value: showRiemannBars,
                      cb: (val) => {
                        onToggleRiemannBars?.(val)
                        if (val && (!riemannRects || riemannRects.length === 0)) {
                          onRequestRiemann?.()
                        }
                      },
                    },
                    { label: 'Auto-Rotation',             value: autoRotate,        cb: setAutoRotate },
                    ...(vectorVisConfig ? [{
                      label: '3D Vector Arrows (∇)',
                      value: showVectorArrows,
                      cb: setShowVectorArrows,
                    }] : []),
                    ...(odeVisConfig ? [{
                      label: '3D Trajectories & Phase',
                      value: showOdeCurves,
                      cb: setShowOdeCurves,
                    }] : []),
                  ].map(({ label, value, cb }) => (
                    <label key={label} className={styles.ctrlRow}>
                      <input
                        type="checkbox"
                        className={styles.ctrlCheck}
                        checked={!!value}
                        onChange={e => cb?.(e.target.checked)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
          <button className={styles.toolBtn}
            onClick={() => { rotRef.current = { ...DEFAULT_ROT } }}
            title="Reset view">
            <svg xmlns="http://www.w3.org/2000/svg" height="18px" viewBox="0 -960 960 960" width="18px" fill="currentColor" aria-hidden="true">
              <path d="M480-320v-100q0-25 17.5-42.5T540-480h100v60H540v100h-60Zm60 240q-25 0-42.5-17.5T480-140v-100h60v100h100v60H540Zm280-240v-100H720v-60h100q25 0 42.5 17.5T880-420v100h-60ZM720-80v-60h100v-100h60v100q0 25-17.5 42.5T820-80H720Zm111-480h-83q-26-88-99-144t-169-56q-117 0-198.5 81.5T200-480q0 72 32.5 132t87.5 98v-110h80v240H160v-80h94q-62-50-98-122.5T120-480q0-75 28.5-140.5t77-114q48.5-48.5 114-77T480-840q129 0 226.5 79.5T831-560Z"/>
            </svg>
          </button>
          <button className={styles.toolBtn}
            onClick={() => setIsExpanded(e => !e)}
            title={isExpanded ? 'Collapse' : 'Expand'}>
            <svg xmlns="http://www.w3.org/2000/svg" height="18px" viewBox="0 -960 960 960" width="18px" fill="currentColor" aria-hidden="true">
              <path d="M200-200v-240h80v160h160v80H200Zm480-320v-160H520v-80h240v240h-80Z"/>
            </svg>
          </button>
        </div>
      </div>

      <div className={styles.colorBar}>
        <span className={styles.colorBarLabel}>low</span>
        <div className={styles.colorBarGradient} />
        <span className={styles.colorBarLabel}>high</span>
      </div>

      <div className={styles.canvas} ref={mountRef} style={{ position: 'relative' }}>
        {hasError && (
          <div className={styles.errorOverlay} role="alert">
            Cannot compute surface for this expression
          </div>
        )}
      </div>

      <p className={styles.hint}>
        Drag to orbit · scroll to zoom · double-click to reset · hover for gradient &amp; tangent plane
      </p>
    </div>
  )
}
