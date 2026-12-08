import { describe, it, expect } from 'vitest';
import { armCapacity } from '../../../src/engine/flow/rates';
import type { Vec3 } from '../../../src/engine/types';
import { at, belt, consistent, flow, hasEdge, motor, sch, type B } from './helpers';

/** Arm at (4,1,1) driven as a small cog by a cogwheel at (3,1,1) on a 64 RPM motor (v1: arm rpm -64). */
const ARM: Vec3 = [4, 1, 1];
type Point = { at: Vec3; mode?: 'TAKE' | 'DEPOSIT'; type?: string; posAs?: 'array' | 'xyz' };
function arm(points: Point[], nbt: Record<string, unknown> = { ScrollValue: 0 }): B[] {
  const InteractionPoints = points.map((p) => {
    const r = [p.at[0] - ARM[0], p.at[1] - ARM[1], p.at[2] - ARM[2]];
    return {
      Type: p.type ?? 'create:depot',
      Pos: p.posAs === 'xyz' ? { X: r[0], Y: r[1], Z: r[2] } : r,
      ...(p.mode ? { Mode: p.mode } : {}),
    };
  });
  return [
    motor([3, 0, 1], 'up', 64),
    { pos: [3, 1, 1], id: 'create:cogwheel', props: { axis: 'y' } },
    { pos: ARM, id: 'create:mechanical_arm', props: { ceiling: 'false' }, nbt: { ...nbt, InteractionPoints } },
  ];
}
const depot = (pos: Vec3): B => ({ pos, id: 'create:depot' });

