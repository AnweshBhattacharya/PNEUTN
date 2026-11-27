/**
 * EquationInput — restructured layout:
 *   1. Category tabs (Scalar / Vector / Differential) — always visible, no scroll
 *   2. Operation selector for the active category
 *   3. Operation-specific sub-controls (wrt, bounds, etc.)
 *   4. MathLive expression field
 *   5. Solve button (sticky at bottom)
 *
 * No EquationPreview — MathLive already renders LaTeX inline.
 */
import React, { useEffect, useRef, useState, useMemo } from 'react'
import 'mathlive'
import { getSuggestions, lastToken, validateExpr, checkBalance, suggestFix } from '../../lib/smartSyntax'
import { normaliseMathExpression, extractVariables } from '../../lib/mathInput'
import styles from './EquationInput.module.css'

function getExpressionValue(mathfield) {
  // Get the ascii-math representation for the backend.
  // For well-known constants, also normalise their ascii-math output.
  try {
    const ascii = mathfield.getValue('ascii-math') || ''
    const latex = mathfield.getValue('latex') || ''
    // Prefer ascii-math but fall back to LaTeX-stripped version
    const raw = ascii || latex.replace(/\\[a-zA-Z]+/g, m => {
      const map = { '\\pi': 'pi', '\\phi': 'phi', '\\infty': 'oo', '\\sqrt': 'sqrt' }
      return map[m] ?? m.slice(1)
    })
    return normaliseMathExpression(raw)
  } catch {
    return normaliseMathExpression(mathfield.value || '')
  }
}

/**
 * Find the end index of all chained \int prefixes in a LaTeX string,
 * handling nested braces for double/triple integrals (e.g. \int_0^1 \int_0^2).
 */
function findIntPrefixEnd(latex) {
  if (!latex) return 0
  let idx = 0
  let matchedAny = false
  while (idx < latex.length) {
    const remaining = latex.slice(idx)
    const trimmed = remaining.trimStart()
    const leadingSpaces = remaining.length - trimmed.length

    let intCommandLen = 0
    if (trimmed.startsWith('\\iiint')) intCommandLen = 6
    else if (trimmed.startsWith('\\iint')) intCommandLen = 5
    else if (trimmed.startsWith('\\int')) intCommandLen = 4
    else if (trimmed.startsWith('∭')) intCommandLen = 1
    else if (trimmed.startsWith('∬')) intCommandLen = 1
    else if (trimmed.startsWith('∫')) intCommandLen = 1

    if (intCommandLen === 0) break
    idx += leadingSpaces + intCommandLen
    matchedAny = true

    const skipBrace = () => {
      if (idx >= latex.length || latex[idx] !== '{') return
      let depth = 1
      idx++
      while (idx < latex.length && depth > 0) {
        if (latex[idx] === '{') depth++
        else if (latex[idx] === '}') depth--
        idx++
      }
    }

    // Optional subscript and superscript (in either order)
    for (let k = 0; k < 2; k++) {
      if (idx < latex.length && (latex[idx] === '_' || latex[idx] === '^')) {
        idx++
        skipBrace()
      }
    }
  }
  return matchedAny ? idx : 0
}

function buildIntegralLatexPrefix(seq) {
  if (!seq || seq.length === 0) return '\\int'
  const hasBounds = seq.some(step => step?.boundsEnabled && step?.boundLo && step?.boundHi)
  if (!hasBounds) {
    if (seq.length === 2) return '\\iint'
    if (seq.length >= 3) return '\\iiint'
  }
  return seq.map(step => (
    step?.boundsEnabled && step?.boundLo && step?.boundHi
      ? `\\int_{${step.boundLo}}^{${step.boundHi}}`
      : '\\int'
  )).join(' ')
}

// Greek / special symbols that MathLive accepts as LaTeX shortcuts
const SYMBOL_SHORTCUTS = [
  { label: 'π',  latex: '\\pi',    ascii: 'pi'  },
  { label: 'φ',  latex: '\\phi',   ascii: 'phi' },
  { label: 'θ',  latex: '\\theta', ascii: 'theta' },
  { label: '√',  latex: '\\sqrt{}',ascii: 'sqrt(' },
  { label: 'a/b', latex: '\\frac{}{}', ascii: '/' },
  { label: 'e',  latex: 'e',       ascii: 'e'   },
  { label: '∞',  latex: '\\infty', ascii: 'oo'  },
  { label: 'x²', latex: 'x^{2}',  ascii: 'x^2' },
  { label: '∬',  latex: '\\iint',  ascii: 'iint' },
  { label: '∭',  latex: '\\iiint', ascii: 'iiint' },
]

// Category → operations map
const CATEGORIES = [
  { id: 'scalar',       label: 'Scalar' },
  { id: 'vector',       label: 'Vector' },
  { id: 'differential', label: 'ODE' },
  { id: 'series',       label: 'Series' },
  { id: 'solver',       label: 'Solver' },
]

const OPS_BY_CATEGORY = {
  scalar: [
    { value: 'derivative', label: 'd/dx' },
    { value: 'integral',   label: '∫ dx' },
  ],
  vector: [
    { value: 'gradient',   label: '∇f' },
    { value: 'divergence', label: '∇·F' },
    { value: 'curl',       label: '∇×F' },
  ],
  differential: [
    { value: 'ode', label: "dy/dx = f" },
  ],
  series: [
    { value: 'taylor',  label: 'Taylor Σ' },
    { value: 'fourier', label: 'Fourier Σ' },
  ],
  solver: [
    { value: 'roots',   label: 'Roots' },
    { value: 'system',  label: 'System' },
    { value: 'laplace', label: 'Laplace ℒ' },
    { value: 'inverse_laplace', label: 'Inv ℒ⁻¹' },
  ],
}

const OP_TO_CATEGORY = {}
Object.entries(OPS_BY_CATEGORY).forEach(([cat, ops]) => {
  ops.forEach(op => { OP_TO_CATEGORY[op.value] = cat })
})

