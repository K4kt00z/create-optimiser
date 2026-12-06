import { posKey, type BlockInstance, type Schematic, type Vec3 } from '../types';
import type { Edit } from './types';

const missing = (p: Vec3) => new Error(`edit target missing at ${posKey(p)}`);
const inside = (p: Vec3, size: Vec3) => p.every((n, i) => n >= 0 && n < size[i]);

/**
 * Applies `edits` in order to a copy of `s` (never mutates it). Throws `edit target missing at x,y,z` when an edit
 * addresses a position without a block. A trim shifts blocks and entities by −offset and drops blocks that fall
 * outside the new size (the raw file's air entries do; the model has none there for a valid trim).
 */
export function applyEdits(s: Schematic, edits: Edit[]): Schematic {
  let blocks: BlockInstance[] = s.blocks.map((b) => {
    const c: BlockInstance = { pos: [...b.pos], id: b.id, props: { ...b.props } };
    if (b.nbt) c.nbt = structuredClone(b.nbt);
    return c;
  });
  let entities = s.entities?.map((e) => ({ pos: [...e.pos] as Vec3, blockPos: [...e.blockPos] as Vec3 }));
  let size: Vec3 = [...s.size];

  const find = (p: Vec3) => {
    const k = posKey(p);
    const i = blocks.findIndex((b) => posKey(b.pos) === k);
    if (i < 0) throw missing(p);
    return i;
  };

  for (const e of edits) {
    switch (e.kind) {
      case 'set-block': {
        const b = blocks[find(e.pos)];
        b.id = e.id;
        b.props = { ...e.props };
        if (!e.keepNbt) delete b.nbt;
        break;
      }
      case 'remove-block':
        blocks.splice(find(e.pos), 1);
        break;
      case 'set-nbt-int': {
        const b = blocks[find(e.pos)];
        b.nbt = { ...(b.nbt ?? {}), [e.tag]: e.value };
        break;
      }
      case 'trim': {
        const sub = (p: Vec3): Vec3 => [p[0] - e.offset[0], p[1] - e.offset[1], p[2] - e.offset[2]];
        size = [...e.size];
        blocks = blocks.map((b) => ({ ...b, pos: sub(b.pos) })).filter((b) => inside(b.pos, size));
        entities = entities?.map((x) => ({ pos: sub(x.pos), blockPos: sub(x.blockPos) }));
        break;
      }
    }
  }

  const out: Schematic = { ...s, size, blocks };
  if (entities) out.entities = entities;
  return out;
}
