/**
 * mathEval.js — math.js wrapper for client-side live evaluation.
 *
 * Used by GraphCanvas2D/3D to sample a function at many x (and optionally y)
 * values on slider drag, so redraws never need a network call.
 *
 * math.js is loaded lazily to avoid blocking the initial render.
 */
import { all, create } from 'mathjs'
import { normaliseMathExpression } from './mathInput'
import { autoCorrectExpr } from './smartSyntax'

// The graph compiler receives user input, so do not expose the whole math.js
// expression language. This follows math.js's security guidance while keeping
// the calculus syntax supported by the backend and graph controls.
const math = create(all)
const parseExpression = math.parse

math.import({
  import: () => { throw new Error('Function import is disabled') },
  createUnit: () => { throw new Error('Function createUnit is disabled') },
  reviver: () => { throw new Error('Function reviver is disabled') },
  evaluate: () => { throw new Error('Function evaluate is disabled') },
  parse: () => { throw new Error('Function parse is disabled') },
  simplify: () => { throw new Error('Function simplify is disabled') },
  derivative: () => { throw new Error('Function derivative is disabled') },
  resolve: () => { throw new Error('Function resolve is disabled') },
}, { override: true })

const SAFE_CHARACTERS = /^[0-9a-zA-Z\s+\-*/^().,_]+$/
const ALLOWED_FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'sec', 'csc', 'cot',
  'exp', 'log', 'ln', 'sqrt', 'cbrt',
  'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh',
  'asinh', 'acosh', 'atanh', 'abs', 'sign',
  'log10', 'log2',
])
const ALLOWED_OPERATORS = new Set(['+', '-', '*', '/', '^'])

