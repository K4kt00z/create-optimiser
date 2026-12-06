import type { Candidate, Check, Edit } from '../types';
import type { Vec3 } from '../../types';

const SWAPS: { from: string; to: string; noun: string; plural: string }[] = [
  { from: 'create:brass_encased_shaft', to: 'create:andesite_encased_shaft', noun: 'shaft', plural: 'shafts' },
  { from: 'create:brass_encased_cogwheel', to: 'create:andesite_encased_cogwheel', noun: 'cogwheel', plural: 'cogwheels' },
  { from: 'create:brass_encased_large_cogwheel', to: 'create:andesite_encased_large_cogwheel', noun: 'large cogwheel', plural: 'large cogwheels' },
];

export const casingCheck: Check = (s) => {
  const out: Candidate[] = [];
  for (const sw of SWAPS) {
    const edits: Edit[] = [];
    const blocks: Vec3[] = [];
    for (const b of s.blocks) {
      if (b.id !== sw.from) continue;
      edits.push({ kind: 'set-block', pos: b.pos, id: sw.to, props: { ...b.props }, keepNbt: true });
      blocks.push(b.pos);
    }
    if (!edits.length) continue;
    out.push({
      key: `casing:${sw.from}`,
      category: 'cost',
      title: `Swap ${edits.length} brass-encased ${edits.length === 1 ? sw.noun : sw.plural} for andesite-encased`,
      detail: 'Same behaviour, cheaper casing.',
      edits,
      blocks,
    });
  }
  return out;
};
