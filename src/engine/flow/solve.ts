import type { Vec3 } from '../types';
import { maximize, type LPRow } from './lp';
import type { CapSource, FlowGraph } from './types';

/**
 * Line solver (v3a Task 4): splits a FlowGraph into lines, finds loops, and computes each line's "at most N items/min"
 * with its limiting groups.
 *
 * Graph semantics (from buildFlowGraph):
 * - entries: `g.entries` (storage/outside with out-edges and no in-edges) and `feeds` nodes, unlimited supply.
 * - exits: storage/outside nodes with in-edges and no out-edges, and `continues` nodes (downstream unknown → unlimited).
 * - cut storages: storage nodes with both in- and out-edges. They belong to no line; each is an exit of the lines that
 *   fill it and an entry of the lines that empty it.
 *
 * Flow model: maximize the flow into the exits subject to node capacities (node-split in→out ≤ capacity), conservation
 * and, at every fixed-share node with k outputs (continues count as outputs), a fixed share of its flow on each output:
 * equal (brass tunnel FORCED_SPLIT / FORCED_ROUND_ROBIN, arm FORCED_ROUND_ROBIN), or part_i / Σparts from FlowNode.parts
 * (andesite tunnel: 1/64 per side flap, the rest forward). Without fixed-share nodes this is a plain max-flow (Dinic);
 * with them a linear program (lp.ts). A fixed splitter with a blocked branch passes nothing (the forced modes wait for
 * the output; an andesite tunnel's stack stalls), so such a line is marked `assumed`, and when nothing else limits it
 * the dead branch's first node is the limiting group (combined = the line's value, share = k, with part / den for
 * unequal shares); solveFlow gives that node the reason 'leads nowhere' if it has none. A line that delivers 0 with no
 * saturated node names its dead ends (reachable nodes without an output: 'leads nowhere', or 'no valid deposit point'
 * for an arm).
 *
 * Feeds (not-followed blocks) are unlimited supply. When they raise a line's bound above what its followed sources
 * give (re-solved without feeds, storages at their followed supply), the line is `ifFedFully` and `followed` holds the
 * bound from followed sources.
 *
 * Storage supply: what one joint flow problem over everything upstream of a cut storage X can deliver into X (all
 * upstream lines together; other cut storages pass items on and may keep them; every exit may take items; objective =
 * inflow of X). Lines emptying X get that supply as their entry cap there. Each line's headline is then solved alone
 * (an upper bound per line); values passed further downstream always come from the joint problems, so lines sharing
 * a storage share its supply.
 *
 * Lines in a cycle of storage dependencies (a line refilling, directly or through other lines, a storage it empties)
 * are not analysed (`atMost: null`, partial 'loop'), like lines containing a cycle.
 *
 * Limiting group: in the residual graph of the solution (node edges forward when below capacity, backward when
 * carrying flow; links forward, and backward when carrying flow unless they leave a fixed-share node) the nodes
 * reachable from the super-source are found; a fixed-share node passes reachability to its branches only when all of
 * them can still take more (can reach the sink), otherwise only into the branches that cannot. The group is the
 * saturated nodes on the reachable boundary, so a slow branch behind a fixed splitter is named, not the splitter.
 * `combined` = the line's value through that group; `share.of = k` when every group node sits on exactly one branch of
 * the k-way splitter that blocked. Other limits: lift the group's capacities to Infinity and re-solve (≤ 3 times).
 *
 * `assumed` (rule chosen): a line node with source 'assumed' that carries flow or is in the limiting group, or a
 * fixed-share node of the line with a branch that can never pass anything, or a storage the line takes from or is
 * limited by whose supply is assumed (`supplies`).
 *
 * Determinism: nodes and lines in id order; Bland's rule in the simplex; group node ids ascending.
 */

