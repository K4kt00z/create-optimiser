import { posKey } from '../types';
import { axisOf, isPositive, opposite, type Direction } from './faces';
import type { KEdge, KGraph, KNode } from './graph';
import type { Source } from './sources';

export interface Network { id: number; nodes: number[]; sources: number[]; status: 'ok' | 'no_source' | 'conflict' }
export interface Conflict { kind: 'opposite_direction' | 'ratio_loop' | 'over_max_speed' | 'sources_disagree'; nodes: number[]; message: string }
export interface KineticSolution {
  rpm: Float64Array;
  networkOf: Int32Array;
  networks: Network[];
  conflicts: Conflict[];
  /**
   * Rotation speed controller → the large cog it drives. The cog's network is solved as a separate network whose
   * source is the cog itself at the controller's target speed, but in Create the cog side's stress is carried by
   * the controller's network (Task 7 accounts for it there).
   */
  controllerLinks: { controllerNode: number; cogNode: number }[];
}

const EPS = 1e-6;

/** Seed of a BFS: a real source, or a speed-controlled cog. */
interface Seed { node: number; rpm: number }

/** RotationPropagator.getAxisModifier for a node whose rotation came in through `src` (undefined: not yet driven). */
function axisMod(n: KNode, face: Direction, src: Direction | undefined): number {
  if (!src) return 1;
  const kind = n.def.kind;
  if (kind === 'gearbox') {
    if (axisOf(face) === axisOf(src)) return face === src ? 1 : -1;
    return isPositive(face) === isPositive(src) ? -1 : 1;
  }
  const powered = n.block.props.powered === 'true';
  // GearshiftBlockEntity / ClutchBlockEntity.getRotationSpeedModifier
  if (kind === 'gearshift' && powered) return face === src ? 1 : -1;
  if (kind === 'clutch' && powered) return face === src ? 1 : 0;
  return 1;
}

const where = (g: KGraph, i: number) => `${g.nodes[i].block.id.replace(/^create:/, '')} at ${posKey(g.nodes[i].block.pos)}`;

