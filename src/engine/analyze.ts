import { blockDef, isKnownNonKinetic, loadStress } from './data';
import { buildGraph, type KNode } from './kinetics/graph';
import { solveKinetics } from './kinetics/solve';
import { resolveSources, type Overrides } from './kinetics/sources';
import { computeStress } from './kinetics/stress';
import { machineOf, machineRate } from './machines/rates';
import type {
  AnalysisReport, BlockReport, MachineReport, NetworkReport, Schematic, Vec3, Warning,
} from './types';

const MAX_RPM = 256;
const CHAIN_CONVEYOR = 'create:chain_conveyor';

/** Blocks that never rotate in v1: unsupported kinds, and the steam engine block (only its powered shaft turns). */
const inert = (n: KNode) => n.def.kind === 'unsupported' || !n.def.axis;

function countSorted(counts: Map<string, number>): { id: string; count: number }[] {
  return [...counts]
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Full analysis of a schematic: graph (Task 4) → sources (5) → speeds (6) → stress (7) → machine rates (8).
 * Adds no kinetic rules of its own; it only aggregates and reports.
 */
export function analyze(s: Schematic, o?: Overrides): AnalysisReport {
  const counts = new Map<string, number>();
  for (const b of s.blocks) counts.set(b.id, (counts.get(b.id) ?? 0) + 1);
  const materials = countSorted(counts);
  const unknown = new Map<string, number>();
  for (const [id, n] of counts) if (!blockDef(id) && !isKnownNonKinetic(id)) unknown.set(id, n);

  const g = buildGraph(s);
  const { sources, warnings: sourceWarnings, inputs } = resolveSources(g, s, o);
  const sol = solveKinetics(g, sources, MAX_RPM);
  const stress = computeStress(g, sol, sources);
  const { impact } = loadStress();

  // Warnings: graph, sources, then blocks v1 does not model.
  const warnings: Warning[] = [...g.warnings, ...sourceWarnings];
  if (s.skipped) {
    warnings.push({
      code: 'malformed-block',
      message: `${s.skipped} malformed block ${s.skipped === 1 ? 'entry was' : 'entries were'} skipped (bad position or unknown palette state).`,
    });
  }
  const unsupported = new Map<string, { pos: Vec3; count: number }>();
  let chainConveyor: Vec3 | undefined;
  for (const n of g.nodes) {
    if (n.def.kind === 'unsupported') {
      const u = unsupported.get(n.def.id);
      if (u) u.count++;
      else unsupported.set(n.def.id, { pos: n.block.pos, count: 1 });
    }
    if (n.def.id === CHAIN_CONVEYOR && !chainConveyor) chainConveyor = n.block.pos;
  }
  for (const [id, u] of unsupported) {
    warnings.push({
      code: 'unsupported-block',
      message: `${u.count} × ${id} not modelled: rotation does not pass through ${u.count === 1 ? 'it' : 'them'} in this analysis.`,
      pos: u.pos,
    });
  }
  if (chainConveyor) {
    warnings.push({
      code: 'unsupported-connection',
      message: `Chain links between ${CHAIN_CONVEYOR} blocks are not modelled: each chain conveyor is only connected through its own shafts and cogs.`,
      pos: chainConveyor,
    });
  }

  const overMax = new Set<number>();
  for (const c of sol.conflicts) if (c.kind === 'over_max_speed') for (const i of c.nodes) overMax.add(i);

  const blocks: BlockReport[] = g.nodes.map((n) => {
    if (inert(n)) return { pos: n.block.pos, id: n.block.id };
    const rpm = sol.rpm[n.i];
    return {
      pos: n.block.pos, id: n.block.id, network: sol.networkOf[n.i], rpm,
      stress: (impact[n.block.id] ?? 0) * Math.abs(rpm), overMax: overMax.has(n.i),
    };
  });

  const machines: MachineReport[] = [];
  const machinesByNet = new Map<number, MachineReport[]>();
  for (const n of g.nodes) {
    const m = machineOf(n.block.id);
    if (!m || inert(n)) continue;
    const rpm = sol.rpm[n.i];
    const network = sol.networkOf[n.i];
    const st = stress[network];
    const r: MachineReport = { pos: n.block.pos, id: n.block.id, network, rpm, rate: machineRate(m, rpm), bottleneck: false, assumed: st.assumed };
    // Create: an overstressed network stops (KineticBlockEntity.getSpeed() returns 0); a conflict breaks blocks.
    if (sol.networks[network].status === 'conflict') r.stopped = 'conflict';
    else if (st.overstressed) r.stopped = 'overstressed';
    machines.push(r);
    const list = machinesByNet.get(r.network);
    if (list) list.push(r);
    else machinesByNet.set(r.network, [r]);
  }

  const networks: NetworkReport[] = [];
  for (const net of sol.networks) {
    if (net.nodes.every((i) => inert(g.nodes[i]))) continue;
    const st = stress[net.id];
    const report: NetworkReport = {
      id: net.id, status: net.status,
      capacity: st.capacity, used: st.used, overstressed: st.overstressed, assumed: st.assumed,
      sources: sources
        .filter((src) => sol.networkOf[src.node] === net.id)
        .map((src) => ({ pos: g.nodes[src.node].block.pos, id: g.nodes[src.node].block.id, rpm: src.rpm, assumed: src.assumed })),
    };
    const modelled = (machinesByNet.get(net.id) ?? []).filter((m) => m.rate);
    if (net.status === 'ok' && !st.overstressed && modelled.length >= 2) {
      const slowest = modelled.reduce((a, b) => (b.rate!.opsPerMin < a.rate!.opsPerMin ? b : a));
      slowest.bottleneck = true;
      report.bottleneck = slowest.pos;
    }
    networks.push(report);
  }

  return {
    size: s.size,
    materials,
    networks,
    machines,
    blocks,
    unknownBlocks: countSorted(unknown),
    inputs: inputs.map(({ node, kind, key, value, origin }) =>
      ({ kind, key, pos: g.nodes[node].block.pos, id: g.nodes[node].block.id, value, origin })),
    assumptions: sources.filter((src) => src.assumed && src.assumption).map((src) => src.assumption!),
    warnings,
    conflicts: sol.conflicts,
    createVersion: '6.0.10',
    maxRpm: MAX_RPM,
  };
}
