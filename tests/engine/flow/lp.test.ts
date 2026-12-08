import { describe, expect, it } from 'vitest';
import { maximize } from '../../../src/engine/flow/lp';

describe('maximize (simplex)', () => {
  it('solves a small textbook LP', () => {
    // max 3x + 5y, x ≤ 4, 2y ≤ 12, 3x + 2y ≤ 18 → x = 2, y = 6, value 36
    const r = maximize({ nVars: 2, objective: [3, 5], rows: [
      { coef: [[0, 1]], op: '<=', rhs: 4 },
      { coef: [[1, 2]], op: '<=', rhs: 12 },
      { coef: [[0, 3], [1, 2]], op: '<=', rhs: 18 },
    ] });
    expect(r.value).toBeCloseTo(36);
    expect(r.x[0]).toBeCloseTo(2);
    expect(r.x[1]).toBeCloseTo(6);
  });

  it('keeps equality rows with zero right-hand side', () => {
    // max x + y, x - y = 0, x ≤ 3, y ≤ 5 → 6
    const r = maximize({ nVars: 2, objective: [1, 1], rows: [
      { coef: [[0, 1], [1, -1]], op: '=', rhs: 0 },
      { coef: [[0, 1]], op: '<=', rhs: 3 },
      { coef: [[1, 1]], op: '<=', rhs: 5 },
    ] });
    expect(r.value).toBeCloseTo(6);
    expect(r.x).toEqual([expect.closeTo(3), expect.closeTo(3)]);
  });

  it('reports an unbounded LP as Infinity', () => {
    const r = maximize({ nVars: 2, objective: [1, 0], rows: [{ coef: [[0, 1], [1, -1]], op: '=', rhs: 0 }] });
    expect(r.value).toBe(Infinity);
  });

  it('terminates on a degenerate LP (Bland)', () => {
    // Beale's cycling example (max form): max 0.75a - 20b + 0.5c - 6d
    const r = maximize({ nVars: 4, objective: [0.75, -20, 0.5, -6], rows: [
      { coef: [[0, 0.25], [1, -8], [2, -1], [3, 9]], op: '<=', rhs: 0 },
      { coef: [[0, 0.5], [1, -12], [2, -0.5], [3, 3]], op: '<=', rhs: 0 },
      { coef: [[2, 1]], op: '<=', rhs: 1 },
    ] });
    expect(r.value).toBeCloseTo(1.25);
  });

  it('rejects a negative right-hand side or a non-zero equality', () => {
    expect(() => maximize({ nVars: 1, objective: [1], rows: [{ coef: [[0, 1]], op: '<=', rhs: -1 }] })).toThrow();
    expect(() => maximize({ nVars: 1, objective: [1], rows: [{ coef: [[0, 1]], op: '=', rhs: 2 }] })).toThrow();
  });
});
