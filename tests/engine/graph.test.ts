import { describe, it, expect } from 'vitest';
import { buildGraph, beltWorldOffset, type KGraph } from '../../src/engine/kinetics/graph';
import type { BlockInstance, Schematic, Vec3 } from '../../src/engine/types';

type B = { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> };
const sch = (blocks: B[], size: Vec3 = [8, 8, 8]): Schematic => ({
  size,
  blocks: blocks.map((b): BlockInstance => ({ pos: b.pos, id: b.id, props: b.props ?? {}, nbt: b.nbt })),
});
const shaft = (pos: Vec3, axis: string): B => ({ pos, id: 'create:shaft', props: { axis } });
const cog = (pos: Vec3, axis: string): B => ({ pos, id: 'create:cogwheel', props: { axis } });
const large = (pos: Vec3, axis: string): B => ({ pos, id: 'create:large_cogwheel', props: { axis } });

const node = (g: KGraph, p: Vec3) => {
  const i = g.byPos.get(p.join(','));
  if (i === undefined) throw new Error(`no node at ${p}`);
  return i;
};
const edge = (g: KGraph, a: Vec3, b: Vec3) => {
  const i = node(g, a);
  const j = node(g, b);
  return g.edges[i].find((e) => e.to === j);
};
const undirectedCount = (g: KGraph) => g.edges.reduce((n, es) => n + es.length, 0) / 2;

const ORIGIN: Vec3 = [100, 64, -200];
const abs = (p: Vec3): number[] => [p[0] + ORIGIN[0], p[1] + ORIGIN[1], p[2] + ORIGIN[2]];
/** Belt along +x (horizontal_facing east → axis z), Controller stored as absolute world pos. */
function belt(start: Vec3, length: number, opts: { controller?: number[] | Record<string, number>; nbtLength?: number; segments?: number[] } = {}): B[] {
  const ctrl = opts.controller ?? abs(start);
  const out: B[] = [];
  for (let k = 0; k < length; k++) {
    if (opts.segments && !opts.segments.includes(k)) continue;
    const part = length === 1 ? 'pulley' : k === 0 ? 'start' : k === length - 1 ? 'end' : 'middle';
    out.push({
      pos: [start[0] + k, start[1], start[2]],
      id: 'create:belt',
      props: { horizontal_facing: 'east', slope: 'horizontal', part, casing: 'false' },
      nbt: { Controller: ctrl, IsController: k === 0 && !opts.controller ? 1 : 0, Length: opts.nbtLength ?? length, Index: k },
    });
  }
  return out;
}

describe('buildGraph: axis connections', () => {
  it('shaft line connects with ratio 1', () => {
    const g = buildGraph(sch([shaft([0, 0, 0], 'x'), shaft([1, 0, 0], 'x'), shaft([2, 0, 0], 'x')]));
    expect(g.nodes).toHaveLength(3);
    expect(undirectedCount(g)).toBe(2);
    for (const es of g.edges) for (const e of es) expect(e.ratio).toBe(1);
    expect(edge(g, [0, 0, 0], [1, 0, 0])).toBeDefined();
    expect(edge(g, [1, 0, 0], [0, 0, 0])).toBeDefined();
    expect(edge(g, [0, 0, 0], [2, 0, 0])).toBeUndefined();
  });

  it('perpendicular shafts do not connect', () => {
    const g = buildGraph(sch([shaft([0, 0, 0], 'x'), shaft([1, 0, 0], 'z')]));
    expect(undirectedCount(g)).toBe(0);
  });

  it('encased cogwheel connects by shaft only on sides with a shaft', () => {
    const enc = (top: string, bottom: string): B => ({
      pos: [1, 0, 0], id: 'create:andesite_encased_cogwheel', props: { axis: 'x', top_shaft: top, bottom_shaft: bottom },
    });
    const g1 = buildGraph(sch([shaft([0, 0, 0], 'x'), enc('false', 'true'), shaft([2, 0, 0], 'x')]));
    expect(edge(g1, [0, 0, 0], [1, 0, 0])?.ratio).toBe(1);
    expect(edge(g1, [1, 0, 0], [2, 0, 0])).toBeUndefined();
  });

  it('gearbox edges are directional with the leaving face', () => {
    const g = buildGraph(sch([shaft([0, 0, 0], 'x'), { pos: [1, 0, 0], id: 'create:gearbox', props: { axis: 'y' } }, shaft([1, 0, 1], 'z')]));
    const e = edge(g, [0, 0, 0], [1, 0, 0])!;
    expect(e.kind).toBe('directional');
    expect(e.ratio).toBeNaN();
    expect(e.face).toBe('east');
    expect(edge(g, [1, 0, 0], [0, 0, 0])!.face).toBe('west');
    expect(edge(g, [1, 0, 0], [1, 0, 1])!.face).toBe('south');
  });

  it('unpowered clutch/gearshift are plain shafts; powered ones are directional', () => {
    const g = buildGraph(sch([
      shaft([0, 0, 0], 'x'), { pos: [1, 0, 0], id: 'create:clutch', props: { axis: 'x', powered: 'false' } },
      shaft([0, 2, 0], 'x'), { pos: [1, 2, 0], id: 'create:gearshift', props: { axis: 'x', powered: 'true' } },
    ]));
    expect(edge(g, [0, 0, 0], [1, 0, 0])).toMatchObject({ ratio: 1 });
    expect(edge(g, [0, 0, 0], [1, 0, 0])!.kind).toBeUndefined();
    expect(edge(g, [0, 2, 0], [1, 2, 0])!.kind).toBe('directional');
  });
});

