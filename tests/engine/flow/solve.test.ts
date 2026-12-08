import { describe, expect, it } from 'vitest';
import { solveFlow, type LineResult } from '../../../src/engine/flow/solve';
import type { FlowGraph, FlowKind, FlowNode } from '../../../src/engine/flow/types';

/** Hand-built FlowGraphs: node i sits at [i, 0, 0]. */
type N = { kind?: FlowKind; cap?: number; split?: 'overflow' | 'fixed'; reason?: string; source?: FlowNode['source'] };
function graph(nodes: N[], edges: [number, number][], extra: Partial<Pick<FlowGraph, 'feeds' | 'continues'>> = {}): FlowGraph {
  const g: FlowGraph = {
    nodes: nodes.map((n, id) => ({
      id, kind: n.kind ?? 'belt', blockId: `create:${n.kind ?? 'belt'}`, blocks: [[id, 0, 0]],
      capacity: n.cap ?? Infinity, source: n.source ?? 'file', split: n.split ?? 'overflow', reason: n.reason,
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
    expect(l.limitedBy).toEqual({ nodes: [2], combined: 20 });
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
    expect(b.fedFrom).toEqual({ storage: [2, 0, 0], line: a.id, atMost: 25 });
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

  it('a line that refills the chest it empties: storage supply unknown, marked, no hang', () => {
    // chest 0 → 50 belt → 30 belt → chest 0 (and → storage 3 via the 50 belt).
    const l = only(solveFlow(graph([S, { cap: 50 }, { cap: 30 }, S], [[0, 1], [1, 2], [2, 0], [1, 3]])));
    expect(l.atMost).toBe(50);
    expect(l.fedFrom).toBeUndefined();
    expect(l.partial).toEqual([{ kind: 'loop', pos: [0, 0, 0], id: 'create:storage' }]);
  });

  it('a line with no supply delivers 0 with no limiting group', () => {
    const l = only(solveFlow(graph([{ cap: 100 }, { cap: 50 }, S], [[0, 1], [1, 2]])));
    expect(l.atMost).toBe(0);
    expect(l.limitedBy).toBeUndefined();
    expect(l.otherLimits).toEqual([]);
  });
});
