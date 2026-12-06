import { loadStress } from '../data';
import type { KGraph } from './graph';
import type { KineticSolution } from './solve';
import type { Source } from './sources';

export interface NetworkStress { network: number; capacity: number; used: number; overstressed: boolean; assumed: boolean }

/**
 * Stress per network (same order as `sol.networks`). capacity = Σ capacityPerRpm × |generated rpm| of the sources (KineticBlockEntity.getActualCapacityOf);
 * used = Σ impact × |rpm| of every node. The cog side of a rotation speed controller shares the controller's stress
 * pool (resolved transitively): its consumers count towards the controller side's `used`, and both networks report
 * the same pooled values. `overstressed` is never set for a pool whose root network has no source.
 */
export function computeStress(g: KGraph, sol: KineticSolution, sources: Source[]): NetworkStress[] {
  const { impact } = loadStress();
  const nets = sol.networks;

  // Pool root of each network: cog-side network → controller-side network, transitively.
  const parent = nets.map((n) => n.id);
  const find = (x: number): number => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
  for (const l of sol.controllerLinks) {
    const ctrl = find(sol.networkOf[l.controllerNode]);
    const cogNet = find(sol.networkOf[l.cogNode]);
    if (ctrl !== cogNet) parent[cogNet] = ctrl;
  }

  const capacity = new Float64Array(nets.length);
  const used = new Float64Array(nets.length);
  const assumed = new Array<boolean>(nets.length).fill(false);

  for (const s of sources) {
    const root = find(sol.networkOf[s.node]);
    capacity[root] += s.capacityPerRpm * Math.abs(s.rpm); // Create: capacity × |generated speed|, not network speed
    if (s.assumed) assumed[root] = true;
  }
  for (const node of g.nodes) {
    const root = find(sol.networkOf[node.i]);
    used[root] += (impact[node.block.id] ?? 0) * Math.abs(sol.rpm[node.i]);
  }

  return nets.map((n) => {
    const r = find(n.id);
    return {
      network: n.id,
      capacity: capacity[r],
      used: used[r],
      overstressed: nets[r].status !== 'no_source' && used[r] > capacity[r],
      assumed: assumed[r],
    };
  });
}
