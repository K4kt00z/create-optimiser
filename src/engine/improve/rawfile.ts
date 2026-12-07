import { read, write, Int8, Int16, Int32, Float32, TAG_TYPE } from 'nbtify';
import { posKey, type Vec3 } from '../types';
import { IGNORED } from '../nbt/parse';
import type { Edit } from './types';

/** The original NBT tree plus the format needed to write it back unchanged (Java structures are big-endian). */
export interface RawSchematic { root: unknown; rootName: string | null; compression: 'gzip' | null }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export async function readRaw(bytes: Uint8Array): Promise<RawSchematic> {
  const data = await read(bytes);
  if (data.endian !== 'big' || data.bedrockLevel) throw new Error('not a Java Edition NBT file');
  if (data.compression !== 'gzip' && data.compression !== null) {
    throw new Error(`unsupported NBT compression: ${data.compression}`);
  }
  return { root: data.data, rootName: data.rootName, compression: data.compression };
}

export async function writeRaw(raw: RawSchematic): Promise<Uint8Array> {
  return write(raw.root as Obj, { rootName: raw.rootName, compression: raw.compression, endian: 'big', bedrockLevel: false });
}

/** Deep clone that keeps nbtify's value classes, typed arrays and list tag types. */
function clone<T>(v: T): T {
  if (v instanceof Int8) return new Int8(v.valueOf()) as T;
  if (v instanceof Int16) return new Int16(v.valueOf()) as T;
  if (v instanceof Int32) return new Int32(v.valueOf()) as T;
  if (v instanceof Float32) return new Float32(v.valueOf()) as T;
  if (ArrayBuffer.isView(v)) return (v as unknown as Int32Array).slice() as T;
  if (Array.isArray(v)) {
    const out = v.map(clone);
    const type = (v as { [TAG_TYPE]?: unknown })[TAG_TYPE];
    if (type !== undefined) Object.defineProperty(out, TAG_TYPE, { value: type, configurable: true, enumerable: false, writable: true });
    return out as T;
  }
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) as T;
  }
  return v;
}

const nums = (v: unknown): number[] | null =>
  Array.isArray(v) && v.length === 3 ? v.map(Number) : null;

function samePropsAs(entry: unknown, id: string, props: Record<string, string>): boolean {
  if (!isObj(entry) || String(entry.Name) !== id) return false;
  const have = isObj(entry.Properties) ? entry.Properties : {};
  const keys = Object.keys(have);
  return keys.length === Object.keys(props).length && keys.every((k) => k in props && String(have[k]) === props[k]);
}

/** Gives `arr` the nbtify list type of `like` (so an empty list keeps its element type when written). */
function sameListType<T extends unknown[]>(arr: T, like: unknown): T {
  const type = Array.isArray(like) ? (like as { [TAG_TYPE]?: unknown })[TAG_TYPE] : undefined;
  if (type !== undefined) Object.defineProperty(arr, TAG_TYPE, { value: type, configurable: true, enumerable: false, writable: true });
  return arr;
}

/**
 * Applies `edits` in order to a deep clone of `raw.root`; every other tag is left as it was. Throws
 * `edit target missing at x,y,z` when no block entry (air, structure void and malformed entries do not count) sits
 * at an edit's position and
 * `use remove-block to remove a block` for a set-block to air. A trim drops air / structure-void entries that fall
 * outside the new size, and throws `trim would drop block at x,y,z` for any other block there and
 * `trim would move entity outside the structure` for an entity whose block position leaves the bounds.
 */
export function applyRawEdits(raw: RawSchematic, edits: Edit[]): RawSchematic {
  const root = clone(raw.root);
  if (!isObj(root) || !Array.isArray(root.blocks) || !Array.isArray(root.palette)) {
    throw new Error('not a vanilla structure');
  }
  const palette = root.palette as unknown[];
  let blocks = root.blocks as unknown[];
  const nameOf = (b: Obj): string => {
    const entry = palette[Number(b.state)];
    return isObj(entry) ? String(entry.Name) : '';
  };

  // posKey → index into blocks; rebuilt after remove/trim. Like the parser, entries with a bad pos, a state outside the
  // palette or an air / structure-void state are not blocks, so an edit never lands on them.
  let index: Map<string, number> | null = null;
  const find = (p: Vec3): number => {
    if (!index) {
      index = new Map();
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (!isObj(b)) continue;
        const q = nums(b.pos);
        if (!q || palette[Number(b.state)] === undefined || IGNORED.has(nameOf(b))) continue;
        const k = posKey(q as Vec3);
        if (!index.has(k)) index.set(k, i);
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
        const b = blocks[find(e.pos)] as Obj;
        let state = palette.findIndex((p) => samePropsAs(p, e.id, e.props));
        if (state < 0) {
          state = palette.length;
          palette.push(Object.keys(e.props).length ? { Name: e.id, Properties: { ...e.props } } : { Name: e.id });
        }
        b.state = new Int32(state);
        if (!e.keepNbt) delete b.nbt;
        break;
      }
      case 'remove-block':
        blocks.splice(find(e.pos), 1);
        index = null;
        break;
      case 'set-nbt-int': {
        const b = blocks[find(e.pos)] as Obj;
        if (b.nbt === undefined) b.nbt = {};
        if (!isObj(b.nbt)) throw new Error(`block nbt is not a compound at ${posKey(e.pos)}`);
        b.nbt[e.tag] = new Int32(e.value);
        break;
      }
      case 'trim': {
        const [ox, oy, oz] = e.offset;
        const size = e.size;
        const isIn = (n: number[]) => n.every((v, i) => v >= 0 && v < size[i]);
        root.size = sameListType(size.map((n) => new Int32(n)), root.size);
        const kept: unknown[] = sameListType([], blocks);
        for (const b of blocks) {
          const q = isObj(b) ? nums(b.pos) : null;
          if (!q) { kept.push(b); continue; } // malformed entry: leave it alone, the parser skips it anyway
          const np = [q[0] - ox, q[1] - oy, q[2] - oz];
          if (!isIn(np)) {
            if (IGNORED.has(nameOf(b as Obj))) continue;
            throw new Error(`trim would drop block at ${q.join(',')}`);
          }
          (b as Obj).pos = sameListType(np.map((n) => new Int32(n)), (b as Obj).pos);
          kept.push(b);
        }
        blocks = root.blocks = kept;
        index = null;
        if (Array.isArray(root.entities)) {
          for (const ent of root.entities) {
            if (!isObj(ent)) continue;
            const p = nums(ent.pos);
            const bp = nums(ent.blockPos);
            const np = p && [p[0] - ox, p[1] - oy, p[2] - oz];
            const nbp = bp && [bp[0] - ox, bp[1] - oy, bp[2] - oz];
            const check = nbp ?? (np && np.map(Math.floor));
            if (check && !isIn(check)) throw new Error('trim would move entity outside the structure');
            if (np) ent.pos = sameListType(np, ent.pos);
            if (nbp) ent.blockPos = sameListType(nbp.map((n) => new Int32(n)), ent.blockPos);
          }
        }
        break;
      }
    }
  }

  return { root, rootName: raw.rootName, compression: raw.compression };
}