export default function EquationInput({ value, onChange, onSolve, loading,
  exampleOperation, exampleWrt, exampleBounds,
  onViewGraph,  // new: called when user clicks "View Graph"
  // Equation tab props (hoisted from App)
  equations = [], activeId, onSetActiveId, onAddEquation, onRemoveEquation, colors = [] }) {
  const mlRef = useRef(null)
  const [latexValue, setLatexValue]     = useState(value || '')
  const [suggestions, setSuggestions]   = useState([])
  const [activeSuggestion, setActiveSuggestion] = useState(-1)
  const [balanceError, setBalanceError] = useState(null)
  const [fixSuggestion, setFixSuggestion] = useState(null)

  // Category + operation — derive category from operation
  const [operation, setOperation]       = useState('derivative')
  const activeCategory = OP_TO_CATEGORY[operation] ?? 'scalar'

  const [isTotalDerivative, setIsTotalDerivative] = useState(false)
  const [wrtSequence, setWrtSequence]   = useState(['x'])
  const [integrationSequence, setIntegrationSequence] = useState([
    { wrt: 'x', boundsEnabled: false, boundLo: '0', boundHi: '1' }
  ])
  const [totalWrt, setTotalWrt] = useState('t')

  // ── Vector field state ─────────────────────────────────────────────
  // Gradient: which variables to differentiate with respect to
  const [gradWrtVars, setGradWrtVars] = useState(['x', 'y', 'z'])
  // Divergence / Curl: three component inputs P(x,y,z), Q(x,y,z), R(x,y,z)
  const [vecComponents, setVecComponents] = useState([
    { var: 'x', expr: '' },
    { var: 'y', expr: '' },
    { var: 'z', expr: '' },
  ])

  // ── ODE state ─────────────────────────────────────────────────────
  const [odeWrt, setOdeWrt] = useState('x')  // independent variable for ODE

  // ── Series state ───────────────────────────────────────────────────
  const [taylorPoint, setTaylorPoint] = useState('0')
  const [taylorOrder, setTaylorOrder] = useState(5)
  const [fourierPeriod, setFourierPeriod] = useState('pi')
  const [fourierHarmonics, setFourierHarmonics] = useState(3)

  // ── Solver state ────────────────────────────────────────────────────
  const [solverWrt, setSolverWrt] = useState('x')
  const [systemEqs, setSystemEqs] = useState(['2*x + y = 5', 'x - 3*y = -1'])

  // isComing: true when the current operation has no usable implementation yet.
  // Currently false for all operations — all are implemented.
  const isComing = false

  const effectiveOperation = operation === 'derivative' && isTotalDerivative
    ? 'total_derivative'
    : operation

  const wrtOptions = useMemo(() => {
    const raw = value || latexValue || ''
    // Only detect variables when there's actually an expression typed
    if (!raw.trim()) return ['x']
    const detected = extractVariables(raw)
    const defaults = ['x', 'y', 'z', 't']
    const combined = [...detected]
    for (const d of defaults) {
      if (!combined.includes(d) && combined.length < 4) combined.push(d)
    }
    return combined.length > 0 ? combined : ['x']
  }, [value, latexValue])

  useEffect(() => {
    if (wrtSequence.length === 0 && wrtOptions.length > 0) setWrtSequence([wrtOptions[0]])
  }, [wrtOptions, wrtSequence])

  // Track the last ascii value we sent to parent — used to break the update loop
  const lastSentRef = useRef(value || '')

  useEffect(() => {
    // Only sync from parent when the value is different from what WE last sent
    // (i.e. it came from an external source like loadExample, not from our own typing)
    if (value === lastSentRef.current) return
    lastSentRef.current = value || ''
    const mf = mlRef.current
    if (!mf) { setLatexValue(value || ''); return }
    mf.value = value || ''
    try { setLatexValue(mf.getValue('latex') || value || '') }
    catch { setLatexValue(value || '') }
  }, [value])

  useEffect(() => {
    if (exampleOperation) {
      // If it's total_derivative, map to derivative + toggle
      if (exampleOperation === 'total_derivative') {
        setOperation('derivative')
        setIsTotalDerivative(true)
      } else {
        setOperation(exampleOperation)
        setIsTotalDerivative(false)
      }
    }
    if (exampleWrt) {
      setWrtSequence([exampleWrt])
      setIntegrationSequence(prev => { const c=[...prev]; c[0]={...c[0], wrt: exampleWrt}; return c })
    }
    if (exampleBounds) {
      setIntegrationSequence(prev => {
        const c=[...prev]; c[0]={...c[0], boundsEnabled:true, boundLo:String(exampleBounds[0]), boundHi:String(exampleBounds[1])}; return c
      })
    } else if (exampleOperation === 'derivative') {
      setIntegrationSequence(prev => { const c=[...prev]; c[0]={...c[0], boundsEnabled:false}; return c })
    }
  }, [exampleOperation, exampleWrt, exampleBounds])

  // When switching to integral, insert ∫ into the field if it's empty
  // When switching AWAY from integral, strip the ∫ prefix from the field
  const prevOperationRef = useRef(operation)
  useEffect(() => {
    const mf = mlRef.current
    if (!mf) { prevOperationRef.current = operation; return }

    if (operation === 'integral' && prevOperationRef.current !== 'integral') {
      // Entering integral mode — insert ∫ if field is blank
      requestAnimationFrame(() => {
        const currentExpr = getExpressionValue(mf)
        if (!currentExpr || currentExpr === 'int') {
          const prefix = buildIntegralLatexPrefix(integrationSequence)
          mf.value = prefix
          try { setLatexValue(mf.getValue('latex') || '') } catch {}
          lastSentRef.current = ''
          onChange?.('', mf.getValue('latex'))
          mf.focus()
        }
      })
    } else if (operation !== 'integral' && prevOperationRef.current === 'integral') {
      // Leaving integral mode — strip leading \int prefixes (with optional bounds)
      requestAnimationFrame(() => {
        const currentLatex = mf.getValue('latex') || ''
        const end = findIntPrefixEnd(currentLatex)
        const stripped = end > 0 ? currentLatex.slice(end).trim() : currentLatex
        if (stripped !== currentLatex) {
          mf.value = stripped
          try { setLatexValue(mf.getValue('latex') || '') } catch {}
          const ascii = getExpressionValue(mf)
          lastSentRef.current = ascii
          onChange?.(ascii, mf.getValue('latex'))
        }
      })
    }
    prevOperationRef.current = operation
  }, [operation, integrationSequence])

  // Update integral symbol in field when bounds toggle or values change
  const prevIntSeqRef = useRef(integrationSequence)
  useEffect(() => {
    if (operation !== 'integral') return
    // Only update when integrationSequence actually changed (not on every render)
    const prev = prevIntSeqRef.current
    const curr = integrationSequence
    const changed = prev.length !== curr.length || prev.some((p, i) =>
      p.wrt !== curr[i]?.wrt || p.boundsEnabled !== curr[i]?.boundsEnabled ||
      p.boundLo !== curr[i]?.boundLo || p.boundHi !== curr[i]?.boundHi
    )
    prevIntSeqRef.current = curr
    if (!changed) return

    const mf = mlRef.current
    if (!mf) return
    requestAnimationFrame(() => {
      const prefix = buildIntegralLatexPrefix(curr)
      const currentLatex = mf.getValue('latex') || ''

      // Match \\int with optional subscript/superscript (handles nested braces)
      const intPrefixEnd = findIntPrefixEnd(currentLatex)
      let newLatex
      if (intPrefixEnd > 0) {
        // Replace existing \int prefix with updated one
        newLatex = prefix + (currentLatex.slice(intPrefixEnd).startsWith(' ') ? '' : ' ') + currentLatex.slice(intPrefixEnd).trimStart()
      } else if (currentLatex === '') {
        newLatex = prefix
      } else {
        // No existing \int prefix — don't prepend one
        return
      }

      if (currentLatex !== newLatex) {
        mf.value = newLatex
        try { setLatexValue(mf.getValue('latex') || '') } catch {}
      }
    })
  }, [integrationSequence, operation])

  const handleInput = (e) => {
    const mf = e.target
    const rawExpr = getExpressionValue(mf)
    const ltx = mf.getValue('latex')
    setLatexValue(ltx)
    const bal = checkBalance(rawExpr)
    setBalanceError(bal.balanced ? null : bal.message)
    const fix = suggestFix(rawExpr)
    setFixSuggestion(fix && fix.fixedExpr !== rawExpr ? fix : null)
    setSuggestions(getSuggestions(lastToken(rawExpr)))
    // Update our tracking ref BEFORE calling onChange so the sync effect doesn't fire
    lastSentRef.current = rawExpr
    onChange?.(rawExpr, ltx)

    // ── Auto-detect wrt from typed derivative notation ──
    // Only fires when the WHOLE expression looks like d/d{var}(...) or (d)/(d{var}) — not just any 'd'
    if (operation === 'derivative' && !isTotalDerivative) {
      const lower = rawExpr.toLowerCase()
      // Match explicit d/dx, (d)/(dx), or (d)/(d x) style
      const wrtMatch = lower.match(/^(?:d\/d([xyzt])|\(d\)\/\(d\s*([xyzt])\))\s*\(?/)
      if (wrtMatch) {
        setWrtSequence([wrtMatch[1] || wrtMatch[2]])
      }
    }
    if (operation === 'derivative' && isTotalDerivative) {
      const lower = rawExpr.toLowerCase()
      const tMatch = lower.match(/(?:\bd\/d([xyzt])\b|\(d\)\/\(d\s*([xyzt])\))/)
      if (tMatch) setTotalWrt(tMatch[1] || tMatch[2])
    }

    // ── Auto-detect integral mode & order from \iint, \iiint or trailing dx/dy/dz ──
    const hasTriple = (ltx && ltx.includes('\\iiint')) || rawExpr.includes('∭')
    const hasDouble = !hasTriple && ((ltx && ltx.includes('\\iint')) || rawExpr.includes('∬'))

    if (hasTriple || hasDouble) {
      if (operation !== 'integral') setOperation('integral')
      const targetLen = hasTriple ? 3 : 2
      if (integrationSequence.length !== targetLen) {
        setIntegrationSequence(prev => {
          const defaults = ['x', 'y', 'z']
          const next = Array.from({ length: targetLen }, (_, i) => ({
            wrt: prev[i]?.wrt || defaults[i] || 'x',
            boundsEnabled: prev[i]?.boundsEnabled || false,
            boundLo: prev[i]?.boundLo || '0',
            boundHi: prev[i]?.boundHi || '1',
          }))
          return next
        })
      }
    }

    if (operation === 'integral') {
      const lower = rawExpr.replace(/\s+/g, '')
      const diffMatch = lower.match(/d([xyzt])(?:d([xyzt]))?(?:d([xyzt]))?$/)
      if (diffMatch) {
        const vars = [diffMatch[1], diffMatch[2], diffMatch[3]].filter(Boolean)
        if (vars.length > 0) {
          setIntegrationSequence(prev => {
            const next = vars.map((v, i) => {
              const existing = prev[i]
              return existing
                ? { ...existing, wrt: v }
                : { wrt: v, boundsEnabled: false, boundLo: '0', boundHi: '1' }
            })
            return next
          })
        }
      }
    }
  }

  const applySuggestion = (s) => {
    if (!mlRef.current) return
    const mf = mlRef.current
    const current = mf.value
    mf.value = current.slice(0, current.length - lastToken(current).length) + s.completion
    mf.focus()
    setSuggestions([])
    setActiveSuggestion(-1)
    setLatexValue(mf.getValue('latex'))
    onChange?.(getExpressionValue(mf), mf.getValue('latex'))
  }

  const applyAutoFix = (fixed) => {
    if (!mlRef.current) return
    const mf = mlRef.current
    mf.value = fixed
    try { setLatexValue(mf.getValue('latex') || '') } catch {}
    const ascii = getExpressionValue(mf)
    lastSentRef.current = ascii
    onChange?.(ascii, mf.getValue('latex'))
    setFixSuggestion(null)
    setBalanceError(null)
    mf.focus()
  }

  const handleSolve = () => {
    setBalanceError(null)

    // ── Vector operations ─────────────────────────────────────────────
    if (operation === 'gradient') {
      if (!mlRef.current) return
      const expr = normaliseMathExpression(getExpressionValue(mlRef.current) || value || '')
      if (!expr.trim()) { setBalanceError('Enter a scalar field expression.'); return }
      onSolve?.({
        operation: 'gradient',
        expr,
        wrt_vars: gradWrtVars,
      })
      return
    }

    if (operation === 'divergence' || operation === 'curl') {
      const empty = vecComponents.filter(c => !c.expr.trim())
      if (empty.length > 0) {
        setBalanceError('All three component expressions (P, Q, R) are required.')
        return
      }
      onSolve?.({
        operation,
        components: vecComponents,
      })
      return
    }

    // ── ODE ───────────────────────────────────────────────────────────
    if (operation === 'ode') {
      if (!mlRef.current) return
      const expr = normaliseMathExpression(getExpressionValue(mlRef.current) || value || '')
      if (!expr.trim()) { setBalanceError('Enter the right-hand side f(x,y) of dy/dx = f.'); return }
      // Build SymPy-compatible ODE string: Derivative(y(x), x) - f(x, y(x))
      // The backend accepts this form for dsolve().
      const odeStr = `Derivative(y(${odeWrt}), ${odeWrt}) - (${expr.replace(/\by\b/g, `y(${odeWrt})`)})`
      onSolve?.({
        operation: 'ode',
        ode: odeStr,
        _odeRhs: expr,   // pass raw RHS for direction-field visualisation
        _odeWrt: odeWrt,
      })
      return
    }

    // ── Series (Taylor & Fourier) ────────────────────────────────────
    if (operation === 'taylor' || operation === 'fourier') {
      if (!mlRef.current) return
      let expr = normaliseMathExpression(getExpressionValue(mlRef.current) || value || '')
      const fix = suggestFix(expr)
      if (fix && fix.fixedExpr) expr = fix.fixedExpr
      if (!expr.trim()) {
        setBalanceError(`Enter a function f(x) to expand in ${operation === 'taylor' ? 'Taylor' : 'Fourier'} series.`)
        return
      }
      onSolve?.({
        operation,
        series_type: operation,
        expr,
        wrt: wrtSequence[0] || 'x',
        point: taylorPoint,
        order: taylorOrder,
        period: fourierPeriod,
        harmonics: fourierHarmonics,
      })
      return
    }

    // ── Solver operations (roots, system, laplace, inverse_laplace) ───
    if (['roots', 'system', 'laplace', 'inverse_laplace'].includes(operation)) {
      if (operation === 'system') {
        const filteredEqs = systemEqs.map(s => s.trim()).filter(Boolean)
        if (filteredEqs.length === 0) {
          setBalanceError('Enter at least 1 equation for the system.')
          return
        }
        onSolve?.({
          operation: 'system',
          equations: filteredEqs,
          vars: ['x', 'y'],
        })
        return
      }

      let expr = normaliseMathExpression(getExpressionValue(mlRef.current) || value || '')
      const fix = suggestFix(expr)
      if (fix && fix.fixedExpr) expr = fix.fixedExpr
      if (!expr.trim()) {
        setBalanceError(`Enter an equation or expression for ${operation}.`)
        return
      }

      onSolve?.({
        operation,
        expr,
        wrt: operation === 'laplace' ? 't' : operation === 'inverse_laplace' ? 's' : (solverWrt || 'x'),
        transform_var: operation === 'laplace' ? 's' : 't',
      })
      return
    }

    // ── Scalar operations ─────────────────────────────────────────────
    if (!mlRef.current) return
    let expr = normaliseMathExpression(getExpressionValue(mlRef.current) || value || '')

    // Auto-correct common syntax mistakes before submitting
    const fix = suggestFix(expr)
    if (fix && fix.fixedExpr) {
      expr = fix.fixedExpr
      if (mlRef.current) {
        mlRef.current.value = expr
        try { setLatexValue(mlRef.current.getValue('latex') || '') } catch {}
      }
      setFixSuggestion(null)
    }

    // ── Detect d/dx notation typed directly in the field ──
    // Handles: d/dx(expr), d/dx expr, (d)/(d x) expr, \frac{d}{dx} expr, d^2/dx^2(expr), etc.
    if (effectiveOperation === 'derivative' || !['gradient','divergence','curl','ode','integral'].includes(operation)) {
      const dydxMatch = expr.match(/^(?:(?:\(d\)\/\(d\s*([xyzt])\))|(?:d(?:\^\d+)?\/d([xyzt])(?:\^\d+)?)|(?:\\frac\{d\}\{d([xyzt])\}))\s*(.*)$/i)
      if (dydxMatch) {
        const detectedVar = dydxMatch[1] || dydxMatch[2] || dydxMatch[3]
        let innerExpr = (dydxMatch[4] || '').trim()
        if (innerExpr.startsWith('(') && innerExpr.endsWith(')')) {
          let depth = 0, canUnwrap = true
          for (let i = 0; i < innerExpr.length - 1; i++) {
            if (innerExpr[i] === '(') depth++
            else if (innerExpr[i] === ')') {
              depth--
              if (depth === 0) { canUnwrap = false; break }
            }
          }
          if (canUnwrap) innerExpr = innerExpr.slice(1, -1).trim()
        }
        if (innerExpr) {
          if (operation !== 'derivative') setOperation('derivative')
          setWrtSequence([detectedVar])
          lastSentRef.current = innerExpr
          onChange?.(innerExpr)
          onSolve?.({
            expr: innerExpr,
            operation: 'derivative',
            wrtSequence: [detectedVar],
            wrt_sequence: [detectedVar],
            wrt: detectedVar,
            order: 1,
            bounds: null,
          })
          return
        }
      }
    }
    if (effectiveOperation === 'derivative') {
      expr = expr.replace(/^(?:\(d\)\/\(d\s*[xyzt]\)|d(?:\^\d+)?\/d[xyzt](?:\^\d+)?|\\frac\{d\}\{d[xyzt]\})\s*/i, '').trim()
    }
    // Strip trailing differential symbols (dx, dy, dz, dt) that the user typed
    // as navigation shortcuts — they're encoded in integrationSequence, not the expression
    if (effectiveOperation === 'integral') {
      expr = expr.replace(/\s*d[xyzt](\s*d[xyzt])*\s*$/i, '').trim()
      // Also strip leading integral sign if present (MathLive may serialize as 'int', 'iint', 'iiint', or unicode)
      expr = expr.replace(/^\s*(?:\\?iiint|\\?iint|\\?int(?:\s+\\?int)*|[∬∭∫]+)\s*/i, '').trim()
    }
    const err = validateExpr(expr)
    if (err) { setBalanceError(err); return }

    if (effectiveOperation === 'integral') {
      for (const step of integrationSequence) {
        if (step.boundsEnabled) {
          const lo = parseFloat(step.boundLo), hi = parseFloat(step.boundHi)
          if (!isFinite(lo) || !isFinite(hi)) {
            setBalanceError('Bounds must be numeric (e.g. 0 and 3).')
            return
          }
        }
      }
    }

    const intSeq = integrationSequence.map(i => ({
      wrt: i.wrt,
      bounds: i.boundsEnabled ? [parseFloat(i.boundLo), parseFloat(i.boundHi)] : null,
    }))

    onSolve?.({
      expr,
      operation: effectiveOperation,
      wrtSequence:          effectiveOperation === 'derivative' ? wrtSequence : undefined,
      wrt_sequence:         effectiveOperation === 'derivative' ? wrtSequence : undefined,
      integrationSequence:  effectiveOperation === 'integral'   ? intSeq     : undefined,
      integration_sequence: effectiveOperation === 'integral'   ? intSeq     : undefined,
      dep_vars:             effectiveOperation === 'total_derivative' ? [] : undefined,
      wrt: effectiveOperation === 'total_derivative'
        ? totalWrt
        : effectiveOperation === 'derivative'
          ? (wrtSequence[wrtSequence.length - 1] || 'x')
          : (integrationSequence[integrationSequence.length - 1]?.wrt || 'x'),
      order: effectiveOperation === 'derivative' ? (wrtSequence.length || 1) : 1,
      bounds: effectiveOperation === 'integral' && integrationSequence[integrationSequence.length - 1]?.boundsEnabled
        ? [parseFloat(integrationSequence[integrationSequence.length - 1].boundLo),
           parseFloat(integrationSequence[integrationSequence.length - 1].boundHi)]
        : null,
    })
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleSolve()
    if (suggestions.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActiveSuggestion(i => Math.min(i + 1, suggestions.length - 1)) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveSuggestion(i => Math.max(i - 1, 0)) }
      else if (e.key === 'Enter' && activeSuggestion >= 0) { e.preventDefault(); applySuggestion(suggestions[activeSuggestion]) }
      else if (e.key === 'Escape') { setSuggestions([]); setActiveSuggestion(-1) }
    }
  }



  return (
    <div className={styles.wrapper}>

      {/* ── 1. CATEGORY TABS (topmost) ── */}
      <div className={styles.catTabs} role="tablist" aria-label="Calculus category">
        {CATEGORIES.map(cat => (
          <button
            key={cat.id}
            role="tab"
            type="button"
            aria-selected={activeCategory === cat.id}
            className={`${styles.catTab} ${activeCategory === cat.id ? styles.catTabActive : ''}`}
            onClick={() => {
              const ops = OPS_BY_CATEGORY[cat.id]
              if (ops.length) setOperation(ops[0].value)
            }}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {/* ── 2. OPERATION SELECTOR ── */}
      <div className={styles.opRow} role="group" aria-label="Operation">
        {OPS_BY_CATEGORY[activeCategory].map(op => (
          <button
            key={op.value}
            type="button"
            className={`${styles.opBtn} ${operation === op.value ? styles.opBtnActive : ''}`}
            onClick={() => setOperation(op.value)}
            aria-pressed={operation === op.value}
          >
            {op.label}
          </button>
        ))}
      </div>

      {/* ── 3. EQUATION TABS (below category/op, above sub-controls) ── */}
      {equations.length > 0 && (
        <div className={styles.eqTabs} role="tablist" aria-label="Equations">
          {equations.map((eq, i) => {
            const color = colors[i % colors.length] ?? '#2563eb'
            return (
              <button key={eq.id}
                role="tab"
                type="button"
                aria-selected={eq.id === activeId}
                className={`${styles.eqTab} ${eq.id === activeId ? styles.eqTabActive : ''}`}
                onClick={() => onSetActiveId?.(eq.id)}
                style={eq.id === activeId ? { borderTopColor: color } : {}}>
                <span className={styles.eqDot} style={{ background: color }} />
                <span className={styles.eqTabLabel}>
                  {eq.expr
                    ? (eq.expr.length > 10 ? eq.expr.slice(0, 10) + '…' : eq.expr)
                    : `f${i + 1}`}
                </span>
                {equations.length > 1 && (
                  <button className={styles.eqTabClose}
                    type="button"
                    onClick={e => { e.stopPropagation(); onRemoveEquation?.(eq.id) }}
                    aria-label={`Remove equation ${i + 1}`}>×</button>
                )}
              </button>
            )
          })}
          {equations.length < 6 && (
            <button className={styles.addEqBtn} type="button"
              onClick={() => onAddEquation?.()}
              aria-label="Add equation" title="Add equation">+</button>
          )}
        </div>
      )}

      {/* ── 4. OPERATION-SPECIFIC CONTROLS ── */}
      <div className={styles.subControls}>

        {/* Scalar: Derivative sub-controls */}
        {operation === 'derivative' && (
          <>
            <div className={styles.inlineRow}>
              <label className={styles.checkLabel}>
                <input type="checkbox" className={styles.checkboxInput}
                  checked={isTotalDerivative}
                  onChange={e => setIsTotalDerivative(e.target.checked)} />
                Total df/dt
              </label>
              {isTotalDerivative ? (
                <div className={styles.varPills} role="group" aria-label="Independent variable">
                  {['t','x','y','z'].map(v => (
                    <button key={v} type="button"
                      className={`${styles.varPill} ${totalWrt === v ? styles.varPillActive : ''}`}
                      onClick={() => setTotalWrt(v)}>
                      d/{v}
                    </button>
                  ))}
                </div>
              ) : (
                /* Partial: variable pills + nth-order shortcut */
                <div className={styles.inlineRow} style={{ flex: 1, flexWrap: 'wrap', gap: 4 }}>
                  {wrtOptions.map(v => (
                    <button key={v} type="button"
                      className={`${styles.varPill} ${wrtSequence[wrtSequence.length-1] === v ? styles.varPillActive : ''}`}
                      onClick={() => setWrtSequence(prev => prev.length < 5 ? [...prev, v] : prev)}>
                      ∂/{v}
                    </button>
                  ))}
                  {wrtSequence.length > 1 && (
                    <button type="button" className={styles.varPill}
                      onClick={() => setWrtSequence(prev => prev.slice(0, -1))}
                      title="Remove last variable">↩</button>
                  )}
                  {wrtSequence.length > 1 && (
                    <button type="button" className={styles.varPill}
                      onClick={() => setWrtSequence(['x'])}
                      title="Reset sequence">✕</button>
                  )}
                </div>
              )}
            </div>
            {/* nth-order shortcut: repeat last variable n times */}
            {!isTotalDerivative && (
              <div className={styles.inlineRow}>
                <span className={styles.microLabel}>
                  {wrtSequence.length === 1
                    ? `∂/${wrtSequence[0]}`
                    : wrtSequence.join(' ∂/')}
                  {wrtSequence.length > 1 ? ` (order ${wrtSequence.length})` : ''}
                </span>
                {/* Quick nth-order: hold same variable */}
                <span className={styles.microLabel} style={{ marginLeft: 'auto' }}>
                  n=
                </span>
                <button type="button" className={styles.microBtn}
                  disabled={wrtSequence.length <= 1}
                  onClick={() => setWrtSequence(prev => {
                    const last = prev[prev.length - 1]
                    // All same var? decrease order. Mixed? reset last
                    const allSame = prev.every(v => v === last)
                    if (allSame) return prev.slice(0, -1)
                    return prev.slice(0, -1)
                  })}>−</button>
                <span className={styles.microVal}>{wrtSequence.length}</span>
                <button type="button" className={styles.microBtn}
                  disabled={wrtSequence.length >= 5}
                  onClick={() => setWrtSequence(prev => {
                    const last = prev[prev.length - 1]
                    return [...prev, last]  // repeat last variable
                  })}>+</button>
              </div>
            )}
          </>
        )}

        {/* Scalar: Integral sub-controls */}
        {operation === 'integral' && (
          <div className={styles.integralControls}>
            {integrationSequence.map((step, idx) => (
              <div key={idx} className={styles.integralStep}>
                {/* Row 1: wrt pills + Definite + bounds + integral counter (right-aligned) */}
                <div className={styles.integralStepRow}>
                  <div className={styles.varPills} role="group" aria-label="Integration variable">
                    {wrtOptions.map(v => (
                      <button key={v} type="button"
                        className={`${styles.varPill} ${step.wrt === v ? styles.varPillActive : ''}`}
                        onClick={() => setIntegrationSequence(prev => {
                          const c=[...prev]; c[idx]={...c[idx], wrt:v}; return c
                        })}>
                        d{v}
                      </button>
                    ))}
                  </div>

                  <label className={styles.checkLabel}>
                    <input type="checkbox" className={styles.checkboxInput}
                      id={`def-${idx}`}
                      checked={step.boundsEnabled}
                      onChange={e => {
                        const val = e.target.checked
                        setIntegrationSequence(prev => { const c=[...prev]; c[idx]={...c[idx], boundsEnabled:val}; return c })
                      }} />
                    Definite
                  </label>

                  {step.boundsEnabled && (
                    <div className={styles.boundsRow}>
                      <input type="text" className={styles.boundInput} placeholder="a"
                        value={step.boundLo}
                        onChange={e => { const v=e.target.value; setIntegrationSequence(prev=>{ const c=[...prev]; c[idx]={...c[idx],boundLo:v}; return c }) }} />
                      <span className={styles.boundSep}>→</span>
                      <input type="text" className={styles.boundInput} placeholder="b"
                        value={step.boundHi}
                        onChange={e => { const v=e.target.value; setIntegrationSequence(prev=>{ const c=[...prev]; c[idx]={...c[idx],boundHi:v}; return c }) }} />
                    </div>
                  )}

                  {/* Integral count controls — right-aligned, only visible on first row */}
                  {idx === 0 && (
                    <div className={styles.integralCounter}>
                      <button type="button" className={styles.microBtn}
                        disabled={integrationSequence.length <= 1}
                        onClick={() => setIntegrationSequence(p => p.slice(1))}>−</button>
                      <span className={styles.microVal}>{integrationSequence.length}</span>
                      <button type="button" className={styles.microBtn}
                        disabled={integrationSequence.length >= 3}
                        onClick={() => setIntegrationSequence(p => [{wrt: wrtOptions[0]||'x', boundsEnabled:false, boundLo:'0', boundHi:'1'}, ...p])}>+</button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── Vector: Gradient — scalar field + ∂/∂ variable selector ── */}
        {operation === 'gradient' && (
          <>
            <div className={styles.inlineRow}>
              <span className={styles.microLabel}>f(x,y,z) — enter scalar field above</span>
            </div>
            <div className={styles.inlineRow}>
              <span className={styles.microLabel}>∇ with respect to:</span>
              <div className={styles.varPills} role="group" aria-label="Gradient variables">
                {['x','y','z'].map(v => (
                  <button key={v} type="button"
                    className={`${styles.varPill} ${gradWrtVars.includes(v) ? styles.varPillActive : ''}`}
                    onClick={() => setGradWrtVars(prev =>
                      prev.includes(v)
                        ? prev.filter(w => w !== v).length > 0 ? prev.filter(w => w !== v) : prev
                        : [...prev, v]
                    )}
                    aria-pressed={gradWrtVars.includes(v)}
                  >
                    ∂/{v}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {/* ── Vector: Divergence / Curl — three component inputs ── */}
        {(operation === 'divergence' || operation === 'curl') && (
          <div className={styles.vectorComponents}>
            <div className={styles.vecCompHeader}>
              <span className={styles.microLabel}>
                {operation === 'divergence' ? '∇·F' : '∇×F'} where F = (P, Q, R)
              </span>
            </div>
            {vecComponents.map((comp, idx) => (
              <div key={comp.var} className={styles.vecCompRow}>
                <span className={styles.vecCompLabel}>
                  {['P','Q','R'][idx]}<sub>({comp.var})</sub>=
                </span>
                <input
                  type="text"
                  id={`vec-comp-${comp.var}`}
                  className={styles.vecCompInput}
                  placeholder={`expression in x,y,z  (e.g. ${comp.var === 'x' ? 'x*y' : comp.var === 'y' ? '-y^2' : 'z'})`}
                  value={comp.expr}
                  onChange={e => {
                    const val = e.target.value
                    setVecComponents(prev => prev.map((c, i) => i === idx ? { ...c, expr: val } : c))
                  }}
                  aria-label={`${['P','Q','R'][idx]} component`}
                />
              </div>
            ))}
          </div>
        )}

        {/* ── ODE: dy/dx = f(x,y) ── */}
        {operation === 'ode' && (
          <>
            <div className={styles.inlineRow}>
              <span className={styles.microLabel}>dy/d</span>
              <div className={styles.varPills} role="group" aria-label="ODE independent variable">
                {['x','t'].map(v => (
                  <button key={v} type="button"
                    className={`${styles.varPill} ${odeWrt === v ? styles.varPillActive : ''}`}
                    onClick={() => setOdeWrt(v)}
                    aria-pressed={odeWrt === v}
                  >
                    {v}
                  </button>
                ))}
              </div>
              <span className={styles.microLabel} style={{ marginLeft: 8 }}>
                = f({odeWrt}, y) — enter f above
              </span>
            </div>
            <div className={styles.inlineRow}>
              <span className={styles.microLabel} style={{ opacity: 0.65 }}>
                e.g. for dy/d{odeWrt} = {odeWrt}·y, type <code style={{fontFamily:'monospace'}}>{odeWrt}*y</code>
              </span>
            </div>
          </>
        )}

        {/* ── Series: Taylor ── */}
        {operation === 'taylor' && (
          <>
            <div className={styles.inlineRow}>
              <span className={styles.microLabel}>Expansion point x₀:</span>
              <input
                type="text"
                className={styles.boundInput}
                style={{ width: 48, textAlign: 'center' }}
                value={taylorPoint}
                onChange={e => setTaylorPoint(e.target.value)}
                placeholder="0"
                aria-label="Taylor expansion point x0"
              />
              <span className={styles.microLabel} style={{ marginLeft: 10 }}>Order n:</span>
              <div className={styles.integralCounter}>
                <button
                  type="button"
                  className={styles.microBtn}
                  disabled={taylorOrder <= 1}
                  onClick={() => setTaylorOrder(o => Math.max(1, o - 1))}
                >−</button>
                <span className={styles.microVal}>{taylorOrder}</span>
                <button
                  type="button"
                  className={styles.microBtn}
                  disabled={taylorOrder >= 10}
                  onClick={() => setTaylorOrder(o => Math.min(10, o + 1))}
                >+</button>
              </div>
            </div>
            <div className={styles.inlineRow}>
              <span className={styles.microLabel} style={{ opacity: 0.65 }}>
                Computes P<sub>{taylorOrder}</sub>(x) = ∑ f<sup>(k)</sup>(x₀)/k! · (x − x₀)<sup>k</sup>
              </span>
            </div>
          </>
        )}

        {/* ── Series: Fourier ── */}
        {operation === 'fourier' && (
          <>
            <div className={styles.inlineRow}>
              <span className={styles.microLabel}>Period [-L, L] where L =</span>
              <input
                type="text"
                className={styles.boundInput}
                style={{ width: 54, textAlign: 'center' }}
                value={fourierPeriod}
                onChange={e => setFourierPeriod(e.target.value)}
                placeholder="pi"
                aria-label="Fourier half-period L"
              />
              <span className={styles.microLabel} style={{ marginLeft: 10 }}>Harmonics:</span>
              <div className={styles.integralCounter}>
                <button
                  type="button"
                  className={styles.microBtn}
                  disabled={fourierHarmonics <= 1}
                  onClick={() => setFourierHarmonics(h => Math.max(1, h - 1))}
                >−</button>
                <span className={styles.microVal}>{fourierHarmonics}</span>
                <button
                  type="button"
                  className={styles.microBtn}
                  disabled={fourierHarmonics >= 8}
                  onClick={() => setFourierHarmonics(h => Math.min(8, h + 1))}
                >+</button>
              </div>
            </div>
            <div className={styles.inlineRow}>
              <span className={styles.microLabel} style={{ opacity: 0.65 }}>
                Computes S<sub>{fourierHarmonics}</sub>(x) = a₀/2 + ∑ [aₙ cos(nπx/L) + bₙ sin(nπx/L)]
              </span>
            </div>
          </>
        )}

        {/* ── Solver: Roots ── */}
        {operation === 'roots' && (
          <div className={styles.inlineRow}>
            <span className={styles.microLabel}>Solve for root:</span>
            <div className={styles.varPills} role="group" aria-label="Solve variable">
              {['x', 'y', 't'].map(v => (
                <button
                  key={v}
                  type="button"
                  className={`${styles.varPill} ${solverWrt === v ? styles.varPillActive : ''}`}
                  onClick={() => setSolverWrt(v)}
                  aria-pressed={solverWrt === v}
                >
                  {v}
                </button>
              ))}
            </div>
            <span className={styles.microLabel} style={{ marginLeft: 8, opacity: 0.7 }}>
              finds {solverWrt} where f({solverWrt}) = 0
            </span>
          </div>
        )}

        {/* ── Solver: Linear System ── */}
        {operation === 'system' && (
          <div className={styles.vectorComponents}>
            <div className={styles.vecCompHeader}>
              <span className={styles.microLabel}>Linear System: 2 Equations in x, y</span>
            </div>
            {systemEqs.map((eqStr, idx) => (
              <div key={idx} className={styles.vecCompRow}>
                <span className={styles.vecCompLabel}>Eq {idx + 1}:</span>
                <input
                  type="text"
                  className={styles.vecCompInput}
                  placeholder={`e.g. ${idx === 0 ? '2*x + y = 5' : 'x - 3*y = -1'}`}
                  value={eqStr}
                  onChange={e => {
                    const val = e.target.value
                    setSystemEqs(prev => prev.map((s, i) => i === idx ? val : s))
                  }}
                  aria-label={`System equation ${idx + 1}`}
                />
              </div>
            ))}
          </div>
        )}

        {/* ── Solver: Laplace ── */}
        {(operation === 'laplace' || operation === 'inverse_laplace') && (
          <div className={styles.inlineRow}>
            <span className={styles.microLabel}>
              {operation === 'laplace'
                ? 'Time domain t ⟶ Frequency domain s  (ℒ{f(t)} = F(s))'
                : 'Frequency domain s ⟶ Time domain t  (ℒ⁻¹{F(s)} = f(t))'}
            </span>
          </div>
        )}
      </div>

      {/* ── 4. EXPRESSION FIELD ── */}
      <div className={styles.fieldWrap}>
        {/* Quick-insert symbol toolbar */}
        <div className={styles.symbolBar} aria-label="Quick insert symbols">
          {SYMBOL_SHORTCUTS.map(sym => (
            <button
              key={sym.label}
              type="button"
              className={styles.symbolBtn}
              title={`Insert ${sym.ascii}`}
              onMouseDown={e => {
                // preventDefault so the math field doesn't lose focus
                e.preventDefault()
                const mf = mlRef.current
                if (!mf) return
                mf.focus()
                if (sym.latex === '\\sqrt{}') {
                  mf.executeCommand(['insert', '\\sqrt{#0}'])
                } else if (sym.latex === '\\frac{}{}') {
                  mf.executeCommand(['insert', '\\frac{#0}{#1}'])
                } else {
                  mf.executeCommand(['insert', sym.latex])
                }
                // Sync state
                setLatexValue(mf.getValue('latex') || '')
                const ascii = getExpressionValue(mf)
                onChange?.(ascii, mf.getValue('latex'))
              }}
            >
              {sym.label}
            </button>
          ))}
        </div>

        <math-field
          ref={mlRef}
          id="equation-input"
          class={styles.mathField}
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          placeholder="Type\ an\ expression…"
          virtual-keyboard-mode="manual"
          smart-mode="false"
        />
        {balanceError && (
          <p className={styles.errorHint} role="alert">{balanceError}</p>
        )}
        {fixSuggestion && (
          <div className={styles.autoFixPill} role="status">
            <span className={styles.autoFixText}>
              💡 <strong>Auto-fix:</strong> {fixSuggestion.fixedExpr}
            </span>
            <button
              type="button"
              className={styles.autoFixBtn}
              onClick={() => applyAutoFix(fixSuggestion.fixedExpr)}
            >
              Apply Fix
            </button>
          </div>
        )}
        {suggestions.length > 0 && (
          <ul className={styles.suggestions} role="listbox"
            aria-activedescendant={activeSuggestion >= 0 ? `sugg-${activeSuggestion}` : undefined}>
            {suggestions.map((s, i) => (
              <li key={i} id={`sugg-${i}`}
                className={`${styles.suggestion} ${activeSuggestion === i ? styles.suggestionActive : ''}`}
                role="option" aria-selected={activeSuggestion === i} tabIndex={0}
                onClick={() => { applySuggestion(s); setActiveSuggestion(-1) }}
                onKeyDown={e => e.key==='Enter' && applySuggestion(s)}
                onMouseEnter={() => setActiveSuggestion(i)}
                onMouseLeave={() => setActiveSuggestion(-1)}>
                <span className={styles.suggestCompletion}>{s.completion}</span>
                <span className={styles.suggestDesc}>{s.description}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ── 5. ACTION ROW: Solve + View Graph ── */}
      <div className={styles.actionRow}>
        <div className={styles.actionBtns}>
          <button
            id="solve-btn"
            className={styles.solveBtn}
            onClick={handleSolve}
            disabled={loading || isComing}
            type="button"
            aria-label="Solve"
            title={isComing ? 'Backend coming soon' : 'Ctrl+Enter'}
          >
            {loading ? (
              <><span className={styles.spinner} aria-hidden="true" />Solving…</>
            ) : isComing ? (
              'Coming soon'
            ) : (
              <>Solve <span className={styles.solveBtnArrow}>→</span></>
            )}
          </button>
          <button
            className={styles.viewGraphBtn}
            onClick={() => {
              onViewGraph?.()
              setTimeout(() => {
                document.getElementById('graph-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }, 60)
            }}
            type="button"
            aria-label="View graph"
            title="Jump to graph"
          >
            Graph ↓
          </button>
        </div>
      </div>
    </div>
  )
}
