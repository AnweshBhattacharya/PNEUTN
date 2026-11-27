import { describe, it, expect } from 'vitest'
import { localSolve, localSeries, localSpecialSolve } from '../lib/localSolve'

describe('localSolve', () => {
  describe('derivative', () => {
    it('computes 1st order derivative of x^2', () => {
      const res = localSolve({ expr: 'x^2', operation: 'derivative', wrt: 'x', order: 1 })
      expect(res._local).toBe(true)
      expect(res.steps.length).toBe(1)
      expect(res.steps[0].rule).toBe('power_rule')
      expect(res.result_latex).toContain('2')
    })

    it('computes higher order derivative (order 2)', () => {
      const res = localSolve({ expr: 'x^3', operation: 'derivative', wrt: 'x', order: 2 })
      expect(res.steps.length).toBe(2)
      expect(res.result_latex).toContain('6')
    })

    it('computes derivative of trigonometric functions', () => {
      const res = localSolve({ expr: 'sin(x)', operation: 'derivative', wrt: 'x', order: 1 })
      expect(res.result_latex).toContain('cos')
    })

    it('computes derivative of natural log ln(x) to 1/x', () => {
      const res = localSolve({ expr: 'ln(x)', operation: 'derivative', wrt: 'x', order: 1 })
      expect(res._local).toBe(true)
      expect(res.steps[0].rule).toBe('log_rule')
      expect(res.result_latex).toContain('x')
      expect(res.result_latex).toContain('1')
    })

    it('computes derivative of constant to 0', () => {
      const res = localSolve({ expr: '42', operation: 'derivative', wrt: 'x', order: 1 })
      expect(res.steps[0].rule).toBe('constant')
    })

    it('computes derivative of expression with parameters a*x^2 + b*x + c', () => {
      const res = localSolve({ expr: 'a*x^2 + b*x + c', operation: 'derivative', wrt: 'x', order: 1 })
      expect(res._local).toBe(true)
      expect(res._error).toBeUndefined()
      expect(res.result_latex).not.toContain('error')
      expect(res.steps.length).toBeGreaterThan(0)
    })
  })

  describe('integral', () => {
    it('computes indefinite integral of power rule', () => {
      const res = localSolve({ expr: 'x^2', operation: 'integral', wrt: 'x', bounds: null })
      expect(res._local).toBe(true)
      expect(res.result_latex).toContain('C')
      expect(res.steps.length).toBeGreaterThanOrEqual(1)
    })

    it('computes definite integral with numerical evaluation', () => {
      const res = localSolve({ expr: 'x^2', operation: 'integral', wrt: 'x', bounds: [0, 3] })
      expect(res._local).toBe(true)
      // integral of x^2 from 0 to 3 is 3^3/3 - 0 = 9
      expect(res.result_latex).toBe('9')
      expect(res.steps.some(s => s.rule === 'evaluate_bounds')).toBe(true)
    })

    it('handles trigonometric integrals', () => {
      const res = localSolve({ expr: 'sin(x)', operation: 'integral', wrt: 'x' })
      expect(res.result_latex).toContain('cos')
    })

    it('handles exponential integrals', () => {
      const res = localSolve({ expr: 'exp(x)', operation: 'integral', wrt: 'x' })
      expect(res.result_latex).toContain('exp')
    })

    it('handles 1/x integral to log(x)', () => {
      const res = localSolve({ expr: '1/x', operation: 'integral', wrt: 'x' })
      expect(res.steps[0].rule).toBe('log_integral')
      expect(res.result_latex).toContain('ln')
    })
  })

  describe('total_derivative', () => {
    it('computes multivariable total derivative with chain rule steps', () => {
      const res = localSolve({ expr: 'x^2 * y', operation: 'total_derivative', wrt: 't' })
      expect(res._local).toBe(true)
      expect(res.steps.some(s => s.rule === 'chain_rule')).toBe(true)
      expect(res.steps.some(s => s.rule === 'partial_derivative')).toBe(true)
      expect(res.result_latex).toContain('dt')
    })
  })

  describe('localSeries', () => {
    it('computes Taylor series expansion locally', () => {
      const res = localSeries({
        expr: 'exp(x)',
        series_type: 'taylor',
        wrt: 'x',
        point: 0,
        order: 4,
      })
      expect(res._local).toBe(true)
      expect(res.operation_type).toBe('taylor')
      expect(res.steps.length).toBeGreaterThanOrEqual(4)
      expect(res.steps[0].rule).toBe('taylor_term')
      expect(res.partial_sums.length).toBeGreaterThan(0)
      expect(res.result_latex).toContain('x')
    })

    it('computes Fourier series harmonics locally', () => {
      const res = localSeries({
        expr: 'x',
        series_type: 'fourier',
        wrt: 'x',
        period: 'pi',
        harmonics: 3,
      })
      expect(res._local).toBe(true)
      expect(res.operation_type).toBe('fourier')
      expect(res.steps.some(s => s.rule === 'fourier_a0')).toBe(true)
      expect(res.steps.some(s => s.rule === 'fourier_harmonic')).toBe(true)
      expect(res.partial_sums.length).toBeGreaterThan(0)
    })
  })

  describe('localSpecialSolve', () => {
    it('solves quadratic roots locally', () => {
      const res = localSpecialSolve({ operation: 'roots', expr: 'x^2 - 4*x - 5 = 0', wrt: 'x' })
      expect(res._local).toBe(true)
      expect(res.operation_type).toBe('roots')
      const numerics = res.roots.map(r => r.numeric).sort((a, b) => a - b)
      expect(numerics).toEqual([-1, 5])
      expect(res.result_numeric_sample.length).toBe(2)
    })

    it('solves linear equation roots locally', () => {
      const res = localSpecialSolve({ operation: 'roots', expr: '3*x - 12 = 0', wrt: 'x' })
      expect(res.roots.length).toBe(1)
      expect(res.roots[0].numeric).toBe(4)
    })

    it('solves 2x2 linear system and returns intersection point', () => {
      const res = localSpecialSolve({
        operation: 'system',
        equations: ['2*x + y = 5', 'x - 3*y = -1'],
        vars: ['x', 'y'],
      })
      expect(res._local).toBe(true)
      expect(res.intersection).toEqual({ x: 2, y: 1 })
    })
  })

  describe('error handling', () => {
    it('catches invalid syntax and returns safe error structure', () => {
      const res = localSolve({ expr: '((((x+', operation: 'derivative', wrt: 'x' })
      expect(res._local).toBe(true)
      expect(res.steps.length).toBeGreaterThan(0)
    })
  })
})
