import { describe, it, expect } from 'vitest';
import { analyze } from '../../../src/engine/analyze';
import { buildFlowGraph } from '../../../src/engine/flow/graph';
import { chuteCapacity } from '../../../src/engine/flow/rates';
import type { Vec3 } from '../../../src/engine/types';
import { at, belt, consistent, flow, hasEdge, motor, sch, type B } from './helpers';

const chute = (pos: Vec3, props: Record<string, string> = {}): B => ({ pos, id: 'create:chute', props: { facing: 'down', shape: 'normal', ...props } });
const smart = (pos: Vec3, nbt?: Record<string, unknown>, powered = 'false'): B => ({ pos, id: 'create:smart_chute', props: { powered }, nbt });
const chest = (pos: Vec3): B => ({ pos, id: 'minecraft:chest', props: { facing: 'north', type: 'single' } });
const stack = (x: number, z: number, ys: number[]) => ys.map((y) => chute([x, y, z]));
/** Encased fan at `pos` facing `facing`, driven from behind by a motor. v1 fan rpm = ScrollValue facing up, −ScrollValue facing down. */
const fan = (pos: Vec3, facing: 'up' | 'down', rpm: number): B[] => [
  { pos, id: 'create:encased_fan', props: { facing } },
  motor([pos[0], pos[1] + (facing === 'up' ? -1 : 1), pos[2]], facing, rpm),
];
/** ChuteBlockEntity.getItemMotion (ChuteBlockEntity.java:583-591) */
const motion = (pushPull: number) => {
  const m = pushPull / 64;
  return (Math.max(-20, Math.min(20, m)) + (m <= 0 ? -4 : 0)) / 20;
};

