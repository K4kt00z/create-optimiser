import { DIR_VEC, opposite, type Direction } from '../kinetics/faces';
import { posKey, type BlockInstance, type Vec3 } from '../types';
import {
  EJECTED, LEAVES, addEdge, addNode, blockedAt, dropInto, extractFrom, hasInventory, insertable, networkAssumed, outsideNode,
  stopReason, takeFrom, targetAt, type FlowBuildCtx,
} from './graph';
import { chuteCapacity } from './rates';
import type { CapSource } from './types';

/*
 * Chutes, smart chutes and the encased fans driving them (v3a Task 3). Java references are relative to
 * com/simibubi/create/ in Create 6.0.10; chute/ = content/logistics/chute/.
 *
 * Fan influence (pinned): a chute's `pull` is fan.getSpeed() of an encased fan directly above it facing DOWN, else
 * the sum of its input chutes' pull (ChuteBlockEntity.calculatePull, chute/ChuteBlockEntity.java:650-668); its `push`
 * is fan.getSpeed() of a fan directly below facing UP, else its target chute's push / that target's input count
 * (calculatePush :670-686, propagatePush :645-648). Speed is the fan's signed kinetic speed; the fan's air-current
 * range/distance plays no part (EncasedFanBlockEntity.updateChute, content/kinetics/fan/EncasedFanBlockEntity.java:89-101
 * only notifies the adjacent chute). Item motion, blocks/tick = (clamp((push + pull)/64, −20, 20) + (≤ 0 ? −4 : 0))/20
 * (getItemMotion :583-591); never 0, so every chute moves items down (< 0) or up (> 0).
 */

const CHUTE = 'create:chute';
const SMART = 'create:smart_chute';
const FAN = 'create:encased_fan';
const isChuteId = (id: string | undefined) => id === CHUTE || id === SMART;
const below = (p: Vec3, n = 1): Vec3 => [p[0], p[1] - n, p[2]];
const above = (p: Vec3): Vec3 => [p[0], p[1] + 1, p[2]];

interface Chute {
  b: BlockInstance;
  /** AbstractChuteBlock.getChuteFacing: ChuteBlock FACING (ChuteBlock.java:65-68), smart chute DOWN (AbstractChuteBlock.java:59-61) */
  facing: Direction;
  /** isOpenChute: ChuteBlock facing DOWN or shape INTERSECTION (ChuteBlock.java:70-73); smart chute always (AbstractChuteBlock.java:63-65) */
  open: boolean;
  target?: Chute;
  inputs: Chute[];
  pull?: number;
  push?: number;
  motion: number;
  assumed: boolean;
  node: number;
}

/** ChuteBlockEntity.getItemMotion (chute/ChuteBlockEntity.java:583-591). */
export function chuteMotion(push: number, pull: number): number {
  const m = (push + pull) / 64;
  return (Math.min(20, Math.max(-20, m)) + (m <= 0 ? -4 : 0)) / 20;
}

/**
 * Builds chute nodes (one per straight run of plain chutes with one motion; smart chutes alone) and their edges.
 * Called by buildFlowGraph after all other non-arm nodes exist and before the graph's own edges, so belt ends,
 * funnels and arms resolve chute positions to these nodes (with `ctx.chuteInput` deciding direct/entity input).
 */
