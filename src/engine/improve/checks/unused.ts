import type { Candidate, Check, Edit } from '../types';
import { blockDef, isKnownNonKinetic, type BlockKind } from '../../data';
import { posKey, type Vec3 } from '../../types';
import { buildGraph } from '../../kinetics/graph';
import { DIR_VEC, shaftFaces } from '../../kinetics/faces';

const TRANSMISSION = new Set<BlockKind>([
  'shaft', 'cog', 'large_cog', 'encased_cog', 'encased_large_cog', 'gearbox', 'chain_drive',
  'adjustable_chain_gearshift', 'clutch', 'gearshift',
]);
const GAUGES = new Set(['create:speedometer', 'create:stressometer']);

const FACES: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

const cmp = (a: Vec3, b: Vec3) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const fmt = (p: Vec3) => `${p[0]}, ${p[1]}, ${p[2]}`;

/**
 * Transmission parts (shafts, cogs, gearboxes, …) that lead nowhere. Anchors are non-transmission kinetic nodes and
 * transmission nodes face-adjacent to an addon or unsupported block, or with a shaft face pointing out of the structure. Non-anchor transmission leaves are pruned repeatedly;
 * each connected group of pruned nodes is one candidate. A network with no anchor at all is one candidate whole.
 */
export const unusedCheck: Check = (s) => {
  const g = buildGraph(s);
  const ids = new Map<string, string>();
  for (const b of s.blocks) if (!ids.has(posKey(b.pos))) ids.set(posKey(b.pos), b.id);
  /** an addon block or an unsupported (unmodelled) kinetic block on a face: it may take rotation from the node */
  const opaqueAt = (p: Vec3) => FACES.some((d) => {
    const id = ids.get(posKey([p[0] + d[0], p[1] + d[1], p[2] + d[2]]));
    if (id === undefined) return false;
    const def = blockDef(id);
    return def ? def.kind === 'unsupported' : !isKnownNonKinetic(id);
  });
  /** a shaft face pointing out of the structure may drive something outside the schematic */
  const exitsStructure = (i: number) => shaftFaces(g.nodes[i].block, g.nodes[i].def).some((f) => {
    const p = g.nodes[i].block.pos;
    const d = DIR_VEC[f];
    return [p[0] + d[0], p[1] + d[1], p[2] + d[2]].some((v, k) => v < 0 || v >= s.size[k]);
  });

  const n = g.nodes.length;
  const adj: Set<number>[] = g.nodes.map((_, i) => new Set(g.edges[i].map((e) => e.to).filter((t) => t !== i)));
  const transmission = g.nodes.map((x) => TRANSMISSION.has(x.def.kind) || GAUGES.has(x.block.id));
  const anchor = g.nodes.map((x, i) => !transmission[i] || opaqueAt(x.block.pos) || exitsStructure(i));

  // connected components (networks)
  const comp = new Array<number>(n).fill(-1);
  const comps: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (comp[i] >= 0) continue;
    const members: number[] = [];
    comp[i] = comps.length;
    const stack = [i];
    while (stack.length) {
      const u = stack.pop()!;
      members.push(u);
      for (const v of adj[u]) if (comp[v] < 0) { comp[v] = comp[i]; stack.push(v); }
    }
    comps.push(members);
  }

  const dead = new Array<boolean>(n).fill(false);
  for (const members of comps) {
    if (members.some((i) => anchor[i])) continue;
    for (const i of members) dead[i] = true; // no anchor: every node is transmission and unused
  }
  // prune non-anchor leaves in networks that have anchors
  const degree = adj.map((a) => a.size);
  const queue: number[] = [];
  for (let i = 0; i < n; i++) if (!dead[i] && !anchor[i] && degree[i] <= 1) queue.push(i);
  while (queue.length) {
    const u = queue.pop()!;
    if (dead[u]) continue;
    dead[u] = true;
    for (const v of adj[u]) {
      if (dead[v]) continue;
      degree[v]--;
      if (!anchor[v] && degree[v] <= 1) queue.push(v);
    }
  }

  // group dead nodes into connected groups
  const seen = new Array<boolean>(n).fill(false);
  const out: Candidate[] = [];
  for (let i = 0; i < n; i++) {
    if (!dead[i] || seen[i]) continue;
    const group: Vec3[] = [];
    seen[i] = true;
    const stack = [i];
    while (stack.length) {
      const u = stack.pop()!;
      group.push(g.nodes[u].block.pos);
      for (const v of adj[u]) if (dead[v] && !seen[v]) { seen[v] = true; stack.push(v); }
    }
    group.sort(cmp);
    const edits: Edit[] = group.map((pos) => ({ kind: 'remove-block', pos }));
    const listed = group.slice(0, 3).map(fmt).join('; ') + (group.length > 3 ? '; …' : '');
    out.push({
      key: `unused:${posKey(group[0])}`,
      category: 'tidy',
      title: `Remove ${group.length} unused ${group.length === 1 ? 'shaft/cog' : 'shafts/cogs'} at ${listed}`,
      detail: 'Connected to nothing that uses rotation. May be decorative or structural.',
      edits,
      blocks: group,
    });
  }
  out.sort((a, b) => cmp(a.blocks[0], b.blocks[0]));
  return out;
};
