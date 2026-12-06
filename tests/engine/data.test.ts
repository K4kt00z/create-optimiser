import { describe, it, expect } from 'vitest';
import {
  loadStress, blockDef, allBlockDefs, isKnownNonKinetic, DYE_COLOURS, BLOCK_KINDS, SHAFT_FACES, AXIS_SOURCES, SOURCE_KINDS,
} from '../../src/engine/data';
import blocksJson from '../../src/data/blocks.json';

describe('stress table', () => {
  it('has Create 6.0.10 impact and capacity values', () => {
    const s = loadStress();
    expect(s.impact['create:mechanical_press']).toBe(8);
    expect(s.impact['create:mechanical_crafter']).toBe(2);
    expect(s.impact['create:chain_conveyor']).toBe(1);
    expect(s.impact['create:cuckoo_clock']).toBe(1);
    expect(s.impact['create:copper_backtank']).toBe(4);
    expect(s.impact['create:shaft']).toBe(0);
    expect(s.capacity['create:water_wheel']).toBe(32);
    expect(s.capacity['create:steam_engine']).toBe(1024);
    expect(s.capacity['create:creative_motor']).toBe(16384);
  });

  it('gives every dyed valve handle the copper valve handle capacity', () => {
    const s = loadStress();
    expect(DYE_COLOURS).toHaveLength(16);
    for (const c of DYE_COLOURS) expect(s.capacity[`create:${c}_valve_handle`]).toBe(8);
  });

  it('has a block def for every impact and capacity key', () => {
    const s = loadStress();
    for (const id of [...Object.keys(s.impact), ...Object.keys(s.capacity)]) {
      expect(blockDef(id), id).toBeDefined();
    }
  });
});

describe('block table', () => {
  it('every def has its own id, a Create source ref, and an axis source unless unsupported', () => {
    const defs = allBlockDefs();
    expect(defs.length).toBeGreaterThan(60);
    for (const d of defs) {
      expect(blockDef(d.id)).toBe(d);
      expect(d.ref, d.id).toMatch(/^(content|foundation)\/[\w/]+\.java$/);
      if (d.id !== 'create:steam_engine') expect(d.axis, d.id).toBeDefined();
    }
  });

  it('covers the required transmission blocks', () => {
    for (const id of ['shaft', 'cogwheel', 'large_cogwheel', 'andesite_encased_shaft', 'brass_encased_shaft',
      'andesite_encased_cogwheel', 'brass_encased_cogwheel', 'andesite_encased_large_cogwheel',
      'brass_encased_large_cogwheel', 'gearbox', 'clutch', 'gearshift', 'encased_chain_drive',
      'adjustable_chain_gearshift', 'belt', 'rotation_speed_controller', 'speedometer', 'stressometer',
      'powered_shaft', 'flywheel']) {
      expect(blockDef(`create:${id}`), id).toBeDefined();
    }
  });

  it('records shaft faces, cogs and axes from Create source', () => {
    expect(blockDef('create:shaft')).toMatchObject({ kind: 'shaft', shaftFaces: 'axis', axis: 'prop_axis' });
    expect(blockDef('create:large_cogwheel')).toMatchObject({ kind: 'large_cog', cog: 'large' });
    expect(blockDef('create:brass_encased_cogwheel')).toMatchObject({ kind: 'encased_cog', cog: 'small', shaftFaces: 'axis_if_props' });
    expect(blockDef('create:gearbox')).toMatchObject({ kind: 'gearbox', shaftFaces: 'perpendicular' });
    expect(blockDef('create:mechanical_mixer')).toMatchObject({ kind: 'consumer', cog: 'small', shaftFaces: 'none', axis: 'y' });
    expect(blockDef('create:millstone')).toMatchObject({ cog: 'small', shaftFaces: 'down', axis: 'y' });
    expect(blockDef('create:mechanical_pump')).toMatchObject({ cog: 'small', axis: 'facing' });
    expect(blockDef('create:creative_motor')).toMatchObject({ kind: 'source', source: 'creative_motor', shaftFaces: 'facing' });
    expect(blockDef('create:mechanical_drill')).toMatchObject({ kind: 'consumer', shaftFaces: 'facing_back', axis: 'facing' });
    expect(blockDef('create:powered_shaft')).toMatchObject({ kind: 'source', source: 'steam_engine', shaftFaces: 'axis' });
    expect(blockDef('create:sequenced_gearshift')?.kind).toBe('unsupported');
  });

  it('defines every dyed valve handle as a valve handle source', () => {
    for (const c of DYE_COLOURS) {
      expect(blockDef(`create:${c}_valve_handle`)).toMatchObject({
        id: `create:${c}_valve_handle`, kind: 'source', source: 'valve_handle', shaftFaces: 'facing_back',
      });
    }
  });
});

describe('isKnownNonKinetic', () => {
  it('treats vanilla and non-kinetic Create ids as known, other mods as unknown', () => {
    expect(blockDef('minecraft:stone')).toBeUndefined();
    expect(isKnownNonKinetic('minecraft:stone')).toBe(true);
    expect(isKnownNonKinetic('create:andesite_casing')).toBe(true);
    expect(isKnownNonKinetic('create:shaft')).toBe(false);
    expect(isKnownNonKinetic('createaddition:electric_motor')).toBe(false);
  });
});

describe('blocks.json schema', () => {
  const has = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);
  it('every entry uses only values from the BlockDef unions', () => {
    const raw = blocksJson as unknown as Record<string, unknown>[];
    expect(raw.length).toBeGreaterThan(0);
    for (const d of raw) {
      const id = String(d.id);
      expect(typeof d.id, 'id').toBe('string');
      expect(has(BLOCK_KINDS, d.kind), `${id} kind ${String(d.kind)}`).toBe(true);
      expect(has(SHAFT_FACES, d.shaftFaces), `${id} shaftFaces ${String(d.shaftFaces)}`).toBe(true);
      if ('axis' in d) expect(has(AXIS_SOURCES, d.axis), `${id} axis ${String(d.axis)}`).toBe(true);
      if ('source' in d) expect(has(SOURCE_KINDS, d.source), `${id} source ${String(d.source)}`).toBe(true);
      if ('cog' in d) expect(has(['small', 'large'], d.cog), `${id} cog ${String(d.cog)}`).toBe(true);
    }
  });

  it('the check rejects an unknown value', () => {
    expect(has(BLOCK_KINDS, 'shafts')).toBe(false);
    expect(has(SHAFT_FACES, undefined)).toBe(false);
  });
});