export function addChuteEdges(ctx: FlowBuildCtx): void {
  const chutes = chuteModel(ctx);
  if (!chutes.size) return;

  // canDirectlyInsert (:126-136): open, the block above is not a chute facing DOWN, and not (moving up with no input
  // chutes); a smart chute also needs canActivate (not powered) for canAcceptItem (SmartChuteBlockEntity.java:22-25/38-42).
  for (const c of chutes.values()) {
    const ab = ctx.byPos.get(posKey(above(c.b.pos)));
    const aboveFacing = ab && isChuteId(ab.id) ? (ab.id === SMART ? 'down' : ab.props.facing ?? 'down') : undefined;
    const ok = c.open && aboveFacing !== 'down' && !(c.motion > 0 && c.inputs.length === 0) && !paused(c);
    ctx.chuteInput.set(posKey(c.b.pos), ok);
  }

  // Runs: a plain chute joins its target when the target has only this input and the same motion.
  const runs: Chute[][] = [];
  const runOf = new Map<Chute, Chute[]>();
  const sorted = [...chutes.values()].sort((a, b) => b.b.pos[1] - a.b.pos[1]); // top first
  for (const c of sorted) {
    if (runOf.has(c)) continue;
    const run = [c];
    runOf.set(c, run);
    let cur = c;
    while (cur.b.id === CHUTE && cur.target && cur.target.b.id === CHUTE && cur.target.inputs.length === 1 &&
      cur.target.motion === cur.motion && !runOf.has(cur.target)) {
      cur = cur.target;
      run.push(cur);
      runOf.set(cur, run);
    }
    runs.push(run);
  }
  for (const run of runs) {
    const c = run[0];
    const reason = paused(c) ? 'powered (paused)' : undefined;
    const node = addNode(ctx, {
      // blocks in travel order: the block where items enter the run first
      kind: 'chute', blockId: c.b.id, blocks: (c.motion > 0 ? [...run].reverse() : run).map((x) => x.b.pos), capacity: reason ? 0 : chuteCapacity(c.motion),
      source: run.some((x) => x.assumed) ? 'assumed' : 'file', split: 'overflow', ...(reason ? { reason } : {}),
    });
    for (const x of run) x.node = node;
  }

  for (const run of runs) {
    const top = run[0];
    const bottom = run[run.length - 1];
    const node = top.node;
    const down = top.motion < 0;
    const inEdges = ctx.in[node].length;
    const inFeeds = ctx.feeds.length;

    if (down) {
      // Between runs: handleDownwardOutput → target chute (:390-397). An item handed to a chute moving up would bounce
      // back: no edge (cannot overstate).
      if (bottom.target) {
        if (bottom.target.motion < 0) addEdge(ctx, node, bottom.target.node);
        else blockedAt(ctx, node, bottom.target.b.id);
      } else chuteBottomOutput(ctx, bottom, node);
      // handleInputFromAbove (:337-339) → handleInput: grabCapability(UP) is null for a chute above (:506-510).
      if (top.inputs.length === 0 && !isChuteId(ctx.byPos.get(posKey(above(top.b.pos)))?.id)) {
        extractFrom(ctx, above(top.b.pos), node);
      }
    } else {
      // handleUpwardOutput (:422-484): open chute → inventory above; else the input chute with motion >= 0 and the
      // highest motion; else (no input chutes, nothing solid above, no funnel facing up) the item is shot out.
      if (!chuteTopOutput(ctx, top, node)) {
        const ups = top.inputs.filter((i) => i.motion > 0);
        const best = Math.max(...ups.map((i) => i.motion));
        for (const i of ups) if (i.motion === best) addEdge(ctx, node, i.node);
        if (!ups.length && !top.inputs.length) chuteEjectUp(ctx, top, node);
        else if (!ups.length) blockedAt(ctx, node, top.inputs[0].b.id);
      }
      // handleInputFromBelow (:341-343): grabCapability(DOWN) is null for any chute below while moving up (:506-510).
      if (!isChuteId(ctx.byPos.get(posKey(below(bottom.b.pos)))?.id)) extractFrom(ctx, below(bottom.b.pos), node);
      pullFromBelow(ctx, bottom, node);
    }

    // Items extracted from an inventory: ChuteBlockEntity.getExtractionAmount = 16 (:490-492); smart chute: the filter
    // count, 64 without one (SmartChuteBlockEntity.java:27-30; FilteringBehaviour FilterAmount, 0 → full stack).
    const extracted = ctx.in[node].slice(inEdges).some((i) => ctx.nodes[i].kind !== 'chute' && ctx.nodes[i].kind !== 'belt') || ctx.feeds.length > inFeeds;
    const n = ctx.nodes[node];
    if (extracted && n.capacity > 0) {
      const head = down ? top : bottom;
      let amount = 16;
      let source: CapSource = n.source;
      if (head.b.id === SMART) {
        const v = head.b.nbt?.FilterAmount;
        if (typeof v === 'number') amount = v > 0 ? v : 64;
        else { amount = 64; if (source === 'file') source = 'default_config'; }
      }
      n.capacity = chuteCapacity(head.motion, amount);
      n.source = source;
    }
  }
}

