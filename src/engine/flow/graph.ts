import logisticsJson from '../../data/logistics.json';
import { blockDef, isKnownNonKinetic } from '../data';
import { beltWorldOffset, readBlockPos } from '../kinetics/graph';
import { DIR_VEC, axisOf, clockwise, isPositive, opposite, type Axis, type Direction } from '../kinetics/faces';
import {
  posKey, type AnalysisReport, type BlockInstance, type BlockReport, type MachineReport, type NetworkReport, type Schematic, type Vec3,
  type Warning,
} from '../types';
import { addArmEdges, armBeltTaps } from './arms';
import { addChuteEdges, chuteBeltTaps } from './chutes';
import { beltCapacity, brassTunnelCapacity, funnelCapacity, machineCapacity } from './rates';
import type { CapSource, FlowGraph, FlowKind, FlowNode } from './types';

/*
 * Item-flow graph (v3a Task 2): belts, depots, funnels, tunnels, processing machines, basins and storage.
 * Chutes and mechanical arms are added by `addChuteEdges` / `addArmEdges` (chutes.ts / arms.ts) through FlowBuildCtx.
 * Java references are relative to com/simibubi/create/ in Create 6.0.10.
 */

const BELT = 'create:belt';
const PRESS = 'create:mechanical_press';
const MIXER = 'create:mechanical_mixer';
const MILLSTONE = 'create:millstone';
const SAW = 'create:mechanical_saw';
const CRUSHING_WHEEL = 'create:crushing_wheel';
const ANDESITE_TUNNEL = 'create:andesite_tunnel';
const BRASS_TUNNEL = 'create:brass_tunnel';
const BELT_FUNNELS = new Set(['create:andesite_belt_funnel', 'create:brass_belt_funnel']);
const BRASS_FUNNELS = new Set(['create:brass_funnel', 'create:brass_belt_funnel']);
/** Mechanical drill: a drill directly above a belt segment drops mined items onto it (a not-followed feed). */
const DRILL = 'create:mechanical_drill';
/** Blocks with a BeltProcessingBehaviour that v3a does not follow (they sit 2 above a belt like a press). */
const BELT_PROCESSORS_NOT_FOLLOWED = new Set(['create:deployer', 'create:spout']);

const LOGISTICS = new Map((logisticsJson as { id: string; kind: FlowKind }[]).map((e) => [e.id, e.kind]));

/** Brass tunnel SelectionMode (BrassTunnelBlockEntity.java:754-761), by ScrollValue index. */
const TUNNEL_MODES = ['SPLIT', 'FORCED_SPLIT', 'ROUND_ROBIN', 'FORCED_ROUND_ROBIN', 'PREFER_NEAREST', 'RANDOMIZE', 'SYNCHRONIZE'] as const;
/**
 * Only the forced modes keep equal shares when an output is full: BrassTunnelBlockEntity.distribute
 * (BrassTunnelBlockEntity.java:244-310) returns on a full output when `force`, and otherwise skips it (SPLIT, ROUND_ROBIN,
 * PREFER_NEAREST, RANDOMIZE, SYNCHRONIZE), so those overflow.
 */
const FIXED_TUNNEL_MODES = new Set(['FORCED_SPLIT', 'FORCED_ROUND_ROBIN']);

const HORIZONTALS: readonly Direction[] = ['north', 'south', 'west', 'east'];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const rel = (p: Vec3, d: Direction, n = 1): Vec3 => [p[0] + DIR_VEC[d][0] * n, p[1] + DIR_VEC[d][1] * n, p[2] + DIR_VEC[d][2] * n];
const isDir = (s: string | undefined): s is Direction => s !== undefined && s in DIR_VEC;
const isHorizontal = (d: Direction) => d !== 'up' && d !== 'down';

/** Belt segment facts the edge rules need (per position). */
interface BeltInfo { node: number; complete: boolean; movement: Direction; moving: boolean; carries: boolean; horizontal: boolean }

/** Graph-builder state, shared with chutes.ts / arms.ts. */
export interface FlowBuildCtx {
  s: Schematic;
  report: AnalysisReport;
  byPos: Map<string, BlockInstance>;
  nodes: FlowNode[];
  out: number[][];
  in: number[][];
  /** every registered block position → node id */
  nodeAt: Map<string, number>;
  /** node that items leaving `node` come from (a depot with a press above → the press); see `outputOf` */
  outHead: Map<number, number>;
  /** belt segments of complete and incomplete belt groups */
  belts: Map<string, BeltInfo>;
  /** v1 rpm per block position (signed, Create's getSpeed convention) */
  rpm: Map<string, number>;
  feeds: FlowGraph['feeds'];
  continues: FlowGraph['continues'];
  warnings: Warning[];
  /** v1 report rows by position / network id */
  blockReports: Map<string, BlockReport>;
  machineReports: Map<string, MachineReport>;
  networks: Map<number, NetworkReport>;
  /** crusher machine node → controller position (the gap between the wheels) and facing when the pair is valid */
  crusherAt: Map<number, { pos: Vec3; facing?: Direction }>;
  /**
   * Nodes whose items are taken over by a not-followed processor (a deployer/spout 2 above a depot): whatever takes
   * from them is fed by that block (`feeds`), not by the node. Use `takeFrom`.
   */
  outFedBy: Map<number, { pos: Vec3; id: string }>;
  /**
   * Chute positions that take direct (belt/saw/crusher) and falling-entity input, set by chutes.ts
   * (ChuteBlockEntity.canDirectlyInsert; AbstractChuteBlock.updateEntityAfterFallOn uses the same behaviour).
   */
  chuteInput: Map<string, boolean>;
  /** belt segments an arm or an upward chute takes items off: belt ranges are cut after them */
  beltTaps: Set<string>;
  /** private: edge dedupe, outside-node lookup */
  edgeKeys: Set<string>;
  outsideNodes: Map<string, number>;
}

export function addNode(ctx: FlowBuildCtx, n: Omit<FlowNode, 'id'>, register = true): number {
  const id = ctx.nodes.length;
  ctx.nodes.push({ id, ...n });
  ctx.out.push([]);
  ctx.in.push([]);
  if (register) for (const b of n.blocks) ctx.nodeAt.set(posKey(b), id);
  return id;
}

export function addEdge(ctx: FlowBuildCtx, from: number, to: number): void {
  if (from === to) return;
  const k = `${from}>${to}`;
  if (ctx.edgeKeys.has(k)) return;
  ctx.edgeKeys.add(k);
  ctx.out[from].push(to);
  ctx.in[to].push(from);
}

export const inBounds = (ctx: FlowBuildCtx, p: Vec3): boolean =>
  p[0] >= 0 && p[1] >= 0 && p[2] >= 0 && p[0] < ctx.s.size[0] && p[1] < ctx.s.size[1] && p[2] < ctx.s.size[2];

/** Node items leave from (processing above a depot). */
export const outputOf = (ctx: FlowBuildCtx, node: number): number => ctx.outHead.get(node) ?? node;

/**
 * Flow role of a block id: a logistics.json kind, 'machine_block' for processing machines, 'not_followed' for
 * not-followed logistics blocks AND unknown/addon ids (no blockDef and not isKnownNonKinetic), else 'other'.
 */
export function classify(id: string): FlowKind | 'machine_block' | 'other' {
  const k = LOGISTICS.get(id);
  if (k) return k;
  if (id === PRESS || id === MIXER || id === MILLSTONE || id === SAW || id === CRUSHING_WHEEL) return 'machine_block';
  if (!blockDef(id) && !isKnownNonKinetic(id)) return 'not_followed';
  return 'other';
}

type Target =
  | { t: 'node'; node: number }
  | { t: 'not_followed'; id: string }
  | { t: 'outside' }
  | { t: 'empty' }
  | { t: 'other'; id: string };

/** What sits at `p` as far as item flow is concerned. */
export function targetAt(ctx: FlowBuildCtx, p: Vec3): Target {
  if (!inBounds(ctx, p)) return { t: 'outside' };
  const k = posKey(p);
  const node = ctx.nodeAt.get(k);
  const b = ctx.byPos.get(k);
  if (node !== undefined) {
    if (ctx.nodes[node].kind === 'not_followed') return { t: 'not_followed', id: b?.id ?? ctx.nodes[node].blockId };
    return { t: 'node', node };
  }
  if (!b) return { t: 'empty' };
  return classify(b.id) === 'not_followed' ? { t: 'not_followed', id: b.id } : { t: 'other', id: b.id };
}

