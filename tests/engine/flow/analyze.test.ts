import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyze } from '../../../src/engine/analyze';
import { analyzeFlow, roundRate, type FlowReport } from '../../../src/engine/flow/analyze';
import { parseSchematic } from '../../../src/engine/nbt/parse';
import { posKey, type BlockInstance, type Schematic, type Vec3 } from '../../../src/engine/types';
import { fixtures, FIXTURE_DIR } from '../../fixtures-src/fixtures';
import { belt, motor, sch, type B } from './helpers';
import { blockRateTexts, flowHeadline, partialTexts } from '../../../src/ui/flowText';

const load = (name: string) => parseSchematic(new Uint8Array(readFileSync(resolve(FIXTURE_DIR, `${name}.nbt`))));
const run = (s: Schematic): FlowReport => analyzeFlow(s, analyze(s));
const rateAt = (r: FlowReport, p: Vec3) => r.blockRates.filter((x) => posKey(x.pos) === posKey(p));

describe('analyzeFlow: fixtures', () => {
  for (const f of fixtures.filter((x) => x.expected.flow)) {
    it(f.name, async () => {
      const s = await load(f.name);
      expect(s.blocks).toHaveLength(f.spec.blocks.length); // fixture file is current
      const r = run(s);
      const want = f.expected.flow!.lines;
      expect(r.lines).toHaveLength(want.length);
      want.forEach((w, i) => {
        const l = r.lines[i];
        expect(l.atMost).toBe(w.atMost);
        if (w.limitedBy) expect(l.limitedByBlocks?.map((b) => ({ id: b.id, pos: b.pos }))).toEqual(w.limitedBy);
        if (w.share !== undefined) expect(l.limitedBy?.share).toEqual({ of: w.share });
        else expect(l.limitedBy?.share).toBeUndefined();
        if (w.assumed !== undefined) expect(l.assumed).toBe(w.assumed);
        if (w.partial) expect(l.partial.map((p) => ({ kind: p.kind, id: p.id }))).toEqual(w.partial);
        if (w.path) expect(l.path.map((p) => p.id)).toEqual(w.path);
      });
    });
  }
});

