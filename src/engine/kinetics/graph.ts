import { blockDef, type BlockDef } from '../data';
import { posKey, type BlockInstance, type Schematic, type Vec3, type Warning } from '../types';
import {
  axisIndex, axisOf, directionOf, isPositive, opposite, rotationAxis, shaftFaces,
  type Axis, type Direction,
} from './faces';

export type { Direction } from './faces';

export interface KNode { i: number; block: BlockInstance; def: BlockDef }

/**
 * rpm(to) = rpm(from) * ratio; every edge is stored in both directions.
 * - kind undefined: fixed ratio.
 * - 'directional': ratio is NaN; one end is a gearbox or a powered gearshift/clutch, whose modifier depends on the
 *   face its rotation came in through (`RotationPropagator.getAxisModifier`). `face` is the direction from `from`
 *   to `to`: the face of `from` the edge leaves through (so `to` is entered through `opposite(face)`).
 *   Unpowered gearshifts/clutches always have modifier 1 and get plain ratio-1 edges.
 * - 'controller': ratio is NaN; links a rotation speed controller and the large cog above it. The solver reads the
 *   target speed from the controller node's `nbt.ScrollValue` (signed).
 */
export interface KEdge { from: number; to: number; ratio: number; kind?: 'directional' | 'controller'; face?: Direction }

export interface KGraph { nodes: KNode[]; edges: KEdge[][]; byPos: Map<string, number>; warnings: Warning[] }

type Mod = { ratio: number; directional?: boolean };

const BELT = 'create:belt';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

/** Belt `Controller` NBT: IntArray `[x,y,z]` (1.21 `NbtUtils.writeBlockPos`) or legacy compound `{X,Y,Z}`. */
export function readBlockPos(v: unknown): Vec3 | undefined {
  if (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number')) return [v[0], v[1], v[2]];
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (typeof o.X === 'number' && typeof o.Y === 'number' && typeof o.Z === 'number') return [o.X, o.Y, o.Z];
  }
  return undefined;
}

/**
 * World position of the schematic origin, derived from belt controllers.
 *
 * Create's SchematicExport uses `StructureTemplate.fillFromWorld`, which copies block-entity NBT verbatim, and
 * `BeltBlockEntity.write` stores `Controller` as an ABSOLUTE world position on every segment (the controller
 * itself also has `IsController: true`). So for a controller belt, offset = Controller − its schematic pos, and
 * that offset is shared by every block in the schematic. The first controller wins; a controller implying a
 * different offset gets `belt-offset-mismatch`. undefined when the schematic contains no controller belt.
 */
export function beltWorldOffset(blocks: BlockInstance[]): { offset: Vec3 | undefined; warnings: Warning[] } {
  let offset: Vec3 | undefined;
  const warnings: Warning[] = [];
  for (const b of blocks) {
    if (b.id !== BELT || !truthy(b.nbt?.IsController)) continue;
    const c = readBlockPos(b.nbt?.Controller);
    if (!c) continue;
    const o = sub(c, b.pos);
    if (!offset) offset = o;
    else if (posKey(o) !== posKey(offset)) {
      warnings.push({
        code: 'belt-offset-mismatch',
        message: `Belt controller at ${posKey(b.pos)} implies a different schematic origin than the first belt controller; using the first.`,
        pos: b.pos,
      });
    }
  }
  return { offset, warnings };
}

/** ChainDriveBlock.getConnectionAxis (`axis_along_first` is CONNECTED_ALONG_FIRST_COORDINATE). */
function chainConnectionAxis(b: BlockInstance): Axis | undefined {
  const a = b.props.axis;
  if (a !== 'x' && a !== 'y' && a !== 'z') return undefined;
  return b.props.axis_along_first === 'true' ? (a === 'x' ? 'y' : 'x') : (a === 'z' ? 'y' : 'z');
}

/** ChainDriveBlock.areBlocksConnected(state, other, facing). */
function chainConnected(state: BlockInstance, other: BlockInstance, facing: Direction): boolean {
  const ca = chainConnectionAxis(state);
  if (!ca || ca !== chainConnectionAxis(other) || axisOf(facing) !== ca) return false;
  const part = state.props.part;
  return isPositive(facing) ? part === 'middle' || part === 'start' : part === 'middle' || part === 'end';
}