/** `outside` node at `p` (one per position and role): an open end of the structure, or items dropped into the world. */
export function outsideNode(ctx: FlowBuildCtx, p: Vec3, role: 'entry' | 'exit', reason: string): number {
  const k = `${role}:${posKey(p)}`;
  let n = ctx.outsideNodes.get(k);
  if (n === undefined) {
    n = addNode(ctx, { kind: 'outside', blockId: 'outside', blocks: [p], capacity: Infinity, source: 'file', split: 'overflow', reason }, false);
    ctx.outsideNodes.set(k, n);
  }
  return n;
}

export const LEAVES = 'leaves the structure';
export const EJECTED = 'ejected into the world';
export const ENTERS = 'enters from outside the structure';

/**
 * DirectBeltInputBehaviour.canInsertFromSide(side) of the block at `p` (`side` = direction the item travels).
 * Sources: belt BeltBlockEntity.java:450-457 (canInsertFrom); depot DepotBehaviour.java:248 (default: any side);
 * funnel FunnelBlockEntity.java:288-297 (FunnelBlock, not extracting, facing up); basin BasinBlockEntity.java:149 and
 * millstone MillstoneBlockEntity.java:66 (any side); saw SawBlockEntity.java:114 + canProcess :461-463 (facing up only,
 * otherwise it never outputs); crusher CrushingWheelControllerBlockEntity.java:89-95 (facing down or facing == side).
 * Chutes: `ctx.chuteInput` (chutes.ts).
 */
function acceptsDirect(ctx: FlowBuildCtx, node: number, p: Vec3, side: Direction): boolean {
  const n = ctx.nodes[node];
  const b = ctx.byPos.get(posKey(p));
  switch (n.kind) {
    case 'belt': {
      const bi = ctx.belts.get(posKey(p));
      return !!bi && bi.complete && bi.moving && bi.carries && bi.movement !== opposite(side);
    }
    case 'depot': case 'basin': return true;
    case 'chute': return ctx.chuteInput.get(posKey(p)) === true;
    case 'funnel': return !!b && !BELT_FUNNELS.has(b.id) && b.props.extracting !== 'true' && b.props.facing === 'up';
    case 'machine': {
      if (!b) return false;
      if (b.id === MILLSTONE) return true;
      if (b.id === SAW) return b.props.facing === 'up';
      const c = ctx.crusherAt.get(node);
      return !!c && posKey(c.pos) === posKey(p) && (c.facing === 'down' || c.facing === side);
    }
    default: return false;
  }
}

/**
 * Item entities landing in `p`: BeltBlock.updateEntityAfterFallOn/entityInside (BeltBlock.java:166-184, only belts that
 * canTransportObjects :242), DepotBlock.java:92, BasinBlock.java:133, MillstoneBlock.java:87,
 * CrushingWheelControllerBlock.java:71/113 (the gap between the wheels), FunnelBlock.entityInside (an open funnel facing
 * up collects what falls in). Chutes: AbstractChuteBlock.updateEntityAfterFallOn (AbstractChuteBlock.java:76-106) inserts
 * through the chute's DirectBeltInputBehaviour from UP → `ctx.chuteInput`.
 */
function acceptsEntity(ctx: FlowBuildCtx, node: number, p: Vec3): boolean {
  const n = ctx.nodes[node];
  const b = ctx.byPos.get(posKey(p));
  switch (n.kind) {
    case 'belt': return !!ctx.belts.get(posKey(p))?.carries;
    case 'depot': case 'basin': return true;
    case 'chute': return ctx.chuteInput.get(posKey(p)) === true;
    case 'funnel': return !!b && !BELT_FUNNELS.has(b.id) && b.props.extracting !== 'true' && b.props.facing === 'up';
    case 'machine': {
      if (b?.id === MILLSTONE) return true;
      const c = ctx.crusherAt.get(node);
      return !!c && posKey(c.pos) === posKey(p);
    }
    default: return false;
  }
}

/** Inventories a funnel or a basin output can insert into (item handler capability). */
export const insertable = (n: FlowNode, b: BlockInstance | undefined) =>
  n.kind === 'storage' || n.kind === 'depot' || n.kind === 'basin' || n.kind === 'chute' || n.kind === 'belt' ||
  (n.kind === 'machine' && b?.id === MILLSTONE);
/** Inventories a funnel can extract from. */
export const extractable = (n: FlowNode, b: BlockInstance | undefined) =>
  n.kind === 'storage' || n.kind === 'depot' || n.kind === 'basin' || n.kind === 'chute' ||
  (n.kind === 'machine' && b?.id === MILLSTONE);

/**
 * Known inventories (item handler capability) for blocks without a flow node — "continues into a furnace" vs "a funnel
 * on stone". Inventory = a logistics.json storage/flow kind (those have nodes) or this explicit list; block-entity NBT
 * alone is NOT an inventory (schematics keep NBT for every block entity: shafts, gearboxes, signs), and no other id with
 * a kinetic blockDef is one. Unknown/addon ids never reach here (classify → not_followed).
 */
const KNOWN_INVENTORIES = new Set([
  'minecraft:chest', 'minecraft:trapped_chest', 'minecraft:barrel', 'minecraft:shulker_box', 'minecraft:hopper',
  'minecraft:dropper', 'minecraft:dispenser', 'minecraft:furnace', 'minecraft:smoker', 'minecraft:blast_furnace',
  'minecraft:brewing_stand', 'minecraft:crafter', 'minecraft:composter',
  'create:item_vault', 'create:depot', 'create:basin', 'create:mechanical_crafter',
  // creative crate: an endless item source in creative builds; a funnel taking from it is a (fed-by) entry
  'create:creative_crate', 'minecraft:decorated_pot', 'minecraft:chiseled_bookshelf',
]);
const COLOURS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
for (const c of COLOURS) { KNOWN_INVENTORIES.add(`minecraft:${c}_shulker_box`); KNOWN_INVENTORIES.add(`create:${c}_toolbox`); }
export const hasInventory = (b: BlockInstance | undefined): boolean => !!b && KNOWN_INVENTORIES.has(b.id);

/** Blocks with a DirectBeltInputBehaviour (they refuse or take; they are never "empty" for an ejecting output). */
function hasDirectInput(ctx: FlowBuildCtx, node: number, p: Vec3): boolean {
  const n = ctx.nodes[node];
  const b = ctx.byPos.get(posKey(p));
  switch (n.kind) {
    case 'belt': case 'depot': case 'funnel': case 'basin': case 'chute': return true;
    case 'machine': {
      if (b?.id === MILLSTONE || b?.id === SAW) return true;
      const c = ctx.crusherAt.get(node);
      return !!c && posKey(c.pos) === posKey(p);
    }
    default: return false;
  }
}

export const shortId = (id: string) => id.replace(/^[^:]*:/, '');
/** Explain a line end on the node that could not hand items on (keeps an existing reason). */
export function blockedAt(ctx: FlowBuildCtx, node: number, id: string): void {
  ctx.nodes[node].reason ??= `output blocked by ${shortId(id)}`;
}

/**
 * `from` hands items to the block at `p` through DirectBeltInputBehaviour (`side` = travel direction).
 * - A block with direct input takes them if it accepts that side; if it refuses, the items wait (no edge, `from` gets
 *   reason "output blocked by …").
 * - mode 'belt' (BeltInventory.java:318-341 resolveEnding: INSERT, else BLOCKED on a solid face, else EJECT) and
 *   'eject' (saw, SawBlockEntity.java:225-245: insert, else eject): an empty cell → the items are ejected and fall. Any
 *   other known block (no direct input) counts as blocking — the choice that cannot overstate throughput.
 * - mode 'side' (tunnel side outputs, BeltTunnelInteractionHandler.java:79-84): nothing happens without direct input.
 */
