import type { Direction } from '../kinetics/faces';
import type { AnalysisReport, Schematic, Vec3, Warning } from '../types';
import { buildFlowGraph } from './graph';
import { solveFlow, type Limit, type LineResult } from './solve';
import type { CapSource, FlowGraph, FlowKind } from './types';

/*
 * Item-flow report (v3a Task 5): buildFlowGraph → solveFlow, presented per line. A separate object from the v1
 * AnalysisReport, which stays unchanged.
 *
 * Numbers: every rate in the report (atMost, Limit.combined, fedFrom.atMost, limiting-block capacities, block rates)
 * goes through `roundRate` — LP float noise within 1e-9 of an integer snaps to it, anything else keeps 2 decimals
 * (the UI formats further). Infinity stays Infinity.
 */

/** `reason`: the node's reason, if any (e.g. 'not moving', 'leads nowhere', 'output blocked by stone'). */
export interface FlowPathStep { kind: FlowKind; id: string; pos: Vec3; reason?: string }
export interface LimitingBlock { id: string; pos: Vec3; capacity: number; source: CapSource; reason?: string }

/** An other limit with its nodes resolved to blocks (each node's first block), for display. */
export type OtherLimit = Limit & { blocks: { id: string; pos: Vec3 }[] };

export interface FlowLine extends Omit<LineResult, 'supplies' | 'otherLimits' | 'followed'> {
  /** up to 3, see LineResult.otherLimits; `blocks` = the nodes' first blocks */
  otherLimits: OtherLimit[];
  /**
   * `atMost`: at most this many items/min. null = not analysed (a loop); Infinity = no finite limit among the followed
   * blocks (e.g. items entering from outside straight into a chest).
   */
  atMost: number | null;
  /**
   * The line's nodes that can carry flow — reachable from a supply (entry, feed, storage with a supply > 0) and able
   * to reach an exit (exit storage/outside, not-followed continuation, a storage another line empties), both through
   * nodes with capacity > 0 — plus the storages between lines it takes from or fills. Every node when none can carry
   * flow, the line delivers 0 or is not analysed. Topological order along the graph's edges (ties: lowest node id; a
   * cycle is broken at its lowest remaining node). One step per node, at its first block (for a chute run: where
   * items enter it).
   */
  path: FlowPathStep[];
  /**
   * `limitedBy.nodes` resolved to blocks (the node's first block). capacity = the node's capacity; source = the
   * node's. A storage between lines (capacity Infinity on the node) shows its supply instead, with source 'assumed'
   * when that supply rests on assumptions, else the source of what limits the supply ('default_config' or 'file').
   */
  limitedByBlocks?: LimitingBlock[];
  /**
   * See LineResult.followed: the bound from followed sources alone when not-followed feeds raise `atMost` (then
   * `ifFedFully` is true). A storage between lines shows its supply without feeds.
   */
  followed?: { atMost: number; limitedBy?: Limit; limitedByBlocks?: LimitingBlock[] };
}

export interface FlowReport {
  lines: FlowLine[];
  /**
   * At most this many items/min through each block: min(node capacity, line atMost) for every block of every line
   * node that can carry flow (see FlowLine.path), 0 for the others or when the line delivers 0. An upper bound, not
   * one particular solution (an overflow split or a merge can share the line's flow in many ways). Multi-block
   * nodes (belt ranges, double chests, vaults) give one entry per block. Not included: outside nodes (no block),
   * storages between lines (they belong to no line), lines not analysed, unbounded rates. `ifFedFully`: the line's
   * bound counts on not-followed feeds (FlowLine.ifFedFully).
   */
  blockRates: { pos: Vec3; line: number; itemsPerMin: number; ifFedFully?: true }[];
  /**
   * One per moving belt range of a line, at its middle segment (rounded towards the start, so not on the last segment,
   * where a funnel or tunnel may sit): the direction items travel (for the 3D view).
   */
  arrows: { pos: Vec3; dir: Direction; line: number }[];
  warnings: Warning[];
}

