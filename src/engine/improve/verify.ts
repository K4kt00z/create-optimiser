import { analyze } from '../analyze';
import { blockDef, type BlockKind } from '../data';
import type { Overrides } from '../kinetics/sources';
import { machineOf, machineRate } from '../machines/rates';
import {
  posKey, type AnalysisReport, type BlockInstance, type BlockReport, type MachineReport, type NetworkReport, type Schematic,
  type Vec3,
} from '../types';
import { FACES, isOpaque, neighboursWith } from './checks/neighbours';
import { applyEdits } from './edits';
import type { Edit, Effect, VerifyOptions, VerifyResult } from './types';

const EPS = 1e-9;

/** The `alsoFaster` id for faster blocks whose shaft face leaves the structure (something outside may run faster). */
export const OUTSIDE = 'outside the structure';

/** Blocks whose rotation direction may flip (Global Constraints, direction-insensitive allow-list). */
export const DIRECTION_INSENSITIVE: ReadonlySet<string> = new Set([
  'create:shaft', 'create:cogwheel', 'create:large_cogwheel', 'create:andesite_encased_shaft', 'create:brass_encased_shaft',
  'create:andesite_encased_cogwheel', 'create:brass_encased_cogwheel', 'create:andesite_encased_large_cogwheel',
  'create:brass_encased_large_cogwheel', 'create:gearbox', 'create:encased_chain_drive', 'create:speedometer',
  'create:stressometer', 'create:mechanical_press', 'create:mechanical_mixer', 'create:millstone', 'create:mechanical_drill',
  'create:deployer',
]);

/** Transmission: shafts, cogs, encased variants, gearboxes, chain drives (and clutch/gearshift variants), gauges. */
const TRANSMISSION: ReadonlySet<BlockKind> = new Set<BlockKind>([
  'shaft', 'cog', 'large_cog', 'encased_cog', 'encased_large_cog', 'gearbox', 'clutch', 'gearshift', 'chain_drive',
  'adjustable_chain_gearshift',
]);
const GAUGES: ReadonlySet<string> = new Set(['create:speedometer', 'create:stressometer']);

/**
 * Speed-sensitive but unmodelled ("also faster"): a kinetic block that is not transmission and has no modelled rate at
 * `rpm`, plus belts and unsupported/unknown kinetic blocks. Sources and speed controllers set speeds rather than
 * react to them, so they are not listed.
 */
export function unmodelledSpeedSensitive(id: string, rpm: number): boolean {
  const d = blockDef(id);
  if (!d || d.kind === 'belt' || d.kind === 'unsupported') return true;
  if (TRANSMISSION.has(d.kind) || GAUGES.has(id) || d.kind === 'source' || d.kind === 'speed_controller') return false;
  const m = machineOf(id);
  return !m || machineRate(m, rpm) === null;
}

/** used / capacity; capacity 0 → 0 if nothing is used, else Infinity. */
export const fill = (n: { used: number; capacity: number }) => (n.capacity > 0 ? n.used / n.capacity : n.used > 0 ? Infinity : 0);

const differs = (a: number, b: number) => a !== b && !(Math.abs(a - b) <= EPS);
const differsN = (a: number | null, b: number | null) => (a === null || b === null ? a !== b : differs(a, b));

/** Effective rate: 0 while stopped (Create stops overstressed/conflicting networks), null when not modelled or idle. */
const ops = (m: MachineReport) => (m.rate ? (m.stopped ? 0 : m.rate.opsPerMin) : null);

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b) || a.constructor !== b.constructor) return false;
    const x = a as unknown as ArrayLike<unknown>, y = b as unknown as ArrayLike<unknown>;
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b) || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
}

const sameBlock = (a: BlockInstance, b: BlockInstance) => a.id === b.id && same(a.props, b.props) && same(a.nbt, b.nbt);

const emptyEffect = (): Effect => ({ machines: [], networks: [], materials: [], alsoFaster: [], alsoSlower: [] });

const byCountThenId = (m: Map<string, number>) => [...m].map(([id, count]) => ({ id, count }))
  .sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/** Before-side indexes, cached per before report / schematic (verify runs many times against the same build). */
interface ReportIndex {
  blocks: Map<string, BlockReport>;
  nets: Map<number, NetworkReport>;
  /** first block of each network, posKey order */
  firstOf: Map<number, BlockReport>;
}
const reportCache = new WeakMap<AnalysisReport, ReportIndex>();
const schematicCache = new WeakMap<Schematic, Map<string, BlockInstance>>();

