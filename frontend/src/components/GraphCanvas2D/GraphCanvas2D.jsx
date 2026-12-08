/**
 * GraphCanvas2D — multi-equation 2D renderer with bold axes, +x/-x labels,
 * volume of revolution, derivative overlay, tangent tracking, and parameter support.
 *
 * Features:
 * - Bold axes with explicit labels: +x, -x, +y, -y, and origin
 * - Multiple coloured curves (up to 6)
 * - Crosshair cursor that snaps to the nearest curve
 * - Dashed tangent line with angle badge showing slope angle in degrees
 * - Axis-projection lines from hover point to X and Y axes
 * - Hover tooltip shows (x, y, slope, angle)
 * - Area under curve shading & Volume of revolution (around X-axis)
 * - Animated curve draw-in on first render
 * - Pan (drag) + zoom (scroll/pinch) + reset (double-click)
 * - Expand to fullscreen toggle (with Escape key listener)
 * - Derivative overlay curve f'(x)
 * - Grid toggle
 * - Marked point vertical line + dot evaluated on active curve
 *
 * Architecture: in-place buffer mutation — geometry never rebuilt per frame.
 * See ARCHITECTURE.md §1.
 */
import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import * as THREE from 'three'
import { sample1D, sample1DSegments, evalAt, compileExpr } from '../../lib/mathEval'
import styles from './GraphCanvas2D.module.css'

const N_POINTS = 600
const MAX_SEG_VERTS = (N_POINTS - 1) * 2
const AREA_N   = 300

// Palette for up to 6 curves
const CURVE_COLORS_LIGHT = [0x1a1917, 0x2563eb, 0xdc2626, 0x16a34a, 0xd97706, 0x7c3aed]
const CURVE_COLORS_DARK  = [0xe8e6e1, 0x60a5fa, 0xf87171, 0x4ade80, 0xfbbf24, 0xa78bfa]

function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark' }
function bgColor()    { return isDark() ? 0x111110 : 0xfafaf9 }
function axColor()    { return isDark() ? 0x94a3b8 : 0x334155 }
function gridColor()  { return isDark() ? 0x1e1d1b : 0xeeecea }
function curveColors(){ return isDark() ? CURVE_COLORS_DARK : CURVE_COLORS_LIGHT }
function areaColor()  { return isDark() ? 0x60a5fa : 0x2563eb }
function crossColor() { return isDark() ? 0x57534e : 0xb8b5b0 }
function derivColor() { return isDark() ? 0xfbbf24 : 0xd97706 }

function fmtTick(n) {
  if (Number.isInteger(n)) return String(n)
  return n.toFixed(2).replace(/\.?0+$/, '')
}
function computeNiceStep(range) {
  if (!isFinite(range) || range <= 0) return 1
  const raw = range / 8
  if (!isFinite(raw) || raw <= 0) return 1
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  if (!isFinite(mag) || mag <= 0) return 1
  const frac = raw / mag
  if (frac < 1.5) return mag
  if (frac < 3.5) return 2 * mag
  if (frac < 7)   return 5 * mag
  return 10 * mag
}

// ── Tick & Axis Labels overlay ────────────────────────────────────────────
function TickLabels({ viewBounds, canvasW, canvasH, hoverInfo }) {
  if (!viewBounds) return null
  const [xL, xR, yB, yT] = viewBounds
  if (!isFinite(xL) || !isFinite(xR) || !isFinite(yB) || !isFinite(yT) || xR <= xL || yT <= yB) return null

  const xStep = computeNiceStep(xR - xL)
  const yStep = computeNiceStep(yT - yB)

  const xTicks = []
  const yTicks = []

  for (let t = Math.ceil(xL / xStep) * xStep; t <= xR + xStep * 0.01; t += xStep) {
    const v = Math.round(t / xStep) * xStep
    if (Math.abs(v) < xStep * 0.01) continue
    const px = ((v - xL) / (xR - xL)) * canvasW
    if (px < 12 || px > canvasW - 12) continue
    xTicks.push({ val: v, px })
  }
  for (let t = Math.ceil(yB / yStep) * yStep; t <= yT + yStep * 0.01; t += yStep) {
    const v = Math.round(t / yStep) * yStep
    if (Math.abs(v) < yStep * 0.01) continue
    const py = canvasH - ((v - yB) / (yT - yB)) * canvasH
    if (py < 12 || py > canvasH - 12) continue
    yTicks.push({ val: v, py })
  }

  const hx = hoverInfo ? ((hoverInfo.wx - xL) / (xR - xL)) * canvasW : null
  const hy = hoverInfo ? canvasH - ((hoverInfo.wy - yB) / (yT - yB)) * canvasH : null

  const x0Px = ((0 - xL) / (xR - xL)) * canvasW
  const y0Py = canvasH - ((0 - yB) / (yT - yB)) * canvasH
  const pyClamped = Math.max(20, Math.min(canvasH - 24, y0Py))
  const pxClamped = Math.max(20, Math.min(canvasW - 28, x0Px))

  return (
    <div className={styles.tickLayer} style={{ width: canvasW, height: canvasH }}>
      <span className={styles.axisLabel} style={{ right: 8, top: pyClamped - 10 }}>+x</span>
      <span className={styles.axisLabel} style={{ left: 8, top: pyClamped - 10 }}>-x</span>
      <span className={styles.axisLabel} style={{ left: pxClamped - 10, top: 8 }}>+y</span>
      <span className={styles.axisLabel} style={{ left: pxClamped - 10, bottom: 8 }}>-y</span>

      {hx != null && (
        <>
          <div className={styles.hoverLineX} style={{ left: hx }} />
          <div className={styles.hoverLineY} style={{ top: hy }} />
          <span className={styles.hoverTickX} style={{ left: hx }}>
            {parseFloat(hoverInfo.wx.toFixed(4))}
          </span>
          <span className={styles.hoverTickY} style={{ top: hy }}>
            {parseFloat(hoverInfo.wy.toFixed(4))}
          </span>
          <div className={styles.hoverTooltip} style={{ left: hx, top: hy }}>
            <span className={styles.tooltipLabel}>m = </span>
            <span className={styles.slopeBadge}>{hoverInfo.slope}</span>
            <span className={styles.tooltipLabel}>θ = </span>
            <span className={styles.angleBadge}>{hoverInfo.angle}°</span>
          </div>
        </>
      )}
      {xTicks.map(({ val, px }) => (
        <span key={val} className={styles.tickX} style={{ left: px }}>{fmtTick(val)}</span>
      ))}
      {yTicks.map(({ val, py }) => (
        <span key={val} className={styles.tickY} style={{ top: py }}>{fmtTick(val)}</span>
      ))}
    </div>
  )
}

// ── Area shading helpers ──────────────────────────────────────────────────
function _computeAreaVerts(expr1, expr2OrNull, xL, xR, extraVars = {}) {
  const verts = new Float32Array((AREA_N + 1) * 6)
  const step = (xR - xL) / AREA_N
  const c1 = compileExpr(expr1)
  const c2 = expr2OrNull ? compileExpr(expr2OrNull) : null
  const clampArea = (v) => (v !== null && isFinite(v) ? Math.max(-50, Math.min(50, v)) : 0)
  for (let i = 0; i <= AREA_N; i++) {
    const x = xL + i * step
    const y1 = clampArea(evalAt(c1, { x, ...extraVars }))
    const y2 = c2 ? clampArea(evalAt(c2, { x, ...extraVars })) : 0
    const base = i * 6
    verts[base]     = x; verts[base + 1] = Math.max(y1, y2); verts[base + 2] = 0.01
    verts[base + 3] = x; verts[base + 4] = Math.min(y1, y2); verts[base + 5] = 0.01
  }
  return verts
}

function buildAreaMesh(expr1, expr2OrNull, xL, xR, extraVars = {}, existingMesh = null) {
  const verts = _computeAreaVerts(expr1, expr2OrNull, xL, xR, extraVars)

  if (existingMesh) {
    const posAttr = existingMesh.geometry.getAttribute('position')
    posAttr.array.set(verts)
    posAttr.needsUpdate = true
    existingMesh.material.color.set(areaColor())
    return existingMesh
  }

  const geo = new THREE.BufferGeometry()
  const posAttr = new THREE.Float32BufferAttribute(verts, 3)
  posAttr.setUsage(THREE.DynamicDrawUsage)
  geo.setAttribute('position', posAttr)
  const indices = []
  for (let i = 0; i < AREA_N; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3
    indices.push(a, b, c, b, d, c)
  }
  geo.setIndex(indices)
  const mat = new THREE.MeshBasicMaterial({
    color: areaColor(), transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false,
  })
  return new THREE.Mesh(geo, mat)
}

// ── Volume of Revolution Shading helper (around x-axis) ───────────────────
function _computeVolRevVerts(expr, xL, xR, extraVars = {}) {
  const verts = new Float32Array((AREA_N + 1) * 6)
  const step = (xR - xL) / AREA_N
  const comp = compileExpr(expr)
  for (let i = 0; i <= AREA_N; i++) {
    const x = xL + i * step
    const raw = evalAt(comp, { x, ...extraVars })
    const y = raw !== null && isFinite(raw) ? Math.min(50, Math.abs(raw)) : 0
    const base = i * 6
    verts[base]     = x; verts[base + 1] = y;  verts[base + 2] = 0.015
    verts[base + 3] = x; verts[base + 4] = -y; verts[base + 5] = 0.015
  }
  return verts
}

