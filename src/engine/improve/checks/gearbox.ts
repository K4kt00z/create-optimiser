import type { Candidate, Check } from '../types';
import { buildGraph, type Direction } from '../../kinetics/graph';

const AXIS: Record<Direction, 'x' | 'y' | 'z'> = { up: 'y', down: 'y', north: 'z', south: 'z', east: 'x', west: 'x' };

export const gearboxCheck: Check = (s) => {
  const g = buildGraph(s);
  const out: Candidate[] = [];
  for (const n of g.nodes) {
    if (n.block.id !== 'create:gearbox') continue;
    const faces = new Set<Direction>();
    for (const e of g.edges[n.i]) if (e.kind === 'directional' && e.face) faces.add(e.face);
    if (faces.size !== 2) continue;
    const axes = new Set([...faces].map((f) => AXIS[f]));
    if (axes.size !== 1) continue; // two faces on one axis are opposite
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
