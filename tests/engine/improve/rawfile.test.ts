import { describe, it, expect } from 'vitest';
import { read, stringify, Int32, TAG, TAG_TYPE } from 'nbtify';
import { readRaw, applyRawEdits, writeRaw } from '../../../src/engine/improve/rawfile';
import { applyEdits } from '../../../src/engine/improve/edits';
import type { Edit } from '../../../src/engine/improve/types';
import { parseSchematic } from '../../../src/engine/nbt/parse';
import { posKey, type Schematic } from '../../../src/engine/types';
import { buildStructureNbt, type StructureSpec } from '../../helpers/structure';

const spec: StructureSpec = {
  size: [4, 2, 3],
  blocks: [
    { pos: [0, 0, 0], id: 'minecraft:air' },
    { pos: [1, 0, 1], id: 'create:shaft', props: { axis: 'x' } },
    { pos: [2, 0, 1], id: 'create:creative_motor', props: { facing: 'west' }, nbt: { ScrollValue: 16, id: 'create:creative_motor' } },
    { pos: [3, 1, 2], id: 'minecraft:stone' },
    { pos: [2, 1, 1], id: 'createaddition:electric_motor', props: { facing: 'up' }, nbt: { Foo: 7, Bar: 'x' } },
  ],
  entities: [{ pos: [1.5, 0, 1.5], blockPos: [1, 0, 1], nbt: { id: 'minecraft:armor_stand' } }],
};

type Obj = Record<string, unknown>;
const tree = async (bytes: Uint8Array) => (await read(bytes)).data as unknown as Obj;
const snbt = (v: unknown) => stringify({ v } as never);
const sorted = (s: Schematic) => ({ ...s, blocks: [...s.blocks].sort((a, b) => posKey(a.pos).localeCompare(posKey(b.pos))) });
/** The simplified model of `spec` (non-air blocks, entity positions), built without parsing. */
const parseModel = (): Schematic => ({
  size: spec.size,
  blocks: spec.blocks.filter((b) => b.id !== 'minecraft:air').map((b) => ({ pos: b.pos, id: b.id, props: b.props ?? {}, ...(b.nbt ? { nbt: b.nbt } : {}) })),
  entities: spec.entities!.map((e) => ({ pos: e.pos, blockPos: e.blockPos })),
});
const blockAt = (root: Obj, pos: number[]) =>
  (root.blocks as Obj[]).find((b) => (b.pos as number[]).map(Number).join() === pos.join())!;

