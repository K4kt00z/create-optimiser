import { analyze } from '../analyze';
import type { Overrides } from '../kinetics/sources';
import { posKey, type AnalysisReport, type Schematic, type Vec3 } from '../types';
import { casingCheck } from './checks/casing';
import { gearboxCheck } from './checks/gearbox';
import { pools, speedCheck, speedVerified } from './checks/speed';
import { trimCheck } from './checks/trim';
import { unusedCheck } from './checks/unused';
import type { Candidate, Check, Edit, Effect, VerifyOptions } from './types';
import { fill, OUTSIDE, verify } from './verify';

export interface Suggestion extends Candidate { effect: Effect; warnings: string[] }
export interface Rejection { title: string; reasons: string[] }
export type SuggestEvent =
  /**
   * The number of candidates found. Not the number of events that follow: no-benefit speed candidates are dropped
   * silently, so consumers must finish on `done` or `error`, never on reaching this count.
   */
  | { type: 'total'; count: number }
  | { type: 'suggestion'; suggestion: Suggestion }
  | { type: 'rejected'; rejection: Rejection }
  | { type: 'done' }
  /** posted by the worker when the file cannot be read or the run fails; nothing follows it */
  | { type: 'error'; message: string };
export interface CombinedResult {
  ok: boolean;
  reasons: string[];
  /** keys of chosen suggestions involved in the failure (all of them when it cannot be narrowed down) */
  involved: string[];
  effect: Effect;
  edits: Edit[];
}

export const EXCLUSIVE_REASON = 'pick only one speed change per network';
export const FILL_REASON = 'uses more stress than allowed';
/** Shown instead of an internal error (the merged edits could not be applied). */
export const COMBINE_REASON = "These changes can't be combined";
/** Tolerance for the fill-limit comparison (spec). */
const FILL_TOL = 1e-6;

const CHECKS: Check[] = [casingCheck, gearboxCheck, unusedCheck, speedCheck, trimCheck];

const emptyEffect = (): Effect => ({ machines: [], networks: [], materials: [], alsoFaster: [], alsoSlower: [] });
const isSpeed = (c: Candidate) => c.category === 'speed' || c.category === 'fix';

/** `create:encased_fan` ×2 → "2 encased fans"; the outside-the-structure entry → "something outside the structure" */
const listOf = (xs: { id: string; count: number }[]) => xs.map(({ id, count }) => {
  if (id === OUTSIDE) return `something ${OUTSIDE}`;
  const name = id.slice(id.indexOf(':') + 1).replace(/_/g, ' ');
  return `${count} ${name}${count > 1 ? 's' : ''}`;
}).join(', ');

/** The "Also faster" / "Also slower" warning lines for an effect (none when both lists are empty). */
export function alsoLines(e: Effect): string[] {
  const out: string[] = [];
  if (e.alsoFaster.length) out.push(`Also faster: ${listOf(e.alsoFaster)} — items may arrive faster than the next machine handles.`);
  if (e.alsoSlower.length) out.push(`Also slower: ${listOf(e.alsoSlower)}.`);
  return out;
}

/** Waits for a macrotask, so a consumer (the worker's message loop) can run and cancel between candidates. */
const macrotask = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Analyses `s` once, runs the checks (casing, gearbox, unused, speed, trim), emits `total` (the number of candidates),
 * then verifies each candidate with its own `opts` and emits it as a `suggestion` or `rejected`, then `done`.
 * Speed candidates were already verified inside the speed check by the very same `verify` call (same schematic,
 * report, edits, overrides, opts); that result is reused (`speedVerified`) rather than analysing again. Speed/fix
 * candidates whose effect changes no machine and speeds up nothing unmodelled bring no benefit and are dropped
 * without being reported, so fewer than `total` events may follow.
 */
export async function* runSuggestions(s: Schematic, o?: Overrides): AsyncGenerator<SuggestEvent> {
  const report = analyze(s, o);
  const candidates = CHECKS.flatMap((check) => check(s, report, o));
  yield { type: 'total', count: candidates.length };
  for (const c of candidates) {
    await macrotask();
    const res = speedVerified.get(c) ?? verify(s, report, c.edits, o, c.opts);
    if (!res.ok) {
      yield { type: 'rejected', rejection: { title: c.title, reasons: res.reasons } };
      continue;
    }
    if (isSpeed(c) && res.effect.machines.length === 0 && res.effect.alsoFaster.length === 0) continue; // no benefit
    yield { type: 'suggestion', suggestion: { ...c, effect: res.effect, warnings: [...(c.warnings ?? []), ...alsoLines(res.effect)] } };
  }
  yield { type: 'done' };
}

const ORDER: Record<Edit['kind'], number> = { 'remove-block': 0, 'set-block': 1, 'set-nbt-int': 2, trim: 3 };

/**
 * Verifies the chosen suggestions together: edits in the order removals, swaps, settings, trim last (stable within a
 * kind), merged options, and the stress fill limit (100%, 90% when assumed) on every network of every stress pool a
 * chosen speed/fix suggestion touches. A block one suggestion removes is removed once, and other suggestions' swaps
 * and settings on it are dropped (the removal wins). Two chosen suggestions with the same `exclusiveGroup` are refused
 * without analysing. Edits that still cannot be applied give `COMBINE_REASON`. `beforeReport`, when given, must be
 * `analyze(s, o)` (the UI's current report); it saves analysing `s` again.
 */
