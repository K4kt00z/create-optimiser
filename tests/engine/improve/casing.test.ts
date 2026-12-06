import { describe, it, expect } from 'vitest';
import { casingCheck } from '../../../src/engine/improve/checks/casing';
import { analyze } from '../../../src/engine/analyze';
import type { Schematic, Vec3 } from '../../../src/engine/types';

const s = (blocks: { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> }[]): Schematic => ({
  size: [8, 4, 4],
  blocks: blocks.map((b) => ({ pos: b.pos, id: b.id, props: b.props ?? {}, ...(b.nbt ? { nbt: b.nbt } : {}) })),
});

describe('casingCheck', () => {
  it('groups by id and counts', () => {
    const sc = s([
      { pos: [0, 0, 0], id: 'create:brass_encased_shaft', props: { axis: 'x' } },
      { pos: [1, 0, 0], id: 'create:brass_encased_shaft', props: { axis: 'x' } },
      { pos: [2, 0, 0], id: 'create:brass_encased_large_cogwheel', props: { axis: 'x' } },
      { pos: [3, 0, 0], id: 'create:shaft', props: { axis: 'x' } },
    ]);
    const c = casingCheck(sc, analyze(sc));
    expect(c.map((x) => x.title)).toEqual([
      'Swap 2 brass-encased shafts for andesite-encased',
      'Swap 1 brass-encased large cogwheel for andesite-encased',
    ]);
    expect(c[0].key).toBe('casing:create:brass_encased_shaft');
    expect(c[0].blocks).toEqual([[0, 0, 0], [1, 0, 0]]);
    expect(c[0].detail).toBe('Same behaviour, cheaper casing.');
  });

  it('preserves props and nbt', () => {
    const sc = s([{ pos: [0, 0, 0], id: 'create:brass_encased_cogwheel', props: { axis: 'z', top_shaft: 'true' } }]);
    expect(casingCheck(sc, analyze(sc))[0].edits).toEqual([
      { kind: 'set-block', pos: [0, 0, 0], id: 'create:andesite_encased_cogwheel', props: { axis: 'z', top_shaft: 'true' }, keepNbt: true },
    ]);
  });
});
