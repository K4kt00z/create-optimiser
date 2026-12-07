import { describe, it, expect } from 'vitest';
import { write, Int32 } from 'nbtify';
import { parseSchematic, SchematicError } from '../../src/engine/nbt/parse';
import { buildStructureNbt } from '../helpers/structure';

const base = {
  size: [2, 1, 1] as [number, number, number],
  blocks: [
    { pos: [0, 0, 0] as [number, number, number], id: 'create:shaft', props: { axis: 'x' } },
    { pos: [1, 0, 0] as [number, number, number], id: 'minecraft:stone' },
  ],
};

async function code(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(SchematicError);
    return (e as SchematicError).code;
  }
  return 'no-error';
}

describe('parseSchematic', () => {
  it('parses gzipped structure', async () => {
    const s = await parseSchematic(await buildStructureNbt(base));
    expect(s.size).toEqual([2, 1, 1]);
    expect(s.blocks.length).toBe(2);
    expect(s.blocks[0].id).toBe('create:shaft');
    expect(s.blocks[0].props.axis).toBe('x');
    expect(s.dataVersion).toBe(3955);
  });

  it('parses uncompressed structure', async () => {
    const s = await parseSchematic(await buildStructureNbt(base, false));
    expect(s.size).toEqual([2, 1, 1]);
    expect(s.blocks.length).toBe(2);
    expect(s.blocks[0].props.axis).toBe('x');
  });

  it('drops air and structure_void', async () => {
    const bytes = await buildStructureNbt({
      size: [4, 1, 1],
      blocks: [
        ...base.blocks,
        { pos: [2, 0, 0], id: 'minecraft:air' },
        { pos: [3, 0, 0], id: 'minecraft:structure_void' },
      ],
    });
    expect((await parseSchematic(bytes)).blocks.length).toBe(2);
  });

  it('keeps block entity nbt as plain values', async () => {
    const bytes = await buildStructureNbt({
      size: [1, 1, 1],
      blocks: [
        {
          pos: [0, 0, 0],
          id: 'create:mechanical_pump',
          nbt: { ScrollValue: 64, Speed: 16, Controller: [1, 2, 3] },
        },
      ],
    });
    const nbt = (await parseSchematic(bytes)).blocks[0].nbt!;
    expect(nbt.ScrollValue).toBe(64);
    expect(typeof nbt.ScrollValue).toBe('number');
    expect(nbt.Speed).toBe(16);
    expect(nbt.Controller).toEqual([1, 2, 3]);
  });

  it('rejects non-nbt', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    expect(await code(parseSchematic(png))).toBe('not-nbt');
  });

  it('rejects truncated gzip', async () => {
    const bytes = await buildStructureNbt(base);
    expect(await code(parseSchematic(bytes.slice(0, 20)))).toBe('not-nbt');
  });

  it('detects litematic', async () => {
    const bytes = await write({ Regions: {}, Metadata: {} }, { rootName: '', compression: 'gzip' });
    expect(await code(parseSchematic(bytes))).toBe('litematic');
  });

  it('detects worldedit', async () => {
    const a = await write({ Schematic: {} }, { rootName: '', compression: 'gzip' });
    const b = await write({ BlockData: new Uint8Array(1), Palette: {} }, { rootName: '', compression: 'gzip' });
    expect(await code(parseSchematic(a))).toBe('worldedit');
    expect(await code(parseSchematic(b))).toBe('worldedit');
  });

  it('rejects other nbt as not-structure', async () => {
    const bytes = await write({ hello: 'world' }, { rootName: '', compression: 'gzip' });
    expect(await code(parseSchematic(bytes))).toBe('not-structure');
  });

  it('counts malformed block entries (bad pos, state outside the palette) as skipped', async () => {
    const bytes = await write({
      size: [new Int32(2), new Int32(1), new Int32(1)],
      palette: [{ Name: 'minecraft:stone' }, { Name: 'minecraft:air' }],
      blocks: [
        { pos: [new Int32(0), new Int32(0), new Int32(0)], state: new Int32(0) },
        { pos: [new Int32(1), new Int32(0)], state: new Int32(0) },
        { pos: [new Int32(1), new Int32(0), new Int32(0)], state: new Int32(7) },
        { pos: [new Int32(1), new Int32(0), new Int32(0)], state: new Int32(1) },
      ],
      DataVersion: new Int32(3955),
    }, { rootName: '', compression: 'gzip' });
    const s = await parseSchematic(bytes);
    expect(s.blocks).toHaveLength(1);
    expect(s.skipped).toBe(2); // air is dropped on purpose, not counted
  });

  it('well-formed structure has no skipped count', async () => {
    const s = await parseSchematic(await buildStructureNbt(base));
    expect(s.skipped).toBeUndefined();
  });
});

describe('parseSchematic entities', () => {
  it('reads entity positions and omits the field when there are none', async () => {
    const none = await parseSchematic(await buildStructureNbt(base));
    expect('entities' in none).toBe(false);
    const s = await parseSchematic(await buildStructureNbt({
      ...base,
      entities: [{ pos: [1.5, 0, 0.5], blockPos: [1, 0, 0], nbt: { id: 'minecraft:armor_stand' } }],
    }));
    expect(s.entities).toEqual([{ pos: [1.5, 0, 0.5], blockPos: [1, 0, 0] }]);
  });

  it('skips malformed entities silently', async () => {
    const root = {
      size: [1, 1, 1].map((n) => new Int32(n)),
      palette: [{ Name: 'minecraft:stone' }],
      blocks: [{ pos: [0, 0, 0].map((n) => new Int32(n)), state: new Int32(0) }],
      entities: [{ pos: [0.5, 0.5] }, { blockPos: [0, 0, 0].map((n) => new Int32(n)) }, { pos: [0.5, 0, 0.5], blockPos: [0, 0, 0].map((n) => new Int32(n)) }],
    };
    const s = await parseSchematic(await write(root, { rootName: '', compression: 'gzip' }));
    // the blockPos-only entity is kept (pos falls back to blockPos): a trim of the raw file checks it too
    expect(s.entities).toEqual([{ pos: [0, 0, 0], blockPos: [0, 0, 0] }, { pos: [0.5, 0, 0.5], blockPos: [0, 0, 0] }]);
    expect(s.skipped).toBeUndefined();
  });

  it('an entity with only pos gets blockPos = floor(pos)', async () => {
    const root = {
      size: [3, 1, 1].map((n) => new Int32(n)),
      palette: [{ Name: 'minecraft:stone' }],
      blocks: [{ pos: [0, 0, 0].map((n) => new Int32(n)), state: new Int32(0) }],
      entities: [{ pos: [2.5, 0.2, 0.75] }],
    };
    const s = await parseSchematic(await write(root, { rootName: '', compression: 'gzip' }));
    expect(s.entities).toEqual([{ pos: [2.5, 0.2, 0.75], blockPos: [2, 0, 0] }]);
  });
});
