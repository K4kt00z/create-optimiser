import type { Candidate, Check, Edit, VerifyResult } from '../types';
import { analyze } from '../../analyze';
import { buildGraph } from '../../kinetics/graph';
import { posKey, type AnalysisReport, type NetworkReport, type Schematic, type Vec3 } from '../../types';
import type { Overrides } from '../../kinetics/sources';
import { applyEdits } from '../edits';
import { fill, verify } from '../verify';

const MAX_RPM = 256;
const EPS = 1e-9;
/** Tolerance for the fill-limit comparison (spec). */
const FILL_TOL = 1e-6;
/** Verification attempts per target: the solved bound, then at most 8 steps down. */
const ATTEMPTS = 9;
const MARGIN_WARNING = "Kept 10% spare because this network's capacity is assumed.";

/** Fill limit of a network: 100%, or 90% when its capacity is assumed. */
const limitOf = (n: NetworkReport) => (n.assumed ? 0.9 : 1);

/**
 * The verification each speed candidate passed (same schematic, report, edits, overrides and opts), so the suggestion
 * runner can reuse its effect instead of analysing again.
 */
export const speedVerified = new WeakMap<Candidate, VerifyResult>();

const setScroll = (pos: Vec3, value: number): Edit[] => [{ kind: 'set-nbt-int', pos, tag: 'ScrollValue', value }];

interface Target { pos: Vec3; motor: boolean; value: number }

/**
 * Stress pools: a rotation speed controller's cog-side network shares the controller side's pool (transitively, as in
 * computeStress). Returns, per network id, the pool's member networks and its key: the lowest posKey over all blocks
 * of all its networks.
 */
export function pools(s: Schematic, report: AnalysisReport): Map<number, { members: Set<number>; key: string }> {
  const netAt = new Map<string, number>();
  for (const b of report.blocks) if (b.network !== undefined && !netAt.has(posKey(b.pos))) netAt.set(posKey(b.pos), b.network);
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const g = buildGraph(s);
  for (const es of g.edges) for (const e of es) {
    if (e.kind !== 'controller') continue;
    const a = netAt.get(posKey(g.nodes[e.from].block.pos)), b = netAt.get(posKey(g.nodes[e.to].block.pos));
    if (a === undefined || b === undefined) continue;
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  }
  const byRoot = new Map<number, { members: Set<number>; key: string }>();
  for (const [k, n] of netAt) {
    const r = find(n);
    let p = byRoot.get(r);
    if (!p) byRoot.set(r, (p = { members: new Set(), key: k }));
    p.members.add(n);
    if (k < p.key) p.key = k;
  }
  const out = new Map<number, { members: Set<number>; key: string }>();
  for (const n of netAt.values()) out.set(n, byRoot.get(find(n))!);
  return out;
}

function targets(s: Schematic): Target[] {
  const out: Target[] = [];
  for (const b of s.blocks) {
    const sv = b.nbt?.ScrollValue;
    const n = typeof sv === 'number' && Number.isFinite(sv) ? sv : undefined;
    if (b.id === 'create:rotation_speed_controller' && n) out.push({ pos: b.pos, motor: false, value: n });
    else if (b.id === 'create:creative_motor' && (n ?? 16) !== 0) out.push({ pos: b.pos, motor: true, value: n ?? 16 });
  }
  return out;
}

/**
 * Largest |value| ≤ 256 that keeps every network the target affects within its fill limit and every block at or
 * under 256 RPM. Pool used/capacity and block |rpm| are taken as linear in |value| from the analyses at the current
 * value `c` and at `p` (c ± 1). Returns the bound and the ids of the networks whose stress depends on the value.
 */
