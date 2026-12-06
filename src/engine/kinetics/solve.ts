import { posKey } from '../types';
import { axisOf, isPositive, opposite, type Direction } from './faces';
import type { KEdge, KGraph, KNode } from './graph';
import type { Source } from './sources';

export interface Network { id: number; nodes: number[]; sources: number[]; status: 'ok' | 'no_source' | 'conflict' }
/**
 * `nodes` per kind:
 * - opposite_direction / ratio_loop: the two neighbouring nodes where the clash was found (one node for a source
 *   seeded against its network's direction); ratio_loop also covers rotation speed controllers whose cogs feed
 *   each other without settling (then: the controller nodes).
 * - sources_disagree: the source already driving the node, the new source, then the contested node where they
 *   first met (omitted when it is the new source itself). One conflict per pair of sources.
 * - over_max_speed: every node above maxRpm.
 */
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
    const add = (kind: Conflict['kind'], nodes: number[], message: string, key = `${kind}:${[...nodes].sort((a, b) => a - b).join(',')}`) => {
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
        disagree(origin[s], s, s, `${where(g, s)} generates ${seed.rpm} rpm but the network runs it at ${cur} rpm; the faster source wins.`);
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
          const c = convey(a, e);
          if (!c) continue;
          const { cand, out } = c;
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
            disagree(origin[b], s, b, `${where(g, origin[b])} and ${where(g, s)} drive ${where(g, b)} at different speeds (${cur} vs ${cand} rpm); the faster source wins.`);
            if (Math.abs(cand) > Math.abs(cur)) {
              // Create's propagateNewSource re-sources the neighbour first, then conveys: on its new source face
              // the target's own modifier is 1, so the stored speed is `out`, not `cand` (which used the old face).
              set(b, out, s, e);
              queue.push(b);
            }
          }
        }
      }
    }

    function disagree(prev: number, s: number, at: number, message: string) {
      add('sources_disagree', at === s ? [prev, s] : [prev, s, at], message, `sources_disagree:${prev},${s}`);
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

  /**
   * Speed conveyed from `a` to `e.to`: `cand` with the target's modifier on its current source face (for
   * comparison), `out` with the target re-sourced to `a` (modifier 1). undefined when nothing is conveyed
   * (powered clutch output).
   */
  function convey(a: number, e: KEdge): { cand: number; out: number } | undefined {
    if (e.kind !== 'directional') return { cand: rpm[a] * e.ratio, out: rpm[a] * e.ratio };
    const face = e.face!;
    const from = axisMod(g.nodes[a], face, srcFace[a]);
    // The target's own modifier only matters once it is driven (else 1); see getRotationSpeedModifier.
    const to = assigned[e.to] ? axisMod(g.nodes[e.to], opposite(face), srcFace[e.to]) : 1;
    if (from === 0 || to === 0) return undefined;
    return { cand: (rpm[a] * from) / to, out: rpm[a] * from };
  }

  // Real sources first; then speed-controlled cogs, re-solving a cog's network whenever the speed its
  // controller hands it changes. Seeds only ever get added (a driven controller stays driven), so this settles
  // within controllerLinks.length + 1 passes; the bound and the conflict below are a defensive backstop.
  for (const net of networks) solveNetwork(net, realSeeds[net.id]);
  const virtualKey = networks.map(() => '');
  let settled = false;
  for (let pass = 0; pass <= controllerLinks.length + 1; pass++) {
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
    if (!changed) { settled = true; break; }
  }

  const conflicts = netConflicts.flat();
  if (!settled) {
    const ctrls = controllerLinks.map((l) => l.controllerNode);
    for (const l of controllerLinks) networks[networkOf[l.cogNode]].status = 'conflict';
    conflicts.push({
      kind: 'ratio_loop',
      nodes: ctrls,
      message: `Rotation speed controllers feed each other in a loop and their speeds did not settle (${ctrls.map((c) => where(g, c)).join(', ')}).`,
    });
  }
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
