import type { Candidate, Check } from '../types';
import type { Vec3 } from '../../types';

const fmt = (v: Vec3) => v.join('×');

/**
 * Shrinks the structure to the bounding box of its blocks and entity block positions. Refused when the parser skipped
 * malformed block entries: their positions are unknown here, and the raw trim would refuse to drop them.
 */
export const trimCheck: Check = (s) => {
  if (s.skipped) return [];
  const occupied: Vec3[] = [...s.blocks.map((b) => b.pos), ...(s.entities ?? []).map((e) => e.blockPos)];
  if (!occupied.length) return [];
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of occupied) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], p[i]);
      max[i] = Math.max(max[i], p[i]);
    }
  }
  if (min.some((v) => v < 0) || max.some((v, i) => v >= s.size[i])) return []; // something sits outside: leave it
  const size: Vec3 = [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
  let layers = 0;
  for (let i = 0; i < 3; i++) layers += min[i] + (s.size[i] - 1 - max[i]);
  if (layers === 0) return [];
  const offset: Vec3 = [...min];
  const out: Candidate = {
    key: 'trim',
    category: 'size',
    title: `Trim ${layers} empty ${layers === 1 ? 'layer' : 'layers'} (${fmt(s.size)} → ${fmt(size)})`,
    detail: `Placement point moves by ${offset.join(', ')}.`,
    edits: [{ kind: 'trim', offset, size }],
    blocks: [],
    opts: { trimOffset: offset },
  };
  return [out];
};