function solveBound(report: AnalysisReport, probe: AnalysisReport, c: number, p: number): { bound: number; affected: Set<number> } {
  const dv = p - c;
  let bound = MAX_RPM;
  const affected = new Set<number>();
  const probeNets = new Map(probe.networks.map((n) => [n.id, n]));
  for (const n0 of report.networks) {
    const n1 = probeNets.get(n0.id);
    if (!n1 || (Math.abs(n1.used - n0.used) <= EPS && Math.abs(n1.capacity - n0.capacity) <= EPS)) continue;
    affected.add(n0.id);
    const m = n0.assumed || n1.assumed ? 0.9 : 1;
    const bU = (n1.used - n0.used) / dv, aU = n0.used - bU * c;
    const bC = (n1.capacity - n0.capacity) / dv, aC = n0.capacity - bC * c;
    const coef = bU - m * bC; // need aU + bU·v ≤ m·(aC + bC·v)
    if (coef > EPS) bound = Math.min(bound, (m * aC - aU) / coef);
  }
  const probeBlocks = new Map(probe.blocks.map((b) => [posKey(b.pos), b]));
  for (const b0 of report.blocks) {
    const b1 = probeBlocks.get(posKey(b0.pos));
    if (b0.rpm === undefined || b1?.rpm === undefined) continue;
    const d = (Math.abs(b1.rpm) - Math.abs(b0.rpm)) / dv;
    if (d > EPS) bound = Math.min(bound, c + (MAX_RPM - Math.abs(b0.rpm)) / d);
  }
  return { bound: Math.floor(bound + EPS), affected };
}

/**
 * Speed checks (spec checks 1–3): raise a rotation speed controller or creative motor as far as its stress pool and
 * the 256 RPM cap allow, or lower a controller whose pool is overstressed until it runs. Every candidate is verified
 * here (with the fill limit and, for fixes, the pool no longer overstressed), so its edits are confirmed.
 */
export const speedCheck: Check = (s, report, overrides?: Overrides) => {
  const out: Candidate[] = [];
  const blocks = new Map(report.blocks.map((b) => [posKey(b.pos), b]));
  const nets = new Map(report.networks.map((n) => [n.id, n]));
  const poolOf = pools(s, report);

  for (const t of targets(s)) {
    const br = blocks.get(posKey(t.pos));
    if (!br || br.network === undefined || br.rpm === undefined || !(Math.abs(br.rpm) > EPS)) continue; // not driven
    const pool = nets.get(br.network);
    if (!pool || pool.status !== 'ok') continue;
    const sign = Math.sign(t.value);
    const c = Math.abs(t.value);
    const fix = pool.overstressed;
    if (!fix && c >= MAX_RPM) continue;

    const p = c < MAX_RPM ? c + 1 : c - 1;
    const probe = analyze(applyEdits(s, setScroll(t.pos, sign * p)), overrides);
    const { bound, affected } = solveBound(report, probe, c, p);
    const poolInfo = poolOf.get(pool.id)!;
    for (const n of poolInfo.members) affected.add(n);

    const opts = fix ? { allowSlower: true, fixesOverstress: true } : undefined;
    const fits = (after: AnalysisReport) => after.networks.every((n) =>
      !affected.has(n.id) || (!n.overstressed && fill(n) <= limitOf(n) + FILL_TOL));

    let found: number | undefined;
    let verified: VerifyResult | undefined;
    let margin = false;
    for (let v = Math.min(bound, fix ? c - 1 : MAX_RPM), i = 0; i < ATTEMPTS && (fix ? v >= 1 : v > c); v--, i++) {
      const res = verify(s, report, setScroll(t.pos, sign * v), overrides, opts);
      if (!res.ok || !fits(res.after)) continue;
      found = v;
      verified = res;
      margin = res.after.networks.some((n) => affected.has(n.id) && n.assumed);
      break;
    }
    if (found === undefined) continue;

    const [x, y, z] = t.pos;
    const where = `${x}, ${y}, ${z}`;
    const name = t.motor ? 'creative motor' : 'speed controller';
    const suffix = t.motor ? ' (creative-only)' : '';
    const cand: Candidate = {
      key: `${fix ? 'fix' : 'speed'}:${x},${y},${z}`,
      category: fix ? 'fix' : 'speed',
      title: fix
        ? `Lower ${name} at ${where} from ${c} to ${found} RPM so the network runs${suffix}`
        : `Raise ${name} at ${where} from ${c} to ${found} RPM${suffix}`,
      detail: fix
        ? `Its network needs more stress than its sources provide, so Create stops it. At ${found} RPM it fits and runs again.`
        : `Its network has stress capacity to spare: at ${found} RPM everything it drives runs faster and still fits.`,
      edits: setScroll(t.pos, sign * found),
      blocks: [t.pos],
      exclusiveGroup: `pool:${poolInfo.key}`,
    };
    if (opts) cand.opts = opts;
    if (margin) cand.warnings = [MARGIN_WARNING];
    speedVerified.set(cand, verified!);
    out.push(cand);
  }
  return out;
};
