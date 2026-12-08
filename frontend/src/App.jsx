import React, { useState, useCallback, useEffect } from 'react'
import EquationInput from './components/EquationInput/EquationInput'
import GraphCanvas2D from './components/GraphCanvas2D/GraphCanvas2D'
import GraphCanvas3D from './components/GraphCanvas3D/GraphCanvas3D'
import { detectFreeParams } from './lib/freeParams'
import { suggestFix } from './lib/smartSyntax'
import { compileExpr, evalAt } from './lib/mathEval'
import StepPanel from './components/StepPanel/StepPanel'
import RiemannControls from './components/RiemannControls/RiemannControls'
import RegionToggle from './components/RegionToggle/RegionToggle'
import LoadingBar from './components/shared/LoadingBar'
import { solve as callSolve, riemann as callRiemann, gradient as callGradient, divergence as callDivergence, curl as callCurl, ode as callOde, series as callSeries, specialSolve as callSpecialSolve } from './lib/apiClient'
import styles from './App.module.css'

const CSS_COLOR_VARS = [
  '--content-primary',
  '--color-info',
  '--color-error',
  '--color-success',
  '--color-warning',
  '--color-purple'
]

const EXAMPLE_EXPRS = [
  { label: 'x² sin x', expr: 'x^2*sin(x)', wrt: 'x', operation: 'derivative' },
  { label: 'eˣ cos x', expr: 'exp(x)*cos(x)', wrt: 'x', operation: 'derivative' },
  { label: '∫ x² [0,3]', expr: 'x^2', wrt: 'x', operation: 'integral', bounds: [0, 3] },
  { label: 'x²y³ ∂/∂x', expr: 'x^2*y^3', wrt: 'x', operation: 'derivative' },
  { label: '∇(x²+y²)', expr: 'x^2+y^2', wrt: 'x', operation: 'gradient' },
  { label: 'dy/dx = xy', expr: 'x*y', wrt: 'x', operation: 'ode' },
  { label: 'Taylor sin(x)', expr: 'sin(x)', wrt: 'x', operation: 'taylor' },
  { label: 'Fourier x', expr: 'x', wrt: 'x', operation: 'fourier' },
]

let _nextId = 1
function makeEq(expr = '') {
  return { id: String(_nextId++), expr, result: null, error: null, suggestion: null, loading: false, isLocal: false, steps: [], numericSample: [], operationType: null, components: [], narration: null, partial_sums: [] }
}

function SunIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="5" />
      <line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" />
      <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
      <line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" />
      <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
    </svg>
  )
}
function MoonIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  )
}

function useTheme() {
  const [theme, setTheme] = useState(() => {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('pneutn-theme')
      if (stored) return stored
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    }
    return 'light'
  })
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    localStorage.setItem('pneutn-theme', theme)
  }, [theme])
  const toggle = useCallback(() => setTheme(t => t === 'dark' ? 'light' : 'dark'), [])
  return { theme, toggle }
}

