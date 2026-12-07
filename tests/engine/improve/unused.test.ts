import { describe, it, expect } from 'vitest';
import { unusedCheck } from '../../../src/engine/improve/checks/unused';
import { analyze } from '../../../src/engine/analyze';
import { verify } from '../../../src/engine/improve/verify';
import type { Schematic, Vec3 } from '../../../src/engine/types';

type B = { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> };
const sch = (blocks: B[]): Schematic => ({
  size: [16, 8, 8],
  blocks: blocks.map((b) => ({ pos: b.pos, id: b.id, props: b.props ?? {}, ...(b.nbt ? { nbt: b.nbt } : {}) })),
});
const shaft = (pos: Vec3, axis: string): B => ({ pos, id: 'create:shaft', props: { axis } });
const cog = (pos: Vec3, axis: string): B => ({ pos, id: 'create:cogwheel', props: { axis } });
const gearbox = (pos: Vec3, axis = 'y'): B => ({ pos, id: 'create:gearbox', props: { axis } });
const motor = (pos: Vec3, facing: string, rpm: number): B =>
  ({ pos, id: 'create:creative_motor', props: { facing }, nbt: { ScrollValue: rpm } });
const press = (pos: Vec3): B => ({ pos, id: 'create:mechanical_press', props: { horizontal_facing: 'east' } });
const belt = (pos: Vec3, facing: string): B => ({
  pos, id: 'create:belt', props: { horizontal_facing: facing, slope: 'horizontal', part: 'pulley', casing: 'false' },
  nbt: { Controller: [...pos], IsController: 1, Length: 1, Index: 0 },
});

/** motor → gearbox → shaft → press along x */
const line = (): B[] => [motor([0, 0, 0], 'east', 16), gearbox([1, 0, 0]), shaft([2, 0, 0], 'x'), press([3, 0, 0])];
/** 4 shafts going +z from the gearbox */
const spur = (): B[] => [1, 2, 3, 4].map((z) => shaft([1, 0, z], 'z'));

const check = (blocks: B[]) => { const sc = sch(blocks); return { sc, c: unusedCheck(sc, analyze(sc)) }; };

describe('unusedCheck', () => {
  it('a dangling 4-shaft spur off a motor→press line gives one candidate removing exactly those 4', () => {
    const { sc, c } = check([...line(), ...spur()]);
    expect(c).toHaveLength(1);
    expect(c[0].category).toBe('tidy');
    expect(c[0].edits).toEqual([1, 2, 3, 4].map((z) => ({ kind: 'remove-block', pos: [1, 0, z] })));
    expect(c[0].blocks).toEqual([1, 2, 3, 4].map((z) => [1, 0, z]));
    expect(c[0].title).toBe('Remove 4 unused shafts/cogs at 1, 0, 1; 1, 0, 2; 1, 0, 3; …');
    expect(c[0].detail).toBe('Connected to nothing that uses rotation. May be decorative or structural.');
    expect(verify(sc, analyze(sc), c[0].edits, undefined, c[0].opts).ok).toBe(true);
  });

  it('a spur ending at a belt gives none', () => {
    const { c } = check([...line(), ...spur(), belt([1, 0, 5], 'east')]);
    expect(c).toEqual([]);
  });

  it('a spur touching an addon block gives none', () => {
    const { c } = check([...line(), ...spur(), { pos: [1, 0, 5], id: 'othermod:thing' }]);
    expect(c).toEqual([]);
  });

  it('a network of only shafts and cogs gives one candidate', () => {
    const { c } = check([shaft([5, 5, 5], 'x'), shaft([6, 5, 5], 'x'), cog([7, 5, 5], 'x')]);
    expect(c).toHaveLength(1);
    expect(c[0].edits).toHaveLength(3);
    expect(c[0].title).toBe('Remove 3 unused shafts/cogs at 5, 5, 5; 6, 5, 5; 7, 5, 5');
  });

  it('shafts feeding an unsupported block (sequenced gearshift) give none', () => {
    const { c } = check([
      ...line(), shaft([1, 0, 1], 'z'), shaft([1, 0, 2], 'z'),
      { pos: [1, 0, 3], id: 'create:sequenced_gearshift', props: { axis: 'z', vertical: 'false' } },
      shaft([1, 0, 4], 'z'), { pos: [1, 0, 5], id: 'create:mechanical_press', props: { horizontal_facing: 'north' } },
    ]);
    expect(c).toEqual([]);
  });

  it('a shaft line running off the edge of the structure gives none', () => {
    const { c } = check([...line(), ...[1, 2, 3, 4, 5, 6, 7].map((z) => shaft([1, 0, z], 'z'))]);
    expect(c).toEqual([]);
  });

  it('a lone shaft gets a singular title', () => {
    const { c } = check([...line(), shaft([1, 0, 1], 'z')]);
    expect(c).toHaveLength(1);
    expect(c[0].title).toBe('Remove 1 unused shaft/cog at 1, 0, 1');
  });

  it('a motor→press line gives none', () => {
    const { c } = check(line());
    expect(c).toEqual([]);
  });

  it('gauges are kept: a brass-encased shaft spur to a speedometer gives no candidate (p4)', () => {
    const sc: Schematic = { size: [3, 1, 4], blocks: [
      { pos: [0, 0, 0], id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 16 } },
      { pos: [1, 0, 0], id: 'create:gearbox', props: { axis: 'y' } },
      { pos: [2, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
      { pos: [1, 0, 1], id: 'create:brass_encased_shaft', props: { axis: 'z' } },
      { pos: [1, 0, 2], id: 'create:speedometer', props: { facing: 'up', axis_along_first: 'false' } },
    ] };
    expect(unusedCheck(sc, analyze(sc))).toEqual([]);
  });

  it('a stressometer at the end of a dangling spur keeps the whole spur', () => {
    const { c } = check([...line(), ...spur().slice(0, 3), { pos: [1, 0, 4], id: 'create:stressometer', props: { facing: 'up', axis_along_first: 'false' } }]);
    expect(c).toEqual([]);
  });

  it('only nodes beyond a gauge are pruned', () => {
    // spur: shaft 1,0,1 → speedometer 1,0,2 → shafts 1,0,3 and 1,0,4 (dead past the gauge)
    const gauge: B = { pos: [1, 0, 2], id: 'create:speedometer', props: { facing: 'up', axis_along_first: 'false' } };
    const { c } = check([...line(), shaft([1, 0, 1], 'z'), gauge, shaft([1, 0, 3], 'z'), shaft([1, 0, 4], 'z')]);
    expect(c).toHaveLength(1);
    expect(c[0].blocks).toEqual([[1, 0, 3], [1, 0, 4]]);
  });
});