function buildVolRevMesh(expr, xL, xR, extraVars = {}, existingMesh = null) {
  const verts = _computeVolRevVerts(expr, xL, xR, extraVars)
  if (existingMesh) {
    const posAttr = existingMesh.geometry.getAttribute('position')
    posAttr.array.set(verts)
    posAttr.needsUpdate = true
    return existingMesh
  }
  const geo = new THREE.BufferGeometry()
  const posAttr = new THREE.Float32BufferAttribute(verts, 3)
  posAttr.setUsage(THREE.DynamicDrawUsage)
  geo.setAttribute('position', posAttr)
  const indices = []
  for (let i = 0; i < AREA_N; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3
    indices.push(a, b, c, b, d, c)
  }
  geo.setIndex(indices)
  const mat = new THREE.MeshBasicMaterial({
    color: 0xd97706, transparent: true, opacity: 0.20, side: THREE.DoubleSide, depthWrite: false,
  })
  return new THREE.Mesh(geo, mat)
}

// ── Numerical derivative helper with asymptote/discontinuity breaks ─────────
function sampleDerivativeSegments(expr, xL, xR, n, ySpan = 10, extraVars = {}) {
  const comp = compileExpr(expr)
  if (!comp || n < 2) return []
  const step = (xR - xL) / (n - 1)
  const h = 1e-4
  const xs = new Float64Array(n)
  const dys = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const x = xL + i * step
    xs[i] = x
    const y1 = evalAt(comp, { x: x - h, ...extraVars })
    const y2 = evalAt(comp, { x: x + h, ...extraVars })
    const dy = (y1 !== null && y2 !== null && isFinite(y1) && isFinite(y2))
      ? (y2 - y1) / (2 * h)
      : NaN
    dys[i] = isFinite(dy) ? dy : NaN
  }

  const jumpLimit = Math.max(ySpan * 1.8, 25)
  const clampY = (val) => Math.max(-1000, Math.min(1000, val))
  const segs = []
  for (let i = 0; i < n - 1; i++) {
    const d0 = dys[i], d1 = dys[i + 1]
    if (!Number.isFinite(d0) || !Number.isFinite(d1)) continue
    if (Math.abs(d1 - d0) > jumpLimit) continue
    segs.push({ x1: xs[i], y1: clampY(d0), x2: xs[i + 1], y2: clampY(d1) })
  }
  return segs
}

// ── VectorFieldOverlay ────────────────────────────────────────────────────
/**
 * SVG overlay that draws a 2D vector-field arrow grid.
 * - Dynamic arrow sizing: arrow length is proportional to field magnitude.
 * - Centered arrows with crisp SVG polygon arrowheads and anchor points.
 * - Gradient, Divergence, and Curl supported with clear color-mapping.
 */
function VectorFieldOverlay({ config, viewBounds, width, height }) {
  const COLS = 15
  const ROWS = 12
  const valid = Boolean(config && viewBounds && width && height)
  const [xL, xR, yB, yT] = viewBounds || [-6, 6, -4, 4]

  const compiledField = useMemo(() => {
    if (!config) return {}
    if (config.operation === 'gradient' && config.expr) {
      return { fComp: compileExpr(config.expr) }
    }
    if ((config.operation === 'divergence' || config.operation === 'curl') && config.components) {
      const byVar = {}
      for (const c of config.components) byVar[c.var] = c.expr
      return {
        pComp: compileExpr(byVar['x'] ?? '0'),
        qComp: compileExpr(byVar['y'] ?? '0'),
      }
    }
    return {}
  }, [config])

  const { arrows, heatmapCells } = useMemo(() => {
    if (!valid) return { arrows: [], heatmapCells: [] }
    const dx = (xR - xL) / COLS
    const dy = (yT - yB) / ROWS
    const cellW = width / COLS
    const cellH = height / ROWS
    const cellPx = Math.min(cellW, cellH)
    const maxArrowLen = cellPx * 0.85
    const minArrowLen = cellPx * 0.25

    const toSx = (wx) => ((wx - xL) / (xR - xL)) * width
    const toSy = (wy) => height - ((wy - yB) / (yT - yB)) * height
    const evalC = (c, xx, yy) => (evalAt(c, { x: xx, y: yy }) ?? NaN)

    const rawData = []
    const scalarCells = []
    let maxMag = 1e-6
    let maxAbsScalar = 1e-6
    const h = 1e-4

    for (let ci = 0; ci < COLS; ci++) {
      for (let ri = 0; ri < ROWS; ri++) {
        const wx = xL + (ci + 0.5) * dx
        const wy = yB + (ri + 0.5) * dy

        let vx = 0, vy = 0, scalarVal = null

        if (config.operation === 'gradient' && compiledField.fComp) {
          const fc = compiledField.fComp
          vx = (evalC(fc, wx + h, wy) - evalC(fc, wx - h, wy)) / (2 * h)
          vy = (evalC(fc, wx, wy + h) - evalC(fc, wx, wy - h)) / (2 * h)
        } else if ((config.operation === 'divergence' || config.operation === 'curl') && compiledField.pComp && compiledField.qComp) {
          const pc = compiledField.pComp
          const qc = compiledField.qComp
          vx = evalC(pc, wx, wy)
          vy = evalC(qc, wx, wy)

          if (config.operation === 'divergence') {
            const dPdx = (evalC(pc, wx + h, wy) - evalC(pc, wx - h, wy)) / (2 * h)
            const dQdy = (evalC(qc, wx, wy + h) - evalC(qc, wx, wy - h)) / (2 * h)
            const divVal = dPdx + dQdy
            if (isFinite(divVal)) {
              scalarVal = divVal
              if (Math.abs(divVal) > maxAbsScalar) maxAbsScalar = Math.abs(divVal)
            }
          } else {
            const dQdx = (evalC(qc, wx + h, wy) - evalC(qc, wx - h, wy)) / (2 * h)
            const dPdy = (evalC(pc, wx, wy + h) - evalC(pc, wx, wy - h)) / (2 * h)
            const curlZ = dQdx - dPdy
            if (isFinite(curlZ)) {
              scalarVal = curlZ
              if (Math.abs(curlZ) > maxAbsScalar) maxAbsScalar = Math.abs(curlZ)
            }
          }
        }

        if (scalarVal !== null) {
          scalarCells.push({
            x: ci * cellW,
            y: height - (ri + 1) * cellH,
            w: cellW + 0.5,
            h: cellH + 0.5,
            val: scalarVal,
          })
        }

        const mag = Math.hypot(vx, vy)
        if (isFinite(mag) && mag > 1e-9) {
          if (mag > maxMag) maxMag = mag
          rawData.push({ wx, wy, vx, vy, mag, scalarVal })
        }
      }
    }

    const heatmapCellsBuilt = scalarCells.map(cell => {
      const ratio = Math.max(-1, Math.min(1, cell.val / maxAbsScalar))
      const intensity = Math.abs(ratio)
      // Divergence: source (>0) warm red-orange, sink (<0) cool blue
      // Curl: CCW (>0) purple, CW (<0) teal
      let fill
      if (config.operation === 'divergence') {
        fill = ratio >= 0
          ? `rgba(239, 68, 68, ${(0.06 + intensity * 0.28).toFixed(3)})`
          : `rgba(56, 189, 248, ${(0.06 + intensity * 0.28).toFixed(3)})`
      } else {
        fill = ratio >= 0
          ? `rgba(168, 85, 247, ${(0.06 + intensity * 0.26).toFixed(3)})`
          : `rgba(20, 184, 166, ${(0.06 + intensity * 0.26).toFixed(3)})`
      }
      return { ...cell, fill }
    })

    const arrowsBuilt = rawData.map(item => {
      const sx = toSx(item.wx)
      const sy = toSy(item.wy)
      const normMag = Math.min(Math.sqrt(item.mag) / Math.sqrt(maxMag || 1), 1)
      const arrowLen = minArrowLen + normMag * (maxArrowLen - minArrowLen)
      const nx = item.vx / item.mag
      const ny = item.vy / item.mag
      const startX = sx - nx * (arrowLen * 0.4)
      const startY = sy + ny * (arrowLen * 0.4)
      const endX   = sx + nx * (arrowLen * 0.6)
      const endY   = sy - ny * (arrowLen * 0.6)

      const t = normMag
      let color
      if (t < 0.5) {
        const f = t / 0.5
        const r = Math.round(6 + f * (245 - 6))
        const g = Math.round(182 + f * (158 - 182))
        const b = Math.round(212 + f * (11 - 212))
        color = `rgb(${r},${g},${b})`
      } else {
        const f = (t - 0.5) / 0.5
        const r = Math.round(245 + f * (239 - 245))
        const g = Math.round(158 + f * (68 - 158))
        const b = Math.round(11 + f * (68 - 11))
        color = `rgb(${r},${g},${b})`
      }

      const headSize = Math.max(5, arrowLen * 0.32)
      const angle = Math.atan2(endY - startY, endX - startX)
      const p1x = endX - headSize * Math.cos(angle - 0.45)
      const p1y = endY - headSize * Math.sin(angle - 0.45)
      const p2x = endX - headSize * Math.cos(angle + 0.45)
      const p2y = endY - headSize * Math.sin(angle + 0.45)
      const polyPoints = `${endX.toFixed(1)},${endY.toFixed(1)} ${p1x.toFixed(1)},${p1y.toFixed(1)} ${p2x.toFixed(1)},${p2y.toFixed(1)}`

      return {
        startX, startY, endX, endY,
        polyPoints, color,
        cx: sx, cy: sy,
        mag: item.mag.toFixed(2),
      }
    })

    return { arrows: arrowsBuilt, heatmapCells: heatmapCellsBuilt }
  }, [valid, config, compiledField, xL, xR, yB, yT, width, height])

  if (!valid) return null

  return (
    <svg
      style={{ position: 'absolute', top: 0, left: 0, pointerEvents: 'none', overflow: 'visible' }}
      width={width}
      height={height}
      aria-hidden="true"
    >
      <defs>
        <filter id="vectorGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="0" stdDeviation="1.5" floodColor="#000" floodOpacity="0.5" />
        </filter>
      </defs>
      {/* Scalar Divergence / Curl Heatmap Overlay */}
      {heatmapCells.map((c, idx) => (
        <rect key={`hm-${idx}`} x={c.x} y={c.y} width={c.w} height={c.h} fill={c.fill} />
      ))}
      {arrows.map((a, i) => (
        <g key={i} opacity={0.9} filter="url(#vectorGlow)">
          <circle cx={a.cx} cy={a.cy} r={1.5} fill={a.color} opacity={0.7} />
          <line
            x1={a.startX} y1={a.startY}
            x2={a.endX} y2={a.endY}
            stroke={a.color} strokeWidth={1.8} strokeLinecap="round"
          />
          <polygon points={a.polyPoints} fill={a.color} />
        </g>
      ))}
    </svg>
  )
}