describe('chutes', () => {
  it('a stack of 3 under a belt end, no fan: one node, gravity only → chuteCapacity(0.2); belt → chute → depot', () => {
    const g = flow(sch([
      ...belt([1, 4, 1], 3, 'east'),
      motor([1, 4, 0], 'south', -64),
      ...stack(4, 1, [3, 2, 1]),
      { pos: [4, 0, 1], id: 'create:depot' },
    ]));
    consistent(g);
    const c = at(g, [4, 2, 1]);
    expect(c.kind).toBe('chute');
    expect(c.blocks).toHaveLength(3);
    expect(at(g, [4, 3, 1]).id).toBe(c.id);
    expect(c.capacity).toBeCloseTo(chuteCapacity(0.2), 9);
    expect(c.source).toBe('file');
    expect(hasEdge(g, at(g, [3, 4, 1]), c)).toBe(true);
    expect(hasEdge(g, c, at(g, [4, 0, 1]))).toBe(true);
  });

  it('belt end level with the top chute inserts directly (DirectBeltInputBehaviour)', () => {
    const g = flow(sch([...belt([1, 3, 1], 3, 'east'), motor([1, 3, 0], 'south', -64), ...stack(4, 1, [3, 2, 1])]));
    expect(hasEdge(g, at(g, [3, 3, 1]), at(g, [4, 3, 1]))).toBe(true);
  });

  it('a chute under another chute facing down refuses direct input (canDirectlyInsert)', () => {
    const g = flow(sch([...belt([1, 2, 1], 3, 'east'), motor([1, 2, 0], 'south', -64), ...stack(4, 1, [3, 2, 1])]));
    expect(hasEdge(g, at(g, [3, 2, 1]), at(g, [4, 2, 1]))).toBe(false);
  });

  it('a fan below pushing up (+128 RPM) reverses the direction: chute → chest above, capacity per getItemMotion', () => {
    const g = flow(sch([...fan([4, 1, 1], 'up', 128), ...stack(4, 1, [2, 3, 4]), chest([4, 5, 1])]));
    const c = at(g, [4, 3, 1]);
    expect(motion(128)).toBeCloseTo(0.1, 9);
    expect(c.capacity).toBeCloseTo(chuteCapacity(0.1), 9);
    expect(hasEdge(g, c, at(g, [4, 5, 1]))).toBe(true);
    expect(hasEdge(g, at(g, [4, 5, 1]), c)).toBe(false);
  });

  it('a fan below at -128 RPM adds to gravity: faster down, the top extracts from the chest above (16 per item)', () => {
    const g = flow(sch([...fan([4, 1, 1], 'up', -128), ...stack(4, 1, [2, 3, 4]), chest([4, 5, 1])]));
    const c = at(g, [4, 3, 1]);
    expect(motion(-128)).toBeCloseTo(-0.3, 9);
    expect(c.capacity).toBeCloseTo(chuteCapacity(0.3, 16), 9);
    expect(hasEdge(g, at(g, [4, 5, 1]), c)).toBe(true);
  });

  it('a fan above facing down pulls with its speed (pull = fan.getSpeed()): +128 → up', () => {
    const s = sch([...stack(4, 1, [1, 2, 3]), ...fan([4, 4, 1], 'down', -128), { pos: [4, 0, 1], id: 'create:depot' }]);
    expect(analyze(s).blocks.find((b) => b.id === 'create:encased_fan')!.rpm).toBe(128);
    const g = flow(sch([...stack(4, 1, [1, 2, 3]), ...fan([4, 4, 1], 'down', -128), { pos: [4, 0, 1], id: 'create:depot' }]));
    const c = at(g, [4, 2, 1]);
    // moving up, the bottom chute extracts from the depot below: 16 items per extraction
    expect(c.capacity).toBeCloseTo(chuteCapacity(0.1, 16), 9);
    expect(hasEdge(g, at(g, [4, 0, 1]), c)).toBe(true);
  });

  it('a fan on a stopped network leaves gravity only', () => {
    const g = flow(sch([{ pos: [4, 1, 1], id: 'create:encased_fan', props: { facing: 'up' } }, ...stack(4, 1, [2, 3])]));
    expect(at(g, [4, 2, 1]).capacity).toBeCloseTo(chuteCapacity(0.2), 9);
  });

  it('smart chute extracting from a chest: FilterAmount from the file', () => {
    const g = flow(sch([smart([4, 2, 1], { FilterAmount: 8 }), chest([4, 3, 1])]));
    const c = at(g, [4, 2, 1]);
    expect(c.capacity).toBeCloseTo(chuteCapacity(0.2, 8), 9);
    expect(c.source).toBe('file');
  });

  it('smart chute extracting without FilterAmount: a full stack, default_config', () => {
    const g = flow(sch([smart([4, 2, 1]), chest([4, 3, 1])]));
    const c = at(g, [4, 2, 1]);
    expect(c.capacity).toBeCloseTo(chuteCapacity(0.2, 64), 9);
    expect(c.source).toBe('default_config');
  });

  it('a powered smart chute is paused', () => {
    const g = flow(sch([smart([4, 2, 1], undefined, 'true'), chest([4, 3, 1])]));
    const c = at(g, [4, 2, 1]);
    expect(c.capacity).toBe(0);
    expect(c.reason).toBe('powered (paused)');
  });

  it('a smart chute in a stack is its own node, fed by the chute above', () => {
    const g = flow(sch([chute([4, 3, 1]), smart([4, 2, 1]), chute([4, 1, 1])]));
    const top = at(g, [4, 3, 1]);
    const s = at(g, [4, 2, 1]);
    const bottom = at(g, [4, 1, 1]);
    expect(new Set([top.id, s.id, bottom.id]).size).toBe(3);
    expect(hasEdge(g, top, s)).toBe(true);
    expect(hasEdge(g, s, bottom)).toBe(true);
  });

  it('the bottom chute drops items into the world when nothing is below', () => {
    const g = flow(sch([...stack(4, 1, [3, 2])]));
    const out = g.out[at(g, [4, 2, 1]).id].map((i) => g.nodes[i]);
    expect(out.map((n) => [n.kind, n.reason])).toEqual([['outside', 'leaves the structure']]);
  });

  it('the bottom chute over a solid block without an inventory is blocked', () => {
    const g = flow(sch([...stack(4, 2, [3, 2]), { pos: [4, 1, 2], id: 'minecraft:stone' }]));
    const c = at(g, [4, 2, 2]);
    expect(g.out[c.id]).toEqual([]);
    expect(g.continues).toEqual([]);
    expect(c.reason).toBe('output blocked by stone');
  });

  it('bottom chute over a not-followed block → continues; top chute under one → feeds', () => {
    const g = flow(sch([
      { pos: [4, 4, 1], id: 'minecraft:hopper', props: { facing: 'down' } },
      ...stack(4, 1, [3, 2]),
      { pos: [4, 1, 1], id: 'create:item_drain' },
    ]));
    const c = at(g, [4, 2, 1]);
    expect(g.continues).toEqual([{ node: c.id, pos: [4, 1, 1], id: 'create:item_drain' }]);
    expect(g.feeds).toEqual([{ node: c.id, pos: [4, 4, 1], id: 'minecraft:hopper' }]);
  });

  it('a diagonal chute links to the chute below and behind it (getTargetChute)', () => {
    // facing east: target = below().relative(west)
    const g = flow(sch([chute([5, 3, 1], { facing: 'east' }), chute([4, 2, 1]), { pos: [4, 1, 1], id: 'create:depot' }]));
    expect(at(g, [5, 3, 1]).id).toBe(at(g, [4, 2, 1]).id);
    expect(hasEdge(g, at(g, [4, 2, 1]), at(g, [4, 1, 1]))).toBe(true);
  });

  it('a chute pulled up by a fan above takes items off a belt below within its pull distance', () => {
    // pull 128 → flowLimit 3: the belt 2 blocks below the bottom chute is reached
    const g = flow(sch([...belt([3, 0, 1], 3, 'east'), motor([3, 0, 0], 'south', -64), ...stack(4, 1, [2, 3]), ...fan([4, 4, 1], 'down', -128)]));
    expect(hasEdge(g, at(g, [4, 0, 1]), at(g, [4, 2, 1]))).toBe(true);
  });

  it('[fix1] a chute ending above a shaft (block-entity NBT, no inventory) is blocked, no continues', () => {
    const g = flow(sch([...stack(4, 2, [3, 2]), { pos: [4, 1, 2], id: 'create:shaft', props: { axis: 'x' }, nbt: { Speed: 0 } }]));
    const c = at(g, [4, 2, 2]);
    expect(g.continues).toEqual([]);
    expect(g.out[c.id]).toEqual([]);
    expect(c.reason).toBe('output blocked by shaft');
  });
});

describe('[minor1] fan speed unknown', () => {
  it('uses the chute\'s saved Push (source file) when the fan rpm is unknown; gravity + assumed without it', () => {
    const blocks = (nbt?: Record<string, unknown>) => sch([...fan([4, 1, 1], 'up', 128), { ...chute([4, 2, 1]), nbt }]);
    const unknownFan = (s: ReturnType<typeof sch>) => {
      const r = analyze(s);
      for (const b of r.blocks) if (b.id === 'create:encased_fan') delete b.rpm;
      return buildFlowGraph(s, r);
    };
    const withNbt = at(unknownFan(blocks({ Push: 128, Pull: 0 })), [4, 2, 1]);
    expect(withNbt.capacity).toBeCloseTo(chuteCapacity(0.1), 9);
    expect(withNbt.source).toBe('file');
    const without = at(unknownFan(blocks()), [4, 2, 1]);
    expect(without.capacity).toBeCloseTo(chuteCapacity(0.2), 9);
    expect(without.source).toBe('assumed');
  });
});