/** A limiting group: node ids (a cut storage id for a storage-fed entry) and the line's value through it, items/min. */
export interface Limit {
  nodes: number[];
  combined: number;
  /**
   * The group is one share of a k-way fixed splitter ("1 of k equal shares, together at most `combined`"). For a split
   * with unequal shares (andesite tunnel) `part` / `den` is the group's branch's share ("gets 62 of every 64 items").
   */
  share?: { of: number; part?: number; den?: number };
}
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
  /** first (lowest id) storage the line empties: `line` = its first filling line, `lines` = all of them */
  fedFrom?: { storage: Vec3; line: number; lines: number[]; atMost: number };
  /**
   * true when `atMost` counts on not-followed feeds (taken as unlimited supply): the line's only supply is feeds, or
   * feeds (on the line or upstream of a storage it empties) raise its bound above what followed sources give.
   */
  ifFedFully: boolean;
  /**
   * When feeds raise the bound of a line that also has followed sources (entries, storages it empties): the bound from
   * followed sources alone (feeds give nothing, storages give their followed supply) and its limiting group.
   */
  followed?: { atMost: number; limitedBy?: Limit };
  assumed: boolean;
  /**
   * Cut storages the line empties, ascending: the joint supply there (its entry cap) and whether that supply rests on
   * assumptions (an assumed node upstream carries flow or limits it, or a fixed splitter there has a dead branch).
   */
  supplies?: { storage: number; atMost: number; assumed: boolean; source: CapSource; followed: number }[];
}

/**
 * `followed`: the supply without not-followed feeds (≤ value). `source`: 'assumed' when `assumed`, else the source of
 * what limits it ('default_config' if any limiting node's is, else 'file').
 */
interface Supply { value: number; assumed: boolean; source: CapSource; followed: number }

const EPS = 1e-9;
const tol = (c: number) => (Number.isFinite(c) ? 1e-7 * (1 + Math.abs(c)) : 0);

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
}

/** A flow network over elements (graph nodes, or a cut storage in its entry or exit role). */
interface Net {
  /** element → graph node id */
  node: number[];
  links: [number, number][];
  sources: number[];
  sinks: Set<number>;
  /** sinks whose inflow is maximized */
  objective: Set<number>;
  /** > 0: fixed-share element with that many outputs (links + continues) */
  fixedK: number[];
  /** per link: its part of a fixed-share element's outputs (1 for an equal split; unused for other elements) */
  linkPart: number[];
  /** per element: the parts of its continues outputs (they leave through its sink), summed */
  contPart: number[];
  /** per fixed-share element: Σ parts of all its outputs (links + continues); output i carries part_i / den */
  den: number[];
}
interface Sol { value: number; flow: number[]; link: number[] }

function solveNet(net: Net, caps: number[]): Sol {
  return net.fixedK.some((k) => k > 0) ? solveLP(net, caps) : solveDinic(net, caps);
}

function solveDinic(net: Net, caps: number[]): Sol {
  const k = caps.length;
  const S = 2 * k, T = 2 * k + 1;
  const mf = new MaxFlow(2 * k + 2);
  const inner = caps.map((c, i) => mf.add(2 * i, 2 * i + 1, c));
  const links = net.links.map(([a, b]) => mf.add(2 * a + 1, 2 * b, Infinity));
  for (const i of net.sources) mf.add(S, 2 * i, Infinity);
  for (const i of net.objective) mf.add(2 * i + 1, T, Infinity);
  const value = mf.run(S, T);
  return { value, flow: inner.map((e) => mf.cap[e ^ 1]), link: links.map((e) => mf.cap[e ^ 1]) };
}

function solveLP(net: Net, caps: number[]): Sol {
  const k = caps.length;
  let nVars = 0;
  const inT: [number, number][][] = caps.map(() => []);
  const outT: [number, number][][] = caps.map(() => []);
  const objective: number[] = [];
  // A fixed-share element's throughput is one variable y; output i carries (part_i / den) × y (Σ shares = 1).
  const y = net.fixedK.map((f) => (f > 0 ? nVars++ : -1));
  for (let v = 0; v < k; v++) if (y[v] >= 0) outT[v].push([y[v], 1]);
  for (const s of net.sources) inT[s].push([nVars++, 1]);
  for (const t of net.sinks) {
    if (y[t] >= 0) {
      if (net.objective.has(t)) objective[y[t]] = (objective[y[t]] ?? 0) + net.contPart[t] / net.den[t];
      continue;
    }
    const v = nVars++;
    outT[t].push([v, 1]);
    if (net.objective.has(t)) objective[v] = 1;
  }
  const linkVar = net.links.map(([a, b], i): [number, number] => {
    const w = y[a] >= 0 ? net.linkPart[i] / net.den[a] : 1;
    const v = y[a] >= 0 ? y[a] : nVars++;
    if (y[a] < 0) outT[a].push([v, 1]);
    inT[b].push([v, w]);
    return [v, w];
  });
  const rows: LPRow[] = [];
  for (let v = 0; v < k; v++) {
    rows.push({ coef: [...inT[v], ...outT[v].map(([j, a]): [number, number] => [j, -a])], op: '=', rhs: 0 });
    if (Number.isFinite(caps[v])) rows.push({ coef: inT[v], op: '<=', rhs: caps[v] });
  }
  const r = maximize({ nVars, objective: Array.from({ length: nVars }, (_, j) => objective[j] ?? 0), rows });
  if (r.value === Infinity) return { value: Infinity, flow: [], link: [] };
  const flow = inT.map((terms) => terms.reduce((s, [j, a]) => s + a * r.x[j], 0));
  return { value: r.value, flow, link: linkVar.map(([v, w]) => w * r.x[v]) };
}