function normaliseForEvaluation(exprStr) {
  let s = normaliseMathExpression(exprStr || '')
    .replace(/\bAbs\s*(?=\()/g, 'abs')
    .replace(/\bln\s*(?=\()/g, 'log')

  // Run autoCorrectExpr so implicit multiplications (2x, x(x+1)), equation prefixes (y =, f(x) =),
  // and unclosed parentheses are properly auto-corrected
  s = autoCorrectExpr(s)

  // 0a. Collapse MathLive-style spaces: "log _e" → "log_e", "sin ^3" → "sin^3"
  s = s.replace(/\b(log|ln|sin|cos|tan|sec|csc|cot|sinh|cosh|tanh|exp|sqrt)\s+([_^])/g, '$1$2')
  // 0b. Remove space before paren: "tan (x)" → "tan(x)"
  s = s.replace(/\b(log|ln|sin|cos|tan|sec|csc|cot|sinh|cosh|tanh|exp|sqrt|abs)\s+\(/g, '$1(')

  // 0c. Wrap simple terms after log_base with parens when no paren immediately follows
  //     "log_e x" ? "log_e(x)", "log_a t" ? "log_a(t)", "log_10 x2" ? "log_10(x2)"
  s = s.replace(/\blog_([a-zA-Z0-9]+)\s+([a-zA-Z_][a-zA-Z0-9_]*(?:\^[a-zA-Z0-9]+)?)/g, 'log_$1($2)')

    // 1. Rewrite log_base(...) -> log(...) or log(..., base)
  while (true) {
    const m = s.match(/\blog_([a-zA-Z0-9]+)\(/)
    if (!m) break
    const base = m[1]
    const start = m.index + m[0].length - 1
    let depth = 0, end = -1
    for (let i = start; i < s.length; i++) {
      if (s[i] === '(') depth++
      else if (s[i] === ')') {
        depth--
        if (depth === 0) { end = i; break }
      }
    }
    if (end === -1) break
    const inner = normaliseForEvaluation(s.slice(start + 1, end))
    const rep = ['e', 'n', 'c', 'ln'].includes(base.toLowerCase())
      ? `log(${inner})`
      : `log(${inner}, ${base})`
    s = s.slice(0, m.index) + rep + s.slice(end + 1)
  }

  // 2a. Rewrite trig^N followed by a simple argument without parens:
  //     e.g. sec^2 2x → (sec(2x))^2, sin^2 x → (sin(x))^2, sec^2 2*x → (sec(2*x))^2
  const funcs = 'sin|cos|tan|sec|csc|cot|sinh|cosh|tanh'
  s = s.replace(new RegExp(`\\b(${funcs})\\^(\\d+)\\s+([0-9a-zA-Z*]+)`, 'g'), '($1($3))^$2')

  // 2b. Rewrite trig^N(...) -> (trig(...))^N
  const trigRegex = new RegExp(`\\b(${funcs})\\^(\\d+)\\(`)
  while (true) {
    const m = s.match(trigRegex)
    if (!m) break
    const fn = m[1], pwr = m[2]
    const start = m.index + m[0].length - 1
    let depth = 0, end = -1
    for (let i = start; i < s.length; i++) {
      if (s[i] === '(') depth++
      else if (s[i] === ')') {
        depth--
        if (depth === 0) { end = i; break }
      }
    }
    if (end === -1) break
    const inner = normaliseForEvaluation(s.slice(start + 1, end))
    const rep = `(${fn}(${inner}))^${pwr}`
    s = s.slice(0, m.index) + rep + s.slice(end + 1)
  }

  return s
}

function isAllowedSymbol(name) {
  // Single-letter variables retain support for graph parameter sliders, while
  // blocking math.js namespace names such as `import` and `createUnit`.
  // Also allow single-letter identifiers with numeric subscripts (e.g., x1, a_0, c_1)
  // and mathematical Greek symbols supported in the toolbar (theta, phi, tau, omega).
  return /^[a-zA-Z]$/.test(name) ||
         /^[a-zA-Z]_?\d+$/.test(name) ||
         name === 'pi' || name === 'E' || name === 'e' || name === 'PI' ||
         name === 'theta' || name === 'phi' || name === 'tau' || name === 'omega'
}

function validateNode(node) {
  switch (node.type) {
    case 'ConstantNode':
      return
    case 'SymbolNode':
      if (!isAllowedSymbol(node.name)) throw new Error('Disallowed symbol')
      return
    case 'ParenthesisNode':
      validateNode(node.content)
      return
    case 'OperatorNode':
      if (!ALLOWED_OPERATORS.has(node.op)) throw new Error('Disallowed operator')
      node.args.forEach(validateNode)
      return
    case 'FunctionNode':
      if (!ALLOWED_FUNCTIONS.has(node.name)) throw new Error('Disallowed function')
      node.args.forEach(validateNode)
      return
    default:
      // Assignment, accessors, matrices, ranges, blocks, and function
      // definitions are outside the calculator grammar and are rejected.
      throw new Error(`Disallowed expression node: ${node.type}`)
  }
}

function parseSafeExpression(exprStr) {
  if (typeof exprStr !== 'string' || exprStr.length > 500) {
    throw new Error('Invalid expression')
  }
  const normalised = normaliseForEvaluation(exprStr)
  if (!SAFE_CHARACTERS.test(normalised)) {
    throw new Error('Invalid expression')
  }
  const node = parseExpression(normalised)
  validateNode(node)
  return node
}

/** Compile a math expression string once, returns a reusable evaluator. */
export function compileExpr(exprStr) {
  try {
    return parseSafeExpression(exprStr).compile()
  } catch {
    return null
  }
}

/**
 * Evaluate expr at a single point.
 * @param {Object} compiled  — result of compileExpr()
 * @param {Object} scope     — variable bindings, e.g. { x: 1.5, y: 2.0 }
 * @returns {number|null}
 */
export function evalAt(compiled, scope) {
  if (!compiled) return null
  try {
    const safeScope = new Map(Object.entries(scope || {}))
    safeScope.set('pi', Math.PI)
    safeScope.set('E', Math.E)
    safeScope.set('e', Math.E)
    const result = compiled.evaluate(safeScope)
    if (typeof result !== 'number' || !isFinite(result)) return null
    return result
  } catch {
    return null
  }
}

/**
 * Sample a 1D function f(x) over [xMin, xMax] at nPoints.
 * Returns an array of { x, y } objects, skipping non-finite values.
 *
 * @param {string} exprStr   — e.g. "x^2 * sin(x)"
 * @param {number} xMin
 * @param {number} xMax
 * @param {number} nPoints   — default 200
 * @param {Object} extraVars — extra variable bindings (e.g. { a: 2 } for sliders)
 * @returns {{ x: number, y: number }[]}
 */
export function sample1D(exprStr, xMin, xMax, nPoints = 200, extraVars = {}) {
  const compiled = compileExpr(exprStr)
  if (!compiled) return []

  // Guard: nPoints ≤ 0 → empty; nPoints === 1 → single sample at xMin (no division)
  if (nPoints <= 0) return []
  if (nPoints === 1) {
    const y = evalAt(compiled, { x: xMin, ...extraVars })
    return y !== null ? [{ x: xMin, y }] : []
  }

  const points = []
  const step = (xMax - xMin) / (nPoints - 1)

  for (let i = 0; i < nPoints; i++) {
    const x = xMin + i * step
    const y = evalAt(compiled, { x, ...extraVars })
    if (y !== null) {
      points.push({ x, y })
    }
  }

  return points
}

/**
 * Sample a 1D function f(x) over [xMin, xMax] into continuous line segments,
 * automatically breaking across domain gaps (NaN/null) and vertical asymptotes/poles.
 *
 * @param {string} exprStr
 * @param {number} xMin
 * @param {number} xMax
 * @param {number} nPoints
 * @param {number} ySpan     — visible vertical range height (yT - yB), used for asymptote detection
 * @param {Object} extraVars
 * @returns {Array<{ x1: number, y1: number, x2: number, y2: number }>}
 */
export function sample1DSegments(exprStr, xMin, xMax, nPoints = 600, ySpan = 10, extraVars = {}) {
  const compiled = compileExpr(exprStr)
  if (!compiled || nPoints < 2) return []

  const step = (xMax - xMin) / (nPoints - 1)
  const ys = new Float64Array(nPoints)
  const xs = new Float64Array(nPoints)

  for (let i = 0; i < nPoints; i++) {
    const x = xMin + i * step
    xs[i] = x
    const y = evalAt(compiled, { x, ...extraVars })
    ys[i] = y !== null ? y : NaN
  }

  const clampY = (val) => Math.max(-1000, Math.min(1000, val))
  const jumpThreshold = Math.max(ySpan * 1.5, 16)
  const hardBreak = Math.max(ySpan * 6, 80)
  const segments = []

  for (let i = 0; i < nPoints - 1; i++) {
    const y0 = ys[i]
    const y1 = ys[i + 1]
    if (!Number.isFinite(y0) || !Number.isFinite(y1)) continue

    const diff = Math.abs(y1 - y0)
    if (diff > jumpThreshold) {
      // Distinguish vertical asymptote / pole from genuine steep continuous curve
      if (diff > hardBreak) continue
      const xm = (xs[i] + xs[i + 1]) / 2
      const ym = evalAt(compiled, { x: xm, ...extraVars })
      if (ym === null) continue
      // Opposite signs with jump larger than midpoint spike check -> pole crossing
      if (y0 * y1 < 0 && (Math.abs(ym) > Math.max(Math.abs(y0), Math.abs(y1)) * 0.7 || diff > ySpan * 2.5)) {
        continue
      }
    }

    segments.push({
      x1: xs[i],
      y1: clampY(y0),
      x2: xs[i + 1],
      y2: clampY(y1),
    })
  }

  return segments
}

/**
 * Sample a 2D surface f(x, y) over a grid.
 * Returns a flat Float32Array of z-values in row-major order (for Three.js).
 *
 * @param {string} exprStr
 * @param {number} xMin
 * @param {number} xMax
 * @param {number} yMin
 * @param {number} yMax
 * @param {number} segments — grid segments per axis (segments+1 vertices per side)
 * @param {Object} extraVars
 * @param {Object} options  — { preserveNaN?: boolean, zClamp?: number }
 * @returns {Float32Array}
 */
export function sample2DGrid(exprStr, xMin, xMax, yMin, yMax, segments = 40, extraVars = {}, options = {}) {
  const { preserveNaN = false, zClamp = 10 } = options
  const compiled = compileExpr(exprStr)
  const count = (segments + 1) * (segments + 1)
  const zValues = new Float32Array(count)
  if (preserveNaN) zValues.fill(NaN)

  if (!compiled) return zValues

  const xStep = (xMax - xMin) / segments
  const yStep = (yMax - yMin) / segments
  let idx = 0

  for (let j = 0; j <= segments; j++) {
    const y = yMin + j * yStep
    for (let i = 0; i <= segments; i++) {
      const x = xMin + i * xStep
      const z = evalAt(compiled, { x, y, ...extraVars })
      if (z !== null) {
        zValues[idx++] = Math.max(-zClamp, Math.min(zClamp, z))
      } else {
        zValues[idx++] = preserveNaN ? NaN : 0
      }
    }
  }

  return zValues
}