export function insertInto(ctx: FlowBuildCtx, from: number, p: Vec3, side: Direction, mode: 'belt' | 'eject' | 'side'): void {
  resolveInsert(ctx, fromSink(ctx, from), p, side, mode);
}

/** Where resolved items go: edges from a node, or (`fedSink`) `feeds` entries for whatever would receive them. */
interface Sink { edge(to: number): void; cont(pos: Vec3, id: string): void; blocked(id: string): void }
const fromSink = (ctx: FlowBuildCtx, from: number): Sink => ({
  edge: (to) => addEdge(ctx, from, to),
  cont: (pos, id) => ctx.continues.push({ node: from, pos, id }),
  blocked: (id) => blockedAt(ctx, from, id),
});
/** Items handed on by a not-followed block: each receiving node is "fed by" it. */
const fedSink = (ctx: FlowBuildCtx, by: { pos: Vec3; id: string }): Sink => ({
  edge: (to) => ctx.feeds.push({ node: to, pos: by.pos, id: by.id }),
  cont: () => {},
  blocked: () => {},
});

function resolveInsert(ctx: FlowBuildCtx, sink: Sink, p: Vec3, side: Direction, mode: 'belt' | 'eject' | 'side'): void {
  const t = targetAt(ctx, p);
  switch (t.t) {
    case 'node':
      if (acceptsDirect(ctx, t.node, p, side)) sink.edge(t.node);
      else if (mode !== 'side') sink.blocked(ctx.byPos.get(posKey(p))?.id ?? ctx.nodes[t.node].blockId);
      return;
    case 'not_followed': sink.cont(p, t.id); return;
    case 'outside': sink.edge(outsideNode(ctx, p, 'exit', LEAVES)); return;
    case 'empty': if (mode !== 'side') resolveDrop(ctx, sink, p, true); return;
    case 'other': if (mode !== 'side') sink.blocked(t.id); return;
  }
}

/**
 * An item entity released in `p` falls straight down until it lands. Landing on a block that takes entities → edge;
 * on a not-followed block → `continues`; below the structure → outside. Landing on anything else: `world` (belt/saw/
 * crusher ejection, which never waits) → an outside node "ejected into the world"; otherwise (funnel extraction, which
 * stops while its last item is still in front of it, FunnelBlockEntity.java:130-137/148-155) → no edge.
 */
export function dropInto(ctx: FlowBuildCtx, from: number, p: Vec3, world: boolean): void {
  resolveDrop(ctx, fromSink(ctx, from), p, world);
}
function resolveDrop(ctx: FlowBuildCtx, sink: Sink, p: Vec3, world: boolean): void {
  for (let q: Vec3 = p; ; q = rel(q, 'down')) {
    const t = targetAt(ctx, q);
    if (t.t === 'empty') continue;
    if (t.t === 'outside') { sink.edge(outsideNode(ctx, q, 'exit', LEAVES)); return; }
    if (t.t === 'not_followed') { sink.cont(q, t.id); return; }
    if (t.t === 'node' && acceptsEntity(ctx, t.node, q)) { sink.edge(t.node); return; }
    if (world) sink.edge(outsideNode(ctx, q, 'exit', EJECTED));
    return;
  }
}

/**
 * `from` inserts into the inventory at `p` (funnel into its attached block, basin output). A known block without an
 * inventory (stone) takes nothing: no edge, `from` gets reason "no inventory".
 */
export function insertIntoInventory(ctx: FlowBuildCtx, from: number, p: Vec3): void {
  const t = targetAt(ctx, p);
  const b = ctx.byPos.get(posKey(p));
  if (t.t === 'node' && insertable(ctx.nodes[t.node], b)) addEdge(ctx, from, t.node);
  // Not-followed blocks AND any other known inventory v3a does not model (furnaces, shulker boxes, crafters, …).
  else if (t.t === 'not_followed' || (t.t === 'other' && hasInventory(b))) ctx.continues.push({ node: from, pos: p, id: t.id });
  else if (t.t === 'other') ctx.nodes[from].reason ??= 'no inventory';
  else if (t.t === 'outside') addEdge(ctx, from, outsideNode(ctx, p, 'exit', LEAVES));
}

/** `to` takes the items leaving `node` (through a processor above it, or fed by a not-followed processor). */
export function takeFrom(ctx: FlowBuildCtx, node: number, to: number): void {
  const nf = ctx.outFedBy.get(node);
  if (nf) ctx.feeds.push({ node: to, pos: nf.pos, id: nf.id });
  else addEdge(ctx, outputOf(ctx, node), to);
}

/**
 * `to` extracts from the inventory at `p`. A known block without an inventory (stone) gives nothing; with `explain`
 * (funnels: the block is the funnel's only source) `to` gets reason "no inventory".
 */
export function extractFrom(ctx: FlowBuildCtx, p: Vec3, to: number, explain = false): void {
  const t = targetAt(ctx, p);
  if (explain && t.t === 'other' && !hasInventory(ctx.byPos.get(posKey(p)))) ctx.nodes[to].reason ??= 'no inventory';
  if (t.t === 'node' && extractable(ctx.nodes[t.node], ctx.byPos.get(posKey(p)))) takeFrom(ctx, t.node, to);
  else if (t.t === 'not_followed' || (t.t === 'other' && hasInventory(ctx.byPos.get(posKey(p))))) {
    ctx.feeds.push({ node: to, pos: p, id: t.id });
  } else if (t.t === 'outside') addEdge(ctx, outsideNode(ctx, p, 'entry', ENTERS), to);
}

/** BeltBlockEntity.getMovementFacing (BeltBlockEntity.java:383-386): NEGATIVE iff (speed < 0) XOR (axis == X). */
function beltMovementFacing(facing: Direction, rpm: number): Direction {
  const a = axisOf(facing);
  const negative = (rpm < 0) !== (a === 'x');
  return a === 'x' ? (negative ? 'west' : 'east') : negative ? 'north' : 'south';
}

/** BeltBlockEntity.getDirectionAwareBeltMovementSpeed (BeltBlockEntity.java:318-323): > 0 → items toward higher Index. */
function directionAwareSpeed(facing: Direction, rpm: number): number {
  let offset = isPositive(facing) ? 1 : -1;
  if (axisOf(facing) === 'x') offset *= -1;
  return (rpm / 480) * offset;
}

interface BeltGroup { members: BlockInstance[]; complete: boolean; first: Vec3; why?: string }

/**
 * Belt groups exactly as v1 `buildGraph` forms them (kinetics/graph.ts): segments grouped by their absolute Controller,
 * complete when the controller maps (via beltWorldOffset) onto a belt in the schematic whose own Controller agrees and
 * Length equals the member count.
 */
function beltGroups(ctx: FlowBuildCtx): BeltGroup[] {
  const belts = ctx.s.blocks.filter((b) => b.id === BELT);
  const { offset } = beltWorldOffset(belts);
  const groups = new Map<string, { controller?: Vec3; members: BlockInstance[] }>();
  for (const b of belts) {
    const c = readBlockPos(b.nbt?.Controller);
    const key = c ? posKey(c) : 'missing';
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { controller: c, members: [] }));
    g.members.push(b);
  }
  const out: BeltGroup[] = [];
  for (const g of groups.values()) {
    const first = g.members[0].pos;
    const bad = (why: string) => out.push({ members: g.members, complete: false, first, why });
    if (!g.controller) { bad('no Controller data'); continue; }
    if (!offset) { bad('no belt controller in the schematic'); continue; }
    const ctrl = ctx.byPos.get(posKey(sub(g.controller, offset)));
    if (!ctrl || ctrl.id !== BELT) { bad('controller outside the schematic'); continue; }
    const own = readBlockPos(ctrl.nbt?.Controller);
    if (!own || posKey(own) !== posKey(g.controller)) { bad('controller position holds a different belt'); continue; }
    const len = ctrl.nbt?.Length;
    if (typeof len !== 'number' || g.members.length !== len) { bad(`${g.members.length} of ${String(len)} segments`); continue; }
    const idx = (b: BlockInstance) => (typeof b.nbt?.Index === 'number' ? (b.nbt.Index as number) : 0);
    out.push({ members: [ctrl, ...g.members.filter((m) => m !== ctrl)].sort((a, b) => idx(a) - idx(b)), complete: true, first });
  }
  return out;
}

