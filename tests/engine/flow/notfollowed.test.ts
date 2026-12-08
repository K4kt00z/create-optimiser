import { describe, it, expect } from 'vitest';
import { at, belt, consistent, flow, hasEdge, motor, sch } from './helpers';

/** Belt x=1..3 at y=1, z=1; v1 rpm -64 on an east belt → items travel east, the end hands on to (4,1,1). */
const line = () => [...belt([1, 1, 1], 3, 'east'), motor([1, 1, 0], 'south', -64)];

describe('not-followed blocks', () => {
  it('a belt fed only by a mechanical drill at its start → feeds entry', () => {
    const g = flow(sch([...line(), { pos: [0, 1, 1], id: 'create:mechanical_drill', props: { facing: 'east' } }]));
    consistent(g);
    expect(g.feeds).toEqual([{ node: at(g, [1, 1, 1]).id, pos: [0, 1, 1], id: 'create:mechanical_drill' }]);
  });

  it('an unknown addon block at a belt start → feeds entry', () => {
    const g = flow(sch([...line(), { pos: [0, 1, 1], id: 'othermod:widget' }]));
    expect(g.feeds).toEqual([{ node: at(g, [1, 1, 1]).id, pos: [0, 1, 1], id: 'othermod:widget' }]);
  });

  it('a deployer over the LAST belt segment: the belt continues into it and the block at the belt end is fed by it', () => {
    const g = flow(sch([...line(), { pos: [3, 3, 1], id: 'create:deployer', props: { facing: 'down' } }, { pos: [4, 1, 1], id: 'create:depot' }]));
    consistent(g);
    const b = at(g, [3, 1, 1]);
    const d = at(g, [4, 1, 1]);
    expect(g.continues).toEqual([{ node: b.id, pos: [3, 3, 1], id: 'create:deployer' }]);
    expect(g.feeds).toEqual([{ node: d.id, pos: [3, 3, 1], id: 'create:deployer' }]);
    expect(hasEdge(g, b, d)).toBe(false);
  });

  it('a spout over the last segment of a belt ending in the air: the ejected items are fed by it', () => {
    const g = flow(sch([...line(), { pos: [3, 3, 1], id: 'create:spout' }]));
    expect(g.feeds).toHaveLength(1);
    const n = g.nodes[g.feeds[0].node];
    expect(n.kind).toBe('outside');
    expect(g.feeds[0].id).toBe('create:spout');
  });

  it('a funnel attached to stone (no inventory): no continues/feeds, reason "no inventory"', () => {
    const g = flow(sch([
      { pos: [1, 1, 1], id: 'minecraft:stone' },
      { pos: [2, 1, 1], id: 'create:andesite_funnel', props: { facing: 'east', extracting: 'false', powered: 'false' } },
    ]));
    const f = at(g, [2, 1, 1]);
    expect(g.continues).toEqual([]);
    expect(g.feeds).toEqual([]);
    expect(f.reason).toBe('no inventory');
  });

  it('an extracting funnel on stone: nothing feeds it, reason "no inventory"', () => {
    const g = flow(sch([
      { pos: [1, 1, 1], id: 'minecraft:stone' },
      { pos: [2, 1, 1], id: 'create:andesite_funnel', props: { facing: 'east', extracting: 'true', powered: 'false' } },
    ]));
    expect(g.feeds).toEqual([]);
    expect(at(g, [2, 1, 1]).reason).toBe('no inventory');
  });

  it('[fix1] block-entity NBT alone is not an inventory: funnels on a gearbox, a cogwheel or a sign → "no inventory"', () => {
    for (const [id, extracting] of [['create:gearbox', 'false'], ['create:cogwheel', 'false'], ['minecraft:oak_sign', 'true'], ['minecraft:lectern', 'false']]) {
      const g = flow(sch([
        { pos: [1, 1, 1], id, props: id === 'create:cogwheel' ? { axis: 'y' } : {}, nbt: { Speed: 0 } },
        { pos: [2, 1, 1], id: 'create:andesite_funnel', props: { facing: 'east', extracting, powered: 'false' } },
      ]));
      expect(g.continues, id).toEqual([]);
      expect(g.feeds, id).toEqual([]);
      expect(at(g, [2, 1, 1]).reason, id).toBe('no inventory');
    }
  });

  it('[fix1] known unmodelled inventories still continue (furnace, shulker box, toolbox, crafter)', () => {
    for (const id of ['minecraft:blast_furnace', 'minecraft:red_shulker_box', 'create:black_toolbox', 'minecraft:crafter']) {
      const g = flow(sch([
        { pos: [1, 1, 1], id },
        { pos: [2, 1, 1], id: 'create:andesite_funnel', props: { facing: 'east', extracting: 'false', powered: 'false' } },
      ]));
      expect(g.continues, id).toEqual([{ node: at(g, [2, 1, 1]).id, pos: [1, 1, 1], id }]);
    }
  });

  it('[fix1] an unknown addon block with NBT stays not followed (continues)', () => {
    const g = flow(sch([
      { pos: [1, 1, 1], id: 'othermod:crate', nbt: { Items: [] } },
      { pos: [2, 1, 1], id: 'create:andesite_funnel', props: { facing: 'east', extracting: 'false', powered: 'false' } },
    ]));
    expect(g.continues).toEqual([{ node: at(g, [2, 1, 1]).id, pos: [1, 1, 1], id: 'othermod:crate' }]);
  });
});
