import type { Vec3 } from '../types';
import type { FlowGraph } from './types';

/**
 * Line solver (v3a Task 4): splits a FlowGraph into lines, finds loops, folds fixed-share splitters, and runs Dinic
 * max-flow on a node-split graph to get each line's "at most N items/min" and its limiting groups (min cuts).
 *
 * Graph semantics (from buildFlowGraph):
 * - entries: `g.entries` (storage/outside with out-edges and no in-edges) and `feeds` nodes, unlimited supply.
 * - exits: storage/outside nodes with in-edges and no out-edges, and `continues` nodes (downstream unknown → unlimited).
 * - cut storages: storage nodes with both in- and out-edges. They belong to no line; each is an exit of the lines that
 *   fill it and an entry of the lines that empty it, capped there by what the filling lines deliver into it.
 * Determinism: nodes and lines in id order; the min cut is the source-side one (nodes reachable in the residual graph),
 * reported with node ids ascending.
 */

/** A limiting group: node ids (a cut storage id for a storage-fed entry) and their combined capacity, items/min. */
export interface Limit { nodes: number[]; combined: number }
export interface LineResult {
  id: number;
  /** node ids of the line, ascending (cut storages excluded) */
  nodes: number[];
  /** null when not analysed (loop) */
  atMost: number | null;
  limitedBy?: Limit;
  /** up to 3 */
  otherLimits: Limit[];
  partial: { kind: 'continues' | 'fed_by' | 'loop'; pos: Vec3; id: string }[];
  fedFrom?: { storage: Vec3; line: number; atMost: number };
  /** true when the line's only supply is not-followed feeds */
  ifFedFully: boolean;
  /** an 'assumed' node carries flow or limits the line */
  assumed: boolean;
}

const EPS = 1e-9;

/** Dinic max-flow with an iterative DFS. Capacities may be Infinity; an all-Infinity path makes the flow Infinity. */
class MaxFlow {
  head: number[];
  to: number[] = [];
  cap: number[] = [];
  next: number[] = [];
  constructor(readonly n: number) { this.head = new Array(n).fill(-1); }
  /** returns the forward edge index; its flow is `cap[e ^ 1]` */
  add(a: number, b: number, c: number): number {
    const e = this.to.length;
    this.to.push(b, a); this.cap.push(c, 0);
    this.next.push(this.head[a], this.head[b]);
    this.head[a] = e; this.head[b] = e + 1;
    return e;
  }
  private bfs(s: number): Int32Array {
    const level = new Int32Array(this.n).fill(-1);
    level[s] = 0;
    const q = [s];
    for (let i = 0; i < q.length; i++) {
      const v = q[i];
      for (let e = this.head[v]; e !== -1; e = this.next[e]) {
        if (this.cap[e] > EPS && level[this.to[e]] < 0) { level[this.to[e]] = level[v] + 1; q.push(this.to[e]); }
      }
    }
    return level;
  }
  run(s: number, t: number): number {
    let total = 0;
    for (;;) {
      const level = this.bfs(s);
      if (level[t] < 0) return total;
      const it = this.head.slice();
      const path: number[] = [];
      let v = s;
      for (;;) {
        if (v === t) {
          let f = Infinity;
          for (const e of path) f = Math.min(f, this.cap[e]);
          if (f === Infinity) return Infinity;
          for (const e of path) { this.cap[e] -= f; this.cap[e ^ 1] += f; }
          total += f;
          path.length = 0; v = s;
          continue;
        }
        let e = it[v];
        while (e !== -1 && !(this.cap[e] > EPS && level[this.to[e]] === level[v] + 1)) e = this.next[e];
        it[v] = e;
        if (e === -1) {
          if (v === s) break;
          level[v] = -1; // dead end
          const back = path.pop()!;
          v = this.to[back ^ 1];
          it[v] = this.next[it[v]];
          continue;
        }
        path.push(e); v = this.to[e];
      }
    }
  }
  /** nodes reachable from s in the residual graph */
  reach(s: number): Uint8Array {
    const seen = new Uint8Array(this.n);
    seen[s] = 1;
    const q = [s];
    for (let i = 0; i < q.length; i++) {
      for (let e = this.head[q[i]]; e !== -1; e = this.next[e]) {
        if (this.cap[e] > EPS && !seen[this.to[e]]) { seen[this.to[e]] = 1; q.push(this.to[e]); }
      }
    }
    return seen;
  }
}