/** Share note of fixed element `a` for branches with these parts: equal split → { of }; unequal → part / den if one part. */
function shareOf(net: Net, a: number, parts: number[]): Limit['share'] | undefined {
  const of = net.fixedK[a];
  if (net.den[a] === of) return { of };
  return parts.length === 1 ? { of, part: parts[0], den: net.den[a] } : undefined;
}

/** Limiting group of a solution (see file comment); `share` = blocking splitter's k when the group is one share. */
function limitGroup(net: Net, caps: number[], sol: Sol): { elems: number[]; share?: Limit['share'] } {
  const k = caps.length;
  const S = 2 * k, T = 2 * k + 1;
  const adj: number[][] = Array.from({ length: 2 * k + 2 }, () => []);
  const radj: number[][] = Array.from({ length: 2 * k + 2 }, () => []);
  const edge = (a: number, b: number) => { adj[a].push(b); radj[b].push(a); };
  const branches: number[][] = caps.map(() => []);
  const branchPart: number[][] = caps.map(() => []);
  for (const s of net.sources) edge(S, 2 * s);
  for (let v = 0; v < k; v++) {
    if (sol.flow[v] < caps[v] - tol(caps[v])) edge(2 * v, 2 * v + 1);
    if (sol.flow[v] > tol(0)) edge(2 * v + 1, 2 * v);
    if (net.objective.has(v) && !(net.fixedK[v] > 0)) edge(2 * v + 1, T);
  }
  net.links.forEach(([a, b], i) => {
    if (net.fixedK[a] > 0) { branches[a].push(b); branchPart[a].push(net.linkPart[i]); return; }
    edge(2 * a + 1, 2 * b);
    if (sol.link[i] > tol(0)) edge(2 * b, 2 * a + 1);
  });
  const fixedInto: number[][] = caps.map(() => []);
  const need = caps.map((_, a) => branches[a].length);
  caps.forEach((_, a) => { for (const b of branches[a]) fixedInto[b].push(a); });

  // Co-reachability: can still take more (reach T). Fixed out-halves need all their branches.
  const coR = new Uint8Array(2 * k + 2);
  const q: number[] = [];
  const mark = (x: number) => { if (!coR[x]) { coR[x] = 1; q.push(x); } };
  mark(T);
  for (let a = 0; a < k; a++) if (net.fixedK[a] > 0 && need[a] === 0) mark(2 * a + 1);
  for (let i = 0; i < q.length; i++) {
    const x = q[i];
    for (const p of radj[x]) mark(p);
    if (x < S && x % 2 === 0) for (const a of fixedInto[x / 2]) if (--need[a] === 0) mark(2 * a + 1);
  }

  // Forward reachability from S. A fixed out-half whose branches cannot all take more enters only the ones that cannot.
  const seen = new Uint8Array(2 * k + 2);
  const fq = [S];
  seen[S] = 1;
  const visit = (x: number) => { if (!seen[x]) { seen[x] = 1; fq.push(x); } };
  const blocked: number[] = [];
  for (let i = 0; i < fq.length; i++) {
    const x = fq[i];
    for (const w of adj[x]) visit(w);
    if (x < S && x % 2 === 1 && net.fixedK[(x - 1) / 2] > 0) {
      const a = (x - 1) / 2;
      if (coR[x]) for (const b of branches[a]) visit(2 * b);
      else { blocked.push(a); for (const b of branches[a]) if (!coR[2 * b]) visit(2 * b); }
    }
  }
  if (seen[T]) return { elems: [] };
  const elems: number[] = [];
  for (let v = 0; v < k; v++) {
    if (seen[2 * v] && !seen[2 * v + 1] && Number.isFinite(caps[v]) && sol.flow[v] >= caps[v] - tol(caps[v])) elems.push(v);
  }
  // Share: the lowest blocked splitter such that every group element lies behind exactly one of its branches.
  const out: number[][] = caps.map(() => []);
  for (const [u, w] of net.links) out[u].push(w);
  for (const a of blocked.sort((x, y) => x - y)) {
    const behind = new Int32Array(k);
    const parts = new Set<number>();
    branches[a].forEach((b, j) => {
      const s = new Uint8Array(k);
      const bq = [b];
      s[b] = 1;
      for (let i = 0; i < bq.length; i++) for (const w of out[bq[i]]) if (!s[w] && w !== a) { s[w] = 1; bq.push(w); }
      for (const v of elems) if (s[v]) { behind[v]++; parts.add(branchPart[a][j]); }
    });
    if (elems.length === 0 || !elems.every((v) => behind[v] === 1)) continue;
    const share = shareOf(net, a, [...parts]);
    if (share) return { elems, share };
  }
  return { elems };
}