const isChain = (d: BlockDef) => d.kind === 'chain_drive' || d.kind === 'adjustable_chain_gearshift';

/** Needs the source face to know its modifier (gearbox always; gearshift/clutch only when powered). */
function isDirectional(n: KNode): boolean {
  if (n.def.kind === 'gearbox') return true;
  return (n.def.kind === 'gearshift' || n.def.kind === 'clutch') && n.block.props.powered === 'true';
}

export function buildGraph(s: Schematic): KGraph {
  const nodes: KNode[] = [];
  const byPos = new Map<string, number>();
  for (const block of s.blocks) {
    const def = blockDef(block.id);
    if (!def) continue; // unknown / non-kinetic: reported by analyze, not here
    const i = nodes.length;
    nodes.push({ i, block, def });
    byPos.set(posKey(block.pos), i);
  }
  const edges: KEdge[][] = nodes.map(() => []);
  const warnings: Warning[] = [];
  const linked = new Set<string>();
  const assumedChain = new Set<number>();

  const axes = nodes.map((n) => rotationAxis(n.block, n.def));
  const faces = nodes.map((n) => shaftFaces(n.block, n.def));
  const small = (n: KNode) => n.def.cog === 'small';
  const large = (n: KNode) => n.def.cog === 'large';

  function link(i: number, j: number, ij: number, kind?: KEdge['kind'], face?: Direction) {
    const key = i < j ? `${i}:${j}` : `${j}:${i}`;
    if (linked.has(key)) return;
    linked.add(key);
    const a: KEdge = { from: i, to: j, ratio: ij };
    const b: KEdge = { from: j, to: i, ratio: kind ? NaN : 1 / ij };
    if (kind) { a.kind = kind; b.kind = kind; }
    if (face) { a.face = face; b.face = opposite(face); }
    edges[i].push(a);
    edges[j].push(b);
  }

  function chainMod(n: KNode): number {
    // ChainGearshiftBlockEntity.getModifier = 1 + (signal + 1) / 16; v1 assumes full signal (×2) when powered.
    if (n.def.kind !== 'adjustable_chain_gearshift' || n.block.props.powered !== 'true') return 1;
    if (!assumedChain.has(n.i)) {
      assumedChain.add(n.i);
      warnings.push({
        code: 'chain-gearshift-assumed',
        message: `Powered adjustable chain gearshift at ${posKey(n.block.pos)}: redstone strength unknown, assumed full signal (×2).`,
        pos: n.block.pos,
      });
    }
    return 2;
  }

  /** Port of RotationPropagator.getRotationSpeedModifier(from, to); 0 = not connected. Belts are linked by group. */
  function modifier(f: KNode, t: KNode, diff: Vec3): Mod | 0 {
    const dir = directionOf(diff);
    const fa = axes[f.i];
    const ta = axes[t.i];

    if (dir && faces[f.i].includes(dir) && faces[t.i].includes(opposite(dir))) {
      // Only gearbox/gearshift/clutch have axis modifiers ≠ 1 (DirectionalShaftHalvesBlockEntity).
      return isDirectional(f) || isDirectional(t) ? { ratio: NaN, directional: true } : { ratio: 1 };
    }

    if (isChain(f.def) && isChain(t.def)) {
      if (!dir || !chainConnected(f.block, t.block, dir)) return 0;
      return { ratio: chainMod(f) / chainMod(t) };
    }

    if (!fa || !ta) return 0;

    if (large(f) && large(t)) {
      if (fa === ta) return 0;
      for (const a of ['x', 'y', 'z'] as const) {
        const d = diff[axisIndex(a)];
        if (a === fa || a === ta ? d === 0 : d !== 0) return 0;
      }
      return { ratio: (diff[axisIndex(fa)] > 0) !== (diff[axisIndex(ta)] > 0) ? -1 : 1 };
    }

    const largeToSmall = (la: Axis, sa: Axis) =>
      la === sa && diff[axisIndex(la)] === 0 &&
      (['x', 'y', 'z'] as const).every((a) => a === la || Math.abs(diff[axisIndex(a)]) === 1);
    if (large(f) && small(t)) return largeToSmall(fa, ta) ? { ratio: -2 } : 0;
    if (small(f) && large(t)) return largeToSmall(ta, fa) ? { ratio: -0.5 } : 0;

    if (small(f) && small(t)) {
      if (!dir) return 0; // Manhattan distance must be 1
      if (axisOf(dir) === fa) return 0;
      return fa === ta ? { ratio: -1 } : 0;
    }
    return 0;
  }

  /** RotationPropagator.isLargeCogToSpeedController: cog directly above, horizontal axis ≠ controller's. */
  function cogOnController(cog: KNode, ctrl: KNode, diff: Vec3): boolean {
    if (!large(cog) || ctrl.def.kind !== 'speed_controller') return false;
    if (diff[0] !== 0 || diff[1] !== -1 || diff[2] !== 0) return false;
    const a = axes[cog.i];
    return !!a && a !== 'y' && ctrl.block.props.horizontal_axis !== a;
  }

  for (const n of nodes) {
    if (n.def.kind === 'unsupported') continue;
    const p = n.block.pos;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      if (!dx && !dy && !dz) continue;
      const j = byPos.get(posKey([p[0] + dx, p[1] + dy, p[2] + dz]));
      if (j === undefined || j <= n.i) continue;
      const m = nodes[j];
      if (m.def.kind === 'unsupported') continue;
      const diff: Vec3 = [dx, dy, dz];
      const back: Vec3 = [-dx, -dy, -dz];

      if (cogOnController(n, m, diff) || cogOnController(m, n, back)) {
        link(n.i, j, NaN, 'controller');
        continue;
      }
      let mod = modifier(n, m, diff);
      if (mod === 0) {
        const r = modifier(m, n, back);
        if (r !== 0) mod = { ratio: 1 / r.ratio, directional: r.directional };
      }
      if (mod === 0) continue;
      if (mod.directional) link(n.i, j, NaN, 'directional', directionOf(diff));
      else link(n.i, j, mod.ratio);
    }
  }

  // Belts: group segments by controller; every segment links to the controller with ratio 1
  // (BeltBlockEntity.propagateRotationTo returns 1 between segments with the same controller).
  const beltNodes = nodes.filter((n) => n.block.id === BELT);
  const { offset, warnings: offsetWarnings } = beltWorldOffset(beltNodes.map((n) => n.block));
  warnings.push(...offsetWarnings);
  const groups = new Map<string, { controller?: Vec3; members: KNode[] }>();
  for (const n of beltNodes) {
    const c = readBlockPos(n.block.nbt?.Controller);
    const key = c ? posKey(c) : 'missing';
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { controller: c, members: [] }));
    g.members.push(n);
  }
  for (const g of groups.values()) {
    const first = g.members[0].block.pos;
    const incomplete = (why: string) =>
      warnings.push({ code: 'belt-incomplete', message: `Belt at ${posKey(first)} is not fully inside the schematic (${why}); it does not transmit rotation here.`, pos: first });
    if (!g.controller) { incomplete('no Controller data'); continue; }
    if (!offset) { incomplete('no belt controller in the schematic'); continue; }
    const ci = byPos.get(posKey(sub(g.controller, offset)));
    if (ci === undefined || nodes[ci].block.id !== BELT) { incomplete('controller outside the schematic'); continue; }
    const own = readBlockPos(nodes[ci].block.nbt?.Controller);
    if (!own || posKey(own) !== posKey(g.controller)) { incomplete('controller position holds a different belt'); continue; }
    const len = nodes[ci].block.nbt?.Length;
    if (typeof len !== 'number' || g.members.length !== len) { incomplete(`${g.members.length} of ${String(len)} segments`); continue; }
    // Every segment, middle ones included, so the whole belt is one network rather than isolated no-source nodes.
    for (const m of g.members) if (m.i !== ci) link(ci, m.i, 1);
  }

  return { nodes, edges, byPos, warnings };
}
