import { describe, expect, it } from 'vitest';
import { solveFlow, type LineResult } from '../../../src/engine/flow/solve';
import type { FlowGraph, FlowKind, FlowNode } from '../../../src/engine/flow/types';

/** Hand-built FlowGraphs: node i sits at [i, 0, 0]. */
type N = { kind?: FlowKind; cap?: number; split?: 'overflow' | 'fixed'; reason?: string; source?: FlowNode['source']; parts?: FlowNode['parts'] };
function graph(nodes: N[], edges: [number, number][], extra: Partial<Pick<FlowGraph, 'feeds' | 'continues'>> = {}): FlowGraph {
  const g: FlowGraph = {
    nodes: nodes.map((n, id) => ({
      id, kind: n.kind ?? 'belt', blockId: `create:${n.kind ?? 'belt'}`, blocks: [[id, 0, 0]],
      capacity: n.cap ?? Infinity, source: n.source ?? 'file', split: n.split ?? 'overflow', reason: n.reason,
      ...(n.parts ? { parts: n.parts } : {}),
    })),
    out: nodes.map(() => []), in: nodes.map(() => []), entries: [],
    feeds: extra.feeds ?? [], continues: extra.continues ?? [], warnings: [],
  };
  for (const [a, b] of edges) { g.out[a].push(b); g.in[b].push(a); }
  // Same rule as buildFlowGraph: storage/outside with out-edges and no in-edges.
  g.nodes.forEach((n, i) => { if ((n.kind === 'storage' || n.kind === 'outside') && g.out[i].length > 0 && g.in[i].length === 0) g.entries.push(i); });
  return g;
}
const S: N = { kind: 'storage' };
const only = (r: LineResult[]): LineResult => { expect(r).toHaveLength(1); return r[0]; };