describe('analyzeFlow: final review probes', () => {
  const chest = (pos: Vec3): B => ({ pos, id: 'minecraft:chest', props: { facing: 'north', type: 'single' } });
  const bf = (pos: Vec3, facing: string, brass = false, shape = 'retracted'): B => ({
    pos, id: brass ? 'create:brass_belt_funnel' : 'create:andesite_belt_funnel', props: { horizontal_facing: facing, shape, powered: 'false' },
  });
  const press = (pos: Vec3, facing = 'north'): B => ({ pos, id: 'create:mechanical_press', props: { horizontal_facing: facing } });
  /** chest → brass belt funnel → belt east → cross tunnel at (3,1,3) with free side belts → press 38.71 on the main belt */
  const crossTunnel = (id: string, nbt?: Record<string, unknown>): B[] => [
    ...belt([1, 0, 3], 6, 'east'), motor([1, 0, 2], 'south', -64),
    chest([0, 1, 3]), bf([1, 1, 3], 'east', true),
    { pos: [3, 1, 3], id, props: { horizontal_axis: 'x', shape: 'cross' }, nbt },
    press([5, 2, 3]), motor([5, 2, 2], 'south', 64),
    ...belt([3, 0, 4], 4, 'south'), motor([2, 0, 4], 'east', 64),
    ...belt([3, 0, 2], 3, 'north'), motor([2, 0, 2], 'east', -64),
  ];

  it('andesite tunnel: 1 item per side per stack, the rest forward → limited by the press at 38.71 × 64/62', () => {
    const l = run(sch(crossTunnel('create:andesite_tunnel'), [8, 4, 8])).lines[0];
    expect(l.atMost).toBe(roundRate((1200 / 31) * 64 / 62));
    expect(l.atMost).toBeLessThanOrEqual(39.96);
    expect(l.limitedByBlocks?.map((b) => b.id)).toEqual(['create:mechanical_press']);
    expect(l.limitedBy?.share).toEqual({ of: 3, part: 62, den: 64 });
    expect(l.assumed).toBe(true);
  });

  it('chest + andesite funnel + a drill above the belt: 150 from followed sources, 10,240 if fed fully', () => {
    const r = run(sch([...belt([1, 0, 1], 5, 'east'), motor([1, 0, 0], 'south', -64), chest([0, 1, 1]), bf([1, 1, 1], 'east'),
      { pos: [3, 1, 1], id: 'create:mechanical_drill', props: { facing: 'down' } }], [8, 3, 3]));
    const l = r.lines[0];
    expect(l.atMost).toBe(10240);
    expect(l.ifFedFully).toBe(true);
    expect(l.followed?.atMost).toBe(150);
    expect(l.followed?.limitedByBlocks?.map((b) => b.id)).toEqual(['create:andesite_belt_funnel']);
    expect(flowHeadline(l)).toBe('At most 150 items/min from followed sources — limited by andesite belt funnel at 1, 1, 1');
    expect(partialTexts(l)).toEqual(['fed by mechanical drill at 3, 1, 1 (not followed) — at most 10,240/min if fed fully']);
    // block rates carry the "if fed fully" bound
    expect(rateAt(r, [2, 0, 1])).toEqual([{ pos: [2, 0, 1], line: 0, itemsPerMin: 10240, ifFedFully: true }]);
    expect(blockRateTexts(r, posKey, posKey([2, 0, 1]))).toEqual(['Items: at most 10,240/min if fed fully (Line 1)']);
  });

  it('a line that dead-ends names where it stops: a depot nothing empties', () => {
    const l = run(sch([chest([1, 2, 1]),
      { pos: [1, 1, 1], id: 'create:brass_funnel', props: { facing: 'down', extracting: 'true', powered: 'false' } },
      { pos: [1, 0, 1], id: 'create:depot' }], [3, 3, 3])).lines[0];
    expect(l.atMost).toBe(0);
    expect(l.limitedByBlocks).toEqual([{ id: 'create:depot', pos: [1, 0, 1], capacity: Infinity, source: 'file', reason: 'leads nowhere' }]);
    expect(flowHeadline(l)).toBe('At most 0 items/min — depot at 1, 0, 1: leads nowhere');
  });

  it('an arm whose only deposit point is a chest (not a valid point) has no valid deposit point', () => {
    const cog = (pos: Vec3): B => ({ pos, id: 'create:cogwheel', props: { axis: 'y' } });
    const l = run(sch([
      chest([1, 2, 1]),
      { pos: [1, 1, 1], id: 'create:brass_funnel', props: { facing: 'down', extracting: 'true', powered: 'false' } },
      { pos: [1, 0, 1], id: 'create:depot' },
      { pos: [3, 0, 2], id: 'create:creative_motor', props: { facing: 'up' }, nbt: { ScrollValue: 8 } }, cog([3, 1, 2]),
      { pos: [2, 1, 2], id: 'create:mechanical_arm', props: { ceiling: 'false' }, nbt: { ScrollValue: 0, InteractionPoints: [
        { Type: 'create:depot', Pos: [-1, -1, -1], Mode: 'TAKE' }, { Type: 'x', Pos: [2, -1, -1], Mode: 'DEPOSIT' }] } },
      chest([4, 0, 1]),
    ], [5, 3, 3])).lines[0];
    expect(l.atMost).toBe(0);
    expect(l.limitedByBlocks?.map((b) => [b.id, b.reason])).toEqual([['create:mechanical_arm', 'no valid deposit point']]);
    expect(flowHeadline(l)).toBe('At most 0 items/min — mechanical arm at 2, 1, 2: no valid deposit point');
  });

  it('a storage between lines shows the source of what limits its supply', () => {
    // chest A → andesite belt funnel (150/min, default config) → belt → chest X → brass belt funnel → belt → chest B
    const r = run(sch([
      ...belt([1, 0, 1], 3, 'east'), motor([1, 0, 0], 'south', -64),
      chest([0, 1, 1]), bf([1, 1, 1], 'east'), bf([3, 1, 1], 'west'), chest([4, 1, 1]),
      bf([5, 1, 1], 'east', true), ...belt([5, 0, 1], 3, 'east'), motor([5, 0, 0], 'south', -64), bf([7, 1, 1], 'west'), chest([8, 1, 1]),
    ], [10, 3, 3]));
    const b = r.lines.find((l) => l.fedFrom)!;
    expect(b.limitedByBlocks).toEqual([{ id: 'minecraft:chest', pos: [4, 1, 1], capacity: 150, source: 'default_config' }]);
  });

  it('brass SPLIT skips a full side (overflow); FORCED_SPLIT waits for it (fixed)', () => {
    // one side belt ends in stone (dead), the other leaves the structure; forward is blocked by stone
    const dead = (mode: number): B[] => [
      ...belt([1, 0, 3], 3, 'east'), motor([1, 0, 2], 'south', -64),
      chest([0, 1, 3]), bf([1, 1, 3], 'east', true),
      { pos: [3, 1, 3], id: 'create:brass_tunnel', props: { horizontal_axis: 'x', shape: 'cross' }, nbt: { ScrollValue: mode } },
      { pos: [4, 0, 3], id: 'minecraft:stone' },
      ...belt([3, 0, 4], 3, 'south'), motor([2, 0, 4], 'east', 64), { pos: [3, 0, 7], id: 'minecraft:stone' },
      ...belt([3, 0, 2], 3, 'north'), motor([2, 0, 2], 'east', -64),
    ];
    expect(run(sch(dead(0), [8, 4, 8])).lines[0].atMost).toBe(7680); // SPLIT: the brass tunnel's own rate
    expect(run(sch(dead(1), [8, 4, 8])).lines[0].atMost).toBe(0); // FORCED_SPLIT
  });
});