describe('buildGraph: cogs', () => {
  it('small cogs mesh with -1', () => {
    const g = buildGraph(sch([cog([0, 0, 0], 'y'), cog([1, 0, 0], 'y')]));
    expect(edge(g, [0, 0, 0], [1, 0, 0])?.ratio).toBe(-1);
    expect(edge(g, [1, 0, 0], [0, 0, 0])?.ratio).toBe(-1);
  });

  it('small cogs on same axis line do not mesh', () => {
    // Cogwheels along their own axis join by shaft (ratio 1), never by meshing.
    const g = buildGraph(sch([cog([0, 0, 0], 'y'), cog([0, 1, 0], 'y')]));
    expect(edge(g, [0, 0, 0], [0, 1, 0])?.ratio).toBe(1);
    // Encased cogwheels without shafts on that line: no connection at all.
    const enc = (pos: Vec3): B => ({ pos, id: 'create:brass_encased_cogwheel', props: { axis: 'y', top_shaft: 'false', bottom_shaft: 'false' } });
    expect(undirectedCount(buildGraph(sch([enc([0, 0, 0]), enc([0, 1, 0])])))).toBe(0);
  });

  it('small cogs with different axes do not mesh', () => {
    const g = buildGraph(sch([cog([0, 0, 0], 'y'), cog([1, 0, 0], 'z')]));
    expect(undirectedCount(g)).toBe(0);
  });

  it('ICogWheel machines mesh as small cogs (mixer next to a vertical cogwheel)', () => {
    const g = buildGraph(sch([cog([0, 0, 0], 'y'), { pos: [1, 0, 0], id: 'create:mechanical_mixer' }]));
    expect(edge(g, [0, 0, 0], [1, 0, 0])?.ratio).toBe(-1);
  });

  it('large to small cog is -2 / -0.5', () => {
    const g = buildGraph(sch([large([0, 0, 0], 'z'), cog([1, 1, 0], 'z')]));
    expect(edge(g, [0, 0, 0], [1, 1, 0])?.ratio).toBe(-2);
    expect(edge(g, [1, 1, 0], [0, 0, 0])?.ratio).toBe(-0.5);
  });

  it('large to large perpendicular is ±1', () => {
    const g = buildGraph(sch([large([0, 0, 0], 'x'), large([1, 0, 1], 'z')]));
    expect(edge(g, [0, 0, 0], [1, 0, 1])?.ratio).toBe(1);
    expect(edge(g, [1, 0, 1], [0, 0, 0])?.ratio).toBe(1);
    const h = buildGraph(sch([large([0, 0, 1], 'x'), large([1, 0, 0], 'z')]));
    expect(edge(h, [0, 0, 1], [1, 0, 0])?.ratio).toBe(-1);
    expect(edge(h, [1, 0, 0], [0, 0, 1])?.ratio).toBe(-1);
  });

  it('parallel large cogs do not connect', () => {
    expect(undirectedCount(buildGraph(sch([large([0, 0, 0], 'z'), large([1, 1, 0], 'z')])))).toBe(0);
  });
});