const models = new WeakMap<FlowBuildCtx, Map<string, Chute>>();
/** Chutes with targets, inputs, push/pull and motion (memoised per build: belt ranges need it before the nodes exist). */
function chuteModel(ctx: FlowBuildCtx): Map<string, Chute> {
  const cached = models.get(ctx);
  if (cached) return cached;
  const chutes = new Map<string, Chute>();
  models.set(ctx, chutes);
  for (const b of ctx.s.blocks) {
    if (!isChuteId(b.id)) continue;
    const f = b.id === SMART ? 'down' : b.props.facing;
    const facing: Direction = f && f in DIR_VEC && f !== 'up' ? (f as Direction) : 'down';
    chutes.set(posKey(b.pos), {
      b, facing, open: b.id === SMART || facing === 'down' || b.props.shape === 'intersection',
      inputs: [], motion: 0, assumed: false, node: -1,
    });
  }
  if (!chutes.size) return chutes;

  // getTargetChute (:688-706): below, shifted against a horizontal facing; getInputChute(s) (:708-736) is the inverse.
  for (const c of chutes.values()) {
    let t = below(c.b.pos);
    if (c.facing !== 'down') t = [t[0] + DIR_VEC[opposite(c.facing)][0], t[1], t[2] + DIR_VEC[opposite(c.facing)][2]];
    const tc = chutes.get(posKey(t));
    if (tc) { c.target = tc; tc.inputs.push(c); }
  }

  /**
   * fan.getSpeed() of a fan at `p` facing `facing`; a stopped network turns no fan (KineticBlockEntity speed 0).
   * Unknown fan speed → the chute's own saved value (ChuteBlockEntity.write :555-556 "Pull"/"Push", source file), else
   * 0 (gravity only, never overstated) and assumed.
   */
  const fanSpeed = (c: Chute, p: Vec3, facing: Direction, saved: 'Pull' | 'Push'): number | undefined => {
    const fb = ctx.byPos.get(posKey(p));
    if (fb?.id !== FAN || fb.props.facing !== facing) return undefined;
    if (networkAssumed(ctx, p)) c.assumed = true;
    if (stopReason(ctx, p)) return 0;
    const r = ctx.rpm.get(posKey(p));
    if (r !== undefined) return r;
    const v = c.b.nbt?.[saved];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    c.assumed = true;
    return 0;
  };
  const pull = (c: Chute): number => {
    if (c.pull !== undefined) return c.pull;
    const f = fanSpeed(c, above(c.b.pos), 'down', 'Pull');
    let v = 0;
    if (f !== undefined) v = f;
    else for (const i of c.inputs) { v += pull(i); if (i.assumed) c.assumed = true; }
    return (c.pull = v);
  };
  const push = (c: Chute): number => {
    if (c.push !== undefined) return c.push;
    const f = fanSpeed(c, below(c.b.pos), 'up', 'Push');
    let v = 0;
    if (f !== undefined) v = f;
    else if (c.target) { v = push(c.target) / c.target.inputs.length; if (c.target.assumed) c.assumed = true; }
    return (c.push = v);
  };
  for (const c of chutes.values()) c.motion = chuteMotion(push(c), pull(c));
  return chutes;
}

/** Belt segments an upward chute takes items off (pullFromBelow): buildFlowGraph cuts the belt ranges after them. */
export function chuteBeltTaps(ctx: FlowBuildCtx): Vec3[] {
  const out: Vec3[] = [];
  for (const c of chuteModel(ctx).values()) {
    if (c.motion <= 0 || isChuteId(ctx.byPos.get(posKey(below(c.b.pos)))?.id) || paused(c)) continue;
    const p = pullTarget(ctx, c);
    if (p && ctx.byPos.get(posKey(p))?.id === 'create:belt') out.push(p);
  }
  return out;
}

const paused = (c: Chute) => c.b.id === SMART && c.b.props.powered === 'true';

/**
 * handleDownwardOutput (:366-420) of a chute with no target chute: insert into the inventory below; else (facing DOWN
 * only, diagonal chutes cannot drop :399-402) drop the item unless a funnel below faces DOWN or the block below is
 * solid (:404-407).
 */