describe('mechanical arm', () => {
  it('takes from depot A and deposits onto belt B at 64 RPM: depot → arm → belt, capacity armCapacity(64)', () => {
    const g = flow(sch([
      ...arm([{ at: [5, 1, 1], mode: 'TAKE' }, { at: [2, 1, 3], mode: 'DEPOSIT', type: 'create:belt', posAs: 'xyz' }]),
      depot([5, 1, 1]),
      ...belt([1, 1, 3], 3, 'east'),
      motor([1, 1, 2], 'south', -64),
    ]));
    consistent(g);
    const a = at(g, ARM);
    expect(a.kind).toBe('arm');
    expect(a.capacity).toBeCloseTo(armCapacity(64), 9);
    expect(a.source).toBe('file');
    expect(hasEdge(g, at(g, [5, 1, 1]), a)).toBe(true);
    expect(hasEdge(g, a, at(g, [2, 1, 3]))).toBe(true);
    expect(g.out[a.id]).toHaveLength(1);
    expect(g.in[a.id]).toHaveLength(1);
  });

  it('mode by ScrollValue: only FORCED_ROUND_ROBIN (1) → fixed; ROUND_ROBIN (0) and PREFER_FIRST (2) skip full outputs → overflow', () => {
    const pts: Point[] = [{ at: [5, 1, 1], mode: 'TAKE' }, { at: [4, 1, 2], mode: 'DEPOSIT' }, { at: [4, 1, 0], mode: 'DEPOSIT' }];
    const blocks = [depot([5, 1, 1]), depot([4, 1, 2]), depot([4, 1, 0])];
    for (const [v, split] of [[0, 'overflow'], [1, 'fixed'], [2, 'overflow']] as const) {
      const g = flow(sch([...arm(pts, { ScrollValue: v }), ...blocks]));
      const a = at(g, ARM);
      expect(a.split).toBe(split);
      expect(hasEdge(g, a, at(g, [4, 1, 2]))).toBe(true);
      expect(hasEdge(g, a, at(g, [4, 1, 0]))).toBe(true);
    }
  });

  it('missing ScrollValue → ROUND_ROBIN (index 0), source assumed', () => {
    const g = flow(sch([...arm([{ at: [5, 1, 1], mode: 'TAKE' }, { at: [4, 1, 2], mode: 'DEPOSIT' }], {}), depot([5, 1, 1]), depot([4, 1, 2])]));
    const a = at(g, ARM);
    expect(a.split).toBe('overflow');
    expect(a.source).toBe('assumed');
  });

  it('missing Mode reads as DEPOSIT (NBTHelper.readEnum falls back to the first constant)', () => {
    const g = flow(sch([...arm([{ at: [5, 1, 1] }]), depot([5, 1, 1])]));
    expect(hasEdge(g, at(g, ARM), at(g, [5, 1, 1]))).toBe(true);
  });

  it('weighted ejector point (not followed): DEPOSIT → continues, TAKE → feeds', () => {
    const g = flow(sch([
      ...arm([{ at: [5, 1, 1], mode: 'TAKE' }, { at: [4, 1, 2], mode: 'DEPOSIT' }]),
      { pos: [5, 1, 1], id: 'create:weighted_ejector', props: { horizontal_facing: 'east' } },
      { pos: [4, 1, 2], id: 'create:weighted_ejector', props: { horizontal_facing: 'east' } },
    ]));
    const a = at(g, ARM);
    expect(g.continues).toEqual([{ node: a.id, pos: [4, 1, 2], id: 'create:weighted_ejector' }]);
    expect(g.feeds).toEqual([{ node: a.id, pos: [5, 1, 1], id: 'create:weighted_ejector' }]);
  });

  it('unknown addon block as a point → continues', () => {
    const g = flow(sch([...arm([{ at: [4, 1, 2], mode: 'DEPOSIT', type: 'othermod:thing' }]), { pos: [4, 1, 2], id: 'othermod:widget' }]));
    expect(g.continues).toEqual([{ node: at(g, ARM).id, pos: [4, 1, 2], id: 'othermod:widget' }]);
  });

  it('points outside the structure → outside nodes', () => {
    const g = flow(sch([...arm([{ at: [4, 1, -1], mode: 'TAKE' }, { at: [4, 1, -2], mode: 'DEPOSIT' }])]));
    const a = at(g, ARM);
    const from = g.in[a.id].map((i) => g.nodes[i]);
    const to = g.out[a.id].map((i) => g.nodes[i]);
    expect(from.map((n) => n.kind)).toEqual(['outside']);
    expect(from[0].blocks).toEqual([[4, 1, -1]]);
    expect(to.map((n) => n.kind)).toEqual(['outside']);
    expect(to[0].blocks).toEqual([[4, 1, -2]]);
  });

  it('a depot under a deployer: the arm taking from it is fed by the deployer (no free depot source)', () => {
    const g = flow(sch([
      ...arm([{ at: [5, 1, 1], mode: 'TAKE' }, { at: [4, 1, 2], mode: 'DEPOSIT' }]),
      depot([5, 1, 1]),
      { pos: [5, 3, 1], id: 'create:deployer', props: { facing: 'down' } },
      depot([4, 1, 2]),
    ]));
    const a = at(g, ARM);
    expect(g.in[a.id]).toEqual([]);
    expect(g.feeds).toEqual([{ node: a.id, pos: [5, 3, 1], id: 'create:deployer' }]);
  });

  it('a depot under a press: the arm takes the pressed items (press → arm)', () => {
    const g = flow(sch([
      ...arm([{ at: [5, 1, 1], mode: 'TAKE' }]),
      depot([5, 1, 1]),
      { pos: [5, 3, 1], id: 'create:mechanical_press', props: { horizontal_facing: 'north' } },
      motor([5, 3, 0], 'south', 64),
    ]));
    expect(hasEdge(g, at(g, [5, 3, 1]), at(g, ARM))).toBe(true);
    expect(hasEdge(g, at(g, [5, 1, 1]), at(g, ARM))).toBe(false);
  });

  it('blocks that are not arm interaction points (a chest) are ignored', () => {
    const g = flow(sch([...arm([{ at: [5, 1, 1], mode: 'TAKE' }]), { pos: [5, 1, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } }]));
    const a = at(g, ARM);
    expect(g.in[a.id]).toEqual([]);
    expect(g.feeds).toEqual([]);
  });

  it('a deposit-only point (funnel) is never taken from', () => {
    const g = flow(sch([
      ...arm([{ at: [4, 1, 2], mode: 'TAKE' }]),
      { pos: [4, 1, 2], id: 'create:andesite_funnel', props: { facing: 'south', extracting: 'false', powered: 'false' } },
    ]));
    expect(g.in[at(g, ARM).id]).toEqual([]);
  });

  it('a stopped arm has capacity 0 with a reason', () => {
    const g = flow(sch([
      { pos: ARM, id: 'create:mechanical_arm', props: {}, nbt: { ScrollValue: 0, InteractionPoints: [] } },
    ]));
    const a = at(g, ARM);
    expect(a.capacity).toBe(0);
    expect(a.reason).toBe('not moving');
  });
});
