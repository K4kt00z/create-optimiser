import { read, write, Int8, Int16, Int32, Float32, TAG_TYPE } from 'nbtify';
import { posKey, type Vec3 } from '../types';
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

/**
 * Applies `edits` in order to a deep clone of `raw.root`; every other tag is left as it was. Throws
 * `edit target missing at x,y,z` when no block entry sits at an edit's position. A trim drops block entries (in
 * practice air) that fall outside the new size, since a structure may not hold blocks outside its bounds.
 */
export function applyRawEdits(raw: RawSchematic, edits: Edit[]): RawSchematic {
  const root = clone(raw.root);
  if (!isObj(root) || !Array.isArray(root.blocks) || !Array.isArray(root.palette)) {
    throw new Error('not a vanilla structure');
  }
  const palette = root.palette as unknown[];
  let blocks = root.blocks as unknown[];

  const find = (p: Vec3): number => {
    const k = posKey(p);
    const i = blocks.findIndex((b) => {
      const q = isObj(b) ? nums(b.pos) : null;
      return !!q && posKey(q as Vec3) === k;
    });
    if (i < 0) throw new Error(`edit target missing at ${k}`);
    return i;
  };

  for (const e of edits) {
    switch (e.kind) {
      case 'set-block': {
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
        root.size = size.map((n) => new Int32(n));
        const kept: unknown[] = [];
        for (const b of blocks) {
          const q = isObj(b) ? nums(b.pos) : null;
          if (!q) { kept.push(b); continue; } // malformed entry: leave it alone, the parser skips it anyway
          const np = [q[0] - ox, q[1] - oy, q[2] - oz];
          if (!np.every((n, i) => n >= 0 && n < size[i])) continue;
          (b as Obj).pos = np.map((n) => new Int32(n));
          kept.push(b);
        }
        blocks = root.blocks = kept;
        if (Array.isArray(root.entities)) {
          for (const ent of root.entities) {
            if (!isObj(ent)) continue;
            const p = nums(ent.pos);
            const bp = nums(ent.blockPos);
            if (p) ent.pos = [p[0] - ox, p[1] - oy, p[2] - oz];
            if (bp) ent.blockPos = [bp[0] - ox, bp[1] - oy, bp[2] - oz].map((n) => new Int32(n));
          }
        }
        break;
      }
    }
  }

  return { root, rootName: raw.rootName, compression: raw.compression };
}
