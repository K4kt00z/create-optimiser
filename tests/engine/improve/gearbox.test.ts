import { describe, it, expect } from 'vitest';
import { gearboxCheck } from '../../../src/engine/improve/checks/gearbox';
import { analyze } from '../../../src/engine/analyze';
import { verify } from '../../../src/engine/improve/verify';
import type { Schematic, Vec3 } from '../../../src/engine/types';

type B = { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> };
const sch = (blocks: B[]): Schematic => ({
  size: [16, 8, 8],
  blocks: blocks.map((b) => ({ pos: b.pos, id: b.id, props: b.props ?? {}, ...(b.nbt ? { nbt: b.nbt } : {}) })),
});
const shaft = (pos: Vec3, axis: string): B => ({ pos, id: 'create:shaft', props: { axis } });
const gearbox = (pos: Vec3, axis = 'y'): B => ({ pos, id: 'create:gearbox', props: { axis } });
const motor = (pos: Vec3, facing: string, rpm: number): B =>
  ({ pos, id: 'create:creative_motor', props: { facing }, nbt: { ScrollValue: rpm } });
const press = (pos: Vec3): B => ({ pos, id: 'create:mechanical_press', props: { horizontal_facing: 'east' } });
const belt = (pos: Vec3, facing: string): B => ({
  pos, id: 'create:belt', props: { horizontal_facing: facing, slope: 'horizontal', part: 'pulley', casing: 'false' },
  nbt: { Controller: [...pos], IsController: 1, Length: 1, Index: 0 },
});

const check = (blocks: B[]) => { const sc = sch(blocks); return { sc, c: gearboxCheck(sc, analyze(sc)) }; };

describe('gearboxCheck', () => {
  it('two opposite faces gives one candidate', () => {
    const { c } = check([motor([0, 0, 0], 'east', 16), gearbox([1, 0, 0]), shaft([2, 0, 0], 'x'), press([3, 0, 0])]);
    expect(c).toHaveLength(1);
    expect(c[0].key).toBe('gearbox:1,0,0');
    expect(c[0].title).toBe('Replace gearbox at 1, 0, 0 with an andesite-encased shaft');
    expect(c[0].edits).toEqual([{ kind: 'set-block', pos: [1, 0, 0], id: 'create:andesite_encased_shaft', props: { axis: 'x' }, keepNbt: false }]);
  });

  it('three faces gives none', () => {
    const { c } = check([motor([0, 0, 0], 'east', 16), gearbox([1, 0, 0], 'z'), shaft([2, 0, 0], 'x'), shaft([1, 1, 0], 'y')]);
    expect(c).toEqual([]);
  });

  it('two perpendicular faces gives none', () => {
    const { c } = check([motor([0, 0, 0], 'east', 16), gearbox([1, 0, 0]), shaft([1, 0, 1], 'z')]);
    expect(c).toEqual([]);
  });

  it('feeding a press passes verify', () => {
    const { sc, c } = check([motor([0, 0, 0], 'east', 16), gearbox([1, 0, 0]), shaft([2, 0, 0], 'x'), press([3, 0, 0])]);
    expect(verify(sc, analyze(sc), c[0].edits, undefined, c[0].opts).ok).toBe(true);
  });

  it('feeding a belt fails verify', () => {
    const { sc, c } = check([motor([0, 0, 0], 'east', 16), gearbox([1, 0, 0]), shaft([2, 0, 0], 'x'), belt([3, 0, 0], 'south')]);
    expect(c).toHaveLength(1);
    expect(verify(sc, analyze(sc), c[0].edits, undefined, c[0].opts).reasons).toEqual(['reverses create:belt']);
  });
});