describe('buildGraph: chain drives', () => {
  const drive = (pos: Vec3, part: string, id = 'create:encased_chain_drive', extra: Record<string, string> = {}): B => ({
    // axis y, axis_along_first (CONNECTED_ALONG_FIRST_COORDINATE)=true → connection axis x
    pos, id, props: { axis: 'y', part, axis_along_first: 'true', ...extra },
  });

  it('connected chain drives link with ratio 1', () => {
    const g = buildGraph(sch([drive([0, 0, 0], 'start'), drive([1, 0, 0], 'end')]));
    expect(edge(g, [0, 0, 0], [1, 0, 0])?.ratio).toBe(1);
  });

  it('unconnected chain drives do not link', () => {
    const g = buildGraph(sch([drive([0, 0, 0], 'none'), drive([1, 0, 0], 'none')]));
    expect(undirectedCount(g)).toBe(0);
  });

  it('powered adjustable chain gearshift doubles out, halves in, and is flagged assumed', () => {
    const g = buildGraph(sch([
      drive([0, 0, 0], 'start', 'create:adjustable_chain_gearshift', { powered: 'true' }),
      drive([1, 0, 0], 'end'),
    ]));
    expect(edge(g, [0, 0, 0], [1, 0, 0])?.ratio).toBe(2);
    expect(edge(g, [1, 0, 0], [0, 0, 0])?.ratio).toBe(0.5);
    expect(g.warnings).toContainEqual(expect.objectContaining({ code: 'chain-gearshift-assumed', pos: [0, 0, 0] }));
  });
});

describe('buildGraph: belts', () => {
  it('belt group connects every segment to the controller', () => {
    const g = buildGraph(sch(belt([0, 0, 0], 3)));
    expect(edge(g, [0, 0, 0], [2, 0, 0])?.ratio).toBe(1);
    expect(edge(g, [2, 0, 0], [0, 0, 0])?.ratio).toBe(1);
    expect(edge(g, [0, 0, 0], [1, 0, 0])?.ratio).toBe(1);
    expect(edge(g, [1, 0, 0], [2, 0, 0])).toBeUndefined();
    expect(g.warnings).toEqual([]);
  });

  it('middle segment is in the same network as the pulleys', () => {
    const g = buildGraph(sch(belt([0, 0, 0], 4)));
    const seen = new Set<number>([node(g, [0, 0, 0])]);
    const stack = [...seen];
    while (stack.length) for (const e of g.edges[stack.pop()!]) if (!seen.has(e.to)) { seen.add(e.to); stack.push(e.to); }
    expect(seen.size).toBe(4);
  });

  it('controller maps onto a non-belt block', () => {
    // First belt fixes the offset; the second group's Controller maps onto a shaft.
    const g = buildGraph(sch([...belt([0, 0, 0], 2), shaft([5, 0, 5], 'x'), ...belt([0, 0, 2], 2, { controller: abs([5, 0, 5]) })]));
    expect(edge(g, [0, 0, 2], [1, 0, 2])).toBeUndefined();
    expect(g.warnings.map((w) => w.code)).toEqual(['belt-incomplete']);
  });

  it('controller maps onto a belt of a different group', () => {
    // Second group's Controller points at [0,0,0], whose own Controller is the first group's: not this group's.
    const second = belt([0, 0, 2], 2, { controller: abs([1, 0, 0]) });
    const g = buildGraph(sch([...belt([0, 0, 0], 2), ...second]));
    expect(edge(g, [1, 0, 0], [0, 0, 2])).toBeUndefined();
    expect(edge(g, [1, 0, 0], [1, 0, 2])).toBeUndefined();
    expect(g.warnings.map((w) => w.code)).toEqual(['belt-incomplete']);
  });

  it('accepts a legacy {X,Y,Z} Controller and a controller in the middle of the group', () => {
    const blocks = [shaft([0, 0, 0], 'x'), ...belt([1, 0, 0], 3, { controller: { X: 102, Y: 64, Z: -200 } })];
    blocks[2].nbt!.IsController = 1;
    const g = buildGraph(sch(blocks));
    expect(edge(g, [1, 0, 0], [2, 0, 0])?.ratio).toBe(1);
    expect(edge(g, [3, 0, 0], [2, 0, 0])?.ratio).toBe(1);
    expect(edge(g, [1, 0, 0], [3, 0, 0])).toBeUndefined();
    expect(g.warnings).toEqual([]);
  });

  it('belt with controller outside schematic warns', () => {
    // A complete belt fixes the world offset; the second belt's controller maps outside the schematic.
    const g = buildGraph(sch([...belt([0, 0, 0], 2), ...belt([0, 0, 2], 3, { controller: abs([-3, 0, 2]), nbtLength: 6 })]));
    expect(edge(g, [0, 0, 2], [2, 0, 2])).toBeUndefined();
    expect(edge(g, [0, 0, 0], [1, 0, 0])?.ratio).toBe(1);
    expect(g.warnings).toHaveLength(1);
    expect(g.warnings[0]).toMatchObject({ code: 'belt-incomplete', pos: [0, 0, 2] });
  });

  it('belt with no controller anywhere in the schematic warns', () => {
    const g = buildGraph(sch(belt([0, 0, 0], 3, { controller: abs([0, 0, 0]) })));
    expect(undirectedCount(g)).toBe(0);
    expect(g.warnings.map((w) => w.code)).toEqual(['belt-incomplete']);
  });

  it('belt whose segment count differs from Length warns', () => {
    const g = buildGraph(sch(belt([0, 0, 0], 4, { segments: [0, 1, 3] })));
    expect(undirectedCount(g)).toBe(0);
    expect(g.warnings[0]).toMatchObject({ code: 'belt-incomplete', pos: [0, 0, 0] });
  });
});