describe('solveFlow', () => {
  it('chain 100 → 40 → 200 is limited by the 40 node', () => {
    const l = only(solveFlow(graph([S, { cap: 100 }, { cap: 40 }, { cap: 200 }, S], [[0, 1], [1, 2], [2, 3], [3, 4]])));
    expect(l.atMost).toBe(40);
    expect(l.limitedBy).toEqual({ nodes: [2], combined: 40 });
    expect(l.nodes).toEqual([0, 1, 2, 3, 4]);
    expect(l.partial).toEqual([]);
    expect(l.ifFedFully).toBe(false);
    expect(l.assumed).toBe(false);
  });

  it('two parallel 30 presses after an overflow splitter form one limiting group', () => {
    const g = graph([S, { cap: 200 }, { cap: Infinity }, { kind: 'machine', cap: 30 }, { kind: 'machine', cap: 30 }, S],
      [[0, 1], [1, 2], [2, 3], [2, 4], [3, 5], [4, 5]]);
    const l = only(solveFlow(g));
    expect(l.atMost).toBe(60);
    expect(l.limitedBy).toEqual({ nodes: [3, 4], combined: 60 });
  });

  it('a fixed splitter with a 10 branch delivers 2 × 10', () => {
    const g = graph([S, { cap: 200 }, { kind: 'tunnel', cap: Infinity, split: 'fixed' }, { kind: 'machine', cap: 10 }, { kind: 'machine', cap: 30 }, S],
      [[0, 1], [1, 2], [2, 3], [2, 4], [3, 5], [4, 5]]);
    const l = only(solveFlow(g));
    expect(l.atMost).toBe(20);
    // The slow branch is named (1 of 2 equal shares, together 20), not the splitter.
    expect(l.limitedBy).toEqual({ nodes: [3], combined: 20, share: { of: 2 } });
    expect(l.otherLimits[0]).toEqual({ nodes: [4], combined: 60, share: { of: 2 } });
  });

  it('flows: flow through every element of the main solution, by node id (cut storages included)', () => {
    // A: storage 0 → 25 belt → chest 2; B: chest 2 → overflow splitter 3 → 10 / 100 → storage 6.
    const r = solveFlow(graph([S, { cap: 25 }, S, { cap: Infinity }, { cap: 10 }, { cap: 100 }, S],
      [[0, 1], [1, 2], [2, 3], [3, 4], [3, 5], [4, 6], [5, 6]]));
    expect(r).toHaveLength(2);
    expect(r[0].flows).toEqual(new Map([[0, 25], [1, 25], [2, 25]]));
    const b = r[1].flows!;
    expect([...b.keys()].sort((x, y) => x - y)).toEqual([2, 3, 4, 5, 6]);
    expect(b.get(2)).toBe(25);
    expect(b.get(3)).toBe(25);
    expect(b.get(4)! + b.get(5)!).toBeCloseTo(25, 9);
    expect(b.get(6)).toBe(25);
  });

  it('flows with a fixed splitter (LP) and for a loop line (none)', () => {
    const g = graph([S, { cap: 200 }, { kind: 'tunnel', cap: Infinity, split: 'fixed' }, { kind: 'machine', cap: 10 }, { kind: 'machine', cap: 30 }, S],
      [[0, 1], [1, 2], [2, 3], [2, 4], [3, 5], [4, 5]]);
    const f = only(solveFlow(g)).flows!;
    expect(f.get(1)).toBeCloseTo(20, 9);
    expect(f.get(3)).toBeCloseTo(10, 9);
    expect(f.get(4)).toBeCloseTo(10, 9);
    const loop = only(solveFlow(graph([S, { cap: 100 }, { cap: 100 }, { cap: 100 }], [[0, 1], [1, 2], [2, 3], [3, 1]])));
    expect(loop.flows).toBeUndefined();
  });

  it('two entries merging into one 50 node give 50', () => {
    const l = only(solveFlow(graph([S, S, { cap: 100 }, { cap: 100 }, { cap: 50 }, S], [[0, 2], [1, 3], [2, 4], [3, 4], [4, 5]])));
    expect(l.atMost).toBe(50);
    expect(l.limitedBy).toEqual({ nodes: [4], combined: 50 });
  });

  it('a loop is reported, not analysed', () => {
    const l = only(solveFlow(graph([S, { cap: 100 }, { cap: 100 }, { cap: 100 }], [[0, 1], [1, 2], [2, 3], [3, 1]])));
    expect(l.atMost).toBeNull();
    expect(l.limitedBy).toBeUndefined();
    expect(l.otherLimits).toEqual([]);
    expect(l.partial).toEqual([{ kind: 'loop', pos: [1, 0, 0], id: 'create:belt' }]);
  });

  it('storage chain: line B never exceeds what line A delivers into the chest', () => {
    // A: storage 0 → 25 belt → chest 2; B: chest 2 → 100 belt → storage 4.
    const r = solveFlow(graph([S, { cap: 25 }, S, { cap: 100 }, S], [[0, 1], [1, 2], [2, 3], [3, 4]]));
    expect(r).toHaveLength(2);
    const [a, b] = r;
    expect(a.nodes).toEqual([0, 1]);
    expect(a.atMost).toBe(25);
    expect(a.fedFrom).toBeUndefined();
    expect(b.nodes).toEqual([3, 4]);
    expect(b.atMost).toBe(25);
    expect(b.fedFrom).toEqual({ storage: [2, 0, 0], line: a.id, lines: [a.id], atMost: 25 });
    expect(b.limitedBy).toEqual({ nodes: [2], combined: 25 });
    expect(b.otherLimits[0]).toEqual({ nodes: [3], combined: 100 });
  });

  it('an rpm-0 belt limits the line to 0', () => {
    const l = only(solveFlow(graph([S, { cap: 100 }, { cap: 0, reason: 'not moving' }, S], [[0, 1], [1, 2], [2, 3]])));
    expect(l.atMost).toBe(0);
    expect(l.limitedBy).toEqual({ nodes: [2], combined: 0 });
  });

  it('other limits: 100 → 40 → 60 lists the 60 node next', () => {
    const l = only(solveFlow(graph([S, { cap: 100 }, { cap: 40 }, { cap: 60 }, S], [[0, 1], [1, 2], [2, 3], [3, 4]])));
    expect(l.atMost).toBe(40);
    expect(l.limitedBy).toEqual({ nodes: [2], combined: 40 });
    expect(l.otherLimits).toEqual([{ nodes: [3], combined: 60 }, { nodes: [1], combined: 100 }]);
  });

  it('feeds and continues: supply from not-followed blocks, downstream unknown', () => {
    const g = graph([{ cap: 80 }, { cap: 120, source: 'assumed' }], [[0, 1]], {
      feeds: [{ node: 0, pos: [9, 9, 9], id: 'create:deployer' }],
      continues: [{ node: 1, pos: [8, 8, 8], id: 'create:packager' }],
    });
    const l = only(solveFlow(g));
    expect(l.atMost).toBe(80);
    expect(l.ifFedFully).toBe(true);
    expect(l.assumed).toBe(true);
    expect(l.partial).toEqual([
      { kind: 'fed_by', pos: [9, 9, 9], id: 'create:deployer' },
      { kind: 'continues', pos: [8, 8, 8], id: 'create:packager' },
    ]);
  });

  it('real supply plus a not-followed feed: the feed raises the bound → if fed fully, with the followed bound', () => {
    // chest 0 → funnel 1 (150) → belt 2 (10240, fed by a drill) → storage 3
    const g = graph([S, { kind: 'funnel', cap: 150 }, { cap: 10240 }, S], [[0, 1], [1, 2], [2, 3]], {
      feeds: [{ node: 2, pos: [9, 9, 9], id: 'create:mechanical_drill' }],
    });
    const l = only(solveFlow(g));
    expect(l.atMost).toBe(10240);
    expect(l.ifFedFully).toBe(true);
    expect(l.followed).toEqual({ atMost: 150, limitedBy: { nodes: [1], combined: 150 } });
  });

  it('a feed that cannot raise the bound changes nothing', () => {
    // chest 0 → 100 → node 2 (fed) → 50 → storage 4
    const g = graph([S, { cap: 100 }, {}, { cap: 50 }, S], [[0, 1], [1, 2], [2, 3], [3, 4]], {
      feeds: [{ node: 2, pos: [9, 9, 9], id: 'create:mechanical_drill' }],
    });
    const l = only(solveFlow(g));
    expect(l.atMost).toBe(50);
    expect(l.ifFedFully).toBe(false);
    expect(l.followed).toBeUndefined();
  });

  it('a storage filled only by a fed line passes "if fed fully" on, with 0 from followed sources', () => {
    // A: belt 0 (80, fed) → chest 1; B: chest 1 → 100 → storage 3
    const r = solveFlow(graph([{ cap: 80 }, S, { cap: 100 }, S], [[0, 1], [1, 2], [2, 3]], {
      feeds: [{ node: 0, pos: [9, 9, 9], id: 'create:deployer' }],
    }));
    const b = r.find((l) => l.nodes.includes(2))!;
    expect(b.atMost).toBe(80);
    expect(b.ifFedFully).toBe(true);
    expect(b.followed?.atMost).toBe(0);
  });

  it('a line ending at a blocked node delivers 0; lone nodes are not lines', () => {
    const r = solveFlow(graph([S, { cap: 100, reason: 'output blocked' }, S], [[0, 1]]));
    const l = only(r);
    expect(l.nodes).toEqual([0, 1]);
    expect(l.atMost).toBe(0);
  });

  it('a long chain does not overflow the stack', () => {
    const n = 5000;
    const nodes: N[] = [S, ...Array.from({ length: n }, (_, i) => ({ cap: 1000 - (i % 7) })), S];
    const edges = Array.from({ length: n + 1 }, (_, i): [number, number] => [i, i + 1]);
    const l = only(solveFlow(graph(nodes, edges)));
    expect(l.atMost).toBe(994);
  });

  it('a line that refills the chest it empties is a storage loop, not analysed', () => {
    // chest 0 → 50 belt → 30 belt → chest 0 (and → storage 3 via the 50 belt).
    const l = only(solveFlow(graph([S, { cap: 50 }, { cap: 30 }, S], [[0, 1], [1, 2], [2, 0], [1, 3]])));
    expect(l.atMost).toBeNull();
    expect(l.partial).toEqual([{ kind: 'loop', pos: [0, 0, 0], id: 'create:storage' }]);
  });

  it('a line with no supply delivers 0 with no limiting group', () => {
    const l = only(solveFlow(graph([{ cap: 100 }, { cap: 50 }, S], [[0, 1], [1, 2]])));
    expect(l.atMost).toBe(0);
    expect(l.limitedBy).toBeUndefined();
    expect(l.otherLimits).toEqual([]);
  });

  it('a fixed splitter with a blocked branch passes nothing (spec model) and marks the line assumed', () => {
    // Create skips outputs that do not accept; the v3a model keeps equal shares, so a dead branch stops the splitter.
    const g = graph([S, { cap: 100 }, { kind: 'tunnel', split: 'fixed' }, { cap: 50 }, { cap: 50, reason: 'output blocked' }, S],
      [[0, 1], [1, 2], [2, 3], [2, 4], [3, 5]]);
    const l = only(solveFlow(g));
    expect(l.atMost).toBe(0);
    expect(l.assumed).toBe(true);
    expect(l.limitedBy).toEqual({ nodes: [4], combined: 0, share: { of: 2 } });
    expect(g.nodes[4].reason).toBe('output blocked'); // an existing reason is kept
  });

  it('a dead branch without a reason is named and gets "leads nowhere"', () => {
    // entry → 50 → fixed splitter → (exit | 10 belt that leads nowhere)
    const g = graph([S, { cap: 50 }, { kind: 'tunnel', split: 'fixed' }, S, { cap: 10 }], [[0, 1], [1, 2], [2, 3], [2, 4]]);
    const l = only(solveFlow(g));
    expect(l.atMost).toBe(0);
    expect(l.limitedBy).toEqual({ nodes: [4], combined: 0, share: { of: 2 } });
    expect(g.nodes[4].reason).toBe('leads nowhere');
  });

  it('a storage filled only from another storage: no fedFrom without a filling line', () => {
    // chest 1 fills chest 2 directly (storage → storage); chest 2 → 40 belt → exit. Chest 1 is fed by line 0.
    const r = solveFlow(graph([S, S, S, { cap: 40 }, S, { cap: 30 }], [[0, 5], [5, 1], [1, 2], [2, 3], [3, 4]]));
    const b = r.find((l) => l.nodes.includes(3))!;
    expect(b.fedFrom).toBeUndefined();
    expect(b.atMost).toBe(30);
  });

  it('agrees with plain max-flow when a 1-way fixed node is inserted (LP vs Dinic)', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let trial = 0; trial < 40; trial++) {
      const k = 6 + Math.floor(rnd() * 8);
      const caps = Array.from({ length: k }, () => Math.floor(rnd() * 100));
      const edges: [number, number][] = [];
      for (let a = 0; a < k; a++) for (let b = a + 1; b < k; b++) if (rnd() < 0.35) edges.push([a + 2, b + 2]);
      // 0 = entry storage, 1 = head (fixed or not), 2..k+1 = belts, k+2 = exit storage
      const build = (split: 'overflow' | 'fixed') => graph(
        [S, { cap: 500, split }, ...caps.map((cap) => ({ cap })), S],
        [[0, 1], [1, 2], ...edges, ...Array.from({ length: k }, (_, a): [number, number] => [a + 2, k + 2])]);
      const plain = only(solveFlow(build('overflow')));
      const lp = only(solveFlow(build('fixed')));
      expect(lp.atMost).toBeCloseTo(plain.atMost!, 6);
      expect(lp.limitedBy?.nodes).toEqual(plain.limitedBy?.nodes);
    }
  });

  it('solves a 300-node line with fixed splitters quickly', () => {
    const nodes: N[] = [S];
    const edges: [number, number][] = [];
    let prev = 0;
    for (let s = 0; s < 20; s++) {
      const split = nodes.length; nodes.push({ kind: 'tunnel', split: 'fixed' }); edges.push([prev, split]);
      const join = nodes.length + 14; // branch a: 7 belts, branch b: 7 belts, then a join belt
      for (let b = 0; b < 2; b++) {
        let p = split;
        for (let i = 0; i < 7; i++) { const id = nodes.length; nodes.push({ cap: 200 - s - b * 3 - i }); edges.push([p, id]); p = id; }
        edges.push([p, join]);
      }
      nodes.push({ cap: 400 }); prev = join;
    }
    nodes.push(S); edges.push([prev, nodes.length - 1]);
    const t0 = performance.now();
    const l = only(solveFlow(graph(nodes, edges)));
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(l.atMost).toBeCloseTo(2 * (200 - 19 - 3 - 6));
  });
});