function reportIndex(r: AnalysisReport): ReportIndex {
  let x = reportCache.get(r);
  if (!x) {
    const firstOf = new Map<number, BlockReport>();
    const firstKey = new Map<number, string>();
    const blocks = new Map<string, BlockReport>();
    for (const b of r.blocks) {
      const k = posKey(b.pos);
      if (!blocks.has(k)) blocks.set(k, b);
      if (b.network === undefined) continue;
      const f = firstKey.get(b.network);
      if (f === undefined || k < f) { firstKey.set(b.network, k); firstOf.set(b.network, b); }
    }
    x = { blocks, nets: new Map(r.networks.map((n) => [n.id, n])), firstOf };
    reportCache.set(r, x);
  }
  return x;
}

function schematicIndex(s: Schematic): Map<string, BlockInstance> {
  let x = schematicCache.get(s);
  if (!x) schematicCache.set(s, (x = indexBy(s.blocks, (b) => posKey(b.pos))));
  return x;
}

/**
 * True when `after` is `before` with some addressed blocks removed and only addressed blocks changed, block by block
 * in order (after positions + `shift` = before positions). False means "not shown", not "changed".
 */
function unchangedInStep(before: BlockInstance[], after: BlockInstance[], shift: Vec3, addressed: Set<string>): boolean {
  let j = 0;
  const unshifted = shift[0] === 0 && shift[1] === 0 && shift[2] === 0;
  for (const b of before) {
    const a = after[j];
    if (a === b && unshifted) { j++; continue; }
    if (a && a.pos[0] + shift[0] === b.pos[0] && a.pos[1] + shift[1] === b.pos[1] && a.pos[2] + shift[2] === b.pos[2]) {
      j++;
      if (!sameBlock(a, b) && !addressed.has(posKey(b.pos))) return false;
      continue;
    }
    if (!addressed.has(posKey(b.pos))) return false; // missing here: only an addressed (removed) block may be
  }
  return j === after.length;
}

function indexBy<T>(items: T[], key: (t: T) => string): Map<string, T> {
  const m = new Map<string, T>();
  for (const t of items) {
    const k = key(t);
    if (!m.has(k)) m.set(k, t); // first entry wins, as in applyEdits
  }
  return m;
}

/**
 * Applies `edits` to `before`, re-analyses, and checks the safety rules. All matching is by position: after-positions
 * are mapped back by `opts.trimOffset` (default: the sum of the edits' trim offsets). Reasons are listed in rule order,
 * once per rule (once per block id for "reverses <id>"). If the edits cannot be applied, the error message is the
 * only reason (and `editError`) and `after` is `beforeReport`.
 */