export function combine(s: Schematic, o: Overrides | undefined, chosen: Suggestion[], beforeReport?: AnalysisReport): CombinedResult {
  const sorted = chosen.flatMap((c) => c.edits).map((e, i) => ({ e, i }))
    .sort((a, b) => ORDER[a.e.kind] - ORDER[b.e.kind] || a.i - b.i).map(({ e }) => e);
  // Removals come first and trims last, so every non-trim position is in before coordinates.
  const removed = new Set<string>();
  const edits = sorted.filter((e) => {
    if (e.kind === 'trim') return true;
    const k = posKey(e.pos);
    if (e.kind !== 'remove-block') return !removed.has(k);
    if (removed.has(k)) return false;
    removed.add(k);
    return true;
  });

  const byGroup = new Map<string, string[]>();
  for (const c of chosen) if (c.exclusiveGroup) byGroup.set(c.exclusiveGroup, [...(byGroup.get(c.exclusiveGroup) ?? []), c.key]);
  const clashing = [...byGroup.values()].filter((keys) => keys.length > 1).flat();
  if (clashing.length) return { ok: false, reasons: [EXCLUSIVE_REASON], involved: clashing, effect: emptyEffect(), edits };

  const opts: VerifyOptions = {};
  // allowSlower applies to the whole merged list. That is acceptable only because every non-speed suggestion was
  // verified on its own without allowSlower, so it does not slow anything; the speed/fix change is the one that may.
  if (chosen.some((c) => c.opts?.allowSlower)) opts.allowSlower = true;
  if (chosen.some((c) => c.opts?.fixesOverstress)) opts.fixesOverstress = true;
  const offset: Vec3 = [0, 0, 0];
  for (const e of edits) if (e.kind === 'trim') for (let i = 0; i < 3; i++) offset[i] += e.offset[i];
  if (edits.some((e) => e.kind === 'trim')) opts.trimOffset = offset;

  const report = beforeReport ?? analyze(s, o);
  const res = verify(s, report, edits, o, opts);
  if (res.editError !== undefined) {
    return { ok: false, reasons: [COMBINE_REASON], involved: chosen.map((c) => c.key), effect: emptyEffect(), edits };
  }
  const reasons = [...res.reasons];
  const toBefore = (p: Vec3) => posKey([p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]]);

  // Fill limit on the pools of chosen speed/fix suggestions, in the combined after-report.
  const overFill = new Set<number>(); // after network ids
  const speed = chosen.filter(isSpeed);
  if (speed.length) {
    const beforeNetAt = new Map<string, number>();
    for (const b of report.blocks) if (b.network !== undefined && !beforeNetAt.has(posKey(b.pos))) beforeNetAt.set(posKey(b.pos), b.network);
    const poolOf = pools(s, report);
    const poolNets = new Set<number>();
    for (const c of speed) {
      for (const p of c.blocks) {
        const n = beforeNetAt.get(posKey(p));
        if (n !== undefined) for (const m of poolOf.get(n)?.members ?? [n]) poolNets.add(m);
      }
    }
    const touched = new Set<number>();
    for (const b of res.after.blocks) {
      const n = beforeNetAt.get(toBefore(b.pos));
      if (b.network !== undefined && n !== undefined && poolNets.has(n)) touched.add(b.network);
    }
    for (const n of res.after.networks) {
      if (touched.has(n.id) && fill(n) > (n.assumed ? 0.9 : 1) + FILL_TOL) overFill.add(n.id);
    }
    if (overFill.size) reasons.push(FILL_REASON);
  }

  return { ok: reasons.length === 0, reasons, involved: reasons.length ? involvedIn(chosen, report, res.after, reasons, overFill, toBefore) : [], effect: res.effect, edits };
}

/** Network-level reasons: the failing networks can be found in the after-report. Any other reason involves all. */
const NETWORK_REASONS = new Set(['overstresses a network', 'exceeds 256 RPM', 'creates a conflict', FILL_REASON]);

function involvedIn(
  chosen: Suggestion[], report: AnalysisReport, after: AnalysisReport, reasons: string[], overFill: Set<number>,
  toBefore: (p: Vec3) => string,
): string[] {
  const all = chosen.map((c) => c.key);
  if (!reasons.every((r) => NETWORK_REASONS.has(r))) return all;
  const failing = new Set<number>(overFill);
  for (const n of after.networks) if (n.overstressed || n.status === 'conflict') failing.add(n.id);
  for (const b of after.blocks) if (b.overMax && b.network !== undefined) failing.add(b.network);

  // before positions in failing after-networks, and the before networks they belonged to
  const keys = new Set<string>();
  for (const b of after.blocks) if (b.network !== undefined && failing.has(b.network)) keys.add(toBefore(b.pos));
  const beforeNets = new Set<number>();
  for (const b of report.blocks) if (b.network !== undefined && keys.has(posKey(b.pos))) beforeNets.add(b.network);
  const beforeNetAt = new Map<string, number>();
  for (const b of report.blocks) if (b.network !== undefined) beforeNetAt.set(posKey(b.pos), b.network);

  const involved = chosen.filter((c) => c.blocks.some((p) => {
    const k = posKey(p);
    const n = beforeNetAt.get(k);
    return keys.has(k) || (n !== undefined && beforeNets.has(n));
  })).map((c) => c.key);
  return involved.length ? involved : all;
}