export function solveKinetics(g: KGraph, sources: Source[], maxRpm = 256): KineticSolution {
  const n = g.nodes.length;
  const rpm = new Float64Array(n);
  const networkOf = new Int32Array(n).fill(-1);
  const networks: Network[] = [];

  // Networks: connected components over all edges except controller edges (the two sides of a rotation speed
  // controller run at independent speeds).
  for (let start = 0; start < n; start++) {
    if (networkOf[start] !== -1) continue;
    const id = networks.length;
    const nodes: number[] = [];
    networkOf[start] = id;
    const stack = [start];
    while (stack.length) {
      const i = stack.pop()!;
      nodes.push(i);
      for (const e of g.edges[i]) {
        if (e.kind === 'controller' || networkOf[e.to] !== -1) continue;
        networkOf[e.to] = id;
        stack.push(e.to);
      }
    }
    nodes.sort((a, b) => a - b);
    networks.push({ id, nodes, sources: [], status: 'no_source' });
  }

  const realSeeds: Seed[][] = networks.map(() => []);
  for (const s of sources) realSeeds[networkOf[s.node]].push({ node: s.node, rpm: s.rpm });

  const controllerLinks: KineticSolution['controllerLinks'] = [];
  for (const es of g.edges) for (const e of es) {
    if (e.kind === 'controller' && g.nodes[e.from].def.kind === 'speed_controller') {
      controllerLinks.push({ controllerNode: e.from, cogNode: e.to });
    }
  }

  const srcFace: (Direction | undefined)[] = new Array(n);
  const origin = new Int32Array(n);
  const assigned = new Uint8Array(n);
  const netConflicts: Conflict[][] = networks.map(() => []);

  function solveNetwork(net: Network, seeds: Seed[]) {
    const conflicts: Conflict[] = [];
    const seen = new Set<string>();
    const add = (kind: Conflict['kind'], nodes: number[], message: string) => {
      const key = `${kind}:${[...nodes].sort((a, b) => a - b).join(',')}`;
      if (seen.has(key)) return;
      seen.add(key);
      conflicts.push({ kind, nodes, message });
    };
    for (const i of net.nodes) { rpm[i] = 0; assigned[i] = 0; srcFace[i] = undefined; origin[i] = -1; }

    // Fastest first, so the faster source usually claims the network and slower ones only report disagreement.
    const order = [...seeds].sort((a, b) => Math.abs(b.rpm) - Math.abs(a.rpm) || a.node - b.node);
    for (const seed of order) {
      const s = seed.node;
      if (assigned[s]) {
        const cur = rpm[s];
        if (Math.abs(cur - seed.rpm) <= EPS) continue;
        if (cur * seed.rpm < 0) {
          add('opposite_direction', [s], `${where(g, s)} turns at ${seed.rpm} rpm but the network drives it the opposite way (${cur} rpm).`);
          continue;
        }
        add('sources_disagree', [origin[s], s], `${where(g, s)} generates ${seed.rpm} rpm but the network runs it at ${cur} rpm; the faster source wins.`);
        if (Math.abs(seed.rpm) <= Math.abs(cur)) continue;
      }
      rpm[s] = seed.rpm;
      assigned[s] = 1;
      origin[s] = s;
      srcFace[s] = undefined;
      const queue = [s];
      for (let q = 0; q < queue.length; q++) {
        const a = queue[q];
        for (const e of g.edges[a]) {
          if (e.kind === 'controller') continue;
          const cand = convey(a, e);
          if (cand === undefined) continue;
          const b = e.to;
          if (!assigned[b]) {
            set(b, cand, s, e);
            queue.push(b);
            continue;
          }
          const cur = rpm[b];
          if (Math.abs(cur - cand) <= EPS) continue;
          if (cur * cand < 0) {
            add('opposite_direction', [a, b], `${where(g, a)} and ${where(g, b)} are driven in opposite directions (${cand} vs ${cur} rpm).`);
          } else if (origin[b] === s) {
            add('ratio_loop', [a, b], `A loop of gears through ${where(g, a)} and ${where(g, b)} asks for two speeds (${cand} vs ${cur} rpm).`);
          } else {
            add('sources_disagree', [origin[b], s], `${where(g, origin[b])} and ${where(g, s)} drive ${where(g, b)} at different speeds (${cur} vs ${cand} rpm); the faster source wins.`);
            if (Math.abs(cand) > Math.abs(cur)) {
              set(b, cand, s, e);
              queue.push(b);
            }
          }
        }
      }
    }

    net.sources = seeds.map((x) => x.node).sort((a, b) => a - b);
    const broken = conflicts.some((c) => c.kind === 'opposite_direction' || c.kind === 'ratio_loop');
    net.status = broken ? 'conflict' : seeds.length ? 'ok' : 'no_source';
    netConflicts[net.id] = conflicts;
  }

  function set(b: number, v: number, s: number, e: KEdge) {
    rpm[b] = v;
    assigned[b] = 1;
    origin[b] = s;
    srcFace[b] = e.face && opposite(e.face);
  }

  /** Speed conveyed from `a` to `e.to`; undefined when nothing is conveyed (powered clutch output). */
  function convey(a: number, e: KEdge): number | undefined {
    if (e.kind !== 'directional') return rpm[a] * e.ratio;
    const face = e.face!;
    const from = axisMod(g.nodes[a], face, srcFace[a]);
    // The target's own modifier only matters once it is driven (else 1); see getRotationSpeedModifier.
    const to = assigned[e.to] ? axisMod(g.nodes[e.to], opposite(face), srcFace[e.to]) : 1;
    if (from === 0 || to === 0) return undefined;
    return (rpm[a] * from) / to;
  }

  // Real sources first; then speed-controlled cogs, re-solving a cog's network whenever the speed its
  // controller hands it changes (bounded, so controller cycles terminate).
  for (const net of networks) solveNetwork(net, realSeeds[net.id]);
  const virtualKey = networks.map(() => '');
  for (let pass = 0; pass <= networks.length; pass++) {
    const virtual: Seed[][] = networks.map(() => []);
    for (const { controllerNode: c, cogNode: cog } of controllerLinks) {
      const target = g.nodes[c].block.nbt?.ScrollValue;
      if (typeof target !== 'number' || !Number.isFinite(target) || target === 0 || Math.abs(rpm[c]) <= EPS) continue;
      virtual[networkOf[cog]].push({ node: cog, rpm: target });
    }
    let changed = false;
    for (const net of networks) {
      const key = virtual[net.id].map((s) => `${s.node}:${s.rpm}`).join(';');
      if (key === virtualKey[net.id]) continue;
      virtualKey[net.id] = key;
      changed = true;
      solveNetwork(net, [...realSeeds[net.id], ...virtual[net.id]]);
    }
    if (!changed) break;
  }

  const conflicts = netConflicts.flat();
  const over: number[] = [];
  for (let i = 0; i < n; i++) if (Math.abs(rpm[i]) > maxRpm + EPS) over.push(i);
  if (over.length) {
    conflicts.push({
      kind: 'over_max_speed',
      nodes: over,
      message: `${over.length} block${over.length === 1 ? '' : 's'} would turn faster than ${maxRpm} rpm (e.g. ${where(g, over[0])} at ${Math.abs(rpm[over[0]])} rpm).`,
    });
  }

  return { rpm, networkOf, networks, conflicts, controllerLinks };
}
