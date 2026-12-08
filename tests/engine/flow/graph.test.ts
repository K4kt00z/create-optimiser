import { describe, it, expect } from 'vitest';
import { analyze } from '../../../src/engine/analyze';
import { buildFlowGraph } from '../../../src/engine/flow/graph';
import type { FlowGraph, FlowNode } from '../../../src/engine/flow/types';
import { funnelCapacity, beltCapacity, brassTunnelCapacity, machineCapacity } from '../../../src/engine/flow/rates';
import logistics from '../../../src/data/logistics.json';
import type { BlockInstance, Schematic, Vec3 } from '../../../src/engine/types';

type B = { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> };
const sch = (blocks: B[], size: Vec3 = [10, 5, 6]): Schematic => ({
  size,
  blocks: blocks.map((b): BlockInstance => ({ pos: b.pos, id: b.id, props: b.props ?? {}, nbt: b.nbt })),
});
const flow = (s: Schematic) => buildFlowGraph(s, analyze(s));

// Non-zero world origin, as in the v1 fixtures: belt Controller NBT is an ABSOLUTE world position.
const ORIGIN: Vec3 = [100, 64, -200];
const abs = (p: Vec3): number[] => [p[0] + ORIGIN[0], p[1] + ORIGIN[1], p[2] + ORIGIN[2]];
const STEP: Record<string, Vec3> = { east: [1, 0, 0], west: [-1, 0, 0], south: [0, 0, 1], north: [0, 0, -1] };

/** Horizontal belt starting at `start`, segments along `facing`; Controller = absolute pos of segment 0. */
function belt(start: Vec3, length: number, facing = 'east', opts: { segments?: number[] } = {}): B[] {
  const d = STEP[facing];
  const out: B[] = [];
  for (let k = 0; k < length; k++) {
    if (opts.segments && !opts.segments.includes(k)) continue;
    const part = length === 1 ? 'pulley' : k === 0 ? 'start' : k === length - 1 ? 'end' : 'middle';
    out.push({
      pos: [start[0] + d[0] * k, start[1], start[2] + d[2] * k],
      id: 'create:belt',
      props: { horizontal_facing: facing, slope: 'horizontal', part, casing: 'false' },
      nbt: { Controller: abs(start), IsController: k === 0 ? 1 : 0, Length: length, Index: k },
    });
  }
  return out;
}
const motor = (pos: Vec3, facing: string, rpm: number): B => ({ pos, id: 'create:creative_motor', props: { facing }, nbt: { ScrollValue: rpm } });

const at = (g: FlowGraph, p: Vec3): FlowNode => {
  const n = g.nodes.find((x) => x.blocks.some((b) => b[0] === p[0] && b[1] === p[1] && b[2] === p[2]));
  if (!n) throw new Error(`no flow node at ${p}`);
  return n;
};
const hasEdge = (g: FlowGraph, a: FlowNode, b: FlowNode) => g.out[a.id].includes(b.id);
const reaches = (g: FlowGraph, a: FlowNode, b: FlowNode) => {
  const seen = new Set([a.id]);
  const stack = [a.id];
  while (stack.length) for (const j of g.out[stack.pop()!]) if (!seen.has(j)) { seen.add(j); stack.push(j); }
  return seen.has(b.id) && a.id !== b.id;
};
const consistent = (g: FlowGraph) => {
  g.out.forEach((os, i) => os.forEach((j) => expect(g.in[j]).toContain(i)));
  g.in.forEach((is, j) => is.forEach((i) => expect(g.out[i]).toContain(j)));
  g.nodes.forEach((n, i) => expect(n.id).toBe(i));
};

/**
 * chest (0,1,1) → belt funnel (1,1,1) on segment 0 → belt x=1..5, z=1 → press (3,2,1) → belt funnel (5,1,1) → vault (6,1,1).
 * Belt facing east; v1 rpm -64 makes getDirectionAwareBeltMovementSpeed > 0 (items toward higher Index = east).
 */
