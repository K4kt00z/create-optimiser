import { describe, it, expect } from 'vitest';
import { gearboxCheck } from '../../../src/engine/improve/checks/gearbox';
import { analyze } from '../../../src/engine/analyze';
import { verify } from '../../../src/engine/improve/verify';
import type { Schematic, Vec3 } from '../../../src/engine/types';

type B = { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> };
/** everything on z = 1, so a gearbox's side faces stay inside the structure */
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
    const { c } = check([motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1]), shaft([2, 0, 1], 'x'), press([3, 0, 1])]);
    expect(c).toHaveLength(1);
    expect(c[0].key).toBe('gearbox:1,0,1');
    expect(c[0].title).toBe('Replace gearbox at 1, 0, 1 with an andesite-encased shaft');
    expect(c[0].edits).toEqual([{ kind: 'set-block', pos: [1, 0, 1], id: 'create:andesite_encased_shaft', props: { axis: 'x' }, keepNbt: false }]);
  });

  it('three faces gives none', () => {
    const { c } = check([motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1], 'z'), shaft([2, 0, 1], 'x'), shaft([1, 1, 1], 'y')]);
    expect(c).toEqual([]);
  });

  it('two perpendicular faces gives none', () => {
    const { c } = check([motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1]), shaft([1, 0, 2], 'z')]);
    expect(c).toEqual([]);
  });

  it('feeding a press passes verify', () => {
    const { sc, c } = check([motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1]), shaft([2, 0, 1], 'x'), press([3, 0, 1])]);
    expect(verify(sc, analyze(sc), c[0].edits, undefined, c[0].opts).ok).toBe(true);
  });

  it('feeding a belt fails verify', () => {
    const { sc, c } = check([motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1]), shaft([2, 0, 1], 'x'), belt([3, 0, 1], 'south')]);
    expect(c).toHaveLength(1);
    expect(verify(sc, analyze(sc), c[0].edits, undefined, c[0].opts).reasons).toEqual(['reverses create:belt']);
  });

  describe('refuses when the analysis cannot see everything the swap affects', () => {
    const at = (size: Vec3, blocks: B[]) => { const sc: Schematic = { ...sch(blocks), size }; return gearboxCheck(sc, analyze(sc)); };

    it('unpowered (power comes from outside): shaft → gearbox → shaft → belt gives none', () => {
      // x 1..4 in a 6-wide structure: nothing leaves it, only the missing source refuses
      expect(at([6, 1, 3], [shaft([1, 0, 1], 'x'), gearbox([2, 0, 1]), shaft([3, 0, 1], 'x'), belt([4, 0, 1], 'south')])).toEqual([]);
    });

    it('unpowered: shaft → gearbox → shaft → encased fan gives none', () => {
      const fan: B = { pos: [4, 0, 1], id: 'create:encased_fan', props: { facing: 'east' } };
      expect(at([6, 1, 3], [shaft([1, 0, 1], 'x'), gearbox([2, 0, 1]), shaft([3, 0, 1], 'x'), fan])).toEqual([]);
    });

    it('a sequenced gearshift downstream gives none', () => {
      const seq: B = { pos: [3, 0, 1], id: 'create:sequenced_gearshift', props: { horizontal_axis: 'x', vertical: 'false' } };
      expect(check([motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1]), shaft([2, 0, 1], 'x'), seq]).c).toEqual([]);
    });

    it('a gantry shaft downstream gives none', () => {
      const gantry: B = { pos: [3, 0, 1], id: 'create:gantry_shaft', props: { facing: 'east', part: 'single', powered: 'false' } };
      expect(check([motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1]), shaft([2, 0, 1], 'x'), gantry]).c).toEqual([]);
    });

    it('an addon block downstream gives none', () => {
      const alt: B = { pos: [3, 0, 1], id: 'createaddition:alternator', props: { facing: 'west' } };
      expect(check([motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1]), shaft([2, 0, 1], 'x'), alt]).c).toEqual([]);
    });

    it('an addon block on a side face of the gearbox gives none', () => {
      const alt: B = { pos: [1, 0, 2], id: 'createaddition:alternator', props: { facing: 'north' } };
      expect(check([motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1]), shaft([2, 0, 1], 'x'), press([3, 0, 1]), alt]).c).toEqual([]);
    });

    it('a shaft face leaving the structure gives none', () => {
      expect(at([4, 1, 3], [motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1]), shaft([2, 0, 1], 'x'), shaft([3, 0, 1], 'x')])).toEqual([]);
    });

    it('a source with 0 rpm gives none', () => {
      expect(check([motor([0, 0, 1], 'east', 0), gearbox([1, 0, 1]), shaft([2, 0, 1], 'x'), press([3, 0, 1])]).c).toEqual([]);
    });

    it('a decorative minecraft block next to the line does not block it', () => {
      const stone: B = { pos: [1, 0, 2], id: 'minecraft:stone' };
      expect(check([motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1]), shaft([2, 0, 1], 'x'), press([3, 0, 1]), stone]).c).toHaveLength(1);
    });
  });
});
