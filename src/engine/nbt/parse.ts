import { read } from 'nbtify';
import type { BlockInstance, Schematic, Vec3 } from '../types';

export type SchematicErrorCode = 'not-nbt' | 'litematic' | 'worldedit' | 'not-structure';

export class SchematicError extends Error {
  readonly code: SchematicErrorCode;
  constructor(code: SchematicErrorCode, message: string) {
    super(message);
    this.name = 'SchematicError';
    this.code = code;
  }
}

/** Block ids the parser leaves out of `Schematic.blocks` (air and structure void). */
export const IGNORED = new Set([
  'minecraft:air',
  'minecraft:cave_air',
  'minecraft:void_air',
  'minecraft:structure_void',
]);

/** Convert nbtify value classes / typed arrays into plain JS values. */
function toPlain(v: unknown): unknown {
  if (v instanceof Number) return v.valueOf();
  if (v instanceof String) return v.valueOf();
  if (v instanceof Boolean) return v.valueOf();
  if (typeof v === 'bigint') return Number(v);
  if (ArrayBuffer.isView(v)) return Array.from(v as unknown as ArrayLike<number | bigint>, (x) => Number(x));
  if (Array.isArray(v)) return v.map(toPlain);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toPlain(x)]));
  }
  return v;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

function vec3(v: unknown): Vec3 | null {
  const a = toPlain(v);
  if (Array.isArray(a) && a.length === 3 && a.every((n) => typeof n === 'number')) {
    return [a[0], a[1], a[2]];
  }
  return null;
}

export async function parseSchematic(bytes: Uint8Array): Promise<Schematic> {
  let root: Obj;
  try {
    const data = await read(bytes);
    const r = data.data as unknown;
    if (!isObj(r)) throw new Error('root is not a compound');
    root = r;
  } catch {
    throw new SchematicError(
      'not-nbt',
      'This file is not a valid NBT schematic. Export a vanilla structure (.nbt) from Create or a structure block.',
    );
  }

  if ('Regions' in root && 'Metadata' in root) {
    throw new SchematicError('litematic', 'Litematica (.litematic) files are not supported. Use a Create schematic (.nbt) instead.');
  }
  if ('Schematic' in root || ('BlockData' in root && 'Palette' in root)) {
    throw new SchematicError('worldedit', 'WorldEdit/Sponge (.schem) files are not supported. Use a Create schematic (.nbt) instead.');
  }

  const size = vec3(root.size);
  const palette = root.palette;
  const blocks = root.blocks;
  if (!size || !Array.isArray(palette) || !Array.isArray(blocks)) {
    throw new SchematicError('not-structure', 'This NBT file is not a vanilla structure (missing size, palette or blocks).');
  }

  const states = palette.map((p) => {
    const o = isObj(p) ? p : {};
    const props: Record<string, string> = {};
    if (isObj(o.Properties)) {
      for (const [k, v] of Object.entries(o.Properties)) props[k] = String(toPlain(v));
    }
    return { id: String(toPlain(o.Name)), props };
  });

  const out: BlockInstance[] = [];
  let skipped = 0; // malformed entries: not a compound, bad pos, or a state index outside the palette
  for (const b of blocks) {
    if (!isObj(b)) { skipped++; continue; }
    const pos = vec3(b.pos);
    const state = states[Number(toPlain(b.state))];
    if (!pos || !state) { skipped++; continue; }
    if (IGNORED.has(state.id)) continue;
    const inst: BlockInstance = { pos, id: state.id, props: { ...state.props } };
    if (isObj(b.nbt)) inst.nbt = toPlain(b.nbt) as Record<string, unknown>;
    out.push(inst);
  }

  const schematic: Schematic = { size, blocks: out };
  if (skipped > 0) schematic.skipped = skipped;
  // Entity positions only; malformed entries are skipped silently (entity data is not analysed). A missing blockPos is
  // floor(pos) and a missing pos is blockPos, so every entity a trim of the raw file checks is in the model too.
  const entities: NonNullable<Schematic['entities']> = [];
  for (const e of Array.isArray(root.entities) ? root.entities : []) {
    if (!isObj(e)) continue;
    const pos = vec3(e.pos);
    const blockPos = vec3(e.blockPos) ?? (pos && (pos.map(Math.floor) as Vec3));
    if (blockPos) entities.push({ pos: pos ?? [...blockPos], blockPos });
  }
  if (entities.length > 0) schematic.entities = entities;
  if (typeof toPlain(root.DataVersion) === 'number') schematic.dataVersion = toPlain(root.DataVersion) as number;
  return schematic;
}
