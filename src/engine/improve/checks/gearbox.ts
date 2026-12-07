import type { Candidate, Check } from '../types';
import { buildGraph, type Direction } from '../../kinetics/graph';
import { posKey } from '../../types';
import { neighbours } from './neighbours';

const AXIS: Record<Direction, 'x' | 'y' | 'z'> = { up: 'y', down: 'y', north: 'z', south: 'z', east: 'x', west: 'x' };

/**
 * Gearboxes that only pass rotation straight through (two opposite faces). Swapping one for a shaft reverses one
 * side; verify catches modelled blocks that care, but it only sees blocks with a non-zero rpm. So a gearbox is only
 * offered when its network has a source turning it (|rpm| > 0), no block of the network is next to an addon or
 * unsupported block, and no block of the network has a shaft face leaving the structure.
 */
export const gearboxCheck: Check = (s, report) => {
  const g = buildGraph(s);
  const nb = neighbours(s);
  const at = new Map<string, { network?: number; rpm?: number }>();
  for (const b of report.blocks) if (!at.has(posKey(b.pos))) at.set(posKey(b.pos), b);
  const nets = new Map(report.networks.map((n) => [n.id, n]));
  /** per network: everything it touches is visible to the analysis (memoised) */
  const visible = new Map<number, boolean>();
  const isVisible = (net: number) => {
    let v = visible.get(net);
    if (v === undefined) {
      v = g.nodes.every((m) => at.get(posKey(m.block.pos))?.network !== net
        || (!nb.opaqueAt(m.block.pos) && !nb.exitsStructure(m.block)));
      visible.set(net, v);
    }
    return v;
  };

  const out: Candidate[] = [];
  for (const n of g.nodes) {
    if (n.block.id !== 'create:gearbox') continue;
    const faces = new Set<Direction>();
    for (const e of g.edges[n.i]) if (e.kind === 'directional' && e.face) faces.add(e.face);
    if (faces.size !== 2) continue;
    const axes = new Set([...faces].map((f) => AXIS[f]));
    if (axes.size !== 1) continue; // two faces on one axis are opposite
    const r = at.get(posKey(n.block.pos));
    if (r?.network === undefined || !(Math.abs(r.rpm ?? 0) > 0)) continue; // not turning: verify could not see a reversal
    if (!nets.get(r.network)?.sources.length || !isVisible(r.network)) continue;
    const axis = [...axes][0];
    const [x, y, z] = n.block.pos;
    out.push({
      key: `gearbox:${x},${y},${z}`,
      category: 'cost',
      title: `Replace gearbox at ${x}, ${y}, ${z} with an andesite-encased shaft`,
      detail: "It only passes rotation straight through. Rotation on one side reverses; only offered when everything affected doesn't care about direction.",
      edits: [{ kind: 'set-block', pos: n.block.pos, id: 'create:andesite_encased_shaft', props: { axis }, keepNbt: false }],
      blocks: [n.block.pos],
    });
  }
  return out;
};