/** Network stop reason of the block at `p` from the v1 report (Create stops overstressed networks, breaks conflicts). */
export function stopReason(ctx: FlowBuildCtx, p: Vec3): string | undefined {
  const m = ctx.machineReports.get(posKey(p));
  if (m?.stopped) return m.stopped;
  const br = ctx.blockReports.get(posKey(p));
  const net = br?.network === undefined ? undefined : ctx.networks.get(br.network);
  if (net?.status === 'conflict') return 'conflict';
  if (net?.overstressed) return 'overstressed';
  return undefined;
}
export const networkAssumed = (ctx: FlowBuildCtx, p: Vec3): boolean => {
  const br = ctx.blockReports.get(posKey(p));
  return br?.network !== undefined && !!ctx.networks.get(br.network)?.assumed;
};

/** Processing machine node: v1 rate × 1 item per operation (assumed). */
function machineNode(ctx: FlowBuildCtx, kind: 'machine' | 'basin', blockId: string, machine: string, at: Vec3, blocks: Vec3[]): number {
  const rpm = ctx.rpm.get(posKey(at)) ?? 0;
  const stop = stopReason(ctx, at);
  const capacity = stop ? 0 : machineCapacity(machine, rpm);
  const reason = stop ?? (rpm === 0 ? 'not moving' : undefined);
  return addNode(ctx, { kind, blockId, blocks, capacity, source: 'assumed', split: 'overflow', ...(reason ? { reason } : {}) });
}

/** Items per extraction for an extracting funnel (FunnelBlockEntity.getAmountToExtract, FunnelBlockEntity.java:235-242). */
function funnelAmount(b: BlockInstance): { capacity: number; source: CapSource } {
  if (!BRASS_FUNNELS.has(b.id)) return { capacity: funnelCapacity(1), source: 'default_config' }; // no active filter → 1
  // FilteringBehaviour: NBT key "FilterAmount" (FilteringBehaviour.java:92/100); 0 reads as a full stack (:104-106);
  // without the key the behaviour keeps its default count 64 (:77).
  const v = b.nbt?.FilterAmount;
  if (typeof v !== 'number') return { capacity: funnelCapacity(64), source: 'default_config' };
  return { capacity: funnelCapacity(v > 0 ? v : 64), source: 'file' };
}

type FunnelMode = 'push' | 'pull' | 'extract' | 'collect' | 'invalid';

/** FunnelBlockEntity.determineCurrentMode (FunnelBlockEntity.java:68-93), without the PAUSED (powered) case. */
function funnelMode(ctx: FlowBuildCtx, b: BlockInstance): FunnelMode {
  if (!BELT_FUNNELS.has(b.id)) return b.props.extracting === 'true' ? 'extract' : 'collect';
  if (b.props.shape === 'pulling') return 'pull';
  if (b.props.shape === 'pushing') return 'push';
  const bi = ctx.belts.get(posKey(rel(b.pos, 'down')));
  if (!bi) return 'invalid';
  // Incomplete belt below: its direction is unknown. Treat the funnel as taking from it (the belt then "feeds" the
  // inventory, no unlimited supply) — the choice that cannot overstate throughput.
  if (!bi.complete) return 'pull';
  return bi.movement === b.props.horizontal_facing ? 'push' : 'pull';
}

/** BeltTunnelBlockEntity.updateTunnelConnections (BeltTunnelBlockEntity.java:142-173): sides and (unoccluded) flaps. */
function tunnelSides(ctx: FlowBuildCtx, b: BlockInstance): { sides: Direction[]; flaps: Direction[] } {
  const axis = b.props.horizontal_axis as Axis;
  const shape = b.props.shape;
  const straight = shape === 'straight' || shape === 'window' || shape === 'closed'; // BeltTunnelBlock.java:82-88
  const sides: Direction[] = [];
  const flaps: Direction[] = [];
  for (const d of HORIZONTALS) {
    if (axisOf(d) !== axis) {
      const positive = isPositive(d) !== (axisOf(d) === 'z');
      if (straight) continue;
      if (positive && shape === 't_left') continue;
      if (!positive && shape === 't_right') continue;
    }
    sides.push(d);
    const next = ctx.byPos.get(posKey(rel(b.pos, d)));
    if (next && (next.id === ANDESITE_TUNNEL || next.id === BRASS_TUNNEL)) continue;
    if (next && BELT_FUNNELS.has(next.id) && next.props.shape === 'extended' && next.props.horizontal_facing === opposite(d)) continue;
    flaps.push(d);
  }
  return { sides, flaps };
}

const isJunction = (b: BlockInstance) => b.props.shape === 'cross' || b.props.shape === 't_left' || b.props.shape === 't_right';

/** Chest partner (vanilla ChestBlock.getConnectedDirection: LEFT → facing.getClockWise(), RIGHT → counter-clockwise). */
function chestPartner(b: BlockInstance): Vec3 | undefined {
  const f = b.props.facing;
  if (!isDir(f) || !isHorizontal(f)) return undefined;
  if (b.props.type === 'left') return rel(b.pos, clockwise(f));
  if (b.props.type === 'right') return rel(b.pos, opposite(clockwise(f)));
  return undefined;
}

