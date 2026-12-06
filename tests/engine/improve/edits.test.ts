import { describe, it, expect } from 'vitest';
import { applyEdits } from '../../../src/engine/improve/edits';
import type { Schematic } from '../../../src/engine/types';

const make = (): Schematic => ({
  size: [4, 2, 3],
  blocks: [
    { pos: [1, 0, 1], id: 'create:shaft', props: { axis: 'x' } },
    { pos: [2, 0, 1], id: 'create:encased_fan', props: { facing: 'east' }, nbt: { Speed: 16, id: 'create:encased_fan' } },
    { pos: [3, 1, 2], id: 'create:creative_motor', props: { facing: 'west' }, nbt: { ScrollValue: 16 } },
  ],
  entities: [{ pos: [1.5, 0, 1.5], blockPos: [1, 0, 1] }],
});

describe('applyEdits', () => {
  it('set-block replaces id and props, keeps nbt when keepNbt', () => {
    const out = applyEdits(make(), [
      { kind: 'set-block', pos: [2, 0, 1], id: 'create:brass_encased_shaft', props: { axis: 'x' }, keepNbt: true },
      { kind: 'set-block', pos: [3, 1, 2], id: 'create:shaft', props: { axis: 'x' }, keepNbt: false },
    ]);
    expect(out.blocks[1]).toEqual({
      pos: [2, 0, 1], id: 'create:brass_encased_shaft', props: { axis: 'x' }, nbt: { Speed: 16, id: 'create:encased_fan' },
    });
    expect(out.blocks[2]).toEqual({ pos: [3, 1, 2], id: 'create:shaft', props: { axis: 'x' } });
  });

  it('remove-block drops the block', () => {
    const out = applyEdits(make(), [{ kind: 'remove-block', pos: [1, 0, 1] }]);
    expect(out.blocks.map((b) => b.id)).toEqual(['create:encased_fan', 'create:creative_motor']);
  });

  it('set-nbt-int sets the tag', () => {
    const out = applyEdits(make(), [
      { kind: 'set-nbt-int', pos: [3, 1, 2], tag: 'ScrollValue', value: 64 },
      { kind: 'set-nbt-int', pos: [1, 0, 1], tag: 'Foo', value: 3 },
    ]);
    expect(out.blocks[2].nbt).toEqual({ ScrollValue: 64 });
    expect(out.blocks[0].nbt).toEqual({ Foo: 3 });
  });

  it('trim shifts every pos and sets size', () => {
    const out = applyEdits(make(), [{ kind: 'trim', offset: [1, 0, 1], size: [3, 2, 2] }]);
    expect(out.size).toEqual([3, 2, 2]);
    expect(out.blocks.map((b) => b.pos)).toEqual([[0, 0, 0], [1, 0, 0], [2, 1, 1]]);
    expect(out.entities).toEqual([{ pos: [0.5, 0, 0.5], blockPos: [0, 0, 0] }]);
  });

  it('applies edits in order', () => {
    const out = applyEdits(make(), [
      { kind: 'trim', offset: [1, 0, 1], size: [3, 2, 2] },
      { kind: 'remove-block', pos: [0, 0, 0] },
    ]);
    expect(out.blocks.map((b) => b.id)).toEqual(['create:encased_fan', 'create:creative_motor']);
  });

  it('does not mutate input', () => {
    const s = make();
    const before = structuredClone(s);
    applyEdits(s, [
      { kind: 'set-block', pos: [2, 0, 1], id: 'create:shaft', props: { axis: 'z' }, keepNbt: true },
      { kind: 'set-nbt-int', pos: [2, 0, 1], tag: 'Speed', value: 1 },
      { kind: 'remove-block', pos: [1, 0, 1] },
      { kind: 'trim', offset: [1, 0, 1], size: [3, 2, 2] },
    ]);
    expect(s).toEqual(before);
  });

  it('missing target throws', () => {
    expect(() => applyEdits(make(), [{ kind: 'remove-block', pos: [0, 0, 0] }])).toThrow('edit target missing at 0,0,0');
    expect(() => applyEdits(make(), [{ kind: 'set-nbt-int', pos: [0, 1, 0], tag: 'X', value: 1 }])).toThrow(
      'edit target missing at 0,1,0',
    );
    expect(() =>
      applyEdits(make(), [{ kind: 'set-block', pos: [9, 9, 9], id: 'a:b', props: {}, keepNbt: false }]),
    ).toThrow('edit target missing at 9,9,9');
  });

  it('trim that cuts through a real block throws', () => {
    expect(() => applyEdits(make(), [{ kind: 'trim', offset: [1, 0, 1], size: [2, 2, 2] }])).toThrow(
      'trim would drop block at 3,1,2',
    );
  });

  it('trim that leaves an entity outside throws', () => {
    const s = make();
    s.entities = [{ pos: [0.5, 0, 0.5], blockPos: [0, 0, 0] }];
    expect(() => applyEdits(s, [{ kind: 'trim', offset: [1, 0, 1], size: [3, 2, 2] }])).toThrow(
      'trim would move entity outside the structure',
    );
  });

  it('set-block to air throws', () => {
    expect(() =>
      applyEdits(make(), [{ kind: 'set-block', pos: [1, 0, 1], id: 'minecraft:air', props: {}, keepNbt: false }]),
    ).toThrow('use remove-block to remove a block');
  });

  it('finds targets after earlier removals shifted the list', () => {
    const out = applyEdits(make(), [
      { kind: 'remove-block', pos: [1, 0, 1] },
      { kind: 'remove-block', pos: [2, 0, 1] },
      { kind: 'set-nbt-int', pos: [3, 1, 2], tag: 'ScrollValue', value: 8 },
    ]);
    expect(out.blocks).toEqual([{ pos: [3, 1, 2], id: 'create:creative_motor', props: { facing: 'west' }, nbt: { ScrollValue: 8 } }]);
  });

  it('many edits (indexed lookup): removals, duplicates and later edits agree with the scan path', () => {
    const blocks: Schematic['blocks'] = [];
    for (let x = 0; x < 30; x++) blocks.push({ pos: [x, 0, 0], id: 'create:shaft', props: { axis: 'x' } });
    blocks.push({ pos: [5, 0, 0], id: 'create:cogwheel', props: { axis: 'x' } }); // duplicate position, second entry
    const s: Schematic = { size: [30, 1, 1], blocks };
    const before = structuredClone(s);
    const edits: Parameters<typeof applyEdits>[1] = [];
    for (let x = 10; x < 30; x++) edits.push({ kind: 'remove-block', pos: [x, 0, 0] });
    edits.push({ kind: 'remove-block', pos: [5, 0, 0] }); // first entry at 5,0,0
    edits.push({ kind: 'set-block', pos: [5, 0, 0], id: 'create:large_cogwheel', props: { axis: 'x' }, keepNbt: false }); // the duplicate
    edits.push({ kind: 'set-nbt-int', pos: [0, 0, 0], tag: 'X', value: 3 });
    expect(edits.length).toBeGreaterThan(16);
    const out = applyEdits(s, edits);
    expect(out.blocks.map((b) => `${b.pos[0]}:${b.id}`)).toEqual([
      '0:create:shaft', '1:create:shaft', '2:create:shaft', '3:create:shaft', '4:create:shaft', '6:create:shaft',
      '7:create:shaft', '8:create:shaft', '9:create:shaft', '5:create:large_cogwheel',
    ]);
    expect(out.blocks[0].nbt).toEqual({ X: 3 });
    expect(() => applyEdits(s, [...edits, { kind: 'remove-block', pos: [20, 0, 0] }])).toThrow('edit target missing at 20,0,0');
    expect(s).toEqual(before);
  });

  it('untouched blocks are shared with the input, edited ones are new objects', () => {
    const s = make();
    const out = applyEdits(s, [{ kind: 'set-nbt-int', pos: [3, 1, 2], tag: 'ScrollValue', value: 8 }]);
    expect(out.blocks[0]).toBe(s.blocks[0]);
    expect(out.blocks[2]).not.toBe(s.blocks[2]);
    expect(s.blocks[2].nbt).toEqual({ ScrollValue: 16 });
  });
});
