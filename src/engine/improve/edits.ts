import { posKey, type BlockInstance, type Schematic, type Vec3 } from '../types';
import { IGNORED } from '../nbt/parse';
import type { Edit } from './types';

const inside = (p: Vec3, size: Vec3) => p.every((n, i) => n >= 0 && n < size[i]);

/**
 * Applies `edits` in order to a copy of `s` (never mutates it). Throws `edit target missing at x,y,z` when an edit
 * addresses a position without a block, `use remove-block to remove a block` for a set-block to air, and refuses a
 * trim that would drop a block (`trim would drop block at x,y,z`) or leave an entity outside the structure.
 */
export function applyEdits(s: Schematic, edits: Edit[]): Schematic {
  let blocks: BlockInstance[] = s.blocks.map((b) => {
    const c: BlockInstance = { pos: [...b.pos], id: b.id, props: { ...b.props } };
    if (b.nbt) c.nbt = structuredClone(b.nbt);
    return c;
  });
  let entities = s.entities?.map((e) => ({ pos: [...e.pos] as Vec3, blockPos: [...e.blockPos] as Vec3 }));
  let size: Vec3 = [...s.size];

  let index: Map<string, number> | null = null; // posKey → index into blocks; rebuilt after remove/trim
  const find = (p: Vec3) => {
    if (!index) {
      index = new Map();
      for (let i = 0; i < blocks.length; i++) {
        const k = posKey(blocks[i].pos);
        if (!index.has(k)) index.set(k, i); // first entry wins, as in the raw file
      }
    }
    const i = index.get(posKey(p));
    if (i === undefined) throw new Error(`edit target missing at ${posKey(p)}`);
    return i;
  };

  for (const e of edits) {
    switch (e.kind) {
      case 'set-block': {
        if (IGNORED.has(e.id)) throw new Error('use remove-block to remove a block');
        const b = blocks[find(e.pos)];
        b.id = e.id;
        b.props = { ...e.props };
        if (!e.keepNbt) delete b.nbt;
        break;
      }
      case 'remove-block':
        blocks.splice(find(e.pos), 1);
        index = null;
        break;
      case 'set-nbt-int': {
        const b = blocks[find(e.pos)];
        b.nbt = { ...(b.nbt ?? {}), [e.tag]: e.value };
        break;
      }
      case 'trim': {
        const sub = (p: Vec3): Vec3 => [p[0] - e.offset[0], p[1] - e.offset[1], p[2] - e.offset[2]];
        size = [...e.size];
        blocks = blocks.map((b) => {
          const pos = sub(b.pos);
          if (!inside(pos, size)) throw new Error(`trim would drop block at ${posKey(b.pos)}`);
          return { ...b, pos };
        });
        entities = entities?.map((x) => {
          const moved = { pos: sub(x.pos), blockPos: sub(x.blockPos) };
          if (!inside(moved.blockPos, size)) throw new Error('trim would move entity outside the structure');
          return moved;
        });
        index = null;
        break;
      }
    }
  }

  const out: Schematic = { ...s, size, blocks };
  if (entities) out.entities = entities;
  return out;
}