export function buildFlowGraph(s: Schematic, report: AnalysisReport): FlowGraph {
  const byPos = new Map<string, BlockInstance>();
  // Blocks with an item-flow role (most of a large build is 'other'), so the passes below stay cheap.
  const flowBlocks: BlockInstance[] = [];
  for (const b of s.blocks) {
    byPos.set(posKey(b.pos), b);
    if (classify(b.id) !== 'other') flowBlocks.push(b);
  }
  const rpm = new Map<string, number>();
  const blockReports = new Map<string, BlockReport>();
  for (const b of report.blocks) {
    blockReports.set(posKey(b.pos), b);
    if (b.rpm !== undefined) rpm.set(posKey(b.pos), b.rpm);
  }
  const ctx: FlowBuildCtx = {
    s, report, byPos, nodes: [], out: [], in: [], nodeAt: new Map(), outHead: new Map(), belts: new Map(), rpm,
    feeds: [], continues: [], warnings: [], blockReports,
    machineReports: new Map(report.machines.map((m) => [posKey(m.pos), m])),
    networks: new Map(report.networks.map((n) => [n.id, n])),
    crusherAt: new Map(), outFedBy: new Map(), chuteInput: new Map(), beltTaps: new Set(), edgeKeys: new Set(), outsideNodes: new Map(),
  };
  const at = (p: Vec3) => byPos.get(posKey(p));

  // ---- Nodes ----

  // Storage: double chests and multi-block vaults are one node.
  const storageDone = new Set<string>();
  const vaults = new Map<string, Vec3[]>();
  for (const b of flowBlocks) {
    if (classify(b.id) !== 'storage' || storageDone.has(posKey(b.pos))) continue;
    if (b.id === 'create:item_vault') {
      // ItemVaultBlockEntity.write (ItemVaultBlockEntity.java:297-308): members store the controller's absolute
      // "Controller"; the controller only its own absolute "LastKnownPos". Both are world positions, so they match.
      const c = readBlockPos(b.nbt?.Controller) ?? readBlockPos(b.nbt?.LastKnownPos);
      const key = c ? posKey(c) : `self:${posKey(b.pos)}`;
      const list = vaults.get(key);
      if (list) list.push(b.pos);
      else vaults.set(key, [b.pos]);
      continue;
    }
    const blocks: Vec3[] = [b.pos];
    const partner = chestPartner(b);
    const pb = partner && at(partner);
    if (pb && pb.id === b.id && chestPartner(pb) && posKey(chestPartner(pb)!) === posKey(b.pos)) blocks.push(pb.pos);
    for (const p of blocks) storageDone.add(posKey(p));
    addNode(ctx, { kind: 'storage', blockId: b.id, blocks, capacity: Infinity, source: 'file', split: 'overflow' });
  }
  for (const blocks of vaults.values()) {
    addNode(ctx, { kind: 'storage', blockId: 'create:item_vault', blocks, capacity: Infinity, source: 'file', split: 'overflow' });
  }

  // Arms and upward chutes take items off single belt segments: cut the belt ranges there (segmentElements 'tap').
  for (const p of [...armBeltTaps(ctx), ...chuteBeltTaps(ctx)]) ctx.beltTaps.add(posKey(p));

  // Belts: one node per complete group; incomplete groups → not_followed + v1's belt-incomplete warning.
  const groups = beltGroups(ctx);
  const beltNodes: {
    nodes: number[]; ranges: BlockInstance[][]; g: BeltGroup; facing: Direction; positive: boolean; movement: Direction;
    carries: boolean; horizontal: boolean;
  }[] = [];
  for (const g of groups) {
    const blocks = g.members.map((m) => m.pos);
    if (!g.complete) {
      const node = addNode(ctx, { kind: 'not_followed', blockId: BELT, blocks, capacity: 0, source: 'file', split: 'overflow', reason: 'belt not fully inside the schematic' });
      const w = report.warnings.find((x) => x.code === 'belt-incomplete' && x.pos && posKey(x.pos) === posKey(g.first));
      ctx.warnings.push(w ?? {
        code: 'belt-incomplete',
        message: `Belt at ${posKey(g.first)} is not fully inside the schematic (${g.why}); it does not transmit rotation here.`,
        pos: g.first,
      });
      for (const m of g.members) {
        ctx.belts.set(posKey(m.pos), { node, complete: false, movement: 'north', moving: false, carries: false, horizontal: false });
      }
      continue;
    }
    const ctrl = g.members[0];
    const facing = isDir(ctrl.props.horizontal_facing) ? ctrl.props.horizontal_facing : 'north';
    const r = rpm.get(posKey(ctrl.pos)) ?? 0;
    const slope = ctrl.props.slope;
    const carries = slope !== 'vertical' && slope !== 'sideways'; // BeltBlock.canTransportObjects (BeltBlock.java:242)
    const horizontal = slope === 'horizontal';
    const stop = stopReason(ctx, ctrl.pos);
    let capacity = beltCapacity(r);
    let reason: string | undefined;
    if (!carries) { capacity = 0; reason = 'vertical or sideways belt carries no items'; }
    else if (stop) { capacity = 0; reason = stop; }
    else if (r === 0) { capacity = 0; reason = 'not moving'; }
    const movement = beltMovementFacing(facing, r);
    const positive = directionAwareSpeed(facing, r) > 0;
    const order = positive ? g.members : [...g.members].reverse();
    // Ranges: the belt is cut after every segment that holds an output, processor or tunnel, so an input only reaches
    // the outputs downstream of it. Inputs join the range containing their segment.
    const ranges: BlockInstance[][] = [];
    let cur: BlockInstance[] = [];
    for (const seg of order) {
      cur.push(seg);
      if (carries && segmentElements(ctx, seg, horizontal, movement).length) { ranges.push(cur); cur = []; }
    }
    if (cur.length) ranges.push(cur);
    const nodes = ranges.map((segs) => {
      const node = addNode(ctx, {
        kind: 'belt', blockId: BELT, blocks: segs.map((m) => m.pos), capacity, source: networkAssumed(ctx, ctrl.pos) ? 'assumed' : 'file',
        split: 'overflow', ...(reason ? { reason } : {}), ...(carries && r !== 0 ? { dir: movement } : {}),
      });
      const info: BeltInfo = { node, complete: true, movement, moving: r !== 0 && !stop, carries, horizontal };
      for (const m of segs) ctx.belts.set(posKey(m.pos), info);
      return node;
    });
    beltNodes.push({ nodes, ranges, g, facing, positive, movement, carries, horizontal });
  }

  // Depots.
  for (const b of flowBlocks) {
    if (classify(b.id) === 'depot') addNode(ctx, { kind: 'depot', blockId: b.id, blocks: [b.pos], capacity: Infinity, source: 'file', split: 'overflow' });
  }

  // Basins: with a press or mixer 2 above (BasinOperatingBlockEntity.java:175 getBasin = below(2); BasinBlockEntity.java:267)
  // the basin node carries that machine's rate; without one it only holds items.
  const basinProcessors = new Set<string>();
  for (const b of flowBlocks) {
    if (classify(b.id) !== 'basin') continue;
    const top = rel(b.pos, 'up', 2);
    const proc = at(top);
    if (proc && (proc.id === PRESS || proc.id === MIXER)) {
      basinProcessors.add(posKey(top));
      machineNode(ctx, 'basin', b.id, proc.id === PRESS ? 'press' : 'mixer', top, [b.pos, top]);
    } else {
      addNode(ctx, { kind: 'basin', blockId: b.id, blocks: [b.pos], capacity: Infinity, source: 'file', split: 'overflow', reason: 'no mixer or press above' });
    }
  }

  // Machines: press (not over a basin), millstone, saw facing up, crushing wheel pairs.
  for (const b of flowBlocks) {
    const k = posKey(b.pos);
    if (b.id === PRESS && !basinProcessors.has(k)) machineNode(ctx, 'machine', b.id, 'press', b.pos, [b.pos]);
    else if (b.id === MILLSTONE) machineNode(ctx, 'machine', b.id, 'millstone', b.pos, [b.pos]);
    else if (b.id === SAW && b.props.facing === 'up') machineNode(ctx, 'machine', b.id, 'saw', b.pos, [b.pos]);
  }
  // Crushing wheels: CrushingWheelBlock.updateControllers (CrushingWheelBlock.java:60-100): a wheel and another wheel
  // two blocks away (same axis, side not along the axis) make a controller in between; valid when both turn and
  // their speeds have opposite signs; controller facing = nearest(axis × sideAxis × signum(speed) × side step).
  for (const b of flowBlocks) {
    if (b.id !== CRUSHING_WHEEL) continue;
    const axis = b.props.axis as Axis;
    for (const d of ['east', 'up', 'south'] as Direction[]) {
      if (axisOf(d) === axis) continue;
      const other = at(rel(b.pos, d, 2));
      if (!other || other.id !== CRUSHING_WHEEL || other.props.axis !== axis) continue;
      const c = rel(b.pos, d);
      const cb = at(c);
      if (cb && cb.id !== 'create:crushing_wheel_controller') continue;
      const r1 = rpm.get(posKey(b.pos)) ?? 0;
      const r2 = rpm.get(posKey(other.pos)) ?? 0;
      const valid = r1 !== 0 && r2 !== 0 && (r1 > 0) !== (r2 > 0);
      const node = machineNode(ctx, 'machine', CRUSHING_WHEEL, 'crushing_wheel', b.pos, [c, b.pos, other.pos]);
      const stop2 = stopReason(ctx, other.pos);
      if (!valid || stop2) {
        ctx.nodes[node].capacity = 0;
        ctx.nodes[node].reason = ctx.nodes[node].reason ?? stop2 ?? (r1 === 0 || r2 === 0 ? 'not moving' : 'wheels do not turn against each other');
        ctx.crusherAt.set(node, { pos: c });
      } else {
        const v = cross(axis, axisOf(d)).map((x) => x * Math.sign(r1)) as Vec3; // side step of d is +1
        ctx.crusherAt.set(node, { pos: c, facing: nearest(v) });
      }
    }
  }

  // Funnels.
  const funnels: { node: number; b: BlockInstance; mode: FunnelMode }[] = [];
  for (const b of flowBlocks) {
    if (classify(b.id) !== 'funnel') continue;
    const mode = funnelMode(ctx, b);
    let capacity = Infinity;
    let source: CapSource = 'file';
    if (mode === 'push' || mode === 'extract') ({ capacity, source } = funnelAmount(b));
    let reason: string | undefined;
    if (b.props.powered === 'true') { capacity = 0; reason = 'powered (paused)'; }
    else if (mode === 'invalid') { capacity = 0; reason = 'belt funnel without a belt below'; }
    const node = addNode(ctx, { kind: 'funnel', blockId: b.id, blocks: [b.pos], capacity, source, split: 'overflow', ...(reason ? { reason } : {}) });
    funnels.push({ node, b, mode });
  }

  // Tunnels: entry/exit nodes for the belt walk; brass tunnels connected side by side share one distribution hub.
  const tunnelEntry = new Map<string, number>();
  const tunnelExit = new Map<string, number>();
  const tunnelSideOutputs: { from: number; b: BlockInstance; dirs: Direction[] }[] = [];
  const tunnelBlocks = flowBlocks.filter((b) => b.id === ANDESITE_TUNNEL || b.id === BRASS_TUNNEL);
  const sideInfo = new Map<string, ReturnType<typeof tunnelSides>>();
  for (const b of tunnelBlocks) sideInfo.set(posKey(b.pos), tunnelSides(ctx, b));
  const brassGroup = new Map<string, string>(); // pos → group root
  const find = (k: string): string => { let r = k; while (brassGroup.get(r) !== r) r = brassGroup.get(r)!; return r; };
  for (const b of tunnelBlocks) if (b.id === BRASS_TUNNEL) brassGroup.set(posKey(b.pos), posKey(b.pos));
  // BrassTunnelBlockEntity.getAdjacent/determineIfConnected (BrassTunnelBlockEntity.java:698-729): neighbour brass tunnel
  // to the left/right (ccw/cw of the positive axis direction), same axis, both with flaps.
  for (const b of tunnelBlocks) {
    if (b.id !== BRASS_TUNNEL || !sideInfo.get(posKey(b.pos))!.flaps.length) continue;
    const axis = b.props.horizontal_axis as Axis;
    const right = clockwise(axis === 'x' ? 'east' : 'south');
    const nb = at(rel(b.pos, right));
    if (nb?.id === BRASS_TUNNEL && nb.props.horizontal_axis === axis && sideInfo.get(posKey(nb.pos))!.flaps.length) {
      brassGroup.set(find(posKey(nb.pos)), find(posKey(b.pos)));
    }
  }
  const brassMembers = new Map<string, BlockInstance[]>();
  for (const b of tunnelBlocks) {
    if (b.id !== BRASS_TUNNEL) continue;
    const r = find(posKey(b.pos));
    const list = brassMembers.get(r);
    if (list) list.push(b);
    else brassMembers.set(r, [b]);
  }
  for (const b of tunnelBlocks) {
    const k = posKey(b.pos);
    const bi = ctx.belts.get(posKey(rel(b.pos, 'down')));
    const onBelt = !!bi && bi.complete && bi.horizontal;
    const { flaps } = sideInfo.get(k)!;
    const axis = b.props.horizontal_axis as Axis;
    if (b.id === ANDESITE_TUNNEL) {
      // BeltTunnelInteractionHandler.flapTunnelsAndCheckIfStuck (BeltTunnelInteractionHandler.java:63-98): on a junction
      // whose axis is the belt's, one item per side flap goes to the block beside the belt below; the rest continues.
      // Only stacks of more than one item are split (:65); the full-stack assumption (Global Constraints) covers that.
      // Shares: andesiteShares.
      // Split and shares are set once the side outputs are known (andesiteShares).
      const node = addNode(ctx, {
        kind: 'tunnel', blockId: b.id, blocks: [b.pos], capacity: onBelt ? Infinity : 0, source: 'file', split: 'overflow',
        ...(onBelt ? {} : { reason: 'not on a belt' }),
      });
      tunnelEntry.set(k, node);
      tunnelExit.set(k, node);
      if (onBelt && isJunction(b) && axisOf(bi!.movement) === axis) {
        tunnelSideOutputs.push({ from: node, b, dirs: flaps.filter((d) => axisOf(d) !== axis) });
      }
    }
  }
  for (const members of brassMembers.values()) {
    // hasDistributionBehaviour (BrassTunnelBlockEntity.java:484-497): flaps and (connected, or a flap across the axis).
    const distributes = (b: BlockInstance) => {
      const f = sideInfo.get(posKey(b.pos))!.flaps;
      return f.length > 0 && (members.length > 1 || f.some((d) => axisOf(d) !== b.props.horizontal_axis));
    };
    const scroll = members[0].nbt?.ScrollValue;
    const modeKnown = typeof scroll === 'number' && scroll >= 0 && scroll < TUNNEL_MODES.length;
    const mode = TUNNEL_MODES[modeKnown ? (scroll as number) : 0];
    const split = FIXED_TUNNEL_MODES.has(mode) ? 'fixed' : 'overflow';
    const source: CapSource = modeKnown ? 'default_config' : 'assumed';
    const onBelt = (b: BlockInstance) => { const bi = ctx.belts.get(posKey(rel(b.pos, 'down'))); return !!bi && bi.complete && bi.horizontal; };
    if (members.length === 1) {
      const b = members[0];
      const dist = distributes(b) && onBelt(b);
      const node = addNode(ctx, {
        kind: 'tunnel', blockId: b.id, blocks: [b.pos],
        capacity: !onBelt(b) ? 0 : dist ? brassTunnelCapacity() : Infinity,
        source: dist ? source : 'file', split: dist ? split : 'overflow',
        ...(onBelt(b) ? {} : { reason: 'not on a belt' }),
      });
      tunnelEntry.set(posKey(b.pos), node);
      tunnelExit.set(posKey(b.pos), node);
      if (dist) tunnelSideOutputs.push({ from: node, b, dirs: brassSideDirs(ctx, b, sideInfo.get(posKey(b.pos))!) });
      continue;
    }
    // Connected tunnels: each member takes stacks from its own belt at brassTunnelTimer, and all members' outputs are
    // shared (gatherValidOutputs, BrassTunnelBlockEntity.java:499-519) → member nodes feeding one hub node.
    const memberNodes = members.map((b) => addNode(ctx, {
      kind: 'tunnel', blockId: b.id, blocks: [b.pos], capacity: onBelt(b) ? brassTunnelCapacity() : 0, source, split: 'overflow',
      ...(onBelt(b) ? {} : { reason: 'not on a belt' }),
    }));
    const hub = addNode(ctx, { kind: 'tunnel', blockId: BRASS_TUNNEL, blocks: members.map((m) => m.pos), capacity: Infinity, source, split }, false);
    for (const [i, b] of members.entries()) {
      const node = memberNodes[i];
      addEdge(ctx, node, hub);
      tunnelEntry.set(posKey(b.pos), node);
      tunnelExit.set(posKey(b.pos), hub);
      if (onBelt(b)) tunnelSideOutputs.push({ from: hub, b, dirs: brassSideDirs(ctx, b, sideInfo.get(posKey(b.pos))!) });
    }
  }

  // Depots with a press (or a not-followed processor) 2 above (DepotBehaviour.java:130).
  for (const b of flowBlocks) {
    if (classify(b.id) !== 'depot') continue;
    const top = rel(b.pos, 'up', 2);
    const tb = at(top);
    const depot = ctx.nodeAt.get(posKey(b.pos))!;
    if (tb?.id === PRESS) {
      const press = ctx.nodeAt.get(posKey(top))!;
      addEdge(ctx, depot, press);
      ctx.outHead.set(depot, press);
    } else if (tb && BELT_PROCESSORS_NOT_FOLLOWED.has(tb.id)) {
      // Any BeltProcessingBehaviour 2 above processes depot items (DepotBehaviour.java:130): a deployer/spout takes
      // them over; what leaves the depot is fed by it.
      ctx.continues.push({ node: depot, pos: top, id: tb.id });
      ctx.outFedBy.set(depot, { pos: top, id: tb.id });
    }
  }

  // ---- Task 3 hooks ----
  addChuteEdges(ctx);
  addArmEdges(ctx);

  // ---- Edges ----

  // Funnels (inventory = the block behind the funnel: InvManipulationBehaviour on BlockFace(pos, facing.getOpposite()),
  // FunnelBlockEntity.java:256-258).
  for (const { node, b, mode } of funnels) {
    const f = (BELT_FUNNELS.has(b.id) ? b.props.horizontal_facing : b.props.facing) as Direction;
    if (!isDir(f)) continue;
    const inv = rel(b.pos, opposite(f));
    const below = rel(b.pos, 'down');
    switch (mode) {
      case 'push': {
        // activateExtractingBeltFunnel (FunnelBlockEntity.java:198-233): inventory → DirectBeltInput below, side = facing.
        extractFrom(ctx, inv, node, true);
        const t = targetAt(ctx, below);
        if (t.t === 'node' && acceptsDirect(ctx, t.node, below, f)) addEdge(ctx, node, t.node);
        else if (t.t === 'not_followed') ctx.continues.push({ node, pos: below, id: t.id });
        break;
      }
      case 'pull': {
        // Belt below: the belt walk adds belt → funnel. Depot below: DepotBehaviour exports into a PULLING belt funnel
        // (DepotBehaviour.java:174/186 tryExportingToBeltFunnel, DirectBeltInputBehaviour.java:114-133).
        // A not-followed block below (incomplete belt, item drain) → it feeds the funnel.
        const t = targetAt(ctx, below);
        if (t.t === 'node' && ctx.nodes[t.node].kind === 'depot' && b.props.shape === 'pulling') takeFrom(ctx, t.node, node);
        else if (t.t === 'not_followed') ctx.feeds.push({ node, pos: below, id: t.id });
        insertIntoInventory(ctx, node, inv);
        break;
      }
      case 'extract': {
        // activateExtractor (FunnelBlockEntity.java:120-186): item entity spawned at the centre + facing × (.5 down,
        // .25 sideways) and .45 lower when horizontal — inside the funnel's cell, so it falls to the block below.
        // Facing up launches it upwards and it falls back on the funnel: no edge.
        extractFrom(ctx, inv, node, true);
        if (f !== 'up') dropInto(ctx, node, below, false);
        break;
      }
      case 'collect': {
        // An open funnel whose front faces out of the structure takes items from outside.
        const front = rel(b.pos, f);
        if (!inBounds(ctx, front)) addEdge(ctx, outsideNode(ctx, front, 'entry', ENTERS), node);
        insertIntoInventory(ctx, node, inv);
        break;
      }
      case 'invalid':
        break;
    }
  }

  // Tunnel side outputs: the block beside the belt segment below, taking direct input from that side
  // (BeltTunnelInteractionHandler.java:74-87; BrassTunnelBlockEntity.addValidOutputsOf :521-563). No ejection sideways.
  // Andesite tunnels: remember which outputs are side flaps (they get 1 item per stack, see andesiteShares).
  const andesiteSides = new Map<number, { nodes: Set<number>; conts: Set<FlowGraph['continues'][number]> }>();
  for (const { from, b, dirs } of tunnelSideOutputs) {
    const outBefore = new Set(ctx.out[from]);
    const contBefore = ctx.continues.length;
    for (const d of dirs) insertInto(ctx, from, rel(rel(b.pos, 'down'), d), d, 'side');
    if (ctx.nodes[from].blockId !== ANDESITE_TUNNEL) continue;
    const side = andesiteSides.get(from) ?? { nodes: new Set<number>(), conts: new Set() };
    for (const w of ctx.out[from]) if (!outBefore.has(w)) side.nodes.add(w);
    for (const c of ctx.continues.slice(contBefore)) side.conts.add(c);
    andesiteSides.set(from, side);
  }

  // Belts: walk the ranges in travel order (BeltInventory.tick, BeltInventory.java:80-233). Each range ends at a segment
  // with elements, handled in Create's per-segment order: tunnel (flapped when an item enters the segment),
  // processing 2 above (horizontal belts only, :153), belt funnel (:166). A press moves the "head"; a pulling funnel
  // facing against the movement catches everything ("blocking", BeltFunnelInteractionHandler.java:38-52), so nothing
  // from upstream passes it; a not-followed processor (deployer/spout) takes the items over, so the next range is fed
  // by it. Filters are ignored (item identity is not modelled): in game a filtered blocking funnel can jam the belt.
  for (const { nodes, ranges, g, facing, positive, movement: mv, carries } of beltNodes) {
    if (!carries) continue;
    const vec = DIR_VEC[facing];
    // BeltHelper.getPositionForOffset (BeltHelper.java:70-79): offset -1 / Length are one step along facing from the
    // first / last segment, at the same height as that segment.
    const first = g.members[0].pos;
    const last = g.members[g.members.length - 1].pos;
    const before = positive ? sub(first, vec) : add(last, vec);
    const next = positive ? add(last, vec) : sub(first, vec);
    if (!inBounds(ctx, before)) addEdge(ctx, outsideNode(ctx, before, 'entry', ENTERS), nodes[0]);
    else {
      // A not-followed block where items would come onto the belt's start (a drill, an ejector, an addon block): the
      // belt may be fed by it.
      const t = targetAt(ctx, before);
      if (t.t === 'not_followed') ctx.feeds.push({ node: nodes[0], pos: before, id: t.id });
    }
    // A mechanical drill directly above a segment drops what it mines onto the belt: that range is fed by it.
    for (const m of g.members) {
      const up = rel(m.pos, 'up');
      if (ctx.byPos.get(posKey(up))?.id === DRILL) ctx.feeds.push({ node: ctx.belts.get(posKey(m.pos))!.node, pos: up, id: DRILL });
    }

    for (let k = 0; k < ranges.length; k++) {
      let head = nodes[k];
      let flowing = true;
      let fedBy: { pos: Vec3; id: string } | undefined;
      const seg = ranges[k][ranges[k].length - 1];
      for (const el of segmentElements(ctx, seg, ctx.belts.get(posKey(seg.pos))!.horizontal, mv)) {
        if (!flowing) break;
        const n = ctx.nodeAt.get(posKey(el.pos));
        switch (el.kind) {
          case 'tunnel':
            addEdge(ctx, head, tunnelEntry.get(posKey(el.pos))!);
            head = tunnelExit.get(posKey(el.pos))!;
            break;
          case 'press':
            addEdge(ctx, head, n!);
            head = n!;
            break;
          case 'not_followed':
            ctx.continues.push({ node: head, pos: el.pos, id: el.id });
            fedBy = { pos: el.pos, id: el.id };
            flowing = false;
            break;
          case 'tap': // an arm/chute takes from this range's end (arms.ts / chutes.ts add the edge)
            break;
          case 'funnel':
            // powered: a blocking funnel jams the belt, a side funnel is skipped (BeltFunnelInteractionHandler.java:54-58)
            if (!el.powered || el.blocking) addEdge(ctx, head, n!);
            if (el.blocking) flowing = false;
            break;
        }
      }
      if (k + 1 < ranges.length) {
        if (flowing) addEdge(ctx, head, nodes[k + 1]);
        else if (fedBy) ctx.feeds.push({ node: nodes[k + 1], pos: fedBy.pos, id: fedBy.id });
      } else if (flowing) {
        // A blocked belt end after a tunnel: a distributing brass tunnel just has no forward output (its sides take the
        // items), so no reason; otherwise (andesite tunnel, plain brass tunnel) the belt range is what waits.
        const hn = ctx.nodes[head];
        if (hn.kind !== 'tunnel') insertInto(ctx, head, next, mv, 'belt');
        else {
          const distributing = hn.blockId === BRASS_TUNNEL && tunnelSideOutputs.some((t) => t.from === head);
          resolveInsert(ctx, { ...fromSink(ctx, head), blocked: (id) => { if (!distributing) blockedAt(ctx, nodes[k], id); } }, next, mv, 'belt');
        }
      }
      // A deployer/spout on the last segment takes the items over; whatever the belt end hands on to is fed by it.
      else if (fedBy) resolveInsert(ctx, fedSink(ctx, fedBy), next, mv, 'belt');
    }
  }

  // Saw facing up: output along getItemMovementVec (SawBlockEntity.java:333-337), first into a PULLING belt funnel above
  // facing against it (tryExportingToBeltFunnel, :212-222), else DirectBeltInput at pos + movement (:225-245), else ejected.
  for (const b of flowBlocks) {
    if (b.id !== SAW || b.props.facing !== 'up') continue;
    const node = ctx.nodeAt.get(posKey(b.pos))!;
    const alongX = b.props.axis_along_first !== 'true';
    const sign = (ctx.rpm.get(posKey(b.pos)) ?? 0) < 0 ? -1 : 1;
    const mv: Direction = alongX ? (sign > 0 ? 'east' : 'west') : sign > 0 ? 'north' : 'south';
    const fb = at(rel(b.pos, 'up'));
    if (fb && BELT_FUNNELS.has(fb.id) && fb.props.shape === 'pulling' && fb.props.horizontal_facing === opposite(mv)) {
      addEdge(ctx, node, ctx.nodeAt.get(posKey(fb.pos))!);
      continue;
    }
    insertInto(ctx, node, rel(b.pos, mv), mv, 'eject');
  }

  // Crushers: CrushingWheelControllerBlockEntity.tick output (CrushingWheelControllerBlockEntity.java:156-200): facing
  // not up → DirectBeltInput at below().relative(facing, horizontal ? 1 : 0) from side `facing`, else ejected at
  // centre + .55 × facing; facing up shoots items out of the top.
  for (const [node, { pos: c, facing: f }] of ctx.crusherAt) {
    if (!f) continue;
    if (f === 'up') { addEdge(ctx, node, outsideNode(ctx, rel(c, 'up'), 'exit', EJECTED)); continue; }
    const nextPos = rel(rel(c, 'down'), f, isHorizontal(f) ? 1 : 0);
    const t = targetAt(ctx, nextPos);
    if (t.t === 'node' && hasDirectInput(ctx, t.node, nextPos)) {
      // DirectBeltInput present: insert if it accepts the side, else the output stays stuck (:163-170).
      if (acceptsDirect(ctx, t.node, nextPos, f)) addEdge(ctx, node, t.node);
      else ctx.nodes[node].reason ??= 'output blocked';
    } else if (t.t === 'not_followed') ctx.continues.push({ node, pos: nextPos, id: t.id });
    else dropInto(ctx, node, rel(c, f), true);
  }

  // Basin outputs: facing horizontal → the inventory at below().relative(facing) (BasinBlockEntity.java:537-541).
  for (const b of flowBlocks) {
    if (classify(b.id) !== 'basin') continue;
    const f = b.props.facing;
    if (!isDir(f) || !isHorizontal(f)) continue;
    insertIntoInventory(ctx, ctx.nodeAt.get(posKey(b.pos))!, rel(rel(b.pos, 'down'), f));
  }

  andesiteShares(ctx, andesiteSides);

  // Entries: storage with outgoing edges and none incoming; open ends pointing in.
  const entries: number[] = [];
  ctx.nodes.forEach((n, i) => {
    if ((n.kind === 'storage' || n.kind === 'outside') && ctx.out[i].length > 0 && ctx.in[i].length === 0) entries.push(i);
  });

  return { nodes: ctx.nodes, out: ctx.out, in: ctx.in, entries, feeds: ctx.feeds, continues: ctx.continues, warnings: ctx.warnings };
}