/** Report rounding: within 1e-9 of an integer → that integer, else 2 decimals. Never -0. */
export function roundRate(v: number): number {
  if (!Number.isFinite(v)) return v;
  const i = Math.round(v);
  const r = Math.abs(v - i) <= 1e-9 ? i : Math.round(v * 100) / 100;
  return r === 0 ? 0 : r;
}

export function analyzeFlow(s: Schematic, report: AnalysisReport): FlowReport {
  const g = buildFlowGraph(s, report);
  const results = solveFlow(g);
  const blockRates: FlowReport['blockRates'] = [];
  const arrows: FlowReport['arrows'] = [];
  const lines = results.map((r): FlowLine => {
    const { supplies, followed, ...rest } = r;
    const carry = r.atMost === null || r.atMost === 0 ? new Set<number>() : carriers(g, r);
    const line: FlowLine = {
      ...rest,
      atMost: r.atMost === null ? null : roundRate(r.atMost),
      otherLimits: r.otherLimits.map((l) => ({
        ...roundLimit(l),
        blocks: l.nodes.map((i) => ({ id: g.nodes[i].blockId, pos: g.nodes[i].blocks[0] })),
      })),
      path: pathOf(g, r, carry),
    };
    const blocksOf = (lim: Limit, fromFollowed: boolean) => lim.nodes.map((i) => {
      const n = g.nodes[i];
      const sup = supplies?.find((x) => x.storage === i);
      const b: LimitingBlock = sup
        ? { id: n.blockId, pos: n.blocks[0], capacity: roundRate(fromFollowed ? sup.followed : sup.atMost), source: sup.source }
        : { id: n.blockId, pos: n.blocks[0], capacity: roundRate(n.capacity), source: n.source };
      if (n.reason) b.reason = n.reason;
      return b;
    });
    if (r.limitedBy) {
      line.limitedBy = roundLimit(r.limitedBy);
      line.limitedByBlocks = blocksOf(r.limitedBy, false);
    } else delete line.limitedBy;
    if (followed) {
      line.followed = { atMost: roundRate(followed.atMost) };
      if (followed.limitedBy) {
        line.followed.limitedBy = roundLimit(followed.limitedBy);
        line.followed.limitedByBlocks = blocksOf(followed.limitedBy, true);
      }
    }
    if (r.fedFrom) line.fedFrom = { ...r.fedFrom, atMost: roundRate(r.fedFrom.atMost) };
    else delete line.fedFrom;
    for (const i of r.nodes) {
      const n = g.nodes[i];
      if (n.kind === 'belt' && n.dir) arrows.push({ pos: n.blocks[Math.floor((n.blocks.length - 1) / 2)], dir: n.dir, line: r.id });
    }
    if (r.atMost !== null) {
      for (const i of r.nodes) {
        const n = g.nodes[i];
        const f = carry.has(i) ? Math.min(n.capacity, r.atMost) : 0;
        if (n.kind === 'outside' || !Number.isFinite(f)) continue;
        const itemsPerMin = roundRate(f);
        for (const pos of n.blocks) blockRates.push({ pos, line: r.id, itemsPerMin, ...(r.ifFedFully ? { ifFedFully: true as const } : {}) });
      }
    }
    return line;
  });
  return { lines, blockRates, arrows, warnings: g.warnings };
}

const roundLimit = <T extends { combined: number }>(l: T): T => ({ ...l, combined: roundRate(l.combined) });

