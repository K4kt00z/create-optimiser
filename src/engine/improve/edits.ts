import { posKey, type BlockInstance, type Schematic, type Vec3 } from '../types';
import { IGNORED } from '../nbt/parse';
import type { Edit } from './types';

const inside = (p: Vec3, size: Vec3) => p.every((n, i) => n >= 0 && n < size[i]);

/**
 * Applies `edits` in order to a copy of `s` (never mutates it). Throws `edit target missing at x,y,z` when an edit
 * addresses a position without a block, `use remove-block to remove a block` for a set-block to air, and refuses a
 * trim that would drop a block (`trim would drop block at x,y,z`) or leave an entity outside the structure.
 *
 * Copy-on-write: the result's block list is new, but blocks no edit touches are the input's own objects (a trim gives
 * every block a new object with a new `pos`, sharing `props`/`nbt`); treat the result's blocks as read-only. Blocks
 * keep their relative order (verify relies on this).
 */
export function applyEdits(s: Schematic, edits: Edit[]): Schematic {
  let blocks: (BlockInstance | null)[] = s.blocks.slice(); // removed blocks become holes until compacted
  let entities = s.entities?.map((e) => ({ pos: [...e.pos] as Vec3, blockPos: [...e.blockPos] as Vec3 }));
  let size: Vec3 = [...s.size];
  const compact = () => blocks.filter((b): b is BlockInstance => b !== null);

  const at = (b: BlockInstance | null, p: Vec3) => !!b && b.pos[0] === p[0] && b.pos[1] === p[1] && b.pos[2] === p[2];
  const scan = (p: Vec3, from = 0) => {
    for (let i = from; i < blocks.length; i++) if (at(blocks[i], p)) return i;
    return -1;
  };
  // A few edits scan the list; many share a posKey index (first entry wins, as in the raw file), rebuilt after a trim.
  const useIndex = edits.filter((e) => e.kind !== 'trim').length > 16;
  let index: Map<string, number> | null = null;
  const find = (p: Vec3) => {
    let i: number;
    if (!useIndex) i = scan(p);
    else {
      if (!index) {
        index = new Map();
        for (let j = 0; j < blocks.length; j++) {
          const b = blocks[j];
          if (b && !index.has(posKey(b.pos))) index.set(posKey(b.pos), j);
        }
      }
      const hit = index.get(posKey(p));
      i = hit === undefined ? -1 : blocks[hit] ? hit : scan(p, hit + 1); // first entry removed: a later duplicate
    }
    if (i < 0) throw new Error(`edit target missing at ${posKey(p)}`);
    return i;
  };

  for (const e of edits) {
    switch (e.kind) {
      case 'set-block': {
        if (IGNORED.has(e.id)) throw new Error('use remove-block to remove a block');
        const i = find(e.pos);
        const old = blocks[i]!;
        const b: BlockInstance = { pos: [...old.pos], id: e.id, props: { ...e.props } };
        if (e.keepNbt && old.nbt) b.nbt = structuredClone(old.nbt);
        blocks[i] = b;
        break;
      }
      case 'remove-block':
        blocks[find(e.pos)] = null;
        break;
      case 'set-nbt-int': {
        const i = find(e.pos);
        const b = blocks[i]!;
        blocks[i] = { ...b, pos: [...b.pos], nbt: { ...(b.nbt ? structuredClone(b.nbt) : {}), [e.tag]: e.value } };
        break;
      }
      case 'trim': {
        const sub = (p: Vec3): Vec3 => [p[0] - e.offset[0], p[1] - e.offset[1], p[2] - e.offset[2]];
        size = [...e.size];
        blocks = compact().map((b) => {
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

  const out: Schematic = { ...s, size, blocks: compact() };
  if (entities) out.entities = entities;
  return out;
}