/** Stack size the andesite tunnel split assumes (full stacks, Global Constraints). */
const ANDESITE_TUNNEL_STACK = 64;

/**
 * Andesite tunnel shares (BeltTunnelInteractionHandler.flapTunnelsAndCheckIfStuck, BeltTunnelInteractionHandler.java:
 * 63-98): every stack of more than one item passing the junction gives 1 item to each side flap that accepts, and the
 * rest continues forward; a side whose DirectBeltInput refuses the item stalls the stack (:84-85). Under the full-stack
 * assumption each of the k side outputs gets 1/64 of the tunnel's flow and the forward output (64 − k)/64: a fixed
 * split with `parts`, source 'assumed'. A dead side stalls the tunnel (the solver's dead-branch rule). Without a forward
 * output (the belt end is blocked) the stack never passes: capacity 0. Without side outputs it is a plain pass-through.
 */
function andesiteShares(ctx: FlowBuildCtx, sides: Map<number, { nodes: Set<number>; conts: Set<FlowGraph['continues'][number]> }>): void {
  for (const [node, side] of sides) {
    const n = ctx.nodes[node];
    const conts = ctx.continues.filter((c) => c.node === node);
    const k = side.nodes.size + side.conts.size;
    if (k === 0) continue;
    const fwd = ctx.out[node].filter((w) => !side.nodes.has(w)).length + conts.filter((c) => !side.conts.has(c)).length;
    if (fwd === 0) {
      if (n.capacity > 0) { n.capacity = 0; n.reason ??= 'forward output blocked'; }
      continue;
    }
    // Integer parts: each side fwd, each forward output (64 − k); Σ = 64 × fwd.
    const forward = Math.max(1, ANDESITE_TUNNEL_STACK - k);
    n.split = 'fixed';
    n.source = 'assumed';
    n.parts = {
      out: ctx.out[node].map((w) => (side.nodes.has(w) ? fwd : forward)),
      cont: conts.map((c) => (side.conts.has(c) ? fwd : forward)),
    };
  }
}

