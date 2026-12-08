import { describe, it, expect } from 'vitest'
import { compileExpr, evalAt, sample1D, sample1DSegments, sample2DGrid } from '../lib/mathEval'

describe('mathEval', () => {
  describe('compileExpr & evalAt', () => {
    it('compiles and evaluates basic polynomial', () => {
      const compiled = compileExpr('x^2 + 2*x + 1')
      expect(compiled).not.toBeNull()
      expect(evalAt(compiled, { x: 3 })).toBe(16)
      expect(evalAt(compiled, { x: 0 })).toBe(1)
    })

    it('evaluates trig and exponential functions', () => {
      const compiled = compileExpr('sin(x) + exp(x)')
      expect(compiled).not.toBeNull()
      const val = evalAt(compiled, { x: 0 })
      expect(val).toBeCloseTo(1, 5) // sin(0)=0, exp(0)=1
    })

    it('evaluates log_e, trig powers, and reciprocal trig', () => {
      const c1 = compileExpr('log_e(1 + x^3)')
      expect(c1).not.toBeNull()
      expect(evalAt(c1, { x: 0 })).toBeCloseTo(0, 5) // ln(1) = 0

      const c2 = compileExpr('sin^3(x)')
      expect(c2).not.toBeNull()
      expect(evalAt(c2, { x: Math.PI / 2 })).toBeCloseTo(1, 5)

      const c3 = compileExpr('sec^2(x)')
      expect(c3).not.toBeNull()
      expect(evalAt(c3, { x: 0 })).toBeCloseTo(1, 5) // sec(0) = 1

      // Unparenthesized trig power
      const c4 = compileExpr('sec^2 2x')
      expect(c4).not.toBeNull()
      expect(evalAt(c4, { x: 0 })).toBeCloseTo(1, 5)

      // Spaced log_e
      const c5 = compileExpr('l o g _ e(1 + x)')
      expect(c5).not.toBeNull()
      expect(evalAt(c5, { x: 0 })).toBeCloseTo(0, 5)

      // User complex expression with multiple variables x and y
      const c6 = compileExpr('log _e((sin ^3(e^(x^2+2*x*y)) + (x^3+5*x)^0.25)/(sec ^2 2x · (x*y)^e))')
      expect(c6).not.toBeNull()
      const val = evalAt(c6, { x: 1, y: 1 })
      expect(typeof val).toBe('number')
      expect(Number.isFinite(val)).toBe(true)
    })

    it('returns null for invalid expressions or evaluation errors', () => {
      const invalid = compileExpr('+++ invalid expression %%%')
      expect(invalid).toBeNull()
      expect(evalAt(null, { x: 1 })).toBeNull()
    })

    it('returns null for non-finite values', () => {
      const divZero = compileExpr('1 / x')
      expect(evalAt(divZero, { x: 0 })).toBeNull()
    })

    it('rejects expression-language mutation and parsing functions', () => {
      expect(compileExpr('import("foo")')).toBeNull()
      expect(compileExpr('createUnit("x")')).toBeNull()
      expect(compileExpr('evaluate("2 + 2")')).toBeNull()
      expect(compileExpr('a = 2')).toBeNull()
    })

    it('keeps supported spaced function input and graph parameters working', () => {
      const trig = compileExpr('s i n(x)')
      expect(evalAt(trig, { x: Math.PI / 2 })).toBeCloseTo(1, 5)

      const parameterized = compileExpr('a * x')
      expect(evalAt(parameterized, { x: 3, a: 2 })).toBe(6)

      // MathLive U+2217 asterisk serialization
      const unicodeCompiled = compileExpr('a\u2217x^2 + b\u2217x + c')
      expect(unicodeCompiled).not.toBeNull()
      expect(evalAt(unicodeCompiled, { x: 2, a: 3, b: 4, c: 5 })).toBe(25)
    })

    it('compiles and evaluates large expressions exceeding 200 characters', () => {
      // Long high-order polynomial (> 220 chars)
      const longExpr = 'x^12 / 479001600 - x^10 / 3628800 + x^8 / 40320 - x^6 / 720 + x^4 / 24 - x^2 / 2 + 1 + 0.05 * sin(10 * x) - 0.02 * cos(20 * x) + 0.01 * x^3 - 0.005 * x^5 + 0.0001 * x^7 - 0.00001 * x^9 + 0.000001 * x^11 - 0.0000001 * x^13'
      expect(longExpr.length).toBeGreaterThan(200)
      const compiled = compileExpr(longExpr)
      expect(compiled).not.toBeNull()
      const val = evalAt(compiled, { x: 0 })
      expect(val).toBeCloseTo(0.98, 2)

      // Verify sample1D samples properly on long complex curve
      const pts = sample1D(longExpr, -2, 2, 50)
      expect(pts.length).toBe(50)
      expect(Number.isFinite(pts[25].y)).toBe(true)
    })

    it('auto-corrects implicit multiplication, assignment prefixes, and LaTeX in mathEval', () => {
      // Assignment prefix "y = " and implicit multiplication "2x(x+1)"
      const c1 = compileExpr('y = 2x(x + 1)')
      expect(c1).not.toBeNull()
      expect(evalAt(c1, { x: 2 })).toBe(12) // 2*2*(3) = 12

      // Unclosed parentheses
      const c2 = compileExpr('((x + 1) * (x - 1)')
      expect(c2).not.toBeNull()
      expect(evalAt(c2, { x: 3 })).toBe(8) // (4)*(2) = 8

      // Function without parens
      const c3 = compileExpr('sin x + cos x')
      expect(c3).not.toBeNull()
      expect(evalAt(c3, { x: 0 })).toBeCloseTo(1, 5)

      // Subscripted parameter / constant symbols like a_0, c_1
      const c4 = compileExpr('a_0 + a_1*x + c_1*x^2')
      expect(c4).not.toBeNull()
      expect(evalAt(c4, { x: 2, a_0: 1, a_1: 3, c_1: 5 })).toBe(27) // 1 + 6 + 20 = 27
    })
  })

  describe('sample1D', () => {
    it('samples polynomial at requested point count', () => {
      const pts = sample1D('x^2', -2, 2, 5)
      expect(pts.length).toBe(5)
      expect(pts[0].x).toBeCloseTo(-2)
      expect(pts[0].y).toBeCloseTo(4)
      expect(pts[2].x).toBeCloseTo(0)
      expect(pts[2].y).toBeCloseTo(0)
      expect(pts[4].x).toBeCloseTo(2)
      expect(pts[4].y).toBeCloseTo(4)
    })

    it('handles nPoints = 1 and edge cases gracefully', () => {
      const onePt = sample1D('x^2', 3, 3, 1)
      expect(onePt.length).toBe(1)
      expect(onePt[0].x).toBe(3)
      expect(onePt[0].y).toBe(9)

      const zeroPt = sample1D('x^2', 0, 1, 0)
      expect(zeroPt).toEqual([])
    })

    it('handles invalid expression string gracefully', () => {
      const pts = sample1D('invalid syntax', -2, 2, 10)
      expect(pts).toEqual([])
    })

    it('supports extra variable bindings', () => {
      const pts = sample1D('a * x^2', 1, 1, 1, { a: 5 })
      expect(pts[0].y).toBe(5)
    })
  })

  describe('sample2DGrid', () => {
    it('samples 2D grid correctly into Float32Array', () => {
      const segments = 10
      const grid = sample2DGrid('x + y', -1, 1, -1, 1, segments)
      expect(grid).toBeInstanceOf(Float32Array)
      expect(grid.length).toBe((segments + 1) * (segments + 1))
      // Bottom-left: x=-1, y=-1 -> z=-2
      expect(grid[0]).toBeCloseTo(-2)
      // Top-right: x=1, y=1 -> z=2
      expect(grid[grid.length - 1]).toBeCloseTo(2)
    })

    it('clamps values within [-10, 10] range', () => {
      const grid = sample2DGrid('100 * x', 1, 1, 0, 0, 1)
      expect(grid[0]).toBe(10)
    })

    it('returns empty/zero array on invalid expression', () => {
      const grid = sample2DGrid('bad @ expression', -1, 1, -1, 1, 2)
      expect(grid.length).toBe(9)
      expect(Array.from(grid)).toEqual(new Array(9).fill(0))
    })

    it('preserves NaN for undefined domain points when preserveNaN is true', () => {
      // Hemisphere sqrt(1 - x^2 - y^2): corner (-2, -2) is undefined
      const grid = sample2DGrid('sqrt(1 - x^2 - y^2)', -2, 2, -2, 2, 4, {}, { preserveNaN: true })
      expect(Number.isNaN(grid[0])).toBe(true) // (-2, -2)
      // Center (0, 0) at index 12 should be 1
      expect(grid[12]).toBeCloseTo(1, 5)
    })
  })

  describe('sample1DSegments (discontinuities & asymptotes)', () => {
    it('breaks segments cleanly across vertical asymptote in 1/x', () => {
      const segs = sample1DSegments('1/x', -2, 2, 100, 8)
      expect(segs.length).toBeGreaterThan(50)
      // No segment should bridge across x = 0 with opposite-sign jump
      const crossZero = segs.find(s => s.x1 < 0 && s.x2 > 0)
      expect(crossZero).toBeUndefined()
    })

    it('breaks segments across domain gaps in sqrt(x^2 - 4)', () => {
      const segs = sample1DSegments('sqrt(x^2 - 4)', -4, 4, 81, 8)
      // Must NOT draw a fake segment connecting (-2, 0) to (+2, 0) across [-2, 2]
      const fakeBridge = segs.find(s => s.x1 < -1 && s.x2 > 1)
      expect(fakeBridge).toBeUndefined()
    })

    it('evaluates Greek symbols (theta, phi), abs bars, scientific notation, and adjacent coords', () => {
      const c1 = compileExpr('sin(theta) + cos(phi)')
      expect(c1).not.toBeNull()
      expect(evalAt(c1, { theta: Math.PI / 2, phi: 0 })).toBeCloseTo(2, 5)

      const c2 = compileExpr('|x^2 - 5| + 1e-3 * x')
      expect(c2).not.toBeNull()
      expect(evalAt(c2, { x: 1 })).toBeCloseTo(4.001, 5)

      const c3 = compileExpr('2xy + (xy)^2')
      expect(c3).not.toBeNull()
      expect(evalAt(c3, { x: 2, y: 3 })).toBe(48) // 2*6 + 36
    })
  })
})