function line(beltRpm: number, opts: { firstFunnel?: B } = {}): Schematic {
  return sch([
    ...belt([1, 0, 1], 5, 'east'),
    motor([1, 0, 0], 'south', beltRpm),
    { pos: [0, 1, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
    opts.firstFunnel ?? { pos: [1, 1, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'false' } },
    { pos: [3, 2, 1], id: 'create:mechanical_press', props: { horizontal_facing: 'north' } },
    motor([3, 2, 0], 'south', 64),
    { pos: [5, 1, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'west', shape: 'retracted', powered: 'false' } },
    { pos: [6, 1, 1], id: 'create:item_vault', props: { axis: 'x' } },
  ]);
}

describe('buildFlowGraph: belt line', () => {
  it('chest → funnel → belt → press → belt → funnel → vault: the belt is cut into ranges at the press and the end funnel', () => {
    const s = line(-64);
    const r = analyze(s);
    expect(r.blocks.find((b) => b.id === 'create:belt')!.rpm).toBe(-64);
    const g = buildFlowGraph(s, r);
    consistent(g);
    const chest = at(g, [0, 1, 1]);
    const f1 = at(g, [1, 1, 1]);
    const b1 = at(g, [2, 0, 1]);
    const press = at(g, [3, 2, 1]);
    const b2 = at(g, [4, 0, 1]);
    const f2 = at(g, [5, 1, 1]);
    const vault = at(g, [6, 1, 1]);
    expect([chest, f1, b1, press, b2, f2, vault].map((n) => n.kind)).toEqual(['storage', 'funnel', 'belt', 'machine', 'belt', 'funnel', 'storage']);
    // range 1 = segments x=1..3 (ends at the press), range 2 = x=4..5 (ends at the blocking funnel)
    expect(b1.blocks).toEqual([[1, 0, 1], [2, 0, 1], [3, 0, 1]]);
    expect(b2.blocks).toEqual([[4, 0, 1], [5, 0, 1]]);
    expect(hasEdge(g, chest, f1)).toBe(true);
    expect(hasEdge(g, f1, b1)).toBe(true);
    expect(hasEdge(g, b1, press)).toBe(true);
    expect(hasEdge(g, press, b2)).toBe(true);
    expect(hasEdge(g, b2, f2)).toBe(true);
    expect(hasEdge(g, f2, vault)).toBe(true);
    expect(hasEdge(g, b1, b2)).toBe(false);
    expect(reaches(g, vault, chest)).toBe(false);
    expect(b1.capacity).toBe(beltCapacity(64));
    expect(b2.capacity).toBe(beltCapacity(64));
    expect(press.capacity).toBeCloseTo(machineCapacity('press', 64), 9);
    expect(press.source).toBe('assumed');
    // andesite funnel extracting onto the belt: 1 item per extraction (FunnelBlockEntity.getAmountToExtract)
    expect(f1.capacity).toBe(funnelCapacity(1));
    expect(f1.source).toBe('default_config');
    // pulling off the belt is not timer-limited (BeltFunnelInteractionHandler)
    expect(f2.capacity).toBe(Infinity);
    expect(chest.capacity).toBe(Infinity);
    expect(g.entries).toEqual([chest.id]);
  });

  it('reversing the motor reverses the belt edges', () => {
    const g = flow(line(64));
    consistent(g);
    const chest = at(g, [0, 1, 1]);
    const f1 = at(g, [1, 1, 1]);
    const press = at(g, [3, 2, 1]);
    const f2 = at(g, [5, 1, 1]);
    const vault = at(g, [6, 1, 1]);
    // travel west: range x=5..3 (ends at the press), range x=2..1 (ends at the blocking funnel)
    const b1 = at(g, [5, 0, 1]);
    const b2 = at(g, [2, 0, 1]);
    expect(b1.blocks).toEqual([[5, 0, 1], [4, 0, 1], [3, 0, 1]]);
    expect(hasEdge(g, vault, f2)).toBe(true);
    expect(hasEdge(g, f2, b1)).toBe(true);
    expect(hasEdge(g, b1, press)).toBe(true);
    expect(hasEdge(g, press, b2)).toBe(true);
    expect(hasEdge(g, b2, f1)).toBe(true);
    expect(hasEdge(g, f1, chest)).toBe(true);
    expect(reaches(g, chest, vault)).toBe(false);
    expect(g.entries).toEqual([vault.id]);
  });

  it('belt not moving → capacity 0, reason "not moving"', () => {
    const g = flow(sch([...belt([1, 0, 1], 3, 'east')]));
    const bl = at(g, [1, 0, 1]);
    expect(bl.kind).toBe('belt');
    expect(bl.capacity).toBe(0);
    expect(bl.reason).toBe('not moving');
  });
});

describe('buildFlowGraph: funnels', () => {
  const brass = (nbt?: Record<string, unknown>): B => ({
    pos: [1, 1, 1], id: 'create:brass_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'false' }, nbt,
  });
  it('brass funnel with FilterAmount 16 → 1200/8 × 16, source file', () => {
    const g = flow(line(-64, { firstFunnel: brass({ FilterAmount: 16, UpTo: 1 }) }));
    const f = at(g, [1, 1, 1]);
    expect(f.capacity).toBe((1200 / 8) * 16);
    expect(f.source).toBe('file');
  });
  it('brass funnel without FilterAmount → full stack, default config (FilteringBehaviour count = 64)', () => {
    const g = flow(line(-64, { firstFunnel: brass() }));
    const f = at(g, [1, 1, 1]);
    expect(f.capacity).toBe(funnelCapacity(64));
    expect(f.source).toBe('default_config');
  });
  it('FilterAmount 0 reads as a full stack (FilteringBehaviour.read)', () => {
    const g = flow(line(-64, { firstFunnel: brass({ FilterAmount: 0 }) }));
    expect(at(g, [1, 1, 1]).capacity).toBe(funnelCapacity(64));
  });
  it('powered funnel is paused: capacity 0', () => {
    const g = flow(line(-64, { firstFunnel: { pos: [1, 1, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'true' } } }));
    const f = at(g, [1, 1, 1]);
    expect(f.capacity).toBe(0);
    expect(f.reason).toMatch(/powered/);
  });

  it('extracting funnel under a chest drops items onto the belt below', () => {
    const g = flow(sch([
      ...belt([1, 0, 1], 3, 'east'),
      motor([1, 0, 0], 'south', -64),
      { pos: [2, 2, 1], id: 'minecraft:barrel', props: { facing: 'up' } },
      { pos: [2, 1, 1], id: 'create:brass_funnel', props: { facing: 'down', extracting: 'true', powered: 'false' }, nbt: { FilterAmount: 8 } },
    ]));
    const barrel = at(g, [2, 2, 1]);
    const f = at(g, [2, 1, 1]);
    const bl = at(g, [1, 0, 1]);
    expect(hasEdge(g, barrel, f)).toBe(true);
    expect(hasEdge(g, f, bl)).toBe(true);
    expect(f.capacity).toBe(funnelCapacity(8));
    expect(f.source).toBe('file');
    // belt end (4,0,1) is empty and the schematic floor is below: items leave the structure
    const out = g.nodes.find((n) => n.kind === 'outside')!;
    expect(out).toBeDefined();
    expect(hasEdge(g, bl, out)).toBe(true);
  });

  it('collecting funnel facing up on a chest takes the belt end into the chest', () => {
    const g = flow(sch([
      ...belt([1, 1, 1], 3, 'east'),
      motor([1, 1, 0], 'south', -64),
      { pos: [4, 0, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      { pos: [4, 1, 1], id: 'create:andesite_funnel', props: { facing: 'up', extracting: 'false', powered: 'false' } },
    ]));
    const bl = at(g, [1, 1, 1]);
    const f = at(g, [4, 1, 1]);
    const chest = at(g, [4, 0, 1]);
    expect(hasEdge(g, bl, f)).toBe(true);
    expect(hasEdge(g, f, chest)).toBe(true);
    expect(f.capacity).toBe(Infinity);
  });
});

describe('buildFlowGraph: storage grouping', () => {
  it('a double chest is one storage node', () => {
    const g = flow(sch([
      { pos: [1, 0, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'left' } },
      { pos: [2, 0, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'right' } },
    ]));
    // ChestBlock.getConnectedDirection: LEFT → facing.getClockWise() (north → east)
    expect(at(g, [1, 0, 1]).id).toBe(at(g, [2, 0, 1]).id);
    expect(at(g, [1, 0, 1]).blocks).toHaveLength(2);
  });
  it('item vault blocks group by their (absolute) controller', () => {
    const c = abs([1, 0, 1]);
    const g = flow(sch([
      { pos: [1, 0, 1], id: 'create:item_vault', props: { axis: 'x' }, nbt: { LastKnownPos: c, Size: 1, Length: 2 } },
      { pos: [2, 0, 1], id: 'create:item_vault', props: { axis: 'x' }, nbt: { LastKnownPos: abs([2, 0, 1]), Controller: c } },
      { pos: [4, 0, 1], id: 'create:item_vault', props: { axis: 'x' } },
    ]));
    expect(at(g, [1, 0, 1]).id).toBe(at(g, [2, 0, 1]).id);
    expect(at(g, [4, 0, 1]).id).not.toBe(at(g, [1, 0, 1]).id);
  });
});

describe('buildFlowGraph: tunnels', () => {
  /** Main belt x=1..5 at z=2 moving east; side belts at x=3 leaving south (z=3..4) and north (z=1..0). */
  function junction(tunnel: B): Schematic {
    return sch([
      ...belt([1, 0, 2], 5, 'east'),
      motor([1, 0, 1], 'south', -64),
      ...belt([3, 0, 3], 2, 'south'),
      motor([2, 0, 3], 'east', 64),
      ...belt([3, 0, 1], 2, 'north'),
      motor([2, 0, 1], 'east', -64),
      tunnel,
    ]);
  }
  it('andesite tunnel splitting onto two belts → fixed 1 : 62 : 1 shares (assumed), outputs = both side belts + continuation', () => {
    const s = junction({ pos: [3, 1, 2], id: 'create:andesite_tunnel', props: { horizontal_axis: 'x', shape: 'cross' } });
    const r = analyze(s);
    const g = buildFlowGraph(s, r);
    consistent(g);
    const main = at(g, [1, 0, 2]);
    const t = at(g, [3, 1, 2]);
    const south = at(g, [3, 0, 3]);
    const north = at(g, [3, 0, 1]);
    expect(t.kind).toBe('tunnel');
    expect(t.split).toBe('fixed');
    expect(hasEdge(g, main, t)).toBe(true);
    expect(hasEdge(g, t, south)).toBe(true);
    expect(hasEdge(g, t, north)).toBe(true);
    // continuation: the main belt's end (6,0,2) is empty → ejected, so the tunnel also feeds an outside/exit node
    expect(g.out[t.id].length).toBe(3);
    expect(hasEdge(g, main, south)).toBe(false);
    // 1 item per side flap per (assumed full) stack, the rest forward
    expect(t.source).toBe('assumed');
    expect(t.parts).toEqual({ out: g.out[t.id].map((w) => (w === south.id || w === north.id ? 1 : 62)), cont: [] });
  });
  it('straight andesite tunnel has no side outputs', () => {
    const g = flow(junction({ pos: [3, 1, 2], id: 'create:andesite_tunnel', props: { horizontal_axis: 'x', shape: 'straight' } }));
    const t = at(g, [3, 1, 2]);
    expect(hasEdge(g, t, at(g, [3, 0, 3]))).toBe(false);
    expect(g.out[t.id].length).toBe(1);
    expect(t.split).toBe('overflow'); // a plain pass-through
    expect(t.parts).toBeUndefined();
    expect(t.source).toBe('file');
  });
  it('brass tunnel: capacity per brassTunnelTimer, mode from ScrollValue', () => {
    const mode = (v?: number) => flow(junction({
      pos: [3, 1, 2], id: 'create:brass_tunnel', props: { horizontal_axis: 'x', shape: 'cross' }, nbt: v === undefined ? {} : { ScrollValue: v },
    }));
    const split = at(mode(0), [3, 1, 2]);
    // BrassTunnelBlockEntity.distribute (:244-310) skips full outputs unless forced: only FORCED_* are fixed shares
    expect(split.split).toBe('overflow');
    expect(split.capacity).toBe(brassTunnelCapacity());
    expect(split.source).toBe('default_config');
    const modes = [0, 1, 2, 3, 4, 5, 6].map((v) => at(mode(v), [3, 1, 2]).split);
    expect(modes).toEqual(['overflow', 'fixed', 'overflow', 'fixed', 'overflow', 'overflow', 'overflow']);
    const missing = at(mode(), [3, 1, 2]);
    expect(missing.split).toBe('overflow');
    expect(missing.source).toBe('assumed');
    const g = mode(2);
    const t = at(g, [3, 1, 2]);
    expect(hasEdge(g, t, at(g, [3, 0, 3]))).toBe(true);
    expect(hasEdge(g, t, at(g, [3, 0, 1]))).toBe(true);
  });
});

describe('buildFlowGraph: machines', () => {
  it('press over a depot: depot → press; a funnel pulling from the depot takes the pressed items', () => {
    const g = flow(sch([
      { pos: [2, 0, 1], id: 'create:depot' },
      { pos: [2, 2, 1], id: 'create:mechanical_press', props: { horizontal_facing: 'north' } },
      motor([2, 2, 0], 'south', 64),
      { pos: [3, 0, 1], id: 'create:andesite_funnel', props: { facing: 'east', extracting: 'true', powered: 'false' } },
    ]));
    const depot = at(g, [2, 0, 1]);
    const press = at(g, [2, 2, 1]);
    const f = at(g, [3, 0, 1]);
    expect(depot.kind).toBe('depot');
    expect(hasEdge(g, depot, press)).toBe(true);
    expect(hasEdge(g, press, f)).toBe(true);
    expect(hasEdge(g, depot, f)).toBe(false);
  });
  it('basin with a mixer above → basin node with the mixer rate', () => {
    const g = flow(sch([
      { pos: [2, 0, 1], id: 'create:basin', props: { facing: 'down' } },
      { pos: [2, 2, 1], id: 'create:mechanical_mixer' },
      // the mixer has no shaft: it is driven as a cog by the cogwheel beside it
      { pos: [3, 2, 1], id: 'create:cogwheel', props: { axis: 'y' } },
      motor([3, 3, 1], 'down', 64),
    ]));
    const b = at(g, [2, 0, 1]);
    expect(b.kind).toBe('basin');
    expect(b.capacity).toBeCloseTo(machineCapacity('mixer', 64), 9);
    expect(b.source).toBe('assumed');
    expect(b.blocks).toHaveLength(2);
  });
  it('millstone takes a belt end', () => {
    const g = flow(sch([
      ...belt([1, 1, 1], 3, 'east'),
      motor([1, 1, 0], 'south', -64),
      { pos: [4, 1, 1], id: 'create:millstone' },
      motor([4, 0, 1], 'up', 64),
    ]));
    const m = at(g, [4, 1, 1]);
    expect(m.kind).toBe('machine');
    expect(m.capacity).toBeCloseTo(machineCapacity('millstone', 64), 9);
    expect(hasEdge(g, at(g, [1, 1, 1]), m)).toBe(true);
  });
});

describe('buildFlowGraph: not followed, outside, incomplete belts', () => {
  it('incomplete belt → not_followed node + the v1 belt-incomplete warning', () => {
    const g = flow(sch([...belt([1, 0, 1], 3, 'east', { segments: [0, 1] })]));
    const n = at(g, [1, 0, 1]);
    expect(n.kind).toBe('not_followed');
    expect(g.warnings.some((w) => w.code === 'belt-incomplete')).toBe(true);
  });
  it('belt end into an unknown addon block → continues entry', () => {
    const g = flow(sch([
      ...belt([1, 0, 1], 3, 'east'),
      motor([1, 0, 0], 'south', -64),
      { pos: [4, 0, 1], id: 'othermod:widget' },
    ]));
    const bl = at(g, [1, 0, 1]);
    expect(g.continues).toEqual([{ node: bl.id, pos: [4, 0, 1], id: 'othermod:widget' }]);
    expect(g.out[bl.id]).toEqual([]);
  });
  it('belt end into a not-followed block (postbox) → continues entry', () => {
    const g = flow(sch([
      ...belt([1, 0, 1], 3, 'east'),
      motor([1, 0, 0], 'south', -64),
      { pos: [4, 0, 1], id: 'create:white_postbox', props: { facing: 'west' } },
    ]));
    expect(g.continues.map((c) => c.id)).toEqual(['create:white_postbox']);
  });
  it('funnel extracting from a not-followed block → feeds entry', () => {
    const g = flow(sch([
      ...belt([1, 0, 1], 3, 'east'),
      motor([1, 0, 0], 'south', -64),
      { pos: [2, 2, 1], id: 'minecraft:hopper', props: { facing: 'down' } },
      { pos: [2, 1, 1], id: 'create:andesite_funnel', props: { facing: 'down', extracting: 'true', powered: 'false' } },
    ]));
    const f = at(g, [2, 1, 1]);
    expect(g.feeds).toEqual([{ node: f.id, pos: [2, 2, 1], id: 'minecraft:hopper' }]);
  });
  it('belt ending at the structure edge → outside exit; belt starting at the edge → outside entry', () => {
    const g = flow(sch([...belt([0, 0, 1], 4, 'east'), motor([0, 0, 0], 'south', -64)], [4, 2, 3]));
    consistent(g);
    const bl = at(g, [0, 0, 1]);
    const outs = g.nodes.filter((n) => n.kind === 'outside');
    expect(outs).toHaveLength(2);
    const entry = outs.find((n) => hasEdge(g, n, bl))!;
    const exit = outs.find((n) => hasEdge(g, bl, n))!;
    expect(entry.blocks).toEqual([[-1, 0, 1]]);
    expect(exit.blocks).toEqual([[4, 0, 1]]);
    expect(g.entries).toEqual([entry.id]);
  });
  it('logistics.json lists the extra not-followed blocks', () => {
    const kind = new Map((logistics as { id: string; kind: string }[]).map((e) => [e.id, e.kind]));
    for (const id of ['create:white_postbox', 'create:black_postbox', 'create:factory_gauge', 'create:andesite_table_cloth',
      'create:brass_table_cloth', 'create:copper_table_cloth', 'create:portable_storage_interface', 'create:mechanical_plough',
      'create:track_observer', 'create:controls', 'create:contraption_controls']) expect(kind.get(id), id).toBe('not_followed');
  });
});

describe('buildFlowGraph: crushers, saws, brass tunnel groups', () => {
  /** Wheels at (1,1,1) and (3,1,1), axis z, gap (2,1,1); chest + extracting funnel above the gap, depot below. */
  function crusher(r1: number, r2: number): Schematic {
    return sch([
      { pos: [1, 1, 1], id: 'create:crushing_wheel', props: { axis: 'z' } },
      motor([1, 1, 0], 'south', r1),
      { pos: [3, 1, 1], id: 'create:crushing_wheel', props: { axis: 'z' } },
      motor([3, 1, 0], 'south', r2),
      { pos: [2, 3, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      { pos: [2, 2, 1], id: 'create:andesite_funnel', props: { facing: 'down', extracting: 'true', powered: 'false' } },
      { pos: [2, 0, 1], id: 'create:depot' },
    ]);
  }
  it('crushing wheel pair: input from above into the gap, output below (controller facing down)', () => {
    const g = flow(crusher(-64, 64));
    const c = at(g, [2, 1, 1]);
    expect(c.kind).toBe('machine');
    expect(c.blocks).toHaveLength(3);
    expect(c.capacity).toBeCloseTo(machineCapacity('crushing_wheel', 64), 9);
    expect(hasEdge(g, at(g, [2, 2, 1]), c)).toBe(true);
    expect(hasEdge(g, c, at(g, [2, 0, 1]))).toBe(true);
  });
  it('wheels turning the same way do not crush', () => {
    const c = at(flow(crusher(64, 64)), [2, 1, 1]);
    expect(c.capacity).toBe(0);
    expect(c.reason).toMatch(/against each other/);
  });
  it('saw facing up at a belt end processes and passes items on along its movement', () => {
    const g = flow(sch([
      ...belt([1, 1, 1], 3, 'east'),
      motor([1, 1, 0], 'south', -64),
      { pos: [4, 1, 1], id: 'create:mechanical_saw', props: { facing: 'up', axis_along_first: 'false' } },
      motor([4, 1, 0], 'south', 64),
      { pos: [5, 1, 1], id: 'create:depot' },
    ]));
    const saw = at(g, [4, 1, 1]);
    expect(saw.kind).toBe('machine');
    expect(hasEdge(g, at(g, [1, 1, 1]), saw)).toBe(true);
    expect(hasEdge(g, saw, at(g, [5, 1, 1]))).toBe(true);
  });
  it('connected brass tunnels: one member per belt feeding a shared hub (no cycle)', () => {
    const g = flow(sch([
      ...belt([1, 0, 1], 4, 'east'),
      motor([1, 0, 0], 'south', -64),
      ...belt([1, 0, 2], 4, 'east'),
      motor([1, 0, 3], 'north', 64),
      { pos: [3, 1, 1], id: 'create:brass_tunnel', props: { horizontal_axis: 'x', shape: 'straight' }, nbt: { ScrollValue: 3 } },
      { pos: [3, 1, 2], id: 'create:brass_tunnel', props: { horizontal_axis: 'x', shape: 'straight' }, nbt: { ScrollValue: 3 } },
    ]));
    consistent(g);
    const m1 = at(g, [3, 1, 1]);
    const m2 = at(g, [3, 1, 2]);
    expect(m1.id).not.toBe(m2.id);
    expect(m1.capacity).toBe(brassTunnelCapacity());
    const hub = g.out[m1.id][0];
    expect(g.out[m2.id]).toEqual([hub]);
    expect(g.nodes[hub].split).toBe('fixed');
    expect(g.nodes[hub].blocks).toHaveLength(2);
    // the hub feeds both belts' continuations (the ranges after the tunnels), which eject at their ends
    expect(g.out[hub].map((n) => g.nodes[n].blocks[0])).toEqual([[4, 0, 1], [4, 0, 2]]);
    for (const n of g.out[hub]) expect(g.out[n].map((o) => g.nodes[o].kind)).toEqual(['outside']);
    expect(hasEdge(g, at(g, [1, 0, 1]), m1)).toBe(true);
    expect(hasEdge(g, at(g, [1, 0, 2]), m2)).toBe(true);
  });
});

describe('buildFlowGraph: funnels at edges and on incomplete belts', () => {
  it('belt funnel on an incomplete belt: the belt feeds it (not followed)', () => {
    const g = flow(sch([
      ...belt([1, 0, 1], 3, 'east', { segments: [0, 1] }),
      { pos: [2, 1, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'west', shape: 'retracted', powered: 'false' } },
      { pos: [3, 1, 1], id: 'minecraft:barrel', props: { facing: 'up' } },
    ]));
    const f = at(g, [2, 1, 1]);
    expect(g.feeds).toEqual([{ node: f.id, pos: [2, 0, 1], id: 'create:belt' }]);
    expect(hasEdge(g, f, at(g, [3, 1, 1]))).toBe(true);
    expect(g.entries).toEqual([]);
  });
  it('open funnel facing out of the structure → outside entry into the storage behind it', () => {
    const g = flow(sch([
      { pos: [0, 0, 1], id: 'create:andesite_funnel', props: { facing: 'west', extracting: 'false', powered: 'false' } },
      { pos: [1, 0, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
    ], [3, 2, 3]));
    const f = at(g, [0, 0, 1]);
    const out = g.nodes.find((n) => n.kind === 'outside')!;
    expect(out.blocks).toEqual([[-1, 0, 1]]);
    expect(hasEdge(g, out, f)).toBe(true);
    expect(hasEdge(g, f, at(g, [1, 0, 1]))).toBe(true);
    expect(g.entries).toEqual([out.id]);
  });
});

describe('fix round 1 regressions', () => {
  it('[I1] pulling funnel into a furnace (known, not modelled) → continues', () => {
    const g = flow(sch([
      ...belt([1, 0, 1], 3, 'east'),
      motor([1, 0, 0], 'south', -64),
      { pos: [3, 1, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'west', shape: 'retracted', powered: 'false' } },
      { pos: [4, 1, 1], id: 'minecraft:furnace', props: { facing: 'north' } },
    ]));
    const f = at(g, [3, 1, 1]);
    expect(g.continues).toEqual([{ node: f.id, pos: [4, 1, 1], id: 'minecraft:furnace' }]);
  });
  it('[I1] funnel extracting from a mechanical crafter → feeds', () => {
    const g = flow(sch([
      ...belt([1, 0, 1], 3, 'east'),
      motor([1, 0, 0], 'south', -64),
      { pos: [2, 2, 1], id: 'create:mechanical_crafter', props: { facing: 'down' } },
      { pos: [2, 1, 1], id: 'create:andesite_funnel', props: { facing: 'down', extracting: 'true', powered: 'false' } },
    ]));
    const f = at(g, [2, 1, 1]);
    expect(g.feeds).toEqual([{ node: f.id, pos: [2, 2, 1], id: 'create:mechanical_crafter' }]);
  });
  it('[I2] deployer over a belt stops the walk; the rest of the belt is fed by it', () => {
    const g = flow(sch([
      ...belt([1, 0, 1], 5, 'east'),
      motor([1, 0, 0], 'south', -64),
      { pos: [3, 2, 1], id: 'create:deployer', props: { facing: 'down' } },
    ]));
    consistent(g);
    const b1 = at(g, [1, 0, 1]);
    const b2 = at(g, [4, 0, 1]);
    expect(b1.id).not.toBe(b2.id);
    expect(hasEdge(g, b1, b2)).toBe(false);
    expect(g.continues).toEqual([{ node: b1.id, pos: [3, 2, 1], id: 'create:deployer' }]);
    expect(g.feeds).toEqual([{ node: b2.id, pos: [3, 2, 1], id: 'create:deployer' }]);
  });
  it('[I2] spout over a depot: the depot continues into it, a funnel taking from the depot is fed by it', () => {
    const g = flow(sch([
      { pos: [2, 0, 1], id: 'create:depot' },
      { pos: [2, 2, 1], id: 'create:spout' },
      { pos: [3, 0, 1], id: 'create:andesite_funnel', props: { facing: 'east', extracting: 'true', powered: 'false' } },
    ]));
    const depot = at(g, [2, 0, 1]);
    const f = at(g, [3, 0, 1]);
    expect(hasEdge(g, depot, f)).toBe(false);
    expect(g.continues).toEqual([{ node: depot.id, pos: [2, 2, 1], id: 'create:spout' }]);
    expect(g.feeds).toEqual([{ node: f.id, pos: [2, 2, 1], id: 'create:spout' }]);
  });
  it('[I3] input downstream of a side output never reaches it (probe)', () => {
    const g = flow(sch([
      ...belt([1, 0, 1], 8, 'east'),
      motor([1, 0, 0], 'south', -64),
      // side pulling funnel at segment x=3 into a chest at z=2
      { pos: [3, 1, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'north', shape: 'retracted', powered: 'false' } },
      { pos: [3, 1, 2], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      // pushing funnel at segment x=6 fed by a barrel behind it (west)
      { pos: [6, 1, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'false' } },
      { pos: [5, 1, 1], id: 'minecraft:barrel', props: { facing: 'up' } },
    ]));
    consistent(g);
    const barrel = at(g, [5, 1, 1]);
    const chest = at(g, [3, 1, 2]);
    const side = at(g, [3, 1, 1]);
    const push = at(g, [6, 1, 1]);
    expect(reaches(g, barrel, chest)).toBe(false);
    expect(hasEdge(g, barrel, push)).toBe(true);
    expect(hasEdge(g, push, at(g, [6, 0, 1]))).toBe(true);
    expect(hasEdge(g, at(g, [1, 0, 1]), side)).toBe(true);
    expect(hasEdge(g, side, chest)).toBe(true);
    // the barrel's line ends at the belt end (ejected / leaves the structure)
    expect(reaches(g, barrel, g.nodes.find((n) => n.kind === 'outside')!)).toBe(true);
  });
  it('[I4] crusher output onto a belt that refuses that side stays stuck (no edge, reason)', () => {
    // Wheels axis y at x=1 (+64) and x=3 (-64): controller (2,1,1) facing nearest(y × x × +1) = north; output goes to
    // below().relative(north) = (2,0,0) from side north. A belt there moving south refuses it; moving north takes it.
    const crusherOver = (beltRpm: number) => flow(sch([
      { pos: [1, 1, 1], id: 'create:crushing_wheel', props: { axis: 'y' } },
      motor([1, 0, 1], 'up', 64),
      { pos: [3, 1, 1], id: 'create:crushing_wheel', props: { axis: 'y' } },
      motor([3, 0, 1], 'up', -64),
      ...belt([2, 0, 0], 2, 'south'),
      motor([1, 0, 0], 'east', beltRpm),
    ]));
    const refused = crusherOver(64);
    const c = at(refused, [2, 1, 1]);
    expect(refused.out[c.id]).toEqual([]);
    expect(c.reason).toBe('output blocked');
    const taken = crusherOver(-64);
    const c2 = at(taken, [2, 1, 1]);
    expect(taken.out[c2.id]).toEqual([at(taken, [2, 0, 0]).id]);
    expect(c2.reason).toBeUndefined();
  });
  it('[M5] belt end into a known solid block explains the line end', () => {
    const g = flow(sch([
      ...belt([1, 0, 1], 3, 'east'),
      motor([1, 0, 0], 'south', -64),
      { pos: [4, 0, 1], id: 'minecraft:stone' },
    ]));
    expect(at(g, [1, 0, 1]).reason).toBe('output blocked by stone');
  });
  it('[M5] saw output into a known solid block explains the line end', () => {
    const g = flow(sch([
      { pos: [4, 1, 1], id: 'create:mechanical_saw', props: { facing: 'up', axis_along_first: 'false' } },
      motor([4, 1, 0], 'south', 64),
      { pos: [5, 1, 1], id: 'minecraft:stone' },
    ]));
    expect(at(g, [4, 1, 1]).reason).toBe('output blocked by stone');
  });
});