/**
 * Brass tunnel side outputs (addValidOutputsOf, BrassTunnelBlockEntity.java:521-563): sides across the belt, skipping
 * one with a PULLING belt funnel facing that way (that funnel is fed by the belt walk). Along-belt continuation is the
 * belt walk's job.
 */
function brassSideDirs(ctx: FlowBuildCtx, b: BlockInstance, info: { sides: Direction[] }): Direction[] {
  const bi = ctx.belts.get(posKey(rel(b.pos, 'down')));
  if (!bi) return [];
  return info.sides.filter((d) => {
    if (axisOf(d) === axisOf(bi.movement)) return false;
    const f = ctx.byPos.get(posKey(rel(b.pos, d)));
    return !(f && BELT_FUNNELS.has(f.id) && f.props.shape === 'pulling' && f.props.horizontal_facing === d);
  });
}

const AXIS_VEC: Record<Axis, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
function cross(a: Axis, b: Axis): Vec3 {
  const u = AXIS_VEC[a];
  const v = AXIS_VEC[b];
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
}
function nearest(v: Vec3): Direction {
  const ax = v.map(Math.abs);
  const i = ax[0] >= ax[1] && ax[0] >= ax[2] ? 0 : ax[1] >= ax[2] ? 1 : 2;
  const pos = v[i] > 0;
  return i === 0 ? (pos ? 'east' : 'west') : i === 1 ? (pos ? 'up' : 'down') : pos ? 'south' : 'north';
}