export default function App() {
  const { theme, toggle: toggleTheme } = useTheme()
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [savedEquations, setSavedEquations] = React.useState(() => {
    try { return JSON.parse(localStorage.getItem('pneutn-saved') || '[]') } catch { return [] }
  })

  const [equations, setEquations] = useState([makeEq('')])
  const [activeId, setActiveId] = useState(equations[0].id)
  const [graphMode, setGraphMode] = useState('2d')
  
  // Track resolved hex colors from CSS tokens
  const [themeColors, setThemeColors] = useState(['#1a1917', '#2563eb', '#dc2626', '#16a34a', '#d97706', '#7c3aed'])
  
  useEffect(() => {
    // Wait for the theme attribute to be applied to the document
    const timer = setTimeout(() => {
      const computed = getComputedStyle(document.documentElement)
      const resolved = CSS_COLOR_VARS.map(v => computed.getPropertyValue(v).trim())
      setThemeColors(resolved)
    }, 10)
    return () => clearTimeout(timer)
  }, [theme])
  const [riemannRects, setRiemannRects] = useState([])
  // U1: surface Riemann results to parent
  const [_riemannSumResult, setRiemannSumResult] = useState(null)
  const [showArea, setShowArea] = useState(false)
  // V3: area numeric value
  const [areaValue, setAreaValue] = useState(null)
  const [regionVertices, setRegionVertices] = useState(null)
  const [activeExamplePatch, setActiveExamplePatch] = useState(null)
  const [mobilePanel, setMobilePanel] = useState('input')

  // Free parameter slider values keyed by param name
  const [paramValues, setParamValues] = useState({})

  // Operation mode — tracks the kind of last completed solve for visualization routing
  // 'scalar' | 'vector_gradient' | 'vector_divergence' | 'vector_curl' | 'ode'
  const [operationMode, setOperationMode] = useState('scalar')

  // Vector, ODE, Series & Solver visualisation configs
  const [vectorVisConfig, setVectorVisConfig] = useState(null)

  // { rhs: string, wrt: string } — for plotting the slope field
  const [odeVisConfig, setOdeVisConfig] = useState(null)

  // Series (Taylor & Fourier) visualisation config
  const [seriesVisConfig, setSeriesVisConfig] = useState(null)
  // { operation: 'taylor'|'fourier', expr: string, partial_sums: [...], activeN: number }

  // Special solver (roots, system, Laplace) result for root/intersection overlays
  const [solverData, setSolverData] = useState(null)
  const [systemPlotCurves, setSystemPlotCurves] = useState([])


  // 3D Riemann bars
  const [showRiemannBars3D, setShowRiemannBars3D] = useState(false)
  const [riemannBars3DRects, setRiemannBars3DRects] = useState([])
  const [riemannBars3DError, setRiemannBars3DError] = useState(null)

  // B1: dynamic Riemann bounds (replaces hardcoded [0,4])
  const [riemannBoundsLo, setRiemannBoundsLo] = useState('0')
  const [riemannBoundsHi, setRiemannBoundsHi] = useState('4')

  // 2D graph parameter controls
  const [showTangent, setShowTangent] = useState(true)
  const [showDerivative, setShowDerivative] = useState(false)
  const [showGrid, setShowGrid] = useState(true)
  const [showVolumeRev, setShowVolumeRev] = useState(false)
  const [markedX, setMarkedX] = useState(null)
  const [markedXInput, setMarkedXInput] = useState('')

  // 3D graph parameter & limit controls (U3: fully restored)
  const [xMin3D, setXMin3D] = useState(-4)
  const [xMax3D, setXMax3D] = useState(4)
  const [yMin3D, setYMin3D] = useState(-4)
  const [yMax3D, setYMax3D] = useState(4)
  const [zMin3D, setZMin3D] = useState(null)
  const [zMax3D, setZMax3D] = useState(null)
  const [xMin3DInput, setXMin3DInput] = useState('-4')
  const [xMax3DInput, setXMax3DInput] = useState('4')
  const [yMin3DInput, setYMin3DInput] = useState('-4')
  const [yMax3DInput, setYMax3DInput] = useState('4')
  const [zMin3DInput, setZMin3DInput] = useState('')
  const [zMax3DInput, setZMax3DInput] = useState('')
  const [showVolume3D, setShowVolume3D] = useState(true)
  const [showGrid3D, setShowGrid3D] = useState(true)
  const [showWireframe3D, setShowWireframe3D] = useState(true)
  const [showTangent3D, setShowTangent3D] = useState(true)
  const [showDerivative3D, setShowDerivative3D] = useState(false)
  const [markedX3D, setMarkedX3D] = useState(null)
  const [markedY3D, setMarkedY3D] = useState(null)
  const [markedX3DInput, setMarkedX3DInput] = useState('')
  const [markedY3DInput, setMarkedY3DInput] = useState('')
  const [n3D, setN3D] = useState(30)
  const [samplePoint3D, setSamplePoint3D] = useState('midpoint')

  const activeEq = equations.find(e => e.id === activeId) ?? equations[0]
  const activeCurveIndex = equations.findIndex(e => e.id === activeId)

  useEffect(() => { setActiveExamplePatch(null) }, [activeId])

  // Sync free parameter sliders whenever the active expression changes
  useEffect(() => {
    const wrt = activeExamplePatch?.wrt ?? 'x'
    const detected = detectFreeParams(activeEq.expr ?? '', wrt)
    setParamValues(prev => {
      const next = {}
      detected.forEach(name => {
        next[name] = name in prev ? prev[name] : 1
      })
      return next
    })
  }, [activeEq?.expr, activeExamplePatch?.wrt])

  // B9: Clear Riemann state and area value when the active equation changes
  useEffect(() => {
    setRiemannRects([])
    setRiemannSumResult(null)
    setAreaValue(null)
  }, [activeId])

  // M2: Mobile tab switch resize — dual timer ensures canvas is mounted
  useEffect(() => {
    if (mobilePanel === 'graph') {
      const t1 = setTimeout(() => window.dispatchEvent(new Event('resize')), 150)
      const t2 = setTimeout(() => window.dispatchEvent(new Event('resize')), 400)
      return () => { clearTimeout(t1); clearTimeout(t2) }
    }
  }, [mobilePanel])

  // ── equation management ───────────────────────────────────────────
  const addEquation = () => {
    if (equations.length >= 6) return
    const eq = makeEq('')
    setEquations(prev => [...prev, eq])
    setActiveId(eq.id)
  }

  const removeEquation = (id) => {
    if (equations.length <= 1) return
    setEquations(prev => {
      const next = prev.filter(e => e.id !== id)
      if (activeId === id) setActiveId(next[Math.max(0, prev.findIndex(e => e.id === id) - 1)].id)
      return next
    })
  }

  const updateExpr = useCallback((id, expr) => {
    setEquations(prev => prev.map(e => e.id === id ? { ...e, expr } : e))
  }, [])

  const updateEquation = useCallback((id, patch) => {
    setEquations(prev => prev.map(e => e.id === id ? { ...e, ...patch } : e))
  }, [])

  // ── solve ─────────────────────────────────────────────────────────
  const handleSolve = useCallback(async (params) => {
    const id = activeId
    updateEquation(id, { loading: true, error: null, result: null, steps: [] })
    setMobilePanel('steps')
    try {
      let data

      if (params.operation === 'gradient') {
        data = await callGradient({ expr: params.expr, wrt_vars: params.wrt_vars })
        setOperationMode('vector_gradient')
        setVectorVisConfig({ operation: 'gradient', expr: params.expr, wrt_vars: params.wrt_vars })
        setOdeVisConfig(null)
        setSeriesVisConfig(null)
        setSolverData(null)
      } else if (params.operation === 'divergence') {
        data = await callDivergence({ components: params.components })
        setOperationMode('vector_divergence')
        setVectorVisConfig({ operation: 'divergence', components: params.components })
        setOdeVisConfig(null)
        setSeriesVisConfig(null)
        setSolverData(null)
      } else if (params.operation === 'curl') {
        data = await callCurl({ components: params.components })
        setOperationMode('vector_curl')
        setVectorVisConfig({ operation: 'curl', components: params.components })
        setOdeVisConfig(null)
        setSeriesVisConfig(null)
        setSolverData(null)
      } else if (params.operation === 'ode') {
        data = await callOde({ ode: params.ode })
        setOperationMode('ode')
        setOdeVisConfig({ rhs: params._odeRhs, wrt: params._odeWrt })
        setVectorVisConfig(null)
        setSeriesVisConfig(null)
        setSolverData(null)
      } else if (params.operation === 'taylor' || params.operation === 'fourier' || params.operation === 'series') {
        data = await callSeries(params)
        setOperationMode('series')
        const ps = data.partial_sums || []
        const defaultN = ps.length > 0 ? ps.length - 1 : 1
        setSeriesVisConfig({
          operation: data.operation_type || params.operation,
          expr: params.expr,
          partial_sums: ps,
          activeN: defaultN,
          period: data.period,
          point: data.point,
        })
        setVectorVisConfig(null)
        setOdeVisConfig(null)
        setSolverData(null)
      } else if (['roots', 'system', 'laplace', 'inverse_laplace', 'polynomial', 'equation', 'linear_system'].includes(params.operation)) {
        data = await callSpecialSolve(params)
        setOperationMode('solver')
        setSolverData(data)
        if (params.operation === 'system' && Array.isArray(params.equations)) {
          const derived = params.equations.map((eqStr, idx) => {
            const cleaned = String(eqStr || '').trim()
            const zeroForm = cleaned.includes('=')
              ? (() => {
                  const i = cleaned.indexOf('=')
                  return `(${cleaned.slice(0, i).trim()}) - (${cleaned.slice(i + 1).trim()})`
                })()
              : cleaned
            const comp = compileExpr(zeroForm)
            if (comp) {
              const c = evalAt(comp, { x: 0, y: 0 })
              const a = evalAt(comp, { x: 1, y: 0 })
              const b = evalAt(comp, { x: 0, y: 1 })
              if (c !== null && a !== null && b !== null) {
                const coefA = a - c
                const coefB = b - c
                if (Math.abs(coefB) > 1e-9) {
                  return { id: `sys-${idx}`, expr: `((${-coefA})*x + (${-c})) / (${coefB})` }
                }
              }
            }
            return null
          }).filter(Boolean)
          setSystemPlotCurves(derived)
        } else {
          setSystemPlotCurves([])
        }
        setVectorVisConfig(null)
        setOdeVisConfig(null)
        setSeriesVisConfig(null)
      } else {
        data = await callSolve(params)
        setOperationMode('scalar')
        setVectorVisConfig(null)
        setOdeVisConfig(null)
        setSeriesVisConfig(null)
        setSolverData(null)
        setSystemPlotCurves([])
      }

      updateEquation(id, {
        loading: false,
        result: data.result_latex,
        steps: data.steps ?? [],
        isLocal: !!data._local,
        numericSample: data.result_numeric_sample ?? [],
        operationType: data.operation_type ?? params.operation ?? 'derivative',
        components: data.components ?? [],
        narration: data.narration ?? null,
        partial_sums: data.partial_sums ?? [],
        roots: data.roots ?? [],
        intersection: data.intersection ?? null,
      })
    } catch (e) {
      const activeExpr = params.expr || (equations.find(eq => eq.id === id)?.expr) || ''
      const fix = e.suggestion || suggestFix(activeExpr)?.fixedExpr || null
      updateEquation(id, {
        loading: false,
        error: e.message || 'An error occurred.',
        suggestion: fix,
      })
    }
  }, [activeId, equations, updateEquation])

  const handleApplySuggestion = useCallback((sugg) => {
    if (!sugg) return
    // Update the expr field and clear the error — user can re-click Solve with correct operation
    updateEquation(activeId, { expr: sugg, error: null, suggestion: null })
  }, [activeId, updateEquation])

  const handleSeriesNChange = useCallback((newN) => {
    setSeriesVisConfig(prev => prev ? { ...prev, activeN: newN } : null)
  }, [])

  const [copiedShare, setCopiedShare] = useState(false)
  const handleShare = useCallback(() => {
    try {
      const params = new URLSearchParams()
      if (activeEq?.expr) params.set('expr', activeEq.expr)
      const op = activeEq?.operationType || (operationMode === 'scalar' ? 'derivative' : operationMode.replace('vector_', ''))
      if (op) params.set('op', op)
      const url = `${window.location.origin}${window.location.pathname}?${params.toString()}`
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(url)
        setCopiedShare(true)
        setTimeout(() => setCopiedShare(false), 2000)
      }
    } catch {}
  }, [activeEq?.expr, activeEq?.operationType, operationMode])

  // Read URL search params on mount: e.g. ?expr=x^2&op=derivative
  useEffect(() => {
    try {
      const search = window.location.search
      if (!search) return
      const params = new URLSearchParams(search)
      const qExpr = params.get('expr')
      const qOp = params.get('op')
      if (qExpr) {
        updateEquation(activeId, { expr: qExpr })
        if (qOp) {
          setActiveExamplePatch({ operation: qOp })
        }
        setTimeout(() => {
          handleSolve({ expr: qExpr, operation: qOp || 'derivative' })
        }, 150)
      }
    } catch {}
  }, [])

  // ── 3D Riemann bars request ───────────────────────────────────────
  const handleRiemann3DRequest = useCallback(async () => {
    setRiemannBars3DError(null)
    try {
      const lo = parseFloat(riemannBoundsLo)
      const hi = parseFloat(riemannBoundsHi)
      const bounds = [isFinite(lo) ? lo : 0, isFinite(hi) ? hi : 4]
      const data = await callRiemann({
        expr: activeEq.expr,
        bounds,
        sub_intervals: 10,
        sample_point: 'midpoint',
      })
      setRiemannBars3DRects(data.rectangles ?? [])
    } catch (e) {
      setRiemannBars3DError(e.message || 'Riemann request failed')
    }
  }, [activeEq.expr, riemannBoundsLo, riemannBoundsHi])

  const loadExample = (example) => {
    updateEquation(activeId, { expr: example.expr, result: null, error: null, steps: [] })
    setRiemannRects([])
    setRiemannSumResult(null)
    setActiveExamplePatch({
      operation: example.operation ?? null,
      wrt: example.wrt ?? null,
      bounds: example.bounds ?? null,
    })
  }

  // B1: parse riemann bounds for passing to component
  const riemannBounds = (() => {
    const lo = parseFloat(riemannBoundsLo)
    const hi = parseFloat(riemannBoundsHi)
    return [isFinite(lo) ? lo : 0, isFinite(hi) ? hi : 4]
  })()

  const anyLoading = equations.some(e => e.loading)
  const toPlottableExpr = (raw) => {
    const s = String(raw || '').trim()
    if (!s.includes('=')) return s
    // Leave y = ..., f(x) = ... for autoCorrectExpr, otherwise convert LHS = RHS -> (LHS) - (RHS)
    if (/^(?:[yz]|f\([^)]+\)|g\([^)]+\)|d[a-zA-Z]\/d[a-zA-Z])\s*=/i.test(s)) return s
    const eqIdx = s.indexOf('=')
    const lhs = s.slice(0, eqIdx).trim()
    const rhs = s.slice(eqIdx + 1).trim()
    return lhs && rhs ? `(${lhs}) - (${rhs})` : s
  }
  const graphEquations = (operationMode === 'solver' && solverData?.operation_type === 'system' && systemPlotCurves.length > 0)
    ? systemPlotCurves
    : equations.map(e => ({ id: e.id, expr: toPlottableExpr(e.expr) }))
  // F11: read colors dynamically from CSS tokens
  const colors = themeColors

  return (
    <div className={styles.app}>

      {/* ── Top bar ── */}
      <header className={styles.topBar}>
        {/* Left slot: hamburger menu */}
        <div className={styles.topBarLeft}>
          <div className={styles.menuWrap}>
            <button
              className={styles.hamburgerBtn}
              onClick={() => setMenuOpen(o => !o)}
              aria-label="Examples menu"
              aria-expanded={menuOpen}
              aria-controls="examples-menu"
            >
              <span className={styles.hamburgerLine} />
              <span className={styles.hamburgerLine} />
              <span className={styles.hamburgerLine} />
            </button>
            {menuOpen && (
              <>
                {/* Click-away overlay */}
                <div className={styles.menuOverlay} onClick={() => setMenuOpen(false)} />
                <nav
                  id="examples-menu"
                  className={styles.examplesDropdown}
                  aria-label="Examples"
                >
                  <span className={styles.menuHeading}>Examples</span>
                  {EXAMPLE_EXPRS.map((ex, i) => (
                    <button
                      key={i}
                      className={styles.exampleChip}
                      onClick={() => { loadExample(ex); setMenuOpen(false) }}
                    >
                      {ex.label}
                    </button>
                  ))}
                  {/* ── Save current equation ── */}
                  <span className={styles.menuHeading} style={{ marginTop: 4 }}>Saved</span>
                  {activeEq.expr?.trim() && (
                    <button
                      className={styles.exampleChip}
                      style={{ color: 'var(--accent)', borderTop: '1px solid var(--border-color)' }}
                      onClick={() => {
                        const expr = activeEq.expr.trim()
                        if (!expr) return
                        const next = savedEquations.some(s => s.expr === expr)
                          ? savedEquations
                          : [...savedEquations, { expr, label: expr.length > 16 ? expr.slice(0, 16) + '…' : expr }].slice(-10)
                        setSavedEquations(next)
                        try { localStorage.setItem('pneutn-saved', JSON.stringify(next)) } catch { }
                      }}
                    >
                      + Save "{activeEq.expr.length > 16 ? activeEq.expr.slice(0, 16) + '…' : activeEq.expr}"
                    </button>
                  )}
                  {savedEquations.length === 0 && (
                    <span className={styles.menuHeading} style={{ fontStyle: 'italic', opacity: 0.5, padding: '6px 10px', display: 'block' }}>
                      No saved equations
                    </span>
                  )}
                  {savedEquations.map((s, i) => (
                    <div key={i} className={styles.savedRow}>
                      <button
                        className={styles.exampleChip}
                        style={{ flex: 1, borderBottom: 'none' }}
                        onClick={() => {
                          updateExpr(activeId, s.expr)
                          setMenuOpen(false)
                        }}
                      >
                        {s.label}
                      </button>
                      <button
                        className={styles.savedDelete}
                        onClick={() => {
                          const next = savedEquations.filter((_, j) => j !== i)
                          setSavedEquations(next)
                          try { localStorage.setItem('pneutn-saved', JSON.stringify(next)) } catch { }
                        }}
                        title="Remove"
                        aria-label={`Remove saved equation ${s.label}`}
                      >×</button>
                    </div>
                  ))}
                </nav>
              </>
            )}
          </div>
        </div>

        {/* Center: brand */}
        <span className={styles.brand}>PNEUTN</span>

        {/* Right slot: share + theme toggle */}
        <div className={styles.topBarRight}>
          <button
            className={styles.shareBtn}
            onClick={handleShare}
            title="Copy shareable link"
            aria-label="Share equation link"
            type="button"
          >
            {copiedShare ? '✓ Copied' : '🔗 Share'}
          </button>
          <button className={styles.themeBtn} onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </header>

      {anyLoading && (
        <div className={styles.loadingBanner}>
          <LoadingBar active label="Computing…" />
        </div>
      )}

      {/* ── Mobile tabs ── */}
      <div className={styles.mobileTabs} role="tablist">
        {[
          { id: 'input', label: 'Input' },
          { id: 'steps', label: 'Steps', badge: activeEq.steps?.length },
          { id: 'graph', label: 'Graph' },
        ].map(({ id, label, badge }) => (
          <button key={id} role="tab"
            aria-selected={mobilePanel === id}
            className={`${styles.mobileTab} ${mobilePanel === id ? styles.mobileTabActive : ''}`}
            onClick={() => {
              setMobilePanel(id)
              if (id === 'graph') {
                setTimeout(() => {
                  document.getElementById('graph-section')?.scrollIntoView({ behavior: 'smooth' })
                }, 50)
              }
            }}>
            {label}
            {badge > 0 && <span className={styles.stepCountBadge}>{badge}</span>}
          </button>
        ))}
      </div>

      <main className={styles.main}>

        {/* ══ TOP ROW: Input (left) + Solution (right) ══ */}
        <div className={styles.topRow}>

          {/* ── Input column ── */}
          <div className={`${styles.inputCol} ${mobilePanel !== 'input' ? styles.mobileHidden : ''}`}>

            {/* Input builder — catTabs are inside EquationInput, above eqTabs visually */}
            <div className={styles.inputColBody}>
              <EquationInput
                key={activeEq.id}
                value={activeEq.expr}
                onChange={(expr) => updateExpr(activeEq.id, expr)}
                onSolve={handleSolve}
                loading={activeEq.loading}
                exampleOperation={activeExamplePatch?.operation}
                exampleWrt={activeExamplePatch?.wrt}
                exampleBounds={activeExamplePatch?.bounds}
                onViewGraph={() => setMobilePanel('graph')}
                equations={equations}
                activeId={activeId}
                onSetActiveId={setActiveId}
                onAddEquation={addEquation}
                onRemoveEquation={removeEquation}
                colors={colors}
              />
            </div>
          </div>

          {/* ── Solution column ── */}
          <div className={`${styles.solutionCol} ${mobilePanel !== 'steps' ? styles.solutionColMobileHidden : ''}`}>
            <div className={styles.solutionColBody}>
              <StepPanel
                result={activeEq.result}
                steps={activeEq.steps ?? []}
                loading={activeEq.loading}
                error={activeEq.error}
                isLocal={activeEq.isLocal}
                operationType={activeEq.operationType}
                components={activeEq.components}
                narration={activeEq.narration}
                suggestion={activeEq.suggestion}
                onApplySuggestion={handleApplySuggestion}
              />
            </div>
          </div>

        </div>

        {/* ══ BOTTOM ROW: Graph ══ */}
        <div id="graph-section" className={`${styles.bottomRow} ${mobilePanel === 'input' || mobilePanel === 'steps' ? styles.mobileHidden : ''}`}>

          {/* Graph mode tabs (full-width strip) */}
          <div className={styles.bottomRowHeader}>
            <div className={styles.graphTabs} role="tablist">
              {['2d', '3d'].map(mode => (
                <button key={mode} role="tab" aria-selected={graphMode === mode}
                  className={`${styles.tab} ${graphMode === mode ? styles.activeTab : ''}`}
                  onClick={() => setGraphMode(mode)}>
                  {mode === '2d' ? '2D Curve' : '3D Surface'}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.bottomRowBody}>

            {/* ── Left sidebar: 2D curve list + controls ── */}
            {graphMode === '2d' && (
              <aside className={styles.graphSidebar}>

                {/* Curve list */}
                <div className={styles.curveListSection}>
                  <span className={styles.sidebarSectionLabel}>Curves</span>
                  {equations.map((eq, i) => {
                    const color = colors[i % colors.length]
                    return (
                      <div key={eq.id}
                        className={`${styles.curveRow} ${eq.id === activeId ? styles.curveRowActive : ''}`}
                        onClick={() => setActiveId(eq.id)}>
                        <span className={styles.curveSwatch} style={{ background: color }} />
                        <input
                          className={styles.curveExprInput}
                          value={eq.expr}
                          onChange={e => updateExpr(eq.id, e.target.value)}
                          placeholder={`f${i + 1}(x) = …`}
                          onClick={e => { e.stopPropagation(); setActiveId(eq.id) }}
                          aria-label={`Expression for curve ${i + 1}`}
                          spellCheck={false}
                        />
                        {equations.length > 1 && (
                          <button className={styles.curveRemoveBtn}
                            onClick={e => { e.stopPropagation(); removeEquation(eq.id) }}
                            aria-label={`Remove curve ${i + 1}`}>×</button>
                        )}
                      </div>
                    )
                  })}
                  {equations.length < 6 && (
                    <button className={styles.addCurveBtn} onClick={addEquation}>
                      + Add curve
                    </button>
                  )}
                  {seriesVisConfig && (
                    <div style={{ marginTop: 10, padding: '8px 10px', border: '1px solid #f59e0b', background: 'rgba(245, 158, 11, 0.08)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                        <span style={{ width: 10, height: 10, background: '#f59e0b', display: 'inline-block' }} />
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 700, color: '#f59e0b', textTransform: 'uppercase' }}>
                          {seriesVisConfig.operation} Approx (n={seriesVisConfig.activeN})
                        </span>
                      </div>
                      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--content-secondary)', wordBreak: 'break-all' }}>
                        {seriesVisConfig.partial_sums?.[seriesVisConfig.activeN]?.latex ? `S_${seriesVisConfig.activeN}(x)` : 'Partial sum approximation overlay'}
                      </div>
                    </div>
                  )}
                </div>

                {/* Graph Controls moved to ⚙ dropdown on the graph toolbar */}

                {/* Mark point x = a */}
                <div className={styles.curveListSection}>
                  <span className={styles.sidebarSectionLabel}>Mark x =</span>
                  <div style={{ padding: '4px', display: 'flex', gap: 4, alignItems: 'center' }}>
                    <input
                      type="number"
                      className={styles.curveExprInput}
                      style={{ border: '1px solid var(--border-color)', padding: '2px 4px', width: 70 }}
                      value={markedXInput}
                      onChange={e => {
                        setMarkedXInput(e.target.value)
                        const v = parseFloat(e.target.value)
                        setMarkedX(isFinite(v) ? v : null)
                      }}
                      placeholder="e.g. 2"
                      aria-label="Mark x value"
                    />
                    {markedX != null && (
                      <button
                        className={styles.curveRemoveBtn}
                        onClick={() => { setMarkedX(null); setMarkedXInput('') }}
                        title="Clear mark"
                      >×</button>
                    )}
                  </div>
                </div>

                {/* B1: Riemann bounds inputs */}
                <div className={styles.curveListSection}>
                  <span className={styles.sidebarSectionLabel}>Riemann Bounds</span>
                  <div style={{ padding: '4px', display: 'flex', gap: 4, alignItems: 'center' }}>
                    <input
                      type="number"
                      className={styles.curveExprInput}
                      style={{ border: '1px solid var(--border-color)', padding: '2px 4px', width: 52 }}
                      value={riemannBoundsLo}
                      onChange={e => setRiemannBoundsLo(e.target.value)}
                      placeholder="0"
                      aria-label="Riemann lower bound"
                    />
                    <span className={styles.areaLabel}>to</span>
                    <input
                      type="number"
                      className={styles.curveExprInput}
                      style={{ border: '1px solid var(--border-color)', padding: '2px 4px', width: 52 }}
                      value={riemannBoundsHi}
                      onChange={e => setRiemannBoundsHi(e.target.value)}
                      placeholder="4"
                      aria-label="Riemann upper bound"
                    />
                  </div>
                </div>

                {/* U1: Riemann sum — wired with onSumResult */}
                <RiemannControls
                  exprStr={activeEq.expr}
                  bounds={riemannBounds}
                  onRectangles={setRiemannRects}
                  onSumResult={setRiemannSumResult}
                />

                {/* U6: Region / integration order — wired with onRegionData */}
                <RegionToggle
                  curves={graphEquations}
                  onRegionData={(data) => setRegionVertices(data.region_vertices ?? null)}
                />

              </aside>
            )}

            {/* ── Left sidebar: 3D controls & limit settings (U3: fully restored) ── */}
            {graphMode === '3d' && (
              <aside className={styles.graphSidebar}>
                {/* 3D Equation — adapts to scalar / vector / ODE mode */}
                <div className={styles.curveListSection}>
                  {operationMode === 'vector_gradient' && vectorVisConfig ? (
                    <>
                      <span className={styles.sidebarSectionLabel}>Gradient Field ∇f</span>
                      <div className={`${styles.curveRow} ${styles.curveRowActive}`}>
                        <span className={styles.curveSwatch} style={{ background: '#2563eb' }} />
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--content-secondary)', marginRight: 2 }}>f =</span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--content-primary)' }}>{vectorVisConfig.expr ?? activeEq.expr}</span>
                      </div>
                      <div style={{ padding: '4px 6px', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--content-secondary)', lineHeight: 1.5 }}>
                        wrt: [{(vectorVisConfig.wrt_vars ?? ['x', 'y', 'z']).join(', ')}] · showing 3D gradient arrows on surface manifold
                      </div>
                    </>
                  ) : operationMode === 'vector_divergence' || operationMode === 'vector_curl' ? (
                    <>
                      <span className={styles.sidebarSectionLabel}>
                        {operationMode === 'vector_divergence' ? 'Divergence Field ∇·F' : 'Curl Field ∇×F'}
                      </span>
                      <div style={{ padding: '4px 6px', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--content-secondary)', lineHeight: 1.6 }}>
                        {vectorVisConfig?.components?.map(c => `${c.var.toUpperCase()}(x,y,z) = ${c.expr}`).join(' · ')}
                      </div>
                      <div style={{ padding: '2px 6px', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--content-tertiary, var(--content-secondary))' }}>
                        3D vector arrows shown at grid points
                      </div>
                    </>
                  ) : operationMode === 'ode' && odeVisConfig ? (
                    <>
                      <span className={styles.sidebarSectionLabel}>ODE Direction Field</span>
                      <div className={`${styles.curveRow} ${styles.curveRowActive}`}>
                        <span className={styles.curveSwatch} style={{ background: '#06b6d4' }} />
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--content-secondary)', marginRight: 2 }}>dy/d{odeVisConfig.wrt ?? 'x'} =</span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--content-primary)' }}>{odeVisConfig.rhs}</span>
                      </div>
                      <div style={{ padding: '4px 6px', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--content-secondary)', lineHeight: 1.5 }}>
                        manifold z = f(x,y) · 7 RK4 integral curves
                      </div>
                    </>
                  ) : (
                    <>
                      <span className={styles.sidebarSectionLabel}>Surface Function</span>
                      <div className={`${styles.curveRow} ${styles.curveRowActive}`}>
                        <span className={styles.curveSwatch} style={{ background: '#2563eb' }} />
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--content-secondary)', marginRight: 2 }}>z =</span>
                        <input
                          className={styles.curveExprInput}
                          value={activeEq.expr}
                          onChange={e => updateExpr(activeEq.id, e.target.value)}
                          placeholder="e.g. sin(x) * cos(y)"
                          aria-label="3D surface expression z = f(x, y)"
                          spellCheck={false}
                        />
                      </div>
                    </>
                  )}
                </div>

                {/* 3D Graph Controls */}
                <div className={styles.curveListSection}>
                  <span className={styles.sidebarSectionLabel}>Graph Controls</span>
                  {[
                    { id: '3d-tan', label: 'Tangent plane', value: showTangent3D, set: setShowTangent3D },
                    { id: '3d-deriv', label: 'Derivative slices', value: showDerivative3D, set: setShowDerivative3D },
                    { id: '3d-grid', label: '3D Grid', value: showGrid3D, set: setShowGrid3D },
                    { id: '3d-wire', label: 'Surface Wireframe', value: showWireframe3D, set: setShowWireframe3D },
                    { id: '3d-vol', label: 'Volume under surface', value: showVolume3D, set: setShowVolume3D },
                  ].map(({ id, label, value, set }) => (
                    <label key={id} className={styles.checkRow}>
                      <input
                        id={id}
                        type="checkbox"
                        className={styles.nativeCheck}
                        checked={value}
                        onChange={e => set(e.target.checked)}
                      />
                      <span className={styles.areaLabel}>{label}</span>
                    </label>
                  ))}
                </div>

                {/* 3D Axis Limits */}
                <div className={styles.curveListSection}>
                  <span className={styles.sidebarSectionLabel}>3D Axis Limits</span>

                  {/* X domain */}
                  <div style={{ padding: '4px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className={styles.areaLabel}>X range</span>
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      <input
                        type="number"
                        className={styles.curveExprInput}
                        style={{ border: '1px solid var(--border-color)', padding: '2px 4px', width: 52 }}
                        value={xMin3DInput}
                        onChange={e => {
                          setXMin3DInput(e.target.value)
                          const v = parseFloat(e.target.value)
                          if (isFinite(v)) setXMin3D(v)
                        }}
                        placeholder="−4"
                        aria-label="3D X minimum"
                      />
                      <span className={styles.areaLabel}>to</span>
                      <input
                        type="number"
                        className={styles.curveExprInput}
                        style={{ border: '1px solid var(--border-color)', padding: '2px 4px', width: 52 }}
                        value={xMax3DInput}
                        onChange={e => {
                          setXMax3DInput(e.target.value)
                          const v = parseFloat(e.target.value)
                          if (isFinite(v)) setXMax3D(v)
                        }}
                        placeholder="4"
                        aria-label="3D X maximum"
                      />
                    </div>
                  </div>

                  {/* Y domain */}
                  <div style={{ padding: '4px', display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                    <span className={styles.areaLabel}>Y range</span>
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      <input
                        type="number"
                        className={styles.curveExprInput}
                        style={{ border: '1px solid var(--border-color)', padding: '2px 4px', width: 52 }}
                        value={yMin3DInput}
                        onChange={e => {
                          setYMin3DInput(e.target.value)
                          const v = parseFloat(e.target.value)
                          if (isFinite(v)) setYMin3D(v)
                        }}
                        placeholder="−4"
                        aria-label="3D Y minimum"
                      />
                      <span className={styles.areaLabel}>to</span>
                      <input
                        type="number"
                        className={styles.curveExprInput}
                        style={{ border: '1px solid var(--border-color)', padding: '2px 4px', width: 52 }}
                        value={yMax3DInput}
                        onChange={e => {
                          setYMax3DInput(e.target.value)
                          const v = parseFloat(e.target.value)
                          if (isFinite(v)) setYMax3D(v)
                        }}
                        placeholder="4"
                        aria-label="3D Y maximum"
                      />
                    </div>
                  </div>

                  {/* Z clamp limits */}
                  <div style={{ padding: '4px', display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                    <span className={styles.areaLabel}>Z limits (optional)</span>
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      <input
                        type="number"
                        className={styles.curveExprInput}
                        style={{ border: '1px solid var(--border-color)', padding: '2px 4px', width: 52 }}
                        value={zMin3DInput}
                        onChange={e => {
                          setZMin3DInput(e.target.value)
                          const v = parseFloat(e.target.value)
                          setZMin3D(isFinite(v) ? v : null)
                        }}
                        placeholder="−∞"
                        aria-label="3D Z minimum clamp"
                      />
                      <span className={styles.areaLabel}>to</span>
                      <input
                        type="number"
                        className={styles.curveExprInput}
                        style={{ border: '1px solid var(--border-color)', padding: '2px 4px', width: 52 }}
                        value={zMax3DInput}
                        onChange={e => {
                          setZMax3DInput(e.target.value)
                          const v = parseFloat(e.target.value)
                          setZMax3D(isFinite(v) ? v : null)
                        }}
                        placeholder="+∞"
                        aria-label="3D Z maximum clamp"
                      />
                    </div>
                  </div>

                  {/* Mark point (x0, y0) */}
                  <div style={{ padding: '4px', display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                    <span className={styles.areaLabel}>Mark point (x, y)</span>
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      <input
                        type="number"
                        className={styles.curveExprInput}
                        style={{ border: '1px solid var(--border-color)', padding: '2px 4px', width: 52 }}
                        value={markedX3DInput}
                        onChange={e => {
                          setMarkedX3DInput(e.target.value)
                          const v = parseFloat(e.target.value)
                          setMarkedX3D(isFinite(v) ? v : null)
                        }}
                        placeholder="x"
                        aria-label="3D Mark X"
                      />
                      <input
                        type="number"
                        className={styles.curveExprInput}
                        style={{ border: '1px solid var(--border-color)', padding: '2px 4px', width: 52 }}
                        value={markedY3DInput}
                        onChange={e => {
                          setMarkedY3DInput(e.target.value)
                          const v = parseFloat(e.target.value)
                          setMarkedY3D(isFinite(v) ? v : null)
                        }}
                        placeholder="y"
                        aria-label="3D Mark Y"
                      />
                      {(markedX3D != null || markedY3D != null) && (
                        <button
                          className={styles.curveRemoveBtn}
                          onClick={() => {
                            setMarkedX3D(null); setMarkedX3DInput('')
                            setMarkedY3D(null); setMarkedY3DInput('')
                          }}
                          title="Clear mark"
                        >×</button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Surface Resolution */}
                <div className={styles.curveListSection}>
                  <span className={styles.sidebarSectionLabel}>Surface Resolution (n)</span>
                  <div style={{ padding: '4px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className={styles.areaLabel}>n = {n3D} segments</span>
                    </div>
                    <input
                      type="range"
                      min="8"
                      max="60"
                      step="2"
                      value={n3D}
                      onChange={e => setN3D(parseInt(e.target.value, 10))}
                      className={styles.themeSlider}
                      aria-label="3D surface segments n"
                    />
                    <div className={styles.pillGroup}>
                      {['left', 'midpoint', 'right'].map(s => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setSamplePoint3D(s)}
                          className={`${styles.pill} ${samplePoint3D === s ? styles.pillActive : ''}`}
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

              </aside>
            )}

            {/* ── Main graph canvas ── */}
            <div className={styles.graphMain} style={{ position: 'relative' }}>
              <div style={{ display: graphMode === '2d' ? 'contents' : 'none' }}>
                <GraphCanvas2D
                  equations={graphEquations}
                  activeCurveIndex={activeCurveIndex >= 0 ? activeCurveIndex : 0}
                  overlayRectangles={riemannRects}
                  showArea={showArea}
                  showVolumeRev={showVolumeRev}
                  regionVertices={regionVertices}
                  showTangent={showTangent}
                  showDerivative={showDerivative}
                  showGrid={showGrid}
                  markedX={markedX}
                  areaValue={areaValue}
                  onAreaValue={setAreaValue}
                  extraVars={paramValues}
                  onShowAreaChange={setShowArea}
                  onShowTangentChange={setShowTangent}
                  onShowDerivativeChange={setShowDerivative}
                  onShowGridChange={setShowGrid}
                  onShowVolumeRevChange={setShowVolumeRev}
                  vectorVisConfig={vectorVisConfig}
                  odeVisConfig={odeVisConfig}
                  seriesVisConfig={seriesVisConfig}
                  onSeriesNChange={handleSeriesNChange}
                  solverData={solverData}
                />

                {activeEq.numericSample?.length > 0 && (
                  <section className={styles.samplePointPanel} aria-label="Verified sample points">
                    <div className={styles.samplePointHeader}>
                      <span>Sample points</span>
                      <span>{activeEq.expr}</span>
                    </div>
                    <div className={styles.samplePointGrid}>
                      {activeEq.numericSample.slice(0, 7).map((pt, i) => {
                        const wrtKey = Object.keys(pt).find(k => k !== 'y') ?? 'x'
                        return (
                          <div key={i} className={styles.samplePointCard}>
                            <span className={styles.samplePointLabel}>{wrtKey}</span>
                            <span className={styles.samplePointValue}>{pt[wrtKey]}</span>
                            <span className={styles.samplePointLabel}>y</span>
                            <span className={styles.samplePointValue}>{pt.y}</span>
                          </div>
                        )
                      })}
                    </div>
                  </section>
                )}
              </div>
              <div style={{ display: graphMode === '3d' ? 'contents' : 'none' }}>
                <GraphCanvas3D
                  exprStr={activeEq.expr || 'sin(x) * cos(y)'}
                  xMin={xMin3D}
                  xMax={xMax3D}
                  yMin={yMin3D}
                  yMax={yMax3D}
                  zMinLimit={zMin3D}
                  zMaxLimit={zMax3D}
                  n={n3D}
                  samplePoint={samplePoint3D}
                  extraVars={paramValues}
                  showVolume={showVolume3D}
                  showGrid={showGrid3D}
                  showWireframe={showWireframe3D}
                  showTangent={showTangent3D}
                  showDerivative={showDerivative3D}
                  onShowVolumeChange={setShowVolume3D}
                  onShowGridChange={setShowGrid3D}
                  onShowWireframeChange={setShowWireframe3D}
                  onShowTangentChange={setShowTangent3D}
                  onShowDerivativeChange={setShowDerivative3D}
                  markedX={markedX3D}
                  markedY={markedY3D}
                  riemannRects={riemannBars3DRects}
                  showRiemannBars={showRiemannBars3D}
                  riemannError={riemannBars3DError}
                  onToggleRiemannBars={(val) => {
                    setShowRiemannBars3D(val)
                    if (!val) setRiemannBars3DRects([])
                  }}
                  onRequestRiemann={handleRiemann3DRequest}
                  vectorVisConfig={vectorVisConfig}
                  odeVisConfig={odeVisConfig}
                  operationMode={operationMode}
                />
              </div>
            </div>

          </div>
        </div>

      </main>
    </div>
  )
}