/** A capacitated network element: a line node, or a cut storage in its entry or exit role. */
interface Elem { node: number; cap: number }

interface Net {
  elems: Elem[];
  /** element index → its in→out edge (filled per solve) */
  edges: [number, number][];
  sources: number[];
  sinks: number[];
}

interface Solved { flow: number; edgeFlow: number[]; cut: number[] }

function solveNet(net: Net, caps: number[]): Solved {
  const k = net.elems.length;
  const S = 2 * k, T = 2 * k + 1;
  const mf = new MaxFlow(2 * k + 2);
  const inner = caps.map((c, i) => mf.add(2 * i, 2 * i + 1, c));
  for (const [a, b] of net.edges) mf.add(2 * a + 1, 2 * b, Infinity);
  for (const i of net.sources) mf.add(S, 2 * i, Infinity);
  for (const i of net.sinks) mf.add(2 * i + 1, T, Infinity);
  const flow = mf.run(S, T);
  const edgeFlow = inner.map((e) => mf.cap[e ^ 1]);
  if (flow === Infinity) return { flow, edgeFlow, cut: [] };
  const seen = mf.reach(S);
  const cut: number[] = [];
  for (let i = 0; i < k; i++) if (seen[2 * i] && !seen[2 * i + 1]) cut.push(i);
  return { flow, edgeFlow, cut };
}