/** Reviewer probes (fix round 1). */
describe('solveFlow — storage chains and fixed shares', () => {
  it('P1: two lines emptying one chest share its supply further downstream', () => {
    // A: 0 → 25 → chest 2; chest 2 → B1 (3, 100) and B2 (4, 100) → chest 7; chest 7 → E (8, 1000) → 9
    const r = solveFlow(graph([S, { cap: 25 }, S, { cap: 100 }, { cap: 100 }, S, S, S, { cap: 1000 }, S],
      [[0, 1], [1, 2], [2, 3], [2, 4], [3, 7], [4, 7], [7, 8], [8, 9]]));
    expect(r.map((l) => [l.nodes, l.atMost])).toEqual([[[0, 1], 25], [[3], 25], [[4], 25], [[8, 9], 25]]);
    expect(r[3].fedFrom).toEqual({ storage: [7, 0, 0], line: 1, lines: [1, 2], atMost: 25 });
  });

  it('P2/P2b: a fixed splitter into a chest and an exit delivers half into the chest, whatever the edge order', () => {
    for (const order of [[[2, 4], [2, 3]], [[2, 3], [2, 4]]] as [number, number][][]) {
      const r = solveFlow(graph([S, { cap: 100 }, { kind: 'tunnel', split: 'fixed' }, S, S, { cap: 1000 }, S],
        [[0, 1], [1, 2], ...order, [3, 5], [5, 6]]));
      expect(r.map((l) => [l.nodes, l.atMost])).toEqual([[[0, 1, 2, 4], 100], [[5, 6], 50]]);
      expect(r[1].fedFrom).toEqual({ storage: [3, 0, 0], line: 0, lines: [0], atMost: 50 });
      expect(r[1].limitedBy).toEqual({ nodes: [3], combined: 50 });
    }
  });

  it('P3: an overflow splitter can send everything into the chest', () => {
    const r = solveFlow(graph([S, { cap: 100 }, {}, S, S, { cap: 1000 }, S], [[0, 1], [1, 2], [2, 4], [2, 3], [3, 5], [5, 6]]));
    expect(r[1].atMost).toBe(100);
  });

  it('P4/P7: lines in a storage cycle are all not analysed', () => {
    const p4 = solveFlow(graph([S, { cap: 100 }, S, { cap: 100 }, S], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 1]]));
    expect(p4.map((l) => [l.nodes, l.atMost])).toEqual([[[0, 1], null], [[3], null]]);
    expect(p4.every((l) => l.partial.some((p) => p.kind === 'loop'))).toBe(true);
    const p7 = solveFlow(graph([S, { cap: 5 }, S, { cap: 100 }, S, { cap: 100 }], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 2]]));
    expect(p7.map((l) => [l.nodes, l.atMost])).toEqual([[[0, 1], 5], [[3], null], [[5], null]]);
    expect(p7[1].partial).toEqual([{ kind: 'loop', pos: [2, 0, 0], id: 'create:storage' }]);
    expect(p7[2].partial).toEqual([{ kind: 'loop', pos: [4, 0, 0], id: 'create:storage' }]);
  });

  it('P5: equal shares hold when a branch is also fed from elsewhere', () => {
    const r = solveFlow(graph([S, { cap: 200 }, { kind: 'tunnel', split: 'fixed' }, { kind: 'machine', cap: 10 }, { kind: 'machine', cap: 100 }, S, S, { cap: 200 }],
      [[0, 1], [1, 2], [2, 3], [2, 4], [3, 5], [4, 5], [6, 7], [7, 3]]));
    const l = only(r);
    expect(l.atMost).toBeCloseTo(20);
    expect(l.limitedBy).toEqual({ nodes: [3], combined: 20, share: { of: 2 } });
  });

  it('weighted fixed split (andesite tunnel): forward 62/64 behind a 31 node → 32, named with its share', () => {
    // 0 → 200 → tunnel 2 → side 3 (→ 6), forward 4 (31 → 6), side 5 (→ 6); parts 1 : 62 : 1
    const g = graph([S, { cap: 200 }, { kind: 'tunnel', split: 'fixed', parts: { out: [1, 62, 1], cont: [] } }, {}, { cap: 31 }, {}, S],
      [[0, 1], [1, 2], [2, 3], [2, 4], [2, 5], [3, 6], [4, 6], [5, 6]]);
    const l = only(solveFlow(g));
    expect(l.atMost).toBeCloseTo(32, 9);
    expect(l.limitedBy?.nodes).toEqual([4]);
    expect(l.limitedBy?.share).toEqual({ of: 3, part: 62, den: 64 });
  });

  it('weighted fixed split: a slow side (1/64) limits the tunnel to 64 × its capacity', () => {
    const g = graph([S, { cap: 1000 }, { kind: 'tunnel', split: 'fixed', parts: { out: [1, 62, 1], cont: [] } }, { cap: 2 }, {}, {}, S],
      [[0, 1], [1, 2], [2, 3], [2, 4], [2, 5], [3, 6], [4, 6], [5, 6]]);
    const l = only(solveFlow(g));
    expect(l.atMost).toBeCloseTo(128, 9);
    expect(l.limitedBy).toMatchObject({ nodes: [3], share: { of: 3, part: 1, den: 64 } });
  });

  it('weighted fixed split: a continues output takes its own part', () => {
    // tunnel 2 → forward 3 (→ 4) with part 62, two side continues with part 1 each; the forward 3 is capped at 62
    const g = graph([S, { cap: 1000 }, { kind: 'tunnel', split: 'fixed', parts: { out: [62], cont: [1, 1] } }, { cap: 62 }, S],
      [[0, 1], [1, 2], [2, 3], [3, 4]], {
        continues: [{ node: 2, pos: [7, 7, 7], id: 'create:packager' }, { node: 2, pos: [8, 8, 8], id: 'create:packager' }],
      });
    expect(only(solveFlow(g)).atMost).toBeCloseTo(64, 9);
  });

  it('a dead side of a weighted split stalls the tunnel and is named', () => {
    const g = graph([S, { cap: 1000 }, { kind: 'tunnel', split: 'fixed', parts: { out: [1, 62, 1], cont: [] } }, { cap: 5 }, {}, {}, S],
      [[0, 1], [1, 2], [2, 3], [2, 4], [2, 5], [4, 6], [5, 6]]);
    const l = only(solveFlow(g));
    expect(l.atMost).toBe(0);
    expect(l.limitedBy).toEqual({ nodes: [3], combined: 0, share: { of: 3, part: 1, den: 64 } });
  });

  it('P6: branches that rejoin into a slower node: that node limits, no share', () => {
    const l = only(solveFlow(graph([S, { cap: 200 }, { kind: 'tunnel', split: 'fixed' }, { cap: 10 }, { cap: 100 }, { cap: 15 }, S],
      [[0, 1], [1, 2], [2, 3], [2, 4], [3, 5], [4, 5], [5, 6]])));
    expect(l.atMost).toBeCloseTo(15);
    expect(l.limitedBy).toEqual({ nodes: [5], combined: 15 });
  });
});

describe('solveFlow — storage supply source', () => {
  it('a storage cycle upstream of a storage does not recurse forever', () => {
    // 0 → 5 → Y(2) ⇄ Z(3) (through belts 4 and 6); Y → 7 (cap 1) → X(8) → 9 (100) → 10
    const r = solveFlow(graph([S, { cap: 5 }, S, S, { cap: 50 }, {}, { cap: 50 }, { cap: 1 }, S, { cap: 100 }, S],
      [[0, 1], [1, 2], [2, 4], [4, 3], [3, 6], [6, 2], [2, 7], [7, 8], [8, 9], [9, 10]]));
    expect(r.length).toBeGreaterThan(0);
  });
});