describe('analyzeFlow: report details', () => {
  it('flow_press_line: limiting block with capacity and source, block rates along the line, rounded', async () => {
    const r = run(await load('flow_press_line'));
    const l = r.lines[0];
    expect(l.limitedBy?.combined).toBe(38.71);
    expect(l.limitedByBlocks).toEqual([{ id: 'create:mechanical_press', pos: [3, 2, 1], capacity: 38.71, source: 'assumed' }]);
    expect(l.otherLimits.map((o) => o.combined)).toEqual([150, 10240, 10240]);
    expect(l.otherLimits.map((o) => o.blocks)).toEqual([
      [{ id: 'create:andesite_belt_funnel', pos: [1, 1, 1] }], [{ id: 'create:belt', pos: [1, 0, 1] }], [{ id: 'create:belt', pos: [4, 0, 1] }],
    ]);
    expect(l.path.map((p) => p.kind)).toEqual(['storage', 'funnel', 'belt', 'machine', 'belt', 'funnel', 'storage']);
    expect(l.path[0]).toEqual({ kind: 'storage', id: 'minecraft:chest', pos: [0, 1, 1] });
    // every belt segment of both ranges, the press, both funnels and both storages carry 38.71
    for (let x = 1; x <= 5; x++) expect(rateAt(r, [x, 0, 1])).toEqual([{ pos: [x, 0, 1], line: 0, itemsPerMin: 38.71 }]);
    expect(rateAt(r, [3, 2, 1])).toEqual([{ pos: [3, 2, 1], line: 0, itemsPerMin: 38.71 }]);
    expect(rateAt(r, [6, 1, 1])[0].itemsPerMin).toBe(38.71);
    expect(r.blockRates).toHaveLength(10); // chest, funnel, 3 + 2 belt segments, press, funnel, vault
    expect(r.warnings).toEqual([]);
  });

  it('flow_press_line: one direction arrow per belt range, at its middle segment (rounded back), pointing where items travel', async () => {
    const r = run(await load('flow_press_line'));
    // not on a range's last segment where a funnel or tunnel may sit above (unless the range is one segment)
    expect(r.arrows).toEqual([{ pos: [2, 0, 1], dir: 'east', line: 0 }, { pos: [4, 0, 1], dir: 'east', line: 0 }]);
  });

  it('flow_funnel_vault: the 2-block vault gets a rate on both blocks', async () => {
    const r = run(await load('flow_funnel_vault'));
    expect(rateAt(r, [5, 1, 1])[0].itemsPerMin).toBe(2400);
    expect(rateAt(r, [6, 1, 1])[0].itemsPerMin).toBe(2400);
  });

  it('flow_tunnel_split: each branch carries one equal share', async () => {
    const r = run(await load('flow_tunnel_split'));
    const l = r.lines[0];
    expect(l.limitedBy).toMatchObject({ combined: 77.42, share: { of: 2 } });
    expect(rateAt(r, [3, 1, 3])[0].itemsPerMin).toBe(77.42);
    expect(rateAt(r, [3, 2, 1])[0].itemsPerMin).toBe(38.71);
    expect(rateAt(r, [3, 2, 5])[0].itemsPerMin).toBe(38.71);
    // the outside nodes are not blocks of the schematic
    expect(r.blockRates.some((b) => b.pos[2] < 0 || b.pos[2] >= 8)).toBe(false);
    expect(l.path[l.path.length - 1].kind).toBe('outside');
  });

  it('flow_unsupported_end: a not-followed end is a partial marker with its position', async () => {
    const l = run(await load('flow_unsupported_end')).lines[0];
    expect(l.partial).toEqual([{ kind: 'continues', pos: [4, 0, 1], id: 'create:weighted_ejector' }]);
  });

  it('a storage chain: the second line is fed from the first, both paths show the chest', () => {
    // chest A → andesite belt funnel → belt → pulling funnel → chest X → andesite belt funnel → belt → press → funnel → vault
    const s = sch([
      ...belt([1, 1, 1], 3, 'east'), motor([1, 1, 0], 'south', -64),
      { pos: [0, 2, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      { pos: [1, 2, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'false' } },
      { pos: [3, 2, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'west', shape: 'retracted', powered: 'false' } },
      { pos: [4, 2, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      ...belt([5, 1, 1], 4, 'east'), motor([5, 1, 0], 'south', -64),
      { pos: [5, 2, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'false' } },
      { pos: [7, 3, 1], id: 'create:mechanical_press', props: { horizontal_facing: 'north' } }, motor([7, 3, 0], 'south', 64),
      { pos: [8, 2, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'west', shape: 'retracted', powered: 'false' } },
      { pos: [9, 2, 1], id: 'create:item_vault', props: { axis: 'x' } },
    ], [10, 5, 3]);
    const r = run(s);
    expect(r.lines).toHaveLength(2);
    const [a, b] = r.lines;
    expect(a.atMost).toBe(150);
    expect(a.path.map((p) => p.id)).toEqual(['minecraft:chest', 'create:andesite_belt_funnel', 'create:belt', 'create:andesite_belt_funnel', 'minecraft:chest']);
    expect(a.path[4].pos).toEqual([4, 2, 1]);
    expect(b.atMost).toBe(38.71);
    expect(b.fedFrom).toEqual({ storage: [4, 2, 1], line: 0, lines: [0], atMost: 150 });
    expect(b.path[0]).toEqual({ kind: 'storage', id: 'minecraft:chest', pos: [4, 2, 1] });
    // the chest between the lines is in neither line's block rates
    expect(rateAt(r, [4, 2, 1])).toEqual([]);
  });

  it('a funnel on a creative crate is an entry: fed fully, limited by the funnel', () => {
    const s = sch([
      ...belt([1, 1, 1], 3, 'east'), motor([1, 1, 0], 'south', -64),
      { pos: [0, 2, 1], id: 'create:creative_crate' },
      { pos: [1, 2, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'false' } },
    ], [5, 4, 3]);
    const l = run(s).lines[0];
    expect(l.atMost).toBe(150);
    expect(l.ifFedFully).toBe(true);
    expect(l.partial).toEqual([{ kind: 'fed_by', pos: [0, 2, 1], id: 'create:creative_crate' }]);
    expect(l.limitedByBlocks?.map((b) => b.id)).toEqual(['create:andesite_belt_funnel']);
  });

  it('a loop line has a path (cycle broken at its lowest node) and no rates', () => {
    // four belts in a square, each ending onto the next one's start; a chest + pushing belt funnel loads the first
    const s = sch([
      ...belt([1, 1, 1], 3, 'east'), motor([1, 1, 0], 'south', -64),
      ...belt([4, 1, 1], 3, 'south'), motor([5, 1, 1], 'west', -64),
      ...belt([4, 1, 4], 3, 'west'), motor([4, 1, 5], 'north', -64),
      ...belt([1, 1, 4], 3, 'north'), motor([0, 1, 4], 'east', -64),
      { pos: [2, 2, 0], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      { pos: [2, 2, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'south', shape: 'pushing', powered: 'false' } },
    ], [6, 4, 6]);
    const r = run(s);
    expect(r.lines).toHaveLength(1);
    const l = r.lines[0];
    expect(l.atMost).toBeNull();
    expect(l.partial).toEqual([{ kind: 'loop', pos: [1, 1, 1], id: 'create:belt' }]);
    expect(l.path.map((p) => p.pos)).toEqual([[2, 2, 0], [2, 2, 1], [1, 1, 1], [4, 1, 1], [4, 1, 4], [1, 1, 4]]);
    expect(r.blockRates).toEqual([]);
  });
});

/** flow_tunnel_split's blocks, changed by `edit` (return undefined to drop a block). */
const tunnelSplit = (edit: (b: B) => B | undefined, extra: B[] = [], size?: Vec3): Schematic => {
  const f = fixtures.find((x) => x.name === 'flow_tunnel_split')!;
  const blocks = f.spec.blocks.map((b) => edit({ ...b, pos: b.pos as Vec3 })).filter((b): b is B => b !== undefined);
  return sch([...blocks, ...extra], size ?? (f.spec.size as Vec3));
};
const isPress = (b: B) => b.id === 'create:mechanical_press';

describe('analyzeFlow: fix round 1', () => {
  it('[I1] overflow split: both branches are on the path with an at-most rate, whatever one solution chose', () => {
    // brass tunnel RANDOMIZE (overflow); andesite funnel 150/min; no presses: either side belt alone could take it all
    const s = tunnelSplit((b) => {
      if (isPress(b)) return undefined;
      if (b.id === 'create:brass_tunnel') return { ...b, nbt: { ScrollValue: 5 } };
      if (b.id === 'create:brass_belt_funnel') return { ...b, id: 'create:andesite_belt_funnel' };
      return b;
    });
    const r = run(s);
    const l = r.lines[0];
    expect(l.atMost).toBe(150);
    const belts = l.path.filter((p) => p.kind === 'belt').map((p) => p.pos);
    expect(belts).toContainEqual([3, 0, 4]);
    expect(belts).toContainEqual([3, 0, 2]);
    for (const p of [[3, 0, 4], [3, 0, 7], [3, 0, 2], [3, 0, 0]] as Vec3[]) expect(rateAt(r, p)[0].itemsPerMin).toBe(150);
    expect(l.path.filter((p) => p.kind === 'outside')).toHaveLength(2);
  });

  it('[I1] two-entry merge: both entries are on the path and get an at-most rate', () => {
    // two chests with pushing belt funnels on segments 0 and 2 of one belt; a press at 64 RPM on segment 4
    const s = sch([
      ...belt([0, 1, 1], 7, 'east'), motor([0, 1, 0], 'south', -64),
      { pos: [0, 2, 2], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      { pos: [0, 2, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'north', shape: 'pushing', powered: 'false' } },
      { pos: [2, 2, 2], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      { pos: [2, 2, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'north', shape: 'pushing', powered: 'false' } },
      { pos: [4, 3, 1], id: 'create:mechanical_press', props: { horizontal_facing: 'north' } }, motor([4, 3, 0], 'south', 64),
    ], [7, 5, 3]);
    const r = run(s);
    expect(r.lines).toHaveLength(1);
    const l = r.lines[0];
    expect(l.atMost).toBe(38.71);
    expect(l.path.filter((p) => p.id === 'minecraft:chest').map((p) => p.pos)).toEqual([[0, 2, 2], [2, 2, 2]]);
    for (const p of [[0, 2, 1], [2, 2, 1], [0, 2, 2], [2, 2, 2]] as Vec3[]) expect(rateAt(r, p)[0].itemsPerMin).toBe(38.71);
  });

  it('[I2] a storage-fed limit inherits the assumptions of its supply', () => {
    // A: chest → andesite funnel → belt → press (assumed, 38.71) → pulling funnel → chest X;
    // B: chest X → brass belt funnel (9600) → belt → out of the structure: limited by X's supply
    const s = sch([
      ...belt([1, 1, 1], 5, 'east'), motor([1, 1, 0], 'south', -64),
      { pos: [0, 2, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      { pos: [1, 2, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'false' } },
      { pos: [3, 3, 1], id: 'create:mechanical_press', props: { horizontal_facing: 'north' } }, motor([3, 3, 0], 'south', 64),
      { pos: [5, 2, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'west', shape: 'retracted', powered: 'false' } },
      { pos: [6, 2, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      ...belt([7, 1, 1], 3, 'east'), motor([7, 1, 0], 'south', -64),
      { pos: [7, 2, 1], id: 'create:brass_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'false' } },
    ], [10, 5, 3]);
    const r = run(s);
    expect(r.lines).toHaveLength(2);
    const b = r.lines[1];
    expect(b.atMost).toBe(38.71);
    expect(b.assumed).toBe(true);
    expect(b.limitedByBlocks).toEqual([{ id: 'minecraft:chest', pos: [6, 2, 1], capacity: 38.71, source: 'assumed' }]);
  });

  it('[I2] a storage-fed limit with a supply from the file stays file', () => {
    const r = run(sch([
      ...belt([1, 1, 1], 3, 'east'), motor([1, 1, 0], 'south', -64),
      { pos: [0, 2, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      { pos: [1, 2, 1], id: 'create:brass_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'false' }, nbt: { FilterAmount: 2 } },
      { pos: [3, 2, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'west', shape: 'retracted', powered: 'false' } },
      { pos: [4, 2, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      ...belt([5, 1, 1], 3, 'east'), motor([5, 1, 0], 'south', -64),
      { pos: [5, 2, 1], id: 'create:brass_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'false' }, nbt: { FilterAmount: 4 } },
    ], [8, 4, 3]));
    const b = r.lines[1];
    expect(b.atMost).toBe(300);
    expect(b.assumed).toBe(false);
    expect(b.limitedByBlocks).toEqual([{ id: 'minecraft:chest', pos: [4, 2, 1], capacity: 300, source: 'file' }]);
  });

  it('[I3] reasons reach the report: a stopped belt', () => {
    const s = sch([
      ...belt([1, 0, 1], 3, 'east'), motor([1, 0, 0], 'south', 0),
      { pos: [0, 1, 1], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      { pos: [1, 1, 1], id: 'create:andesite_belt_funnel', props: { horizontal_facing: 'east', shape: 'retracted', powered: 'false' } },
    ], [4, 2, 2]);
    const l = run(s).lines[0];
    expect(l.atMost).toBe(0);
    expect(l.limitedByBlocks?.[0]).toMatchObject({ id: 'create:belt', capacity: 0, reason: 'not moving' });
    expect(l.path.find((p) => p.kind === 'belt')?.reason).toBe('not moving');
  });

  it('[I3] reasons reach the report: a dead branch behind a fixed splitter leads nowhere', () => {
    // the south side belt ends on a depot (no way on): SPLIT passes nothing
    const s = tunnelSplit((b) => b, [{ pos: [3, 0, 8], id: 'create:depot' }], [5, 3, 9]);
    const l = run(s).lines[0];
    expect(l.atMost).toBe(0);
    expect(l.limitedByBlocks).toEqual([{ id: 'create:belt', pos: [3, 0, 4], capacity: 10240, source: 'file', reason: 'leads nowhere' }]);
    expect(l.limitedBy?.share).toEqual({ of: 2 });
  });

  it('[M4] a blocked belt end after a distributing brass tunnel gives no reason; after an andesite tunnel the belt waits', () => {
    const brass = run(tunnelSplit((b) => b)).lines[0];
    expect(brass.path.find((p) => p.kind === 'tunnel')?.reason).toBeUndefined();
    expect(brass.path.find((p) => p.kind === 'belt' && p.pos[2] === 3)?.reason).toBeUndefined();
    const andesite = run(tunnelSplit((b) => (b.id === 'create:brass_tunnel' ? { ...b, id: 'create:andesite_tunnel', nbt: undefined } : b))).lines[0];
    // final review: the stack cannot continue forward, so it stalls in the tunnel (side flaps only take 1 item each)
    expect(andesite.path.find((p) => p.kind === 'tunnel')?.reason).toBe('forward output blocked');
    expect(andesite.path.find((p) => p.kind === 'belt' && p.pos[2] === 3)?.reason).toBe('output blocked by stone');
    expect(andesite.atMost).toBe(0);
  });

  it('[M5] no finite limit among followed blocks: atMost Infinity, no limiting blocks, no rates', () => {
    // an open funnel facing out of the structure takes whatever comes in and puts it into the chest behind it
    const r = run(sch([
      { pos: [1, 0, 0], id: 'minecraft:chest', props: { facing: 'north', type: 'single' } },
      { pos: [0, 0, 0], id: 'create:andesite_funnel', props: { facing: 'west', extracting: 'false', powered: 'false' } },
    ], [2, 1, 1]));
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0].atMost).toBe(Infinity);
    expect(r.lines[0].limitedByBlocks).toBeUndefined();
    expect(r.blockRates).toEqual([]);
  });
});

describe('roundRate', () => {
  it('snaps LP noise to integers, otherwise keeps 2 decimals', () => {
    expect(roundRate(150.0000000001)).toBe(150);
    expect(roundRate(149.9999999999)).toBe(150);
    expect(roundRate(38.70967741935484)).toBe(38.71);
    expect(roundRate(171.42857142857142)).toBe(171.43);
    expect(roundRate(-1e-12)).toBe(0);
    expect(Object.is(roundRate(-1e-12), -0)).toBe(false);
    expect(roundRate(Infinity)).toBe(Infinity);
  });
});

/**
 * 200,000 stone + ~2,000 logistics blocks. 10 units, each: chest → brass belt funnel → 40-belt → brass tunnel (FORCED_SPLIT) on
 * the last segment → two side belts → pulling belt funnels → chests X and Y; X and Y each feed a press line
 * (andesite belt funnel → 70-belt under 10 presses → pulling belt funnel → item vault). 20 press lines downstream of fixed splitters.
 */
function largeBuild(): Schematic {
  const blocks: B[] = [];
  const W = 500, D = 400;
  for (let x = 0; x < W; x++) for (let z = 0; z < D; z++) blocks.push({ pos: [x, 0, z], id: 'minecraft:stone' });
  const chest = (pos: Vec3): B => ({ pos, id: 'minecraft:chest', props: { facing: 'north', type: 'single' } });
  const funnel = (pos: Vec3, facing: string, brass = false): B =>
    ({ pos, id: brass ? 'create:brass_belt_funnel' : 'create:andesite_belt_funnel', props: { horizontal_facing: facing, shape: 'retracted', powered: 'false' } });
  const M = 40, K = 70;
  const pressLine = (x0: number, z: number) => {
    // chest at (x0, 2, z) is the source; the line runs east from x0 + 1
    blocks.push(funnel([x0 + 1, 2, z], 'east'), ...belt([x0 + 1, 1, z], K, 'east'), motor([x0 + 1, 1, z - 1], 'south', -64));
    blocks.push(motor([x0 + 10, 3, z], 'east', 64));
    for (let k = 0; k < 10; k++) {
      blocks.push({ pos: [x0 + 11 + 2 * k, 3, z], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } });
      if (k < 9) blocks.push({ pos: [x0 + 12 + 2 * k, 3, z], id: 'create:shaft', props: { axis: 'x' } });
    }
    blocks.push(funnel([x0 + K, 2, z], 'west'), { pos: [x0 + K + 1, 2, z], id: 'create:item_vault', props: { axis: 'x' } });
  };
  for (let u = 0; u < 10; u++) {
    const c = 11 * u + 6;
    blocks.push(chest([0, 2, c]), funnel([1, 2, c], 'east', true), ...belt([1, 1, c], M, 'east'), motor([1, 1, c - 1], 'south', -64));
    blocks.push({ pos: [M, 2, c], id: 'create:brass_tunnel', props: { horizontal_axis: 'x', shape: 'cross' }, nbt: { ScrollValue: 1 } });
    blocks.push({ pos: [M + 1, 1, c], id: 'minecraft:stone' });
    blocks.push(...belt([M, 1, c - 1], 3, 'north'), motor([M - 1, 1, c - 1], 'east', -64), funnel([M, 2, c - 3], 'south'), chest([M, 2, c - 4]));
    blocks.push(...belt([M, 1, c + 1], 3, 'south'), motor([M - 1, 1, c + 1], 'east', 64), funnel([M, 2, c + 3], 'north'), chest([M, 2, c + 4]));
    pressLine(M, c - 4);
    pressLine(M, c + 4);
  }
  return sch(blocks, [W, 5, D]);
}

describe('analyzeFlow: performance', () => {
  it('large build is fast', () => {
    const s = largeBuild();
    const stone = s.blocks.filter((b) => b.id === 'minecraft:stone').length;
    expect(stone).toBeGreaterThanOrEqual(200_000);
    const logistics = s.blocks.filter((b) => /belt|funnel|tunnel|chest|vault|press/.test(b.id)).length;
    expect(logistics).toBeGreaterThanOrEqual(1900);
    const report = analyze(s);
    const t0 = performance.now();
    const r = analyzeFlow(s, report);
    const ms = performance.now() - t0;
    console.log(`analyzeFlow: ${ms.toFixed(0)} ms for ${s.blocks.length} blocks (${logistics} logistics)`);
    expect(r.lines).toHaveLength(30);
    const press = r.lines.filter((l) => l.limitedByBlocks?.[0]?.id === 'create:mechanical_press');
    expect(press).toHaveLength(20);
    for (const l of press) {
      expect(l.atMost).toBe(38.71);
      expect(l.fedFrom?.atMost).toBe(3840); // brass tunnel 7680/min split in two
    }
    expect(ms).toBeLessThan(2000);
  }, 20000);
});