/** Nodes of line `r` that can carry flow, plus the storages between lines it can take from or fill (see FlowLine.path). */
function carriers(g: FlowGraph, r: LineResult): Set<number> {
  const inLine = new Set(r.nodes);
  const supply = new Map((r.supplies ?? []).map((x) => [x.storage, x.atMost]));
  const entries = new Set(g.entries);
  const feeds = new Set(g.feeds.map((f) => f.node));
  const conts = new Set(g.continues.map((c) => c.node));
  const ok = (i: number) => inLine.has(i) && g.nodes[i].capacity > 0;
  const between = (i: number) => !inLine.has(i) && g.nodes[i].kind === 'storage';
  const bfs = (seeds: number[], next: (v: number) => number[], stop: (w: number) => boolean): Set<number> => {
    const seen = new Set(seeds);
    const q = [...seeds];
    for (let k = 0; k < q.length; k++) {
      for (const w of next(q[k])) {
        if (seen.has(w)) continue;
        if (ok(w)) { seen.add(w); q.push(w); } else if (stop(w)) seen.add(w);
      }
    }
    return seen;
  };
  const sources = [
    ...r.nodes.filter((i) => ok(i) && (entries.has(i) || feeds.has(i))),
    ...[...supply].filter(([, a]) => a > 0).map(([c]) => c),
  ];
  const fwd = bfs(sources, (v) => g.out[v], between);
  const isExit = (i: number) => conts.has(i) ||
    ((g.nodes[i].kind === 'storage' || g.nodes[i].kind === 'outside') && g.out[i].length === 0 && g.in[i].length > 0);
  const filled = [...new Set(r.nodes.flatMap((i) => g.out[i]).filter(between))];
  const exits = [...r.nodes.filter((i) => ok(i) && isExit(i)), ...filled];
  const bwd = bfs(exits, (v) => g.in[v], (w) => between(w) && (supply.get(w) ?? 0) > 0);
  return new Set([...fwd].filter((i) => bwd.has(i)));
}

/** See FlowLine.path; `carry` = carriers (empty: every node and adjacent storage). */
function pathOf(g: FlowGraph, r: LineResult, carry: Set<number>): FlowPathStep[] {
  const inLine = new Set(r.nodes);
  let set = carry;
  if (set.size === 0) {
    set = new Set(r.nodes);
    for (const i of r.nodes) for (const w of [...g.out[i], ...g.in[i]]) if (!inLine.has(w) && g.nodes[w].kind === 'storage') set.add(w);
  }
  const ids = [...set].sort((a, b) => a - b);
  const indeg = new Map<number, number>(ids.map((i) => [i, 0]));
  // Edges between path nodes; edges out of a storage into a node outside this line are another line's.
  const outs = (i: number) => g.out[i].filter((w) => set.has(w) && (inLine.has(i) || inLine.has(w)));
  for (const i of ids) for (const w of outs(i)) indeg.set(w, indeg.get(w)! + 1);
  const done = new Set<number>();
  const order: number[] = [];
  // Kahn's algorithm, lowest ready id first.
  const heap = new MinHeap();
  for (const i of ids) if (indeg.get(i) === 0) heap.push(i);
  let next = 0; // for cycle breaking: lowest id not yet placed
  while (order.length < ids.length) {
    let v = heap.pop();
    while (v !== undefined && done.has(v)) v = heap.pop();
    if (v === undefined) {
      while (done.has(ids[next])) next++;
      v = ids[next];
    }
    done.add(v);
    order.push(v);
    for (const w of outs(v)) {
      const d = indeg.get(w)! - 1;
      indeg.set(w, d);
      if (d === 0 && !done.has(w)) heap.push(w);
    }
  }
  return order.map((i) => {
    const n = g.nodes[i];
    const step: FlowPathStep = { kind: n.kind, id: n.blockId, pos: n.blocks[0] };
    if (n.reason) step.reason = n.reason;
    return step;
  });
}

class MinHeap {
  private a: number[] = [];
  push(x: number): void {
    const a = this.a;
    a.push(x);
    for (let i = a.length - 1; i > 0;) {
      const p = (i - 1) >> 1;
      if (a[p] <= a[i]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): number | undefined {
    const a = this.a;
    if (a.length === 0) return undefined;
    const top = a[0];
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, rr = l + 1;
        let m = i;
        if (l < a.length && a[l] < a[m]) m = l;
        if (rr < a.length && a[rr] < a[m]) m = rr;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}
