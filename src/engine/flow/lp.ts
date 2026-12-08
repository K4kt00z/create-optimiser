/**
 * Compact dense-tableau simplex for the flow solver (v3a Task 4): maximize c·x subject to sparse rows
 * `a·x ≤ b` (b ≥ 0) and `a·x = 0`, x ≥ 0. x = 0 is always feasible, so no phase 1 is needed: an equality row starts
 * without a basic variable and is pivoted at ratio 0 by the first entering column that touches it (the right-hand
 * sides never change in such a pivot, so the row stays satisfied). Bland's rule (lowest index enters, lowest basic
 * index leaves; an equality row without a basic variable counts lowest) makes it terminate and deterministic.
 */

export interface LPRow { coef: [number, number][]; op: '<=' | '='; rhs: number }
export interface LP { nVars: number; objective: number[]; rows: LPRow[] }
export interface LPResult { value: number; x: number[] }

const EPS = 1e-9;

export function maximize(lp: LP): LPResult {
  const m = lp.rows.length;
  const slackOf: number[] = [];
  let nSlack = 0;
  for (const r of lp.rows) {
    if (r.op === '<=' ? r.rhs < 0 : r.rhs !== 0) throw new Error('maximize: needs rhs ≥ 0 and equality rhs = 0');
    slackOf.push(r.op === '<=' ? lp.nVars + nSlack++ : -1);
  }
  const cols = lp.nVars + nSlack;
  const R = cols; // rhs column
  const t: Float64Array[] = lp.rows.map((r, i) => {
    const row = new Float64Array(cols + 1);
    for (const [j, a] of r.coef) row[j] += a;
    if (slackOf[i] >= 0) row[slackOf[i]] = 1;
    row[R] = r.rhs;
    return row;
  });
  const z = new Float64Array(cols + 1);
  for (let j = 0; j < lp.nVars; j++) z[j] = lp.objective[j] ?? 0;
  const basis = slackOf.slice();

  for (;;) {
    let enter = -1;
    for (let j = 0; j < cols; j++) if (z[j] > EPS) { enter = j; break; }
    if (enter < 0) break;
    let leave = -1;
    let best = Infinity;
    for (let i = 0; i < m; i++) {
      const a = t[i][enter];
      let ratio: number;
      if (basis[i] < 0) { if (Math.abs(a) <= EPS) continue; ratio = 0; }
      else { if (a <= EPS) continue; ratio = Math.max(0, t[i][R]) / a; }
      if (leave < 0 || ratio < best - 1e-12 || (ratio <= best + 1e-12 && basis[i] < basis[leave])) { leave = i; best = ratio; }
    }
    if (leave < 0) return { value: Infinity, x: [] };
    pivot(t, z, leave, enter, cols);
    basis[leave] = enter;
  }

  const x = new Array<number>(lp.nVars).fill(0);
  for (let i = 0; i < m; i++) if (basis[i] >= 0 && basis[i] < lp.nVars) x[basis[i]] = Math.max(0, t[i][R]);
  return { value: 0 - z[R], x };
}

function pivot(t: Float64Array[], z: Float64Array, r: number, c: number, cols: number): void {
  const pr = t[r];
  const p = pr[c];
  for (let j = 0; j <= cols; j++) pr[j] /= p;
  pr[c] = 1;
  const nz: number[] = [];
  for (let j = 0; j <= cols; j++) if (pr[j] !== 0) nz.push(j);
  const elim = (row: Float64Array) => {
    const f = row[c];
    if (f === 0) return;
    for (const j of nz) row[j] -= f * pr[j];
    row[c] = 0;
  };
  for (let i = 0; i < t.length; i++) if (i !== r) elim(t[i]);
  elim(z);
}