export function verify(
  before: Schematic, beforeReport: AnalysisReport, edits: Edit[], overrides: Overrides | undefined, opts: VerifyOptions = {},
): VerifyResult {
  let afterSchematic: Schematic;
  try {
    afterSchematic = applyEdits(before, edits);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, reasons: [message], effect: emptyEffect(), after: beforeReport, editError: message };
  }
  const after = analyze(afterSchematic, overrides);

  // Positions addressed by edits, in before coordinates; trim shifts later edit positions.
  const addressed = new Set<string>();
  const cur: Vec3 = [0, 0, 0];
  for (const e of edits) {
    if (e.kind === 'trim') for (let i = 0; i < 3; i++) cur[i] += e.offset[i];
    else addressed.add(posKey([e.pos[0] + cur[0], e.pos[1] + cur[1], e.pos[2] + cur[2]]));
  }
  const shift: Vec3 = opts.trimOffset ? [...opts.trimOffset] : [...cur];
  const toBefore = (p: Vec3): Vec3 => [p[0] + shift[0], p[1] + shift[1], p[2] + shift[2]];
  const bKey = (p: Vec3) => posKey(toBefore(p)); // key of an after-position in before coordinates

  const reasons: string[] = [];
  const effect = emptyEffect();

  const { blocks: beforeBlocks, nets: beforeNets, firstOf } = reportIndex(beforeReport);
  const afterNets = new Map(after.networks.map((n) => [n.id, n]));
  const beforeNetOf = (b: BlockReport | undefined) => (b?.network === undefined ? undefined : beforeNets.get(b.network));

  // Per after-network: what its blocks' before networks were, and its first block (posKey order, before coordinates).
  interface Agg { hadOver: boolean; hadNotOver: boolean; hadConflict: boolean; hadNotConflict: boolean; first?: string; firstOld?: string; firstPos?: Vec3; firstOldPos?: Vec3; oldNets: Set<NetworkReport> }
  const agg = new Map<number, Agg>();
  const hitBeforeNets = new Set<number>();
  const afterBlocks = new Map<string, BlockReport>();
  let overMax = false;
  const reversed = new Set<string>();
  const faster = new Map<string, number>();
  const fasterNodes: BlockReport[] = []; // after blocks whose |rpm| increased

  for (const a of after.blocks) {
    const key = bKey(a.pos);
    if (!afterBlocks.has(key)) afterBlocks.set(key, a);
    const b = beforeBlocks.get(key);
    if (a.overMax && !b?.overMax) overMax = true;

    if (a.rpm !== undefined && b?.rpm !== undefined) {
      if (Math.abs(a.rpm) > EPS && Math.abs(b.rpm) > EPS && Math.sign(a.rpm) !== Math.sign(b.rpm)) {
        const id = !DIRECTION_INSENSITIVE.has(a.id) ? a.id : !DIRECTION_INSENSITIVE.has(b.id) ? b.id : undefined;
        if (id) reversed.add(id);
      }
      if (Math.abs(a.rpm) > Math.abs(b.rpm) + EPS) {
        if (unmodelledSpeedSensitive(a.id, a.rpm)) faster.set(a.id, (faster.get(a.id) ?? 0) + 1);
        fasterNodes.push(a);
      }
    }

    if (a.network === undefined || !afterNets.has(a.network)) continue;
    let g = agg.get(a.network);
    if (!g) agg.set(a.network, (g = { hadOver: false, hadNotOver: false, hadConflict: false, hadNotConflict: false, oldNets: new Set() }));
    if (g.first === undefined || key < g.first) { g.first = key; g.firstPos = toBefore(a.pos); }
    const bn = beforeNetOf(b);
    if (bn) {
      hitBeforeNets.add(bn.id);
      if (bn.overstressed) g.hadOver = true; else g.hadNotOver = true;
      if (bn.status === 'conflict') g.hadConflict = true; else g.hadNotConflict = true;
      g.oldNets.add(bn);
      if (g.firstOld === undefined || key < g.firstOld) { g.firstOld = key; g.firstOldPos = toBefore(a.pos); }
    }
  }

  // Unsupported / addon blocks have no rpm: list those next to a faster block (each once), and shaft faces leaving the
  // structure from a faster block (something outside may be driven).
  if (fasterNodes.length) {
    // Look positions up in the (cached) before index; only addressed positions need the after list, found by a scan.
    const beforeIdx = schematicIndex(before);
    const changed = new Map<string, BlockInstance | undefined>(); // before key → after block at an addressed position
    const afterAt = (p: Vec3): BlockInstance | undefined => {
      const k = bKey(p);
      if (!addressed.has(k)) return beforeIdx.get(k);
      if (!changed.has(k)) changed.set(k, afterSchematic.blocks.find((b) => b.pos[0] === p[0] && b.pos[1] === p[1] && b.pos[2] === p[2]));
      return changed.get(k);
    };
    const nb = neighboursWith(afterSchematic.size, afterAt);
    const seen = new Set<string>(); // before keys of opaque blocks already counted
    let outside = 0;
    for (const a of fasterNodes) {
      for (const d of FACES) {
        const q: Vec3 = [a.pos[0] + d[0], a.pos[1] + d[1], a.pos[2] + d[2]];
        const o = afterAt(q);
        if (!o || !isOpaque(o.id) || seen.has(bKey(q))) continue;
        seen.add(bKey(q));
        faster.set(o.id, (faster.get(o.id) ?? 0) + 1);
      }
      const block = afterAt(a.pos);
      if (block && nb.exitsStructure({ ...block, pos: a.pos })) outside++;
    }
    if (outside) faster.set(OUTSIDE, outside);
  }

  // Rule: overstress. A network is newly overstressed if any of its blocks was in a network that was not, or none of
  // its blocks were in any network before. Blocks of networks that were already overstressed are not counted against
  // the edit (with fixesOverstress or without: the rule only fires for blocks that were running before).
  let overstress = false;
  let conflict = false;
  for (const n of after.networks) {
    const g = agg.get(n.id);
    if (!g) continue;
    if (n.overstressed && (g.hadNotOver || !g.hadOver)) overstress = true;
    if (n.status === 'conflict' && (g.hadNotConflict || !g.hadConflict)) conflict = true;
  }

  // Machines.
  const afterMachines = indexBy(after.machines, (m) => bKey(m.pos));
  let slows = false;
  let disconnects = false;
  const b2a = new Map<number, number>();
  const a2b = new Map<number, number>();
  for (const m of beforeReport.machines) {
    const key = posKey(m.pos);
    const a = afterMachines.get(key);
    if (!a) {
      disconnects = true;
      effect.machines.push({ pos: m.pos, id: m.id, rpmBefore: m.rpm, rpmAfter: 0, opsBefore: ops(m), opsAfter: null, approximate: !!m.rate?.approximate });
      continue;
    }
    const ob = ops(m), oa = ops(a);
    const toZero = Math.abs(m.rpm) > EPS && !(Math.abs(a.rpm) > EPS);
    if (toZero) disconnects = true; // a stop is never excused, even by allowSlower
    else if (!opts.allowSlower && ((a.stopped && !m.stopped) || (ob !== null && (oa === null || oa < ob - EPS)))) slows = true;
    const mappedA = b2a.get(m.network), mappedB = a2b.get(a.network);
    if ((mappedA !== undefined && mappedA !== a.network) || (mappedB !== undefined && mappedB !== m.network)) disconnects = true;
    b2a.set(m.network, a.network);
    a2b.set(a.network, m.network);

    if (differs(m.rpm, a.rpm) || differsN(ob, oa)) {
      effect.machines.push({
        pos: m.pos, id: a.id, rpmBefore: m.rpm, rpmAfter: a.rpm, opsBefore: ob, opsAfter: oa,
        approximate: !!(m.rate?.approximate || a.rate?.approximate),
      });
    }
  }

  // Unmodelled speed-sensitive blocks (belts, drills, fans, …): slower, stopped or gone counts like a machine.
  const slower = new Map<string, number>();
  for (const b of beforeReport.blocks) {
    if (b.rpm === undefined || !(Math.abs(b.rpm) > EPS) || !unmodelledSpeedSensitive(b.id, b.rpm)) continue;
    const a = afterBlocks.get(posKey(b.pos));
    const rpm = a?.rpm === undefined ? 0 : Math.abs(a.rpm);
    if (!(rpm < Math.abs(b.rpm) - EPS)) continue;
    slower.set(b.id, (slower.get(b.id) ?? 0) + 1);
    if (!(rpm > EPS)) disconnects = true;
    else if (!opts.allowSlower) slows = true;
  }

  // Rule: unrelated blocks (compared on the schematics, so non-kinetic blocks and NBT count too).
  // Fast path first (large builds): applyEdits keeps block order, so the after list is the before list minus removed
  // blocks; walk both in step. Only when it cannot confirm "nothing unrelated changed" run the full position match.
  let unrelated = !unchangedInStep(before.blocks, afterSchematic.blocks, shift, addressed);
  if (unrelated) {
    unrelated = false;
    const beforeIdx = schematicIndex(before);
    const afterIdx = indexBy(afterSchematic.blocks, (b) => bKey(b.pos));
    for (const [key, b] of beforeIdx) {
      if (addressed.has(key)) continue;
      const a = afterIdx.get(key);
      if (!a || !sameBlock(a, b)) { unrelated = true; break; }
    }
    if (!unrelated) for (const key of afterIdx.keys()) if (!addressed.has(key) && !beforeIdx.has(key)) { unrelated = true; break; }
  }

  if (overstress) reasons.push('overstresses a network');
  if (overMax) reasons.push('exceeds 256 RPM');
  if (conflict) reasons.push('creates a conflict');
  if (slows) reasons.push('slows a machine');
  if (disconnects) reasons.push('disconnects a machine');
  for (const id of reversed) reasons.push(`reverses ${id}`);
  if (unrelated) reasons.push('changes an unrelated block');

  // Effect: networks whose fill changed, matched through their blocks' before networks.
  for (const n of after.networks) {
    const g = agg.get(n.id);
    if (!g) continue;
    let used = 0, capacity = 0, assumed = n.assumed;
    for (const o of g.oldNets) { used += o.used; capacity += o.capacity; assumed ||= o.assumed; }
    const fillBefore = fill({ used, capacity });
    const fillAfter = fill(n);
    if (differs(fillBefore, fillAfter)) effect.networks.push({ pos: (g.firstOldPos ?? g.firstPos)!, fillBefore, fillAfter, assumed });
  }
  // Before networks none of whose blocks are in a network any more.
  for (const [id, b] of firstOf) {
    const n = beforeNets.get(id);
    if (!n || hitBeforeNets.has(id)) continue;
    if (differs(fill(n), 0)) effect.networks.push({ pos: b.pos, fillBefore: fill(n), fillAfter: 0, assumed: n.assumed });
  }

  const counts = new Map<string, number>();
  for (const m of beforeReport.materials) counts.set(m.id, -m.count);
  for (const m of after.materials) counts.set(m.id, (counts.get(m.id) ?? 0) + m.count);
  effect.materials = [...counts].filter(([, d]) => d !== 0).map(([id, delta]) => ({ id, delta }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  effect.alsoFaster = byCountThenId(faster);
  effect.alsoSlower = byCountThenId(slower);

  if (before.size.some((v, i) => v !== afterSchematic.size[i]) || shift.some((v) => v !== 0)) {
    effect.size = { before: [...before.size], after: [...afterSchematic.size], offset: shift };
  }

  return { ok: reasons.length === 0, reasons, effect, after };
}