function chuteBottomOutput(ctx: FlowBuildCtx, c: Chute, node: number): void {
  const p = below(c.b.pos);
  const t = targetAt(ctx, p);
  const b = ctx.byPos.get(posKey(p));
  if (t.t === 'outside') { addEdge(ctx, node, outsideNode(ctx, p, 'exit', LEAVES)); return; }
  if (t.t === 'node' && insertable(ctx.nodes[t.node], b)) { addEdge(ctx, node, t.node); return; }
  if (t.t === 'not_followed') { ctx.continues.push({ node, pos: p, id: t.id }); return; }
  if (t.t === 'other' && hasInventory(b)) { ctx.continues.push({ node, pos: p, id: t.id }); return; }
  if (c.facing !== 'down') { if (t.t !== 'empty') blockedAt(ctx, node, b?.id ?? 'block'); return; }
  if (t.t === 'empty') { dropInto(ctx, node, p, true); return; }
  if (t.t === 'node' && !(b && b.props.facing === 'down' && ctx.nodes[t.node].kind === 'funnel')) {
    // a non-solid node (an open funnel facing up, the gap between crushing wheels) catches the dropped item
    const before = ctx.out[node].length;
    dropInto(ctx, node, p, false);
    if (ctx.out[node].length > before) return;
  }
  blockedAt(ctx, node, b?.id ?? 'block');
}

/** handleUpwardOutput's inventory step (:428-444): an open chute inserts into the inventory above. true = handled. */
function chuteTopOutput(ctx: FlowBuildCtx, c: Chute, node: number): boolean {
  const p = above(c.b.pos);
  const b = ctx.byPos.get(posKey(p));
  if (!c.open || isChuteId(b?.id)) return false;
  const t = targetAt(ctx, p);
  if (t.t === 'node' && insertable(ctx.nodes[t.node], b)) { addEdge(ctx, node, t.node); return true; }
  if (t.t === 'not_followed' || (t.t === 'other' && hasInventory(b))) { ctx.continues.push({ node, pos: p, id: t.id }); return true; }
  return false;
}

/** handleUpwardOutput's last step (:467-483): no funnel facing UP and nothing solid above → the item is shot out. */
function chuteEjectUp(ctx: FlowBuildCtx, c: Chute, node: number): void {
  const p = above(c.b.pos);
  const t = targetAt(ctx, p);
  if (t.t === 'outside') addEdge(ctx, node, outsideNode(ctx, p, 'exit', LEAVES));
  else if (t.t === 'empty') addEdge(ctx, node, outsideNode(ctx, p, 'exit', EJECTED));
  else blockedAt(ctx, node, ctx.byPos.get(posKey(p))?.id ?? 'block');
}

/**
 * updateAirFlow (:195-230) + extractFromBelt (:254-266): a chute moving up takes items off the first belt or depot
 * (TransportedItemStackHandlerBehaviour) within flowLimit + 1 blocks below, flowLimit from pull − push:
 * ≥128 → 3, ≥64 → 2, ≥32 → 1, else lerp(speed/32, 0, 1); 0 with a chute below. Air between is assumed clear
 * up to the first block (AirCurrent.getFlowLimit stops at obstructions). Ejectors are not pulled from (only belts and
 * depots are modelled here). The whole transported stack is taken (handleCenteredProcessingOnAllItems), but the run's
 * capacity keeps the extraction/full-stack assumption — never more than Create moves.
 */
function pullTarget(ctx: FlowBuildCtx, c: Chute): Vec3 | undefined {
  const speed = (c.pull ?? 0) - (c.push ?? 0);
  let max = speed >= 128 ? 3 : speed >= 64 ? 2 : speed >= 32 ? 1 : speed / 32;
  if (isChuteId(ctx.byPos.get(posKey(below(c.b.pos)))?.id)) max = 0;
  for (let i = 1; i <= max + 1; i++) {
    const p = below(c.b.pos, i);
    const b = ctx.byPos.get(posKey(p));
    if (!b) continue;
    const beltCarries = b.id === 'create:belt' && b.props.slope !== 'vertical' && b.props.slope !== 'sideways';
    return beltCarries || b.id === 'create:depot' ? p : undefined;
  }
  return undefined;
}
function pullFromBelow(ctx: FlowBuildCtx, c: Chute, node: number): void {
  const p = pullTarget(ctx, c);
  if (!p) return;
  const k = posKey(p);
  const bi = ctx.belts.get(k);
  // the belt range ends at this segment (chuteBeltTaps), so only items reaching it can be taken
  if (bi?.complete && bi.carries) addEdge(ctx, bi.node, node);
  else if (ctx.byPos.get(k)?.id === 'create:depot') takeFrom(ctx, ctx.nodeAt.get(k)!, node);
}
