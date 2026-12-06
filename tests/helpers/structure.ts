import { write, Int32, Float32 } from 'nbtify';
import type { Vec3 } from '../../src/engine/types';

export interface StructureSpec {
  size: Vec3;
  blocks: { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> }[];
  /** Written as vanilla structure entities: `pos` as a Double list, `blockPos` as an Int list. */
  entities?: { pos: [number, number, number]; blockPos: Vec3; nbt: Record<string, unknown> }[];
}

const INT_KEYS = new Set(['ScrollValue', 'FlowScore', 'Length', 'Index']);
const FLOAT_KEYS = new Set(['Speed', 'EnginePower', 'LastGenerated']);

function encodeNbt(key: string, v: unknown): unknown {
  if (typeof v === 'number') {
    if (FLOAT_KEYS.has(key)) return new Float32(v);
    if (INT_KEYS.has(key)) return new Int32(v);
    return Number.isInteger(v) ? new Int32(v) : v;
  }
  if (key === 'Controller' && Array.isArray(v)) return Int32Array.from(v as number[]);
  if (Array.isArray(v)) return v.map((x) => encodeNbt(key, x));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encodeNbt(k, x)]));
  }
  return v;
}

/** Writes vanilla structure NBT (as 1.21.1 StructureTemplate does). */
export async function buildStructureNbt(spec: StructureSpec, gzip = true): Promise<Uint8Array> {
  const palette: { Name: string; Properties?: Record<string, string> }[] = [];
  const index = new Map<string, number>();
  const blocks = spec.blocks.map((b) => {
    const props = b.props ?? {};
    const key = b.id + JSON.stringify(Object.entries(props).sort());
    let state = index.get(key);
    if (state === undefined) {
      state = palette.length;
      index.set(key, state);
      palette.push(Object.keys(props).length ? { Name: b.id, Properties: props } : { Name: b.id });
    }
    const out: Record<string, unknown> = {
      pos: b.pos.map((n) => new Int32(n)),
      state: new Int32(state),
    };
    if (b.nbt) out.nbt = encodeNbt('', b.nbt);
    return out;
  });
  const root = {
    DataVersion: new Int32(3955),
    size: spec.size.map((n) => new Int32(n)),
    palette,
    blocks,
    entities: (spec.entities ?? []).map((e) => ({
      pos: [...e.pos],
      blockPos: e.blockPos.map((n) => new Int32(n)),
      nbt: encodeNbt('', e.nbt),
    })),
  };
  return write(root, { rootName: '', compression: gzip ? 'gzip' : undefined });
}