describe('rawfile', () => {
  it('round trip without edits', async () => {
    for (const gzip of [true, false]) {
      const bytes = await buildStructureNbt(spec, gzip);
      const raw = await readRaw(bytes);
      expect(raw.compression).toBe(gzip ? 'gzip' : null);
      expect(raw.rootName).toBe('');
      const out = await writeRaw(raw);
      const [a, b] = [await read(bytes), await read(out)];
      expect(snbt(b.data)).toBe(snbt(a.data));
      expect(b.rootName).toBe(a.rootName);
      expect(b.compression).toBe(a.compression);
      expect(b.endian).toBe('big');
    }
  });

  it('round trip is byte-exact for uncompressed files', async () => {
    const bytes = await buildStructureNbt(spec, false);
    const raw = await readRaw(bytes);
    const a = await writeRaw(raw);
    const b = await writeRaw(applyRawEdits(raw, []));
    expect(Array.from(a)).toEqual(Array.from(bytes));
    expect(Array.from(b)).toEqual(Array.from(bytes));
  });

  const cases: [string, Edit[]][] = [
    ['set-block (new palette entry, drop nbt)', [{ kind: 'set-block', pos: [2, 0, 1], id: 'create:shaft', props: { axis: 'z' }, keepNbt: false }]],
    ['set-block (reuse palette entry, keep nbt)', [{ kind: 'set-block', pos: [2, 0, 1], id: 'create:shaft', props: { axis: 'x' }, keepNbt: true }]],
    ['remove-block', [{ kind: 'remove-block', pos: [1, 0, 1] }]],
    ['set-nbt-int', [{ kind: 'set-nbt-int', pos: [2, 0, 1], tag: 'ScrollValue', value: 64 }]],
    ['set-nbt-int (creates nbt)', [{ kind: 'set-nbt-int', pos: [3, 1, 2], tag: 'Foo', value: 2 }]],
    ['trim', [{ kind: 'trim', offset: [1, 0, 1], size: [3, 2, 2] }]],
    ['mixed', [
      { kind: 'remove-block', pos: [1, 0, 1] },
      { kind: 'set-block', pos: [3, 1, 2], id: 'create:andesite_casing', props: {}, keepNbt: false },
      { kind: 'set-nbt-int', pos: [2, 0, 1], tag: 'ScrollValue', value: 32 },
      { kind: 'trim', offset: [1, 0, 1], size: [3, 2, 2] },
    ]],
  ];

  for (const [name, edits] of cases) {
    it(`edits agree with the simplified model: ${name}`, async () => {
      const bytes = await buildStructureNbt(spec);
      const raw = await readRaw(bytes);
      const viaRaw = await parseSchematic(await writeRaw(applyRawEdits(raw, edits)));
      const viaModel = applyEdits(await parseSchematic(bytes), edits);
      expect(sorted(viaRaw)).toEqual(sorted(viaModel));
    });
  }

  it('set-block reuses an equal palette entry', async () => {
    const raw = await readRaw(await buildStructureNbt(spec));
    const before = ((raw.root as Obj).palette as unknown[]).length;
    const out = applyRawEdits(raw, [{ kind: 'set-block', pos: [2, 0, 1], id: 'create:shaft', props: { axis: 'x' }, keepNbt: false }]);
    expect(((out.root as Obj).palette as unknown[]).length).toBe(before);
    const out2 = applyRawEdits(raw, [{ kind: 'set-block', pos: [2, 0, 1], id: 'minecraft:stone', props: {}, keepNbt: false }]);
    expect(((out2.root as Obj).palette as unknown[]).length).toBe(before);
  });

  it('untouched tags survive', async () => {
    const bytes = await buildStructureNbt(spec);
    const orig = await tree(bytes);
    const raw = await readRaw(bytes);
    const out = await tree(await writeRaw(applyRawEdits(raw, [
      { kind: 'set-block', pos: [3, 1, 2], id: 'create:andesite_casing', props: {}, keepNbt: false },
      { kind: 'trim', offset: [1, 0, 1], size: [3, 2, 2] },
    ])));
    expect(snbt(blockAt(out, [1, 1, 0]).nbt)).toBe(snbt(blockAt(orig, [2, 1, 1]).nbt));
    expect(snbt(blockAt(out, [1, 0, 0]).nbt)).toBe(snbt(blockAt(orig, [2, 0, 1]).nbt));
    const [eo, en] = [(orig.entities as Obj[])[0], (out.entities as Obj[])[0]];
    expect(snbt(en.nbt)).toBe(snbt(eo.nbt));
    expect(snbt(en.pos)).toBe(snbt([0.5, 0, 0.5]));
    expect(snbt(en.blockPos)).toBe(snbt([0, 0, 0].map((n) => new Int32(n))));
    expect(snbt(out.DataVersion)).toBe(snbt(orig.DataVersion));
    // the air entry at 0,0,0 falls outside the trimmed bounds and is dropped
    expect((out.blocks as Obj[]).length).toBe((orig.blocks as Obj[]).length - 1);
  });

  it('applyRawEdits is pure', async () => {
    const raw = await readRaw(await buildStructureNbt(spec));
    const before = snbt(raw.root);
    applyRawEdits(raw, [
      { kind: 'set-block', pos: [2, 0, 1], id: 'create:shaft', props: { axis: 'z' }, keepNbt: false },
      { kind: 'set-nbt-int', pos: [2, 1, 1], tag: 'Foo', value: 9 },
      { kind: 'remove-block', pos: [1, 0, 1] },
      { kind: 'trim', offset: [1, 0, 1], size: [3, 2, 2] },
    ]);
    expect(snbt(raw.root)).toBe(before);
  });

  it('missing target throws', async () => {
    const raw = await readRaw(await buildStructureNbt(spec));
    expect(() => applyRawEdits(raw, [{ kind: 'remove-block', pos: [0, 1, 0] }])).toThrow('edit target missing at 0,1,0');
  });

  it('set-nbt-int keeps Int type', async () => {
    const raw = await readRaw(await buildStructureNbt(spec));
    const out = await tree(await writeRaw(applyRawEdits(raw, [{ kind: 'set-nbt-int', pos: [2, 0, 1], tag: 'ScrollValue', value: 64 }])));
    const v = (blockAt(out, [2, 0, 1]).nbt as Obj).ScrollValue;
    expect(v).toBeInstanceOf(Int32);
    expect(Number(v)).toBe(64);
  });

  it('trim that cuts through a real block throws', async () => {
    const raw = await readRaw(await buildStructureNbt(spec));
    const edits: Edit[] = [{ kind: 'trim', offset: [1, 0, 1], size: [2, 2, 2] }];
    expect(() => applyRawEdits(raw, edits)).toThrow('trim would drop block at 3,1,2');
    expect(() => applyEdits(parseModel(), edits)).toThrow('trim would drop block at 3,1,2');
  });

  it('trim that leaves an entity outside throws', async () => {
    const raw = await readRaw(await buildStructureNbt({
      size: [3, 1, 1],
      blocks: [{ pos: [2, 0, 0], id: 'minecraft:stone' }],
      entities: [{ pos: [0.5, 0, 0.5], blockPos: [0, 0, 0], nbt: { id: 'minecraft:armor_stand' } }],
    }));
    expect(() => applyRawEdits(raw, [{ kind: 'trim', offset: [1, 0, 0], size: [2, 1, 1] }])).toThrow(
      'trim would move entity outside the structure',
    );
  });

  it('set-block to air throws', async () => {
    const raw = await readRaw(await buildStructureNbt(spec));
    expect(() =>
      applyRawEdits(raw, [{ kind: 'set-block', pos: [1, 0, 1], id: 'minecraft:cave_air', props: {}, keepNbt: false }]),
    ).toThrow('use remove-block to remove a block');
  });

  it('an emptied block list keeps its Compound list type', async () => {
    const raw = await readRaw(await buildStructureNbt({ size: [2, 1, 1], blocks: [{ pos: [0, 0, 0], id: 'minecraft:air' }] }));
    const out = await tree(await writeRaw(applyRawEdits(raw, [{ kind: 'trim', offset: [1, 0, 0], size: [1, 1, 1] }])));
    expect(out.blocks).toEqual([]);
    expect((out.blocks as { [TAG_TYPE]?: unknown })[TAG_TYPE]).toBe(TAG.COMPOUND);
  });

  it('finds targets after earlier removals shifted the list', async () => {
    const bytes = await buildStructureNbt(spec);
    const edits: Edit[] = [
      { kind: 'remove-block', pos: [1, 0, 1] },
      { kind: 'remove-block', pos: [3, 1, 2] },
      { kind: 'set-nbt-int', pos: [2, 1, 1], tag: 'Foo', value: 8 },
    ];
    const viaRaw = await parseSchematic(await writeRaw(applyRawEdits(await readRaw(bytes), edits)));
    expect(sorted(viaRaw)).toEqual(sorted(applyEdits(await parseSchematic(bytes), edits)));
  });

  it('an air entry is not an edit target (as in the model)', async () => {
    const raw = await readRaw(await buildStructureNbt(spec));
    expect(() => applyRawEdits(raw, [{ kind: 'remove-block', pos: [0, 0, 0] }])).toThrow('edit target missing at 0,0,0');
  });

  it('an air entry before a real block at the same position is skipped (as the parser does)', async () => {
    const dup: StructureSpec = { size: [2, 1, 1], blocks: [
      { pos: [0, 0, 0], id: 'minecraft:air' },
      { pos: [0, 0, 0], id: 'create:brass_encased_shaft', props: { axis: 'x' } },
      { pos: [1, 0, 0], id: 'minecraft:stone' },
    ] };
    const raw = await readRaw(await buildStructureNbt(dup));
    const edits: Edit[] = [{ kind: 'set-block', pos: [0, 0, 0], id: 'create:andesite_encased_shaft', props: { axis: 'x' }, keepNbt: true }];
    const re = await parseSchematic(await writeRaw(applyRawEdits(raw, edits)));
    expect(re.blocks.map((b) => [posKey(b.pos), b.id])).toEqual([['0,0,0', 'create:andesite_encased_shaft'], ['1,0,0', 'minecraft:stone']]);
    const gone = await parseSchematic(await writeRaw(applyRawEdits(raw, [{ kind: 'remove-block', pos: [0, 0, 0] }])));
    expect(gone.blocks.map((b) => b.id)).toEqual(['minecraft:stone']);
  });

  it('an entry whose state is outside the palette is skipped (as the parser does)', async () => {
    const dup: StructureSpec = { size: [1, 1, 1], blocks: [{ pos: [0, 0, 0], id: 'create:brass_encased_shaft', props: { axis: 'x' } }] };
    const raw = await readRaw(await buildStructureNbt(dup));
    const root = raw.root as Obj;
    (root.blocks as Obj[]).unshift({ pos: (root.blocks as Obj[])[0].pos, state: new Int32(99) });
    const out = applyRawEdits(raw, [{ kind: 'set-nbt-int', pos: [0, 0, 0], tag: 'X', value: 3 }]);
    const blocks = (out.root as Obj).blocks as Obj[];
    expect(blocks[0].nbt).toBeUndefined();
    expect((blocks[1].nbt as Obj).X).toEqual(new Int32(3));
  });
});