export function solveFlow(g: FlowGraph): LineResult[] {
  const n = g.nodes.length;
  const isCut = (i: number) => g.nodes[i].kind === 'storage' && g.in[i].length > 0 && g.out[i].length > 0;
  const feedsOf = new Map<number, FlowGraph['feeds']>();
  for (const f of g.feeds) feedsOf.set(f.node, [...(feedsOf.get(f.node) ?? []), f]);
  const contOf = new Map<number, FlowGraph['continues']>();
  for (const c of g.continues) contOf.set(c.node, [...(contOf.get(c.node) ?? []), c]);
  const entrySet = new Set(g.entries);

  // 1. Lines: weakly connected components without cut storages (lone nodes without edges, feeds or continues skipped).
  const lineOf = new Int32Array(n).fill(-1);
  const lines: number[][] = [];
  for (let s = 0; s < n; s++) {
    if (lineOf[s] >= 0 || isCut(s)) continue;
    if (g.out[s].length === 0 && g.in[s].length === 0 && !feedsOf.has(s) && !contOf.has(s)) continue;
    const id = lines.length;
    const comp = [s];
    lineOf[s] = id;
    for (let i = 0; i < comp.length; i++) {
      for (const w of [...g.out[comp[i]], ...g.in[comp[i]]]) {
        if (lineOf[w] < 0 && !isCut(w)) { lineOf[w] = id; comp.push(w); }
      }
    }
    lines.push(comp.sort((a, b) => a - b));
  }

  // Cut storages a line fills (exits) and empties (entries).
  const fills = lines.map(() => new Set<number>());
  const empties = lines.map(() => new Set<number>());
  for (let c = 0; c < n; c++) {
    if (!isCut(c)) continue;
    for (const u of g.in[c]) if (lineOf[u] >= 0) fills[lineOf[u]].add(c);
    for (const v of g.out[c]) if (lineOf[v] >= 0) empties[lineOf[v]].add(c);
  }

  // 7. Dependency order: a line waits for every line that fills a storage it empties (Kahn, lowest line id first).
  const fillers = new Map<number, number[]>();
  lines.forEach((_, l) => { for (const c of fills[l]) fillers.set(c, [...(fillers.get(c) ?? []), l]); });
  const deps = lines.map((_, l) => new Set([...empties[l]].flatMap((c) => fillers.get(c) ?? [])));
  const order: number[] = [];
  const done = new Uint8Array(lines.length);
  for (let progress = true; progress;) {
    progress = false;
    for (let l = 0; l < lines.length; l++) {
      if (done[l] || [...deps[l]].some((d) => !done[d])) continue;
      done[l] = 1; order.push(l); progress = true; break;
    }
  }
  // Lines in a storage cycle: solved last, their storage supply from unsolved lines counts as unknown (unlimited).
  for (let l = 0; l < lines.length; l++) if (!done[l]) order.push(l);

  /** what each solved line delivers into each cut storage */
  const delivered = new Map<number, Map<number, number>>();
  const results: LineResult[] = new Array(lines.length);
  const pos = (i: number): Vec3 => g.nodes[i].blocks[0];

  for (const l of order) {
    const nodes = lines[l];
    const partial: LineResult['partial'] = [];
    for (const i of nodes) for (const f of feedsOf.get(i) ?? []) partial.push({ kind: 'fed_by', pos: f.pos, id: f.id });
    for (const i of nodes) for (const c of contOf.get(i) ?? []) partial.push({ kind: 'continues', pos: c.pos, id: c.id });
    const hasFeeds = nodes.some((i) => feedsOf.has(i));
    const ifFedFully = hasFeeds && empties[l].size === 0 && !nodes.some((i) => entrySet.has(i));
    const base = { id: l, nodes, otherLimits: [] as Limit[], ifFedFully };

    // 2. Cycle check (iterative DFS, colours 0 new / 1 on stack / 2 done).
    const loopAt = findCycle(nodes, g.out, lineOf, l);
    if (loopAt !== undefined) {
      partial.push({ kind: 'loop', pos: pos(loopAt), id: g.nodes[loopAt].blockId });
      results[l] = { ...base, atMost: null, partial, assumed: nodes.some((i) => g.nodes[i].source === 'assumed') };
      continue;
    }

    // Network elements: line nodes, then cut storages it fills (exit role), then cut storages it empties (entry role).
    const elems: Elem[] = [];
    const idx = new Map<number, number>();
    for (const i of nodes) { idx.set(i, elems.length); elems.push({ node: i, cap: g.nodes[i].capacity }); }
    const exitIdx = new Map<number, number>();
    for (const c of [...fills[l]].sort((a, b) => a - b)) { exitIdx.set(c, elems.length); elems.push({ node: c, cap: Infinity }); }
    let fedFrom: LineResult['fedFrom'];
    const entryIdx = new Map<number, number>();
    for (const c of [...empties[l]].sort((a, b) => a - b)) {
      const from = (fillers.get(c) ?? []).filter((m) => delivered.has(m));
      const unknown = from.length < (fillers.get(c) ?? []).length;
      const amount = unknown ? Infinity : from.reduce((s, m) => s + (delivered.get(m)!.get(c) ?? 0), 0);
      if (unknown) partial.push({ kind: 'loop', pos: pos(c), id: g.nodes[c].blockId });
      else if (!fedFrom) fedFrom = { storage: pos(c), line: from[0], atMost: amount };
      entryIdx.set(c, elems.length);
      elems.push({ node: c, cap: amount });
    }

    const edges: [number, number][] = [];
    for (const i of nodes) {
      for (const w of g.out[i]) {
        const b = idx.get(w) ?? exitIdx.get(w);
        if (b !== undefined) edges.push([idx.get(i)!, b]);
      }
    }
    for (const [c, e] of entryIdx) for (const w of g.out[c]) if (lineOf[w] === l) edges.push([e, idx.get(w)!]);

    const isExit = (i: number) => contOf.has(i) || ((g.nodes[i].kind === 'storage' || g.nodes[i].kind === 'outside') && g.out[i].length === 0 && g.in[i].length > 0);
    const sources = [...nodes.filter((i) => entrySet.has(i) || feedsOf.has(i)).map((i) => idx.get(i)!), ...entryIdx.values()];
    const sinks = [...nodes.filter(isExit).map((i) => idx.get(i)!), ...exitIdx.values()];

    // 3. Fixed-share folding: D(n) = min(cap, fixed ? k·min D(outs) : Σ D(outs)); exits downstream = Infinity.
    const caps = elems.map((e) => e.cap);
    const outsOf: number[][] = elems.map(() => []);
    for (const [a, b] of edges) outsOf[a].push(b);
    const D = new Array<number>(elems.length).fill(0);
    for (const a of reverseTopo(elems.length, outsOf)) {
      const ds = outsOf[a].map((b) => D[b]);
      const extraExits = contOf.get(elems[a].node)?.length ?? 0;
      for (let k = 0; k < extraExits; k++) ds.push(Infinity);
      const terminal = sinks.includes(a);
      const isLine = idx.get(elems[a].node) === a;
      const fixed = isLine && g.nodes[elems[a].node].split === 'fixed';
      let down: number;
      if (terminal && !contOf.has(elems[a].node)) down = Infinity;
      else if (fixed) down = ds.length ? ds.length * Math.min(...ds) : 0;
      else down = ds.reduce((s, x) => s + x, 0);
      D[a] = Math.min(caps[a], down);
      if (fixed) caps[a] = D[a];
    }

    // 4–5. Max flow and limiting group.
    const net: Net = { elems, edges, sources, sinks };
    const main = solveNet(net, caps);
    const limitOf = (s: Solved, c: number[]): Limit => ({
      nodes: s.cut.map((i) => elems[i].node).sort((a, b) => a - b),
      combined: s.cut.reduce((sum, i) => sum + c[i], 0),
    });
    // No finite cut (unlimited) or an empty one (no supply at all): nothing limits the line.
    const limitedBy = main.flow === Infinity || main.cut.length === 0 ? undefined : limitOf(main, caps);

    // 6. Other limits: lift the current cut, re-solve, up to 3 times while finite.
    const otherLimits: Limit[] = [];
    let cur = caps.slice();
    let cut = main.cut;
    while (limitedBy && otherLimits.length < 3) {
      cur = cur.slice();
      for (const i of cut) cur[i] = Infinity;
      const s = solveNet(net, cur);
      if (s.flow === Infinity || s.cut.length === 0) break;
      otherLimits.push(limitOf(s, cur));
      cut = s.cut;
    }

    const out = new Map<number, number>();
    for (const [c, e] of exitIdx) out.set(c, main.edgeFlow[e]);
    delivered.set(l, out);

    const limitSet = new Set(limitedBy?.nodes ?? []);
    const assumed = nodes.some((i) => g.nodes[i].source === 'assumed' && (main.edgeFlow[idx.get(i)!] > EPS || limitSet.has(i)));
    results[l] = { ...base, atMost: main.flow, limitedBy, otherLimits, partial, fedFrom, assumed };
  }
  return results;
}

