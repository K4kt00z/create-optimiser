import type { AnalysisReport, Schematic, Vec3, Warning } from '../types';
import { buildFlowGraph } from './graph';
import { solveFlow, type LineResult } from './solve';
import type { CapSource, FlowGraph, FlowKind } from './types';

/*
 * Item-flow report (v3a Task 5): buildFlowGraph → solveFlow, presented per line. A separate object from the v1
 * AnalysisReport, which stays unchanged.
 *
 * Numbers: every rate in the report (atMost, Limit.combined, fedFrom.atMost, limiting-block capacities, block rates)
 * goes through `roundRate` — LP float noise within 1e-9 of an integer snaps to it, anything else keeps 2 decimals
 * (the UI formats further). Infinity stays Infinity.
 */

export interface FlowPathStep { kind: FlowKind; id: string; pos: Vec3 }
export interface LimitingBlock { id: string; pos: Vec3; capacity: number; source: CapSource }

export interface FlowLine extends Omit<LineResult, 'flows'> {
  /**
   * Display order: the line's nodes carrying flow (all of them when it carries none or is not analysed) plus the cut
   * storages it empties or fills, in topological order along the graph's edges (ties: lowest node id; a cycle is
   * broken at its lowest remaining node). One step per node, at its first block.
   */
  path: FlowPathStep[];
  /**
   * `limitedBy.nodes` resolved to blocks (the node's first block). capacity = the node's capacity; a storage-fed
   * entry (a cut storage, capacity Infinity on the node) shows the supply instead (`limitedBy.combined`).
   */
  limitedByBlocks?: LimitingBlock[];
}

export interface FlowReport {
  lines: FlowLine[];
  /**
   * Flow through each block in the line's solution, items/min: every block of every line node (multi-block belt
   * ranges, double chests and vaults give one entry per block). Not included: outside nodes (no block), cut storages
   * between lines (they belong to no line), lines not analysed or with an unbounded value.
   */
  blockRates: { pos: Vec3; line: number; itemsPerMin: number }[];
  warnings: Warning[];
}

/** Report rounding: within 1e-9 of an integer → that integer, else 2 decimals. Never -0. */
export function roundRate(v: number): number {
  if (!Number.isFinite(v)) return v;
  const i = Math.round(v);
  const r = Math.abs(v - i) <= 1e-9 ? i : Math.round(v * 100) / 100;
  return r === 0 ? 0 : r;
}

const FLOW_EPS = 1e-9;

export function analyzeFlow(s: Schematic, report: AnalysisReport): FlowReport {
  const g = buildFlowGraph(s, report);
  const results = solveFlow(g);
  const blockRates: FlowReport['blockRates'] = [];
  const lines = results.map((r): FlowLine => {
    const { flows, ...rest } = r;
    const line: FlowLine = {
      ...rest,
      atMost: r.atMost === null ? null : roundRate(r.atMost),
      otherLimits: r.otherLimits.map(roundLimit),
      path: pathOf(g, r),
    };
    if (r.limitedBy) {
      line.limitedBy = roundLimit(r.limitedBy);
      line.limitedByBlocks = r.limitedBy.nodes.map((i) => {
        const n = g.nodes[i];
        const cap = n.kind === 'storage' && !Number.isFinite(n.capacity) ? r.limitedBy!.combined : n.capacity;
        return { id: n.blockId, pos: n.blocks[0], capacity: roundRate(cap), source: n.source };
      });
    } else delete line.limitedBy;
    if (r.fedFrom) line.fedFrom = { ...r.fedFrom, atMost: roundRate(r.fedFrom.atMost) };
    else delete line.fedFrom;
    if (flows) {
      for (const i of r.nodes) {
        const n = g.nodes[i];
        const f = flows.get(i) ?? 0;
        if (n.kind === 'outside' || !Number.isFinite(f)) continue;
        const itemsPerMin = roundRate(f);
        for (const pos of n.blocks) blockRates.push({ pos, line: r.id, itemsPerMin });
      }
    }
    return line;
  });
  return { lines, blockRates, warnings: g.warnings };
}

const roundLimit = <T extends { combined: number }>(l: T): T => ({ ...l, combined: roundRate(l.combined) });

/** See FlowLine.path. */
function pathOf(g: FlowGraph, r: LineResult): FlowPathStep[] {
  const carries = (i: number) => (r.flows?.get(i) ?? 0) > FLOW_EPS;
  const anyFlow = r.flows !== undefined && r.nodes.some(carries);
  const set = new Set<number>(anyFlow ? r.nodes.filter(carries) : r.nodes);
  // Cut storages next to the line (they are not line nodes): those the solution moves items through, or all.
  const inLine = new Set(r.nodes);
  for (const i of r.nodes) {
    for (const w of [...g.out[i], ...g.in[i]]) {
      if (inLine.has(w) || g.nodes[w].kind !== 'storage') continue;
      if (!anyFlow || carries(w)) set.add(w);
    }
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
  return order.map((i) => ({ kind: g.nodes[i].kind, id: g.nodes[i].blockId, pos: g.nodes[i].blocks[0] }));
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