// ── ODE RK4 Solver Helper ─────────────────────────────────────────────────
function solveOdeRk4(rhsStrOrCompiled, x0, y0, xL, xR, yB, yT, steps = 140) {
  const comp = typeof rhsStrOrCompiled === 'string' ? compileExpr(rhsStrOrCompiled) : rhsStrOrCompiled
  if (!comp) return []
  const f = (x, y) => {
    const v = evalAt(comp, { x, y, t: x })
    return v !== null && isFinite(v) ? v : NaN
  }

  const yLimit = (yT - yB) * 4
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
    if (!isFinite(curY) || Math.abs(curY) > yLimit) break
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
    if (!isFinite(curY) || Math.abs(curY) > yLimit) break
    backwardPts.unshift({ x: curX, y: curY })
  }

  return [...backwardPts, ...forwardPts]
}

// ── OdeDirectionField ─────────────────────────────────────────────────────
/**
 * Interactive SVG slope field for dy/dx = f(x, y).
 * Features:
 * - Direction field slope hashes colored by slope value.
 * - Interactive initial condition (x0, y0): click or drag anywhere to reposition!
 * - Family of 7 solution curves using 4th-order Runge-Kutta (RK4).
 * - Highlighted active solution curve through the seed point.
 */
function OdeDirectionField({ config, viewBounds, width, height }) {
  const COLS = 22
  const ROWS = 16
  const [xL, xR, yB, yT] = viewBounds
  const { rhs } = config

  const [seedPoint, setSeedPoint] = useState(() => [0, 0])
  const [isDraggingSeed, setIsDraggingSeed] = useState(false)
  const [phaseMode, setPhaseMode] = useState(false)

  const rhsComp = useMemo(() => (rhs ? compileExpr(rhs) : null), [rhs])

  if (!rhs) return null

  const toSx = (wx) => ((wx - xL) / (xR - xL)) * width
  const toSy = (wy) => height - ((wy - yB) / (yT - yB)) * height
  const toWx = (sx) => xL + (sx / width) * (xR - xL)
  const toWy = (sy) => yB + ((height - sy) / height) * (yT - yB)

  // Phase Portrait mode: plot y on horizontal axis vs y' = f(x0, y) on vertical axis
  let phasePathD = ''
  const phaseFixedPts = []
  if (phaseMode && rhsComp) {
    const phaseN = 160
    const step = (xR - xL) / (phaseN - 1)
    let prevY = null
    let prevYp = null
    let dParts = []
    let penDown = false
    for (let i = 0; i < phaseN; i++) {
      const yVal = xL + i * step
      const yp = evalAt(rhsComp, { x: seedPoint[0], y: yVal, t: seedPoint[0] })
      if (yp === null || !isFinite(yp) || Math.abs(yp) > (yT - yB) * 5) {
        penDown = false
        prevY = yVal; prevYp = null
        continue
      }
      const sx = toSx(yVal)
      const sy = toSy(yp)
      dParts.push(`${penDown ? 'L' : 'M'}${sx.toFixed(1)},${sy.toFixed(1)}`)
      penDown = true
      if (prevYp !== null && prevYp * yp <= 0) {
        const frac = Math.abs(prevYp) / (Math.abs(prevYp) + Math.abs(yp) || 1)
        const eqY = prevY + frac * (yVal - prevY)
        phaseFixedPts.push({ y: eqY, sx: toSx(eqY), sy: toSy(0), stable: yp < prevYp })
      }
      prevY = yVal
      prevYp = yp
    }
    phasePathD = dParts.join(' ')
  }

  const dx = (xR - xL) / COLS
  const dy = (yT - yB) / ROWS
  const cellPx = Math.min((width / COLS), (height / ROWS))
  const segLen = cellPx * 0.48

  // Compute slope segments (cached compilation via rhsComp)
  const segments = []
  if (!phaseMode && rhsComp) {
    for (let ci = 0; ci <= COLS; ci++) {
      for (let ri = 0; ri <= ROWS; ri++) {
        const wx = xL + ci * dx
        const wy = yB + ri * dy
        const slope = evalAt(rhsComp, { x: wx, y: wy, t: wx })
        if (slope === null || !isFinite(slope)) continue

        const ang = Math.atan(slope)
        const sx = toSx(wx)
        const sy = toSy(wy)
        const halfX = (segLen / 2) * Math.cos(ang)
        const halfY = (segLen / 2) * Math.sin(ang)

        const norm = Math.min(Math.abs(slope) / 4, 1)
        let color
        if (slope >= 0) {
          const r = Math.round(180 + norm * 75)
          const g = Math.round(140 - norm * 60)
          color = `rgb(${r},${g},30)`
        } else {
          const b = Math.round(180 + norm * 75)
          const g = Math.round(140 - norm * 40)
          color = `rgb(30,${g},${b})`
        }

        segments.push({
          x1: sx - halfX, y1: sy + halfY,
          x2: sx + halfX, y2: sy - halfY,
          color,
        })
      }
    }
  }

  // Generate family of 7 solution curves
  const ySpan = yT - yB
  const yOffsets = [-0.35, -0.22, -0.10, 0, 0.10, 0.22, 0.35].map(frac => seedPoint[1] + frac * ySpan)

  const curves = !phaseMode && rhsComp ? yOffsets.map((y0, idx) => {
    const isMain = idx === 3
    const pts = solveOdeRk4(rhsComp, seedPoint[0], y0, xL, xR, yB, yT, 140)
    if (pts.length < 2) return null
    const pathD = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${toSx(p.x).toFixed(1)},${toSy(p.y).toFixed(1)}`)
      .join(' ')
    return { pathD, isMain }
  }).filter(Boolean) : []

  const handlePointerDown = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const sx = e.clientX - rect.left
    const sy = e.clientY - rect.top
    const wx = toWx(sx)
    const wy = toWy(sy)
    setSeedPoint([wx, wy])
    setIsDraggingSeed(true)
  }

  const handlePointerMove = (e) => {
    if (!isDraggingSeed) return
    const rect = e.currentTarget.getBoundingClientRect()
    const sx = e.clientX - rect.left
    const sy = e.clientY - rect.top
    setSeedPoint([toWx(sx), toWy(sy)])
  }

  const handlePointerUp = () => {
    setIsDraggingSeed(false)
  }

  const seedSx = toSx(seedPoint[0])
  const seedSy = toSy(seedPoint[1])

  return (
    <div
      style={{ position: 'absolute', top: 0, left: 0, width, height, pointerEvents: 'auto' }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      title="Click or drag anywhere to position initial condition (x₀, y₀)"
    >
      <svg
        style={{ width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}
        aria-label="ODE Slope Field and Integral Curves"
      >
        {/* Slope field lines */}
        {segments.map((s, i) => (
          <line
            key={i}
            x1={s.x1} y1={s.y1}
            x2={s.x2} y2={s.y2}
            stroke={s.color}
            strokeWidth={1.4}
            opacity={0.65}
          />
        ))}

        {/* Family of RK4 integral curves */}
        {curves.map((c, i) => (
          <path
            key={i}
            d={c.pathD}
            fill="none"
            stroke={c.isMain ? 'var(--accent, #2563eb)' : '#38bdf8'}
            strokeWidth={c.isMain ? 2.8 : 1.3}
            opacity={c.isMain ? 1.0 : 0.45}
            strokeDasharray={c.isMain ? 'none' : '4 3'}
          />
        ))}

        {/* Phase portrait mode (y vs y') */}
        {phaseMode && phasePathD && (
          <g>
            <path d={phasePathD} fill="none" stroke="#f59e0b" strokeWidth={2.5} />
            {phaseFixedPts.map((fp, i) => (
              <g key={`fp-${i}`} transform={`translate(${fp.sx}, ${fp.sy})`}>
                <circle r={5.5} fill={fp.stable ? '#16a34a' : '#ef4444'} stroke="#ffffff" strokeWidth={1.5} />
                <text
                  x={7} y={-8}
                  fontFamily="var(--font-mono, monospace)" fontSize={10} fontWeight="bold"
                  fill={fp.stable ? '#4ade80' : '#f87171'}
                >
                  y*={fp.y.toFixed(2)} ({fp.stable ? 'stable' : 'unstable'})
                </text>
              </g>
            ))}
          </g>
        )}

        {/* Interactive Seed Point Marker (x0, y0) */}
        {!phaseMode && (
          <g transform={`translate(${seedSx}, ${seedSy})`}>
            <circle r={9} fill="none" stroke="#2563eb" strokeWidth={2} opacity={0.4} />
            <circle r={5} fill="#2563eb" stroke="#ffffff" strokeWidth={2} />
            <rect
              x={10} y={-18} width={130} height={20}
              fill="var(--surface-raised, #1c1917)" stroke="var(--border-color, #44403c)"
              strokeWidth={1} rx={0}
            />
            <text
              x={15} y={-4}
              fontFamily="var(--font-mono, monospace)" fontSize={10} fontWeight="bold"
              fill="var(--content-primary, #ffffff)"
            >
              (x₀, y₀)=({seedPoint[0].toFixed(2)}, {seedPoint[1].toFixed(2)})
            </text>
          </g>
        )}
      </svg>

      {/* ODE Badge */}
      <div
        style={{
          position: 'absolute',
          bottom: 8,
          left: 8,
          background: 'var(--surface-raised, rgba(20,20,20,0.85))',
          border: '1px solid var(--border-color, #444)',
          padding: '4px 8px',
          fontFamily: 'var(--font-mono, monospace)',
          fontSize: '11px',
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          pointerEvents: 'auto',
          zIndex: 10,
        }}
        onClick={e => e.stopPropagation()}
      >
        <span style={{ color: 'var(--accent, #2563eb)', fontWeight: 'bold' }}>
          {phaseMode ? `Phase y′(y) at x₀=${seedPoint[0].toFixed(1)}` : `dy/dx = ${rhs}`}
        </span>
        <span style={{ color: 'var(--content-secondary, #888)' }}>·</span>
        <button
          type="button"
          onClick={() => setPhaseMode(m => !m)}
          style={{
            background: phaseMode ? '#f59e0b' : 'transparent',
            border: '1px solid var(--border-color, #555)',
            color: phaseMode ? '#000' : 'var(--content-primary, #fff)',
            padding: '1px 6px',
            fontSize: '10px',
            fontWeight: 700,
            cursor: 'pointer',
            fontFamily: 'inherit',
          }}
        >
          {phaseMode ? 'Slope Field' : 'Phase Portrait'}
        </button>
        {!phaseMode && (
          <button
            type="button"
            onClick={() => setSeedPoint([0, 0])}
            style={{
              background: 'transparent',
              border: '1px solid var(--border-color, #555)',
              color: 'var(--content-primary, #fff)',
              padding: '1px 5px',
              fontSize: '10px',
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            Reset (0,0)
          </button>
        )}
      </div>
    </div>
  )
}




// ── SeriesExpansionOverlay ──────────────────────────────────────────────
/**
 * Interactive SVG curve overlay for Taylor and Fourier partial sums.
 * Features:
 * - Real-time approximation curve in high-contrast amber (#f59e0b).
 * - Interactive order / harmonic stepper (n) with client-side reactive rendering.
 * - Gibbs phenomenon boundary lines for Fourier series.
 */
function SeriesExpansionOverlay({ config, viewBounds, width, height, onActiveNChange }) {
  const valid = Boolean(config && viewBounds && width && height)
  const [xL, xR, yB, yT] = viewBounds || [0, 1, 0, 1]
  const activeN = config ? (config.activeN ?? ((config.partial_sums?.length ?? 1) - 1)) : 0
  const activePartial = config?.partial_sums?.[activeN]
  const exprStr = activePartial?.expr || config?.expr || ''

  const compiled = useMemo(() => {
    if (!valid || !exprStr) return null
    return compileExpr(exprStr)
  }, [valid, exprStr])

  const pts = useMemo(() => {
    if (!valid || !compiled) return []
    const count = 200
    const step = (xR - xL) / (count - 1)
    const ySpan = yT - yB
    const res = []
    for (let i = 0; i < count; i++) {
      const wx = xL + i * step
      const wy = evalAt(compiled, { x: wx, t: wx })
      if (wy !== null && isFinite(wy) && Math.abs(wy) <= ySpan * 4) {
        const sx = ((wx - xL) / (xR - xL)) * width
        const sy = height - ((wy - yB) / ySpan) * height
        res.push({ sx, sy, wx, wy, valid: true })
      } else {
        res.push({ valid: false })
      }
    }
    return res
  }, [valid, compiled, xL, xR, yB, yT, width, height])

  const pathD = useMemo(() => {
    if (pts.length < 2) return ''
    let d = ''
    let penDown = false
    let prevWy = null
    const jumpCap = Math.max((yT - yB) * 1.5, 16)
    for (const p of pts) {
      if (!p.valid) {
        penDown = false
        prevWy = null
        continue
      }
      if (prevWy !== null && Math.abs(p.wy - prevWy) > jumpCap) {
        penDown = false
      }
      d += ` ${penDown ? 'L' : 'M'} ${p.sx.toFixed(1)} ${p.sy.toFixed(1)}`
      penDown = true
      prevWy = p.wy
    }
    return d
  }, [pts, yB, yT])

  // Gibbs phenomenon boundary markers for Fourier series on [-L, L]
  const gibbsMarkers = useMemo(() => {
    if (!valid || config?.operation !== 'fourier') return []
    const L = config.period === 'pi' || config.period === Math.PI ? Math.PI : (parseFloat(config.period) || Math.PI)
    const markers = []
    if (-L >= xL && -L <= xR) markers.push({ wx: -L, sx: ((-L - xL) / (xR - xL)) * width, label: '-L' })
    if (L >= xL && L <= xR) markers.push({ wx: L, sx: ((L - xL) / (xR - xL)) * width, label: '+L' })
    return markers
  }, [valid, config?.operation, config?.period, xL, xR, width])

  if (!valid) return null
  const totalN = config.partial_sums?.length || 1

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 12 }}>
      <svg width={width} height={height} style={{ width: '100%', height: '100%', position: 'absolute', inset: 0 }}>
        {/* Gibbs phenomenon boundary lines */}
        {gibbsMarkers.map((m, idx) => (
          <g key={idx}>
            <line
              x1={m.sx} y1={0} x2={m.sx} y2={height}
              stroke="#ef4444" strokeWidth="1.5" strokeDasharray="3 3" opacity="0.6"
            />
            <text
              x={m.sx + 4} y={20}
              fill="#ef4444" fontSize="10" fontFamily="var(--font-mono)" opacity="0.85"
            >
              Gibbs {m.label}
            </text>
          </g>
        ))}

        {/* Approximation curve */}
        {pathD && (
          <path
            d={pathD}
            fill="none"
            stroke="#f59e0b"
            strokeWidth="2.5"
            strokeDasharray="6 3"
          />
        )}
      </svg>

      {/* Floating interactive N stepper */}
      <div style={{
        position: 'absolute',
        bottom: 12,
        left: 12,
        pointerEvents: 'auto',
        background: 'var(--surface-raised)',
        border: '2px solid var(--border-color)',
        padding: '6px 12px',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        fontFamily: 'var(--font-mono)',
        fontSize: 12,
        boxShadow: '3px 3px 0 var(--border-color)',
      }}>
        <span style={{ fontWeight: 700, color: '#f59e0b' }}>
          {config.operation === 'fourier' ? 'Fourier Sₙ' : 'Taylor Pₙ'}
        </span>
        <button
          type="button"
          disabled={activeN <= 0}
          onClick={() => onActiveNChange?.(Math.max(0, activeN - 1))}
          style={{
            border: '1px solid var(--border-color)',
            background: 'var(--surface-base)',
            color: 'var(--content-primary)',
            cursor: activeN <= 0 ? 'not-allowed' : 'pointer',
            padding: '2px 8px',
            fontFamily: 'var(--font-mono)',
            fontWeight: 700,
          }}
          aria-label="Decrease series order"
        >−</button>
        <span style={{ fontWeight: 700, minWidth: 46, textAlign: 'center' }}>
          n = {activePartial?.n ?? activeN}
        </span>
        <button
          type="button"
          disabled={activeN >= totalN - 1}
          onClick={() => onActiveNChange?.(Math.min(totalN - 1, activeN + 1))}
          style={{
            border: '1px solid var(--border-color)',
            background: 'var(--surface-base)',
            color: 'var(--content-primary)',
            cursor: activeN >= totalN - 1 ? 'not-allowed' : 'pointer',
            padding: '2px 8px',
            fontFamily: 'var(--font-mono)',
            fontWeight: 700,
          }}
          aria-label="Increase series order"
        >+</button>
      </div>
    </div>
  )
}

/**
 * SolverOverlay:
 * - Plots root markers (dots on the x-axis) with exact coordinates.
 * - Plots system intersection point (target crosshairs).
 */
function SolverOverlay({ solverData, viewBounds, width, height }) {
  if (!solverData || !viewBounds || !width || !height) return null
  const [xL, xR, yB, yT] = viewBounds

  const toSx = (wx) => ((wx - xL) / (xR - xL)) * width
  const toSy = (wy) => height - ((wy - yB) / (yT - yB)) * height

  const realRoots = (solverData.roots || [])
    .filter(r => r.is_real && r.numeric != null && r.numeric >= xL && r.numeric <= xR)

  const intersection = solverData.intersection &&
    solverData.intersection.x >= xL && solverData.intersection.x <= xR &&
    solverData.intersection.y >= yB && solverData.intersection.y <= yT
      ? solverData.intersection
      : null

  if (realRoots.length === 0 && !intersection) return null

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 13 }}>
      <svg width={width} height={height} style={{ width: '100%', height: '100%', position: 'absolute', inset: 0 }}>
        {/* Real roots markers on x-axis (y = 0) */}
        {realRoots.map((r, idx) => {
          const sx = toSx(r.numeric)
          const sy = toSy(0)
          return (
            <g key={idx}>
              <line x1={sx} y1={sy - 10} x2={sx} y2={sy + 10} stroke="#ef4444" strokeWidth="2" />
              <circle cx={sx} cy={sy} r="5" fill="#ef4444" stroke="#ffffff" strokeWidth="1.5" />
              <text
                x={sx}
                y={sy - 14}
                fill="#ef4444"
                fontSize="11"
                fontWeight="700"
                fontFamily="var(--font-mono)"
                textAnchor="middle"
              >
                x={r.numeric}
              </text>
            </g>
          )
        })}

        {/* System intersection point */}
        {intersection && (
          <g>
            <circle cx={toSx(intersection.x)} cy={toSy(intersection.y)} r="6" fill="#2563eb" stroke="#ffffff" strokeWidth="2" />
            <line
              x1={toSx(intersection.x)}
              y1={0}
              x2={toSx(intersection.x)}
              y2={height}
              stroke="#2563eb"
              strokeWidth="1.5"
              strokeDasharray="4 4"
              opacity="0.6"
            />
            <line
              x1={0}
              y1={toSy(intersection.y)}
              x2={width}
              y2={toSy(intersection.y)}
              stroke="#2563eb"
              strokeWidth="1.5"
              strokeDasharray="4 4"
              opacity="0.6"
            />
            <text
              x={toSx(intersection.x) + 8}
              y={toSy(intersection.y) - 8}
              fill="#2563eb"
              fontSize="11"
              fontWeight="700"
              fontFamily="var(--font-mono)"
            >
              ({intersection.x}, {intersection.y})
            </text>
          </g>
        )}
      </svg>
    </div>
  )
}

const DEFAULT_X_MIN = -6
const DEFAULT_X_MAX = 6

export default function GraphCanvas2D({
  equations = [],
  activeCurveIndex = 0,
  overlayRectangles = [],
  showArea = false,
  showVolumeRev = false,
  areaValue = null,
  onAreaValue = null,
  regionVertices = null,
  showTangent = true,
  showDerivative = false,
  showGrid = true,
  markedX = null,
  xRangeMin = null,
  xRangeMax = null,
  extraVars = {},
  // Graph controls passed from App for the toolbar dropdown
  onShowAreaChange = null,
  onShowTangentChange = null,
  onShowDerivativeChange = null,
  onShowGridChange = null,
  onShowVolumeRevChange = null,
  // Vector, ODE & Series visualisation configs
  vectorVisConfig = null,   // { operation, expr?, wrt_vars?, components? }
  odeVisConfig = null,      // { rhs, wrt }
  seriesVisConfig = null,   // { operation, expr, partial_sums, activeN, period, point }
  onSeriesNChange = null,   // (newN) => void
  solverData = null,        // { operation_type: 'roots'|'system', roots?, intersection? }
}) {
  const mountRef        = useRef(null)
  const sceneRef        = useRef(null)
  const cameraRef       = useRef(null)
  const rendererRef     = useRef(null)
  const curveLinesRef   = useRef([])
  const derivLinesRef   = useRef([])
  const volRevMeshRef   = useRef(null)
  const tangentRef      = useRef(null)
  const slopePointRef   = useRef(null)
  const crossHRef       = useRef(null)
  const crossVRef       = useRef(null)
  const xDotRef         = useRef(null)
  const yDotRef         = useRef(null)
  const markedXLineRef  = useRef(null)
  const markedXDotRef   = useRef(null)
  const rectMeshRef     = useRef([])
  const areaMeshRef     = useRef(null)
  const regionMeshRef   = useRef(null)
  const axisRefs        = useRef([])
  const gridRefs        = useRef([])
  const animRef          = useRef(null)
  const animProgressRefs = useRef([])

  const viewRef      = useRef({ panX: 0, panY: 0, scale: 1 })
  const isDragging   = useRef(false)
  const lastPointer  = useRef({ x: 0, y: 0 })
  const lastPinch    = useRef(null)

  const showTangentRef   = useRef(showTangent)
  const showDerivativeRef = useRef(showDerivative)
  const showGridRef      = useRef(showGrid)
  useEffect(() => { showTangentRef.current = showTangent }, [showTangent])
  useEffect(() => { showDerivativeRef.current = showDerivative }, [showDerivative])
  useEffect(() => { showGridRef.current = showGrid }, [showGrid])

  const [hoverInfo,  setHoverInfo]  = useState(null)
  const [isExpanded, setIsExpanded] = useState(false)
  const [controlsOpen, setControlsOpen] = useState(false)
  const [viewBounds, setViewBounds] = useState(null)
  const [canvasSize, setCanvasSize] = useState({ w: 600, h: 400 })
  const [volRevVal,  setVolRevVal]  = useState(null)

  // Escape key to close expanded view
  useEffect(() => {
    if (!isExpanded) return
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setIsExpanded(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isExpanded])

  const rawXMin = xRangeMin ?? DEFAULT_X_MIN
  const rawXMax = xRangeMax ?? DEFAULT_X_MAX
  const xMin = rawXMin < rawXMax ? rawXMin : rawXMin
  const xMax = rawXMin < rawXMax ? rawXMax : rawXMin + 1

  const getViewBounds = useCallback(() => {
    const mount = mountRef.current
    if (!mount) return [xMin, xMax, -4, 4]
    const W = mount.clientWidth || 600
    const H = mount.clientHeight || 400
    const aspect = W / H
    const { panX, panY, scale } = viewRef.current
    const halfW = ((xMax - xMin) / 2) / scale
    const halfH = halfW / aspect
    const cx = (xMin + xMax) / 2 + panX
    return [cx - halfW, cx + halfW, panY - halfH, panY + halfH]
  }, [xMin, xMax])
  const getViewBoundsRef = useRef(null)
  getViewBoundsRef.current = getViewBounds

  const rebuildCamera = useCallback(() => {
    const cam = cameraRef.current; if (!cam) return
    const [l, r, b, t] = getViewBounds()
    cam.left = l; cam.right = r; cam.bottom = b; cam.top = t
    cam.updateProjectionMatrix()
    setViewBounds([l, r, b, t])
  }, [getViewBounds])

  const resampleAll = useCallback(() => {
    const [xL, xR, yB, yT] = getViewBoundsRef.current()
    const ySpan = Math.max(yT - yB, 1)
    curveLinesRef.current.forEach((entry) => {
      const { posAttr, expr, line } = entry
      if (!posAttr || !expr) return
      const segs = sample1DSegments(expr, xL, xR, N_POINTS, ySpan, extraVars)
      const arr = posAttr.array
      const maxSegs = Math.floor(MAX_SEG_VERTS / 2)
      const segCnt = Math.min(segs.length, maxSegs)
      for (let i = 0; i < segCnt; i++) {
        const s = segs[i]
        const base = i * 6
        arr[base]     = s.x1; arr[base + 1] = s.y1; arr[base + 2] = 0.01
        arr[base + 3] = s.x2; arr[base + 4] = s.y2; arr[base + 5] = 0.01
      }
      const vertCnt = segCnt * 2
      entry.vertCount = vertCnt
      posAttr.needsUpdate = true
      line.geometry.setDrawRange(0, vertCnt)
    })
    derivLinesRef.current.forEach(({ posAttr, expr, line }) => {
      if (!posAttr || !expr) return
      const segs = sampleDerivativeSegments(expr, xL, xR, N_POINTS, ySpan, extraVars)
      const arr = posAttr.array
      const maxSegs = Math.floor(MAX_SEG_VERTS / 2)
      const segCnt = Math.min(segs.length, maxSegs)
      for (let i = 0; i < segCnt; i++) {
        const s = segs[i]
        const base = i * 6
        arr[base]     = s.x1; arr[base + 1] = s.y1; arr[base + 2] = 0.005
        arr[base + 3] = s.x2; arr[base + 4] = s.y2; arr[base + 5] = 0.005
      }
      const vertCnt = segCnt * 2
      posAttr.needsUpdate = true
      line.geometry.setDrawRange(0, vertCnt)
      line.computeLineDistances()
    })

    // Active curve expression
    const activeExpr = curveLinesRef.current[activeCurveIndex]?.expr || curveLinesRef.current[0]?.expr

    // Volume of revolution numerical calculation
    if (activeExpr) {
      const pts = sample1D(activeExpr, xL, xR, 200, extraVars)
      const dx = (xR - xL) / (pts.length || 1)
      let sumY2 = 0
      pts.forEach(p => { if (isFinite(p.y)) sumY2 += p.y * p.y })
      setVolRevVal(Math.PI * sumY2 * dx)
    }

    // Area numerical calculation (V3)
    if (activeExpr && showArea) {
      const pts1 = sample1D(activeExpr, xL, xR, 200, extraVars)
      const secondExpr = equations.length >= 2 && activeCurveIndex === 0 ? equations[1]?.expr : null
      const pts2 = secondExpr ? sample1D(secondExpr, xL, xR, 200, extraVars) : null
      const dx = (xR - xL) / (pts1.length || 1)
      let sumArea = 0
      pts1.forEach((p, i) => {
        const y1 = p.y || 0
        const y2 = pts2?.[i]?.y || 0
        sumArea += Math.abs(y1 - y2)
      })
      onAreaValue?.(sumArea * dx)
    }
  }, [extraVars, activeCurveIndex, showArea, equations, onAreaValue])

  const buildStaticGeo = useCallback(() => {
    const scene = sceneRef.current; if (!scene) return
    axisRefs.current.forEach(o => scene.remove(o))
    gridRefs.current.forEach(o => scene.remove(o))
    axisRefs.current = []; gridRefs.current = []
    const [xL, xR, yB, yT] = getViewBounds()

    // ── BOLD AXES: Using thin mesh rectangles for crisp rendering ──
    const axMatPlane = new THREE.MeshBasicMaterial({ color: axColor(), depthWrite: false })
    const thick = Math.max((yT - yB) * 0.003, 0.02)

    // Bold X Axis
    const xAxGeo = new THREE.PlaneGeometry(xR - xL, thick)
    const xAxMesh = new THREE.Mesh(xAxGeo, axMatPlane)
    xAxMesh.position.set((xL + xR) / 2, 0, 0.001)
    scene.add(xAxMesh); axisRefs.current.push(xAxMesh)

    // Bold Y Axis
    const yAxGeo = new THREE.PlaneGeometry(thick, yT - yB)
    const yAxMesh = new THREE.Mesh(yAxGeo, axMatPlane)
    yAxMesh.position.set(0, (yB + yT) / 2, 0.001)
    scene.add(yAxMesh); axisRefs.current.push(yAxMesh)

    if (showGridRef.current) {
      const grdMat = new THREE.LineBasicMaterial({ color: gridColor() })
      const xStep = computeNiceStep(xR - xL)
      const yStep = computeNiceStep(yT - yB)
      for (let gx = Math.ceil(xL / xStep) * xStep; gx <= xR; gx += xStep) {
        const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(gx, yB, 0), new THREE.Vector3(gx, yT, 0)])
        const l = new THREE.Line(g, grdMat); scene.add(l); gridRefs.current.push(l)
      }
      for (let gy = Math.ceil(yB / yStep) * yStep; gy <= yT; gy += yStep) {
        const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(xL, gy, 0), new THREE.Vector3(xR, gy, 0)])
        const l = new THREE.Line(g, grdMat); scene.add(l); gridRefs.current.push(l)
      }
    }
  }, [getViewBounds])

  // ── Scene init ──────────────────────────────────────────────────────────
  useEffect(() => {
    const mount = mountRef.current
    const rect = mount.getBoundingClientRect()
    const W = Math.max(rect.width  || mount.clientWidth  || 600, 1)
    const H = Math.max(rect.height || mount.clientHeight || 400, 1)
    const aspect = W / H
    const halfW = (DEFAULT_X_MAX - DEFAULT_X_MIN) / 2
    const halfH = halfW / aspect

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(bgColor())
    sceneRef.current = scene

    const camera = new THREE.OrthographicCamera(DEFAULT_X_MIN, DEFAULT_X_MAX, halfH, -halfH, 0.1, 1000)
    camera.position.z = 10
    cameraRef.current = camera

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(window.devicePixelRatio)
    renderer.setSize(W, H)
    mount.appendChild(renderer.domElement)
    rendererRef.current = renderer

    // B6: initialize camera projection before building static geometry
    rebuildCamera()
    buildStaticGeo()

    // Tangent line
    const tlGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-20, 0, 0), new THREE.Vector3(20, 0, 0)
    ])
    const tlMat = new THREE.LineDashedMaterial({ color: 0x2563eb, dashSize: 0.18, gapSize: 0.1, linewidth: 1 })
    const tl = new THREE.Line(tlGeo, tlMat)
    tl.computeLineDistances(); tl.visible = false
    scene.add(tl); tangentRef.current = tl

    // Slope point
    const spGeo = new THREE.CircleGeometry(0.06, 24)
    const spMat = new THREE.MeshBasicMaterial({ color: 0x2563eb })
    const sp = new THREE.Mesh(spGeo, spMat)
    sp.visible = false; sp.renderOrder = 3
    scene.add(sp); slopePointRef.current = sp

    // Projection lines
    const makeProjectionLine = () => {
      const g = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)
      ])
      const m = new THREE.LineDashedMaterial({
        color: crossColor(), dashSize: 0.12, gapSize: 0.08, transparent: true, opacity: 0.7,
      })
      const l = new THREE.Line(g, m)
      l.computeLineDistances(); l.visible = false
      scene.add(l)
      return l
    }
    crossHRef.current = makeProjectionLine()
    crossVRef.current = makeProjectionLine()

    // Axis dots
    const dotGeo = new THREE.CircleGeometry(0.05, 16)
    const dotMat = new THREE.MeshBasicMaterial({ color: crossColor() })
    const xDot = new THREE.Mesh(dotGeo, dotMat.clone())
    const yDot = new THREE.Mesh(dotGeo, dotMat.clone())
    xDot.visible = false; yDot.visible = false
    xDot.renderOrder = 2; yDot.renderOrder = 2
    scene.add(xDot); scene.add(yDot)
    xDotRef.current = xDot; yDotRef.current = yDot

    // Marked X vertical line
    const mxGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, -20, 0), new THREE.Vector3(0, 20, 0)
    ])
    const mxMat = new THREE.LineDashedMaterial({
      color: 0xdc2626, dashSize: 0.15, gapSize: 0.1, transparent: true, opacity: 0.8
    })
    const mxLine = new THREE.Line(mxGeo, mxMat)
    mxLine.computeLineDistances(); mxLine.visible = false
    scene.add(mxLine); markedXLineRef.current = mxLine

    const mxDotGeo = new THREE.CircleGeometry(0.07, 20)
    const mxDot = new THREE.Mesh(mxDotGeo, new THREE.MeshBasicMaterial({ color: 0xdc2626 }))
    mxDot.visible = false; mxDot.renderOrder = 4
    scene.add(mxDot); markedXDotRef.current = mxDot

    const el = renderer.domElement

    function getWorld(cx, cy) {
      const r = el.getBoundingClientRect()
      const [xL, xR, yB, yT] = getViewBounds()
      return {
        x: xL + ((cx - r.left) / r.width)  * (xR - xL),
        y: yT - ((cy - r.top)  / r.height) * (yT - yB),
      }
    }

    el.addEventListener('mousedown', e => {
      isDragging.current = true
      lastPointer.current = { x: e.clientX, y: e.clientY }
      el.style.cursor = 'grabbing'
    })
    const onWindowMouseUp = () => {
      isDragging.current = false
      if (el) el.style.cursor = 'crosshair'
    }
    window.addEventListener('mouseup', onWindowMouseUp)

    el.addEventListener('mousemove', e => {
      if (isDragging.current) {
        const r = el.getBoundingClientRect()
        const dx = e.clientX - lastPointer.current.x
        const dy = e.clientY - lastPointer.current.y
        lastPointer.current = { x: e.clientX, y: e.clientY }
        const [xL, xR, yB, yT] = getViewBounds()
        viewRef.current.panX -= (dx / r.width)  * (xR - xL)
        viewRef.current.panY += (dy / r.height) * (yT - yB)
        rebuildCamera(); resampleAll(); buildStaticGeo()
        tl.visible = false; sp.visible = false
        crossHRef.current.visible = false; crossVRef.current.visible = false
        xDot.visible = false; yDot.visible = false
        setHoverInfo(null)
        return
      }

      const w = getWorld(e.clientX, e.clientY)
      const curves = curveLinesRef.current
      if (!curves.length) { setHoverInfo(null); return }

      // B12: Snapping hover to nearest curve among all curves (compiled once per curve)
      let bestCompiled = null
      let bestY = null
      let bestDist  = Infinity
      curves.forEach(({ expr }) => {
        if (!expr) return
        const comp = compileExpr(expr)
        const y = evalAt(comp, { x: w.x, ...extraVars })
        if (y === null || !isFinite(y)) return
        const d = Math.abs(y - w.y)
        if (d < bestDist) { bestDist = d; bestCompiled = comp; bestY = y }
      })
      if (!bestCompiled || bestY === null) { setHoverInfo(null); return }

      const midPt = { x: w.x, y: bestY }
      const dx2 = 0.0001
      const yMinus = evalAt(bestCompiled, { x: w.x - dx2, ...extraVars })
      const yPlus  = evalAt(bestCompiled, { x: w.x + dx2, ...extraVars })
      const slope = (yMinus !== null && yPlus !== null && isFinite(yMinus) && isFinite(yPlus))
        ? (yPlus - yMinus) / (2 * dx2)
        : 0
      const angleDeg = (Math.atan(slope) * 180 / Math.PI)

      if (showTangentRef.current) {
        const extend = (getViewBounds()[1] - getViewBounds()[0]) * 0.35
        const x0t = midPt.x - extend; const x1t = midPt.x + extend
        const y0t = midPt.y + slope * (x0t - midPt.x)
        const y1t = midPt.y + slope * (x1t - midPt.x)
        const tlPos = tl.geometry.getAttribute('position')
        tlPos.setXYZ(0, x0t, y0t, 0.03); tlPos.setXYZ(1, x1t, y1t, 0.03)
        tlPos.needsUpdate = true; tl.computeLineDistances(); tl.visible = true
        sp.position.set(midPt.x, midPt.y, 0.04); sp.visible = true
      } else {
        tl.visible = false; sp.visible = false
      }

      const [xL, , yB] = getViewBounds()
      const ch = crossHRef.current
      const cv = crossVRef.current
      const chPos = ch.geometry.getAttribute('position')
      chPos.setXYZ(0, xL, midPt.y, 0.02); chPos.setXYZ(1, midPt.x, midPt.y, 0.02)
      chPos.needsUpdate = true; ch.computeLineDistances(); ch.visible = true
      const cvPos = cv.geometry.getAttribute('position')
      cvPos.setXYZ(0, midPt.x, yB, 0.02); cvPos.setXYZ(1, midPt.x, midPt.y, 0.02)
      cvPos.needsUpdate = true; cv.computeLineDistances(); cv.visible = true

      xDot.position.set(midPt.x, 0, 0.03); xDot.visible = true
      yDot.position.set(0, midPt.y, 0.03); yDot.visible = true

      setHoverInfo({
        x: midPt.x.toFixed(4),
        y: midPt.y.toFixed(4),
        slope: slope.toFixed(4),
        angle: angleDeg.toFixed(1),
        wx: midPt.x,
        wy: midPt.y,
      })
    })

    el.addEventListener('mouseleave', () => {
      tl.visible = false; sp.visible = false
      crossHRef.current.visible = false; crossVRef.current.visible = false
      xDot.visible = false; yDot.visible = false
      setHoverInfo(null)
    })

    el.addEventListener('wheel', e => {
      e.preventDefault()
      const factor = e.deltaY > 0 ? 0.88 : 1.14
      viewRef.current.scale = Math.max(0.02, Math.min(100, viewRef.current.scale * factor))
      rebuildCamera(); resampleAll(); buildStaticGeo()
    }, { passive: false })

    el.addEventListener('dblclick', () => {
      viewRef.current = { panX: 0, panY: 0, scale: 1 }
      rebuildCamera(); resampleAll(); buildStaticGeo()
    })

    el.addEventListener('touchstart', e => {
      if (e.touches.length === 1) {
        isDragging.current = true
        lastPointer.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
        lastPinch.current = null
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
        const r = el.getBoundingClientRect()
        const dx = e.touches[0].clientX - lastPointer.current.x
        const dy = e.touches[0].clientY - lastPointer.current.y
        lastPointer.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
        const [xL, xR, yB, yT] = getViewBounds()
        viewRef.current.panX -= (dx / r.width)  * (xR - xL)
        viewRef.current.panY += (dy / r.height) * (yT - yB)
        rebuildCamera(); resampleAll(); buildStaticGeo()
      } else if (e.touches.length === 2 && lastPinch.current !== null) {
        const d = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        )
        viewRef.current.scale = Math.max(0.02, Math.min(100, viewRef.current.scale * (d / lastPinch.current)))
        lastPinch.current = d; rebuildCamera(); resampleAll(); buildStaticGeo()
      }
    }, { passive: true })
    el.addEventListener('touchend', () => { isDragging.current = false; lastPinch.current = null })

    animProgressRefs.current = [1]
    const animate = () => {
      animRef.current = requestAnimationFrame(animate)
      curveLinesRef.current.forEach((entry, i) => {
        const p = animProgressRefs.current[i] ?? 1
        if (p < 1) {
          animProgressRefs.current[i] = Math.min(1, p + 0.04)
          const total = entry.vertCount ?? MAX_SEG_VERTS
          const evenVerts = Math.floor((animProgressRefs.current[i] * total) / 2) * 2
          entry.line.geometry.setDrawRange(0, evenVerts)
        }
      })
      renderer.render(scene, camera)
    }
    animate()

    const ro = new ResizeObserver(() => {
      const nW = Math.max(mount.clientWidth  || mount.getBoundingClientRect().width  || 600, 1)
      const nH = Math.max(mount.clientHeight || mount.getBoundingClientRect().height || 400, 1)
      if (nW > 0 && nH > 0) {
        renderer.setSize(nW, nH)
        rebuildCamera()
        resampleAll()
        buildStaticGeo()
        setCanvasSize({ w: nW, h: nH })
      }
    })
    ro.observe(mount)
    setViewBounds(getViewBounds()); setCanvasSize({ w: W, h: H })

    return () => {
      window.removeEventListener('mouseup', onWindowMouseUp)
      cancelAnimationFrame(animRef.current); ro.disconnect(); renderer.dispose()
      if (mount.contains(renderer.domElement)) mount.removeChild(renderer.domElement)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Theme sync ──────────────────────────────────────────────────────────
  useEffect(() => {
    const apply = () => {
      const scene = sceneRef.current; if (!scene) return
      scene.background = new THREE.Color(bgColor())
      const cc = curveColors()
      curveLinesRef.current.forEach(({ line }, i) => {
        if (line) line.material.color.set(cc[i % cc.length])
      })
      derivLinesRef.current.forEach(({ line }) => {
        if (line) line.material.color.set(derivColor())
      })
      axisRefs.current.forEach(l => l.material.color.set(axColor()))
      gridRefs.current.forEach(l => l.material.color.set(gridColor()))
      if (areaMeshRef.current) areaMeshRef.current.material.color.set(areaColor())
      if (crossHRef.current) crossHRef.current.material.color.set(crossColor())
      if (crossVRef.current) crossVRef.current.material.color.set(crossColor())
      if (xDotRef.current) xDotRef.current.material.color.set(crossColor())
      if (yDotRef.current) yDotRef.current.material.color.set(crossColor())
    }
    const obs = new MutationObserver(apply)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [])


  // ── extraVars change → resample (free-param sliders) ────────────────────
  useEffect(() => {
    resampleAll()
  }, [extraVars, resampleAll])

  // ── Grid toggle effect ───────────────────────────────────────────────────
  useEffect(() => {
    buildStaticGeo()
  }, [showGrid, buildStaticGeo])

  // ── Sync equations → Three.js lines ────────────────────────────────────
  // exprKey: stable string that changes only when an expression text changes,
  // not when React creates a new array reference with the same contents.
  const exprKey = equations.map(e => e.expr).join('|')
  useEffect(() => {
    const scene = sceneRef.current; if (!scene) return
    const cc = curveColors()
    const existingCount = curveLinesRef.current.length

    while (curveLinesRef.current.length > equations.length) {
      const { line } = curveLinesRef.current.pop()
      scene.remove(line)
    }
    while (derivLinesRef.current.length > equations.length) {
      const { line } = derivLinesRef.current.pop()
      scene.remove(line)
    }

    equations.forEach((eq, i) => {
      if (i < existingCount && curveLinesRef.current[i]) {
        curveLinesRef.current[i].line.material.color.set(cc[i % cc.length])
        curveLinesRef.current[i].expr = eq.expr
      } else {
        const positions = new Float32Array(MAX_SEG_VERTS * 3)
        const geo = new THREE.BufferGeometry()
        const posAttr = new THREE.Float32BufferAttribute(positions, 3)
        posAttr.setUsage(THREE.DynamicDrawUsage)
        geo.setAttribute('position', posAttr)
        const mat = new THREE.LineBasicMaterial({ color: cc[i % cc.length], linewidth: 2 })
        const line = new THREE.LineSegments(geo, mat)
        scene.add(line)
        curveLinesRef.current[i] = { line, posAttr, expr: eq.expr, vertCount: 0 }
        animProgressRefs.current[i] = 0
      }

      // Derivative overlay line
      if (i < derivLinesRef.current.length && derivLinesRef.current[i]) {
        derivLinesRef.current[i].expr = eq.expr
        derivLinesRef.current[i].line.visible = showDerivative
      } else {
        const positions = new Float32Array(MAX_SEG_VERTS * 3)
        const geo = new THREE.BufferGeometry()
        const posAttr = new THREE.Float32BufferAttribute(positions, 3)
        posAttr.setUsage(THREE.DynamicDrawUsage)
        geo.setAttribute('position', posAttr)
        const mat = new THREE.LineDashedMaterial({
          color: derivColor(), linewidth: 1.5, dashSize: 0.15, gapSize: 0.08, transparent: true, opacity: 0.75
        })
        const line = new THREE.LineSegments(geo, mat)
        line.visible = showDerivative
        scene.add(line)
        derivLinesRef.current[i] = { line, posAttr, expr: eq.expr }
      }
    })

    resampleAll()

    // ── B5: Area Shading Mesh — uses active curve ──
    if (!showArea || equations.length < 1) {
      if (areaMeshRef.current) {
        scene.remove(areaMeshRef.current)
        areaMeshRef.current.geometry.dispose()
        areaMeshRef.current.material.dispose()
        areaMeshRef.current = null
      }
    } else {
      const [xL, xR] = getViewBounds()
      const primaryExpr = equations[activeCurveIndex]?.expr || equations[0]?.expr
      const expr2 = (equations.length >= 2 && activeCurveIndex === 0) ? equations[1].expr : null
      if (areaMeshRef.current) {
        buildAreaMesh(primaryExpr, expr2, xL, xR, extraVars, areaMeshRef.current)
      } else {
        const am = buildAreaMesh(primaryExpr, expr2, xL, xR, extraVars)
        scene.add(am)
        areaMeshRef.current = am
      }
    }

    // ── Volume of Revolution Mesh ──
    if (!showVolumeRev || equations.length < 1) {
      if (volRevMeshRef.current) {
        scene.remove(volRevMeshRef.current)
        volRevMeshRef.current.geometry.dispose()
        volRevMeshRef.current.material.dispose()
        volRevMeshRef.current = null
      }
    } else {
      const [xL, xR] = getViewBounds()
      const targetExpr = equations[activeCurveIndex]?.expr || equations[0].expr
      if (volRevMeshRef.current) {
        buildVolRevMesh(targetExpr, xL, xR, extraVars, volRevMeshRef.current)
      } else {
        const vm = buildVolRevMesh(targetExpr, xL, xR, extraVars)
        scene.add(vm)
        volRevMeshRef.current = vm
      }
    }
  }, [equations.length, exprKey, showArea, showVolumeRev, resampleAll, getViewBounds, showDerivative, activeCurveIndex, extraVars])

  // ── Show/hide derivative overlays ─────────────────────────────────────────
  useEffect(() => {
    derivLinesRef.current.forEach(({ line }) => {
      if (line) line.visible = showDerivative
    })
    if (showDerivative) resampleAll()
  }, [showDerivative, resampleAll])

  // ── Marked X vertical line ───────────────────────────────────────────────
  useEffect(() => {
    const mxLine = markedXLineRef.current
    const mxDot  = markedXDotRef.current
    if (!mxLine || !mxDot) return

    if (markedX == null) {
      mxLine.visible = false; mxDot.visible = false; return
    }

    const pos = mxLine.geometry.getAttribute('position')
    pos.setXYZ(0, markedX, -50, 0.01); pos.setXYZ(1, markedX, 50, 0.01)
    pos.needsUpdate = true; mxLine.computeLineDistances(); mxLine.visible = true

    const targetExpr = curveLinesRef.current[activeCurveIndex]?.expr || curveLinesRef.current[0]?.expr
    if (targetExpr) {
      const [pt] = sample1D(targetExpr, markedX, markedX, 1, extraVars)
      if (pt) {
        mxDot.position.set(markedX, pt.y, 0.05); mxDot.visible = true
      }
    }
  }, [markedX, activeCurveIndex, extraVars])

  // ── Riemann rectangles ───────────────────────────────────────────────────
  useEffect(() => {
    const scene = sceneRef.current; if (!scene) return
    const rects = overlayRectangles
    const pool  = rectMeshRef.current

    while (pool.length < rects.length) {
      const geo  = new THREE.PlaneGeometry(1, 1)
      const posArr = geo.getAttribute('position')
      posArr.setUsage(THREE.DynamicDrawUsage)
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: areaColor(), transparent: true, opacity: 0.15, side: THREE.DoubleSide, depthWrite: false,
      }))
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geo),
        new THREE.LineBasicMaterial({ color: areaColor(), transparent: true, opacity: 0.6 })
      )
      scene.add(fill); scene.add(edges)
      pool.push({ fill, edges })
    }

    rects.forEach(({ x0, x1, height }, i) => {
      const w = x1 - x0; const h = Math.abs(height)
      const cx = x0 + w / 2; const cy = height / 2
      const { fill, edges } = pool[i]
      fill.scale.set(w, h, 1);   fill.position.set(cx, cy, 0.05);  fill.visible  = true
      edges.scale.set(w, h, 1);  edges.position.set(cx, cy, 0.05); edges.visible = true
    })

    for (let i = rects.length; i < pool.length; i++) {
      pool[i].fill.visible  = false
      pool[i].edges.visible = false
    }
  }, [overlayRectangles])

  // ── Region polygon from /integral-order ──────────────────────────────────
  useEffect(() => {
    const scene = sceneRef.current; if (!scene) return
    if (regionMeshRef.current) {
      scene.remove(regionMeshRef.current)
      regionMeshRef.current.geometry.dispose()
      regionMeshRef.current.material.dispose()
      regionMeshRef.current = null
    }
    if (!regionVertices || regionVertices.length < 3) return
    const pts   = regionVertices.map(([x, y]) => new THREE.Vector2(x, y))
    const shape = new THREE.Shape(pts)
    const geo   = new THREE.ShapeGeometry(shape)
    const mat   = new THREE.MeshBasicMaterial({
      color: areaColor(), transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false,
    })
    const mesh  = new THREE.Mesh(geo, mat)
    mesh.position.z = 0.02
    scene.add(mesh)
    regionMeshRef.current = mesh
  }, [regionVertices])

  const resetView = () => {
    viewRef.current = { panX: 0, panY: 0, scale: 1 }
    rebuildCamera(); resampleAll(); buildStaticGeo()
  }

  return (
    <div className={`${styles.wrapper} ${isExpanded ? styles.expanded : ''}`}>
      <div className={styles.toolbar}>
        <span className={styles.label}>2D Graph</span>
        <div className={styles.legend}>
          {equations.map((eq, i) => {
            const cc = isDark() ? CURVE_COLORS_DARK : CURVE_COLORS_LIGHT
            const hex = `#${cc[i % cc.length].toString(16).padStart(6, '0')}`
            return (
              <span key={eq.id} className={styles.legendItem}>
                <span className={styles.legendDot} style={{ background: hex }} />
                <span className={styles.legendExpr}>{eq.expr || '—'}</span>
              </span>
            )
          })}
          {showDerivative && equations.length > 0 && (
            <span className={styles.legendItem}>
              <span className={styles.legendDot} style={{ background: '#d97706', borderRadius: 0, width: 14, height: 2, marginRight: 2 }} />
              <span className={styles.legendExpr}>f′(x)</span>
            </span>
          )}
        </div>
        <div className={styles.toolbarRight}>
          {showArea && (
            <span className={styles.areaBadge} title="Area shading enabled">
              {areaValue != null ? `∫ Area = ${areaValue.toFixed(3)}` : '∫ Area'}
            </span>
          )}
          {showVolumeRev && volRevVal != null && (
            <span className={styles.volumeRevBadge} title="Volume of solid of revolution (around X-axis: π∫y² dx)">
              π·∫y² dx ≈ {volRevVal.toFixed(2)}
            </span>
          )}
          {hoverInfo && (
            <span className={styles.coordBadge}>
              <span>x={hoverInfo.x}</span>
              <span>y={hoverInfo.y}</span>
              <span className={styles.slopeBadge}>m={hoverInfo.slope}</span>
              <span className={styles.angleBadge}>{hoverInfo.angle}°</span>
            </span>
          )}
          {/* Graph controls dropdown button */}
          <div className={styles.ctrlWrap}>
            <button
              className={`${styles.toolBtn} ${controlsOpen ? styles.toolBtnActive : ''}`}
              onClick={() => setControlsOpen(o => !o)}
              title="Graph controls"
              aria-label="Toggle graph controls"
              aria-expanded={controlsOpen}
            >
              <span className="material-symbols-outlined">settings</span>
            </button>
            {controlsOpen && (
              <>
                <div className={styles.ctrlOverlay} onClick={() => setControlsOpen(false)} />
                <div className={styles.ctrlDropdown}>
                  {[
                    { label: 'Area shading',        value: showArea,       cb: onShowAreaChange },
                    { label: 'Tangent line',         value: showTangent,    cb: onShowTangentChange },
                    { label: "Derivative f′(x)",     value: showDerivative, cb: onShowDerivativeChange },
                    { label: 'Grid',                 value: showGrid,       cb: onShowGridChange },
                    { label: 'Volume of Revolution', value: showVolumeRev,  cb: onShowVolumeRevChange },
                  ].map(({ label, value, cb }) => (
                    <label key={label} className={styles.ctrlRow}>
                      <input type="checkbox" className={styles.ctrlCheck}
                        checked={value}
                        onChange={e => cb?.(e.target.checked)} />
                      {label}
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
          <button className={styles.toolBtn} onClick={resetView} title="Reset view">
            <svg xmlns="http://www.w3.org/2000/svg" height="18px" viewBox="0 -960 960 960" width="18px" fill="currentColor" aria-hidden="true">
              <path d="M480-320v-100q0-25 17.5-42.5T540-480h100v60H540v100h-60Zm60 240q-25 0-42.5-17.5T480-140v-100h60v100h100v60H540Zm280-240v-100H720v-60h100q25 0 42.5 17.5T880-420v100h-60ZM720-80v-60h100v-100h60v100q0 25-17.5 42.5T820-80H720Zm111-480h-83q-26-88-99-144t-169-56q-117 0-198.5 81.5T200-480q0 72 32.5 132t87.5 98v-110h80v240H160v-80h94q-62-50-98-122.5T120-480q0-75 28.5-140.5t77-114q48.5-48.5 114-77T480-840q129 0 226.5 79.5T831-560Z"/>
            </svg>
          </button>
          <button className={styles.toolBtn} onClick={() => setIsExpanded(e => !e)}
            title={isExpanded ? 'Collapse' : 'Expand'}>
            <svg xmlns="http://www.w3.org/2000/svg" height="18px" viewBox="0 -960 960 960" width="18px" fill="currentColor" aria-hidden="true">
              <path d="M200-200v-240h80v160h160v80H200Zm480-320v-160H520v-80h240v240h-80Z"/>
            </svg>
          </button>
        </div>
      </div>

      <div className={styles.canvasWrap}>
        <div className={styles.canvas} ref={mountRef} />
        <TickLabels
          viewBounds={viewBounds}
          canvasW={canvasSize.w}
          canvasH={canvasSize.h}
          hoverInfo={hoverInfo}
        />
        {viewBounds && vectorVisConfig && (
          <VectorFieldOverlay
            config={vectorVisConfig}
            viewBounds={viewBounds}
            width={canvasSize.w}
            height={canvasSize.h}
          />
        )}
        {viewBounds && odeVisConfig && (
          <OdeDirectionField
            config={odeVisConfig}
            viewBounds={viewBounds}
            width={canvasSize.w}
            height={canvasSize.h}
          />
        )}
        {viewBounds && seriesVisConfig && (
          <SeriesExpansionOverlay
            config={seriesVisConfig}
            viewBounds={viewBounds}
            width={canvasSize.w}
            height={canvasSize.h}
            onActiveNChange={onSeriesNChange}
          />
        )}
        {viewBounds && solverData && (
          <SolverOverlay
            solverData={solverData}
            viewBounds={viewBounds}
            width={canvasSize.w}
            height={canvasSize.h}
          />
        )}
      </div>

      <p className={styles.hint}>
        Drag to pan · scroll to zoom · double-click to reset · hover for slope &amp; angle
      </p>
    </div>
  )
}