/** Lowest node id on a cycle within line `l`, if any (iterative DFS). */
function findCycle(nodes: number[], out: number[][], lineOf: Int32Array, l: number): number | undefined {
  const colour = new Map<number, number>();
  let found: number | undefined;
  for (const s of nodes) {
    if (colour.has(s)) continue;
    const stack: [number, number][] = [[s, 0]];
    const onPath: number[] = [s];
    colour.set(s, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [v, k] = top;
      if (k < out[v].length) {
        top[1]++;
        const w = out[v][k];
        if (lineOf[w] !== l) continue;
        const c = colour.get(w);
        if (c === 1) {
          const cyc = onPath.slice(onPath.indexOf(w));
          const m = Math.min(...cyc);
          found = found === undefined ? m : Math.min(found, m);
        } else if (c === undefined) { colour.set(w, 1); stack.push([w, 0]); onPath.push(w); }
      } else { colour.set(v, 2); stack.pop(); onPath.pop(); }
    }
  }
  return found;
}

/** Reverse topological order of a DAG given by `outs` (sinks first). */
function reverseTopo(k: number, outs: number[][]): number[] {
  const indeg = new Array<number>(k).fill(0);
  for (const o of outs) for (const b of o) indeg[b]++;
  const q: number[] = [];
  for (let i = 0; i < k; i++) if (indeg[i] === 0) q.push(i);
  for (let i = 0; i < q.length; i++) for (const b of outs[q[i]]) if (--indeg[b] === 0) q.push(b);
  return q.reverse();
}