export function solveFlow(g: FlowGraph): LineResult[] {
  const n = g.nodes.length;
  const isCut = (i: number) => g.nodes[i].kind === 'storage' && g.in[i].length > 0 && g.out[i].length > 0;
  const feedsOf = new Map<number, FlowGraph['feeds']>();
  for (const f of g.feeds) feedsOf.set(f.node, [...(feedsOf.get(f.node) ?? []), f]);
  const contOf = new Map<number, FlowGraph['continues']>();
  for (const c of g.continues) contOf.set(c.node, [...(contOf.get(c.node) ?? []), c]);
  const entrySet = new Set(g.entries);
  const isExit = (i: number) => contOf.has(i) ||
    ((g.nodes[i].kind === 'storage' || g.nodes[i].kind === 'outside') && g.out[i].length === 0 && g.in[i].length > 0);
  const isSource = (i: number) => entrySet.has(i) || feedsOf.has(i);
  const fixedK = (i: number) => {
    const k = g.out[i].length + (contOf.get(i)?.length ?? 0);
    return g.nodes[i].split === 'fixed' && g.out[i].length > 0 ? k : 0;
  };
  /** parts of node i's out-edge j / of its continues (1 each unless the node has `parts`) */
  const outPart = (i: number, j: number) => g.nodes[i].parts?.out[j] ?? 1;
  const contPart = (i: number) => {
    const p = g.nodes[i].parts?.cont;
    const n = contOf.get(i)?.length ?? 0;
    let sum = 0;
    for (let j = 0; j < n; j++) sum += p?.[j] ?? 1;
    return sum;
  };
  const den = (i: number) => {
    let sum = contPart(i);
    for (let j = 0; j < g.out[i].length; j++) sum += outPart(i, j);
    return sum;
  };
  const pos = (i: number): Vec3 => g.nodes[i].blocks[0];

  // Lines: weakly connected components without cut storages (lone nodes without edges, feeds or continues skipped).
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

  // Cut storages each line fills and empties; filling lines per storage.
  const fills = lines.map(() => new Set<number>());
  const empties = lines.map(() => new Set<number>());
  const fillers = new Map<number, number[]>();
  for (let c = 0; c < n; c++) {
    if (!isCut(c)) continue;
    for (const u of g.in[c]) if (lineOf[u] >= 0) fills[lineOf[u]].add(c);
    for (const v of g.out[c]) if (lineOf[v] >= 0) empties[lineOf[v]].add(c);
    fillers.set(c, [...new Set(g.in[c].map((u) => lineOf[u]).filter((l) => l >= 0))].sort((a, b) => a - b));
  }

  // Storage dependency cycles: line l depends on the lines filling a storage it empties.
  const deps = lines.map((_, l) => [...new Set([...empties[l]].flatMap((c) => fillers.get(c) ?? []))]);
  const reaches = lines.map((_, l) => {
    const seen = new Set<number>(deps[l]);
    const q = [...deps[l]];
    for (let i = 0; i < q.length; i++) for (const d of deps[q[i]]) if (!seen.has(d)) { seen.add(d); q.push(d); }
    return seen;
  });

  // Joint supply of each cut storage (cached).
  const supplies = new Map<number, Supply>();
  const inProgress = new Set<number>();
  const supply = (x: number): Supply => {
    const known = supplies.get(x);
    if (known !== undefined) return known;
    const inU = new Uint8Array(n);
    const U = [x];
    inU[x] = 1;
    for (let i = 0; i < U.length; i++) for (const p of g.in[U[i]]) if (!inU[p]) { inU[p] = 1; U.push(p); }
    // Fixed-share nodes need all their branches: add everything downstream of them (stopping at storages).
    const fq = U.filter((i) => fixedK(i) > 0);
    for (let i = 0; i < fq.length; i++) {
      const v = fq[i];
      if (v === x) continue;
      for (const w of g.out[v]) if (!inU[w]) { inU[w] = 1; U.push(w); if (!isCut(w)) fq.push(w); }
    }
    U.sort((a, b) => a - b);
    const el = new Map(U.map((v, i) => [v, i]));
    const links: [number, number][] = [];
    const linkPart: number[] = [];
    for (const v of U) {
      if (v !== x) g.out[v].forEach((w, j) => { if (el.has(w)) { links.push([el.get(v)!, el.get(w)!]); linkPart.push(outPart(v, j)); } });
    }
    const net: Net = {
      node: U, links,
      sources: U.filter(isSource).map((v) => el.get(v)!),
      sinks: new Set(U.filter((v) => isExit(v) || isCut(v)).map((v) => el.get(v)!)),
      objective: new Set([el.get(x)!]),
      fixedK: U.map((v) => (v === x ? 0 : fixedK(v))),
      linkPart,
      contPart: U.map(contPart),
      den: U.map(den),
    };
    const caps = U.map((v) => (isCut(v) ? Infinity : g.nodes[v].capacity));
    const sol = solveNet(net, caps);
    // Assumed: an assumed node carries flow or limits the supply, or a fixed splitter has a dead branch (as for lines).
    const isAssumed = (v: number) => g.nodes[v].source === 'assumed';
    const group = sol.value === Infinity ? [] : limitGroup(net, caps, sol).elems.map((e) => U[e]);
    const assumed = sol.value === Infinity
      ? U.some(isAssumed)
      : U.some((v, i) => isAssumed(v) && sol.flow[i] > tol(0)) || group.some(isAssumed) || deadBranches(net, caps).length > 0;
    // A cut storage in the group passes on its own supply's source.
    // (A storage whose supply is being computed, in a storage cycle upstream, counts as 'file'.)
    inProgress.add(x);
    const groupSources = group.map((v) => (isCut(v) && v !== x ? (inProgress.has(v) ? 'file' : supply(v).source) : g.nodes[v].source));
    inProgress.delete(x);
    const source: CapSource = assumed ? 'assumed' : groupSources.includes('default_config') ? 'default_config' : 'file';
    let followed = sol.value;
    if (U.some((v) => feedsOf.has(v))) {
      followed = solveNet({ ...net, sources: U.filter((v) => entrySet.has(v)).map((v) => el.get(v)!) }, caps).value;
    }
    const res = { value: sol.value, assumed, source, followed };
    supplies.set(x, res);
    return res;
  };

  return lines.map((nodes, l): LineResult => {
    const partial: LineResult['partial'] = [];
    for (const i of nodes) for (const f of feedsOf.get(i) ?? []) partial.push({ kind: 'fed_by', pos: f.pos, id: f.id });
    for (const i of nodes) for (const c of contOf.get(i) ?? []) partial.push({ kind: 'continues', pos: c.pos, id: c.id });
    const ifFedFully = nodes.some((i) => feedsOf.has(i)) && empties[l].size === 0 && !nodes.some((i) => entrySet.has(i));
    const anyAssumed = nodes.some((i) => g.nodes[i].source === 'assumed');
    const notAnalysed = (at: number[]): LineResult => {
      for (const i of at) partial.push({ kind: 'loop', pos: pos(i), id: g.nodes[i].blockId });
      return { id: l, nodes, atMost: null, otherLimits: [], partial, ifFedFully, assumed: anyAssumed };
    };

    // Storage cycle: a storage this line empties is filled by a line in the same dependency cycle.
    if (reaches[l].has(l)) {
      const at = [...empties[l]].filter((c) => (fillers.get(c) ?? []).some((f) => f === l || (reaches[f].has(l) && reaches[l].has(f))));
      return notAnalysed(at.sort((a, b) => a - b));
    }
    const loopAt = findCycle(nodes, g.out, lineOf, l);
    if (loopAt !== undefined) return notAnalysed([loopAt]);

    // Elements: line nodes, cut storages it fills (exit role), cut storages it empties (entry role, capped by supply).
    const node: number[] = [...nodes];
    const caps = nodes.map((i) => g.nodes[i].capacity);
    const idx = new Map(nodes.map((v, i) => [v, i]));
    const exitIdx = new Map<number, number>();
    for (const c of [...fills[l]].sort((a, b) => a - b)) { exitIdx.set(c, node.length); node.push(c); caps.push(Infinity); }
    let fedFrom: LineResult['fedFrom'];
    const entryIdx = new Map<number, number>();
    const supplied: NonNullable<LineResult['supplies']> = [];
    for (const c of [...empties[l]].sort((a, b) => a - b)) {
      const sup = supply(c);
      const amount = sup.value;
      supplied.push({ storage: c, atMost: amount, assumed: sup.assumed, source: sup.source, followed: sup.followed });
      const from = fillers.get(c) ?? [];
      // Only storages with a filling line (a storage filled straight from another storage has none).
      if (from.length > 0) fedFrom ??= { storage: pos(c), line: from[0], lines: from, atMost: amount };
      entryIdx.set(c, node.length); node.push(c); caps.push(amount);
    }
    const links: [number, number][] = [];
    const linkPart: number[] = [];
    for (const i of nodes) g.out[i].forEach((w, j) => {
      const b = idx.get(w) ?? exitIdx.get(w);
      if (b !== undefined) { links.push([idx.get(i)!, b]); linkPart.push(outPart(i, j)); }
    });
    for (const [c, e] of entryIdx) for (const w of g.out[c]) if (lineOf[w] === l) { links.push([e, idx.get(w)!]); linkPart.push(1); }
    const sinks = new Set([...nodes.filter(isExit).map((i) => idx.get(i)!), ...exitIdx.values()]);
    const net: Net = {
      node, links,
      sources: [...nodes.filter(isSource).map((i) => idx.get(i)!), ...entryIdx.values()],
      sinks, objective: sinks,
      fixedK: node.map((v, e) => (e < nodes.length ? fixedK(v) : 0)),
      linkPart,
      contPart: node.map((v, e) => (e < nodes.length ? contPart(v) : 0)),
      den: node.map((v, e) => (e < nodes.length ? den(v) : 1)),
    };

    const main = solveNet(net, caps);
    const limitOf = (sol: Sol, c: number[], n: Net = net): { limit?: Limit; elems: number[] } => {
      if (sol.value === Infinity) return { elems: [] };
      const gr = limitGroup(n, c, sol);
      if (gr.elems.length === 0) return { elems: [] };
      const limit: Limit = { nodes: gr.elems.map((e) => node[e]).sort((a, b) => a - b), combined: sol.value };
      if (gr.share) limit.share = gr.share;
      return { limit, elems: gr.elems };
    };
    const dead = deadBranches(net, caps);
    let first = limitOf(main, caps);
    // A dead branch carries no flow, so nothing saturates: name the branch's first node (lowest splitter, then branch).
    if (!first.limit && main.value !== Infinity && dead.length > 0) {
      const [a, b, part] = dead[0];
      const nb = g.nodes[node[b]];
      nb.reason ??= 'leads nowhere';
      const share = shareOf(net, a, [part]);
      first = { limit: { nodes: [node[b]], combined: main.value, ...(share ? { share } : {}) }, elems: [b] };
    }
    // Nothing saturates and the line delivers 0: it dead-ends. Name where items stop (the reachable elements without an
    // output), so the line is never silently 0.
    if (!first.limit && main.value !== Infinity && main.value <= tol(0)) {
      const ends = deadEnds(net, caps).filter((e) => e < nodes.length);
      for (const e of ends) {
        const n = g.nodes[node[e]];
        n.reason ??= n.kind === 'arm' && g.out[node[e]].length === 0 && !contOf.has(node[e]) ? 'no valid deposit point' : 'leads nowhere';
      }
      if (ends.length > 0) first = { limit: { nodes: ends.map((e) => node[e]).sort((a, b) => a - b), combined: 0 }, elems: [] };
    }
    const otherLimits: Limit[] = [];
    let cur = caps;
    let lifted = first.elems;
    while (first.limit && lifted.length > 0 && otherLimits.length < 3) {
      cur = cur.slice();
      for (const e of lifted) cur[e] = Infinity;
      const next = limitOf(solveNet(net, cur), cur);
      if (!next.limit) break;
      otherLimits.push(next.limit);
      lifted = next.elems;
    }

    const limitSet = new Set(first.limit?.nodes ?? []);
    // A storage-fed entry brings the assumptions of its supply when it limits the line or the line takes from it.
    const assumedSupply = supplied.some((x) => x.assumed &&
      (limitSet.has(x.storage) || (main.value !== Infinity && main.flow[entryIdx.get(x.storage)!] > tol(0))));
    const assumed = nodes.some((i, e) => g.nodes[i].source === 'assumed' &&
      ((main.value !== Infinity && main.flow[e] > tol(0)) || limitSet.has(i))) || dead.length > 0 || assumedSupply;
    // Feeds count as unlimited supply: re-solve from followed sources alone; if that is lower, the bound is "if fed fully".
    let fedFully = ifFedFully;
    let followed: LineResult['followed'];
    const feedSupply = supplied.some((x) => x.followed < x.atMost - tol(x.atMost));
    if ((nodes.some((i) => feedsOf.has(i)) || feedSupply) && main.value > tol(0)) {
      const fNet: Net = { ...net, sources: [...nodes.filter((i) => entrySet.has(i)).map((i) => idx.get(i)!), ...entryIdx.values()] };
      const fCaps = caps.slice();
      for (const x of supplied) fCaps[entryIdx.get(x.storage)!] = x.followed;
      const fSol = solveNet(fNet, fCaps);
      if (fSol.value < main.value - tol(main.value)) {
        fedFully = true;
        if (fNet.sources.length > 0) {
          const fl = limitOf(fSol, fCaps, fNet).limit;
          followed = { atMost: fSol.value, ...(fl ? { limitedBy: fl } : {}) };
        }
      }
    }
    const res: LineResult = {
      id: l, nodes, atMost: main.value, limitedBy: first.limit, otherLimits, partial, fedFrom, ifFedFully: fedFully, assumed,
    };
    if (followed) res.followed = followed;
    if (supplied.length > 0) res.supplies = supplied;
    return res;
  });
}