type SegmentElement =
  | { kind: 'tunnel'; pos: Vec3 }
  | { kind: 'press'; pos: Vec3 }
  | { kind: 'not_followed'; pos: Vec3; id: string }
  | { kind: 'funnel'; pos: Vec3; blocking: boolean; powered: boolean }
  | { kind: 'tap'; pos: Vec3 };

/**
 * Outputs, processors and tunnels on a belt segment, in Create's per-segment order (see the belt walk). Belt funnels
 * facing the movement or shaped PUSHING are inputs, not elements (BeltFunnelInteractionHandler.java:39-42); a powered
 * side funnel is skipped (:54-58).
 */
function segmentElements(ctx: FlowBuildCtx, seg: BlockInstance, horizontal: boolean, mv: Direction): SegmentElement[] {
  const out: SegmentElement[] = [];
  const up = rel(seg.pos, 'up');
  const ub = ctx.byPos.get(posKey(up));
  if (horizontal && ub && (ub.id === ANDESITE_TUNNEL || ub.id === BRASS_TUNNEL)) out.push({ kind: 'tunnel', pos: up });
  if (horizontal) {
    const top = rel(seg.pos, 'up', 2);
    const tb = ctx.byPos.get(posKey(top));
    if (tb?.id === PRESS) out.push({ kind: 'press', pos: top });
    else if (tb && BELT_PROCESSORS_NOT_FOLLOWED.has(tb.id)) out.push({ kind: 'not_followed', pos: top, id: tb.id });
  }
  if (ub && BELT_FUNNELS.has(ub.id)) {
    const ff = ub.props.horizontal_facing;
    const blocking = ff === opposite(mv);
    const powered = ub.props.powered === 'true';
    if (ff !== mv && ub.props.shape !== 'pushing' && (!powered || blocking)) out.push({ kind: 'funnel', pos: up, blocking, powered });
  }
  if (ctx.beltTaps.has(posKey(seg.pos))) out.push({ kind: 'tap', pos: seg.pos });
  return out;
}