describe('beltWorldOffset', () => {
  const blocks = (bs: B[]) => sch(bs).blocks;

  it('derives the schematic origin from a controller belt', () => {
    expect(beltWorldOffset(blocks(belt([1, 2, 3], 2)))).toEqual({ offset: ORIGIN, warnings: [] });
  });

  it('is undefined without a controller', () => {
    expect(beltWorldOffset(blocks([shaft([0, 0, 0], 'x')]))).toEqual({ offset: undefined, warnings: [] });
  });

  it('warns when controllers disagree and keeps the first', () => {
    const second = belt([0, 0, 2], 2);
    second[0].nbt!.Controller = [7, 7, 9];
    const r = beltWorldOffset(blocks([...belt([0, 0, 0], 2), ...second]));
    expect(r.offset).toEqual(ORIGIN);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatchObject({ code: 'belt-offset-mismatch', pos: [0, 0, 2] });
  });
});

describe('buildGraph: rotation speed controller', () => {
  it('links the large cog above with a controller edge', () => {
    const g = buildGraph(sch([
      { pos: [0, 0, 0], id: 'create:rotation_speed_controller', props: { horizontal_axis: 'x' }, nbt: { ScrollValue: -32 } },
      large([0, 1, 0], 'z'),
    ]));
    const e = edge(g, [0, 1, 0], [0, 0, 0])!;
    expect(e.kind).toBe('controller');
    expect(edge(g, [0, 0, 0], [0, 1, 0])!.kind).toBe('controller');
  });

  it('ignores a large cog whose axis matches the controller axis', () => {
    const g = buildGraph(sch([
      { pos: [0, 0, 0], id: 'create:rotation_speed_controller', props: { horizontal_axis: 'x' } },
      large([0, 1, 0], 'x'),
    ]));
    expect(undirectedCount(g)).toBe(0);
  });
});

describe('buildGraph: nodes', () => {
  it('unknown modded block is not a node', () => {
    const g = buildGraph(sch([shaft([0, 0, 0], 'x'), { pos: [1, 0, 0], id: 'othermod:spinny', props: { axis: 'x' } }, { pos: [2, 0, 0], id: 'minecraft:stone' }]));
    expect(g.nodes.map((n) => n.block.id)).toEqual(['create:shaft']);
    expect(g.byPos.has('1,0,0')).toBe(false);
    expect(g.warnings).toEqual([]);
  });
});