/**
 * Dead branches [fixed element, branch element, the branch's part]: no sink can be reached from the branch through
 * elements with capacity > 0. Sorted by splitter, then branch.
 */
function deadBranches(net: Net, caps: number[]): [number, number, number][] {
  const k = caps.length;
  const rin: number[][] = caps.map(() => []);
  for (const [a, b] of net.links) rin[b].push(a);
  const drains = new Uint8Array(k);
  const q: number[] = [];
  for (const t of net.sinks) if (caps[t] > EPS) { drains[t] = 1; q.push(t); }
  for (let i = 0; i < q.length; i++) for (const p of rin[q[i]]) if (!drains[p] && caps[p] > EPS) { drains[p] = 1; q.push(p); }
  return net.links
    .map(([a, b], i): [number, number, number] => [a, b, net.linkPart[i]])
    .filter(([a, b]) => net.fixedK[a] > 0 && !drains[b])
    .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
}

/** Elements reachable from a source through elements with capacity > 0 that are no sink and have no output link. */
function deadEnds(net: Net, caps: number[]): number[] {
  const out: number[][] = caps.map(() => []);
  for (const [a, b] of net.links) out[a].push(b);
  const seen = new Uint8Array(caps.length);
  const q = net.sources.filter((s) => caps[s] > EPS);
  for (const s of q) seen[s] = 1;
  for (let i = 0; i < q.length; i++) for (const w of out[q[i]]) if (!seen[w] && caps[w] > EPS) { seen[w] = 1; q.push(w); }
  return q.filter((v) => out[v].length === 0 && !net.sinks.has(v)).sort((a, b) => a - b);
}

/** Lowest node id on a cycle found within line `l`, if any (iterative DFS). */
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
          const m = Math.min(...onPath.slice(onPath.indexOf(w)));
          found = found === undefined ? m : Math.min(found, m);
        } else if (c === undefined) { colour.set(w, 1); stack.push([w, 0]); onPath.push(w); }
      } else { colour.set(v, 2); stack.pop(); onPath.pop(); }
    }
  }
  return found;
}
