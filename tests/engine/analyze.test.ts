import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyze } from '../../src/engine/analyze';
import { parseSchematic } from '../../src/engine/nbt/parse';
import type { AnalysisReport, BlockInstance, Schematic, Vec3 } from '../../src/engine/types';
import { fixtures, FIXTURE_DIR, type Fixture } from '../fixtures-src/fixtures';

const load = (name: string) => parseSchematic(new Uint8Array(readFileSync(resolve(FIXTURE_DIR, `${name}.nbt`))));
const sch = (blocks: { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> }[], size: Vec3 = [16, 8, 8]): Schematic => ({
  size,
  blocks: blocks.map((b): BlockInstance => ({ pos: b.pos, id: b.id, props: b.props ?? {}, nbt: b.nbt })),
});

function check(r: AnalysisReport, f: Fixture) {
  const e = f.expected;
  if (e.networks) {
    expect(r.networks).toHaveLength(e.networks.length);
    e.networks.forEach((n, i) => expect(r.networks[i]).toMatchObject(n));
  }
  if (e.machines) {
    expect(r.machines).toHaveLength(e.machines.length);
    for (const m of e.machines) {
      const got = r.machines.find((x) => x.pos.join(',') === m.pos.join(','));
      expect(got, `machine at ${m.pos}`).toBeDefined();
      expect(got!.id).toBe(m.id);
      if (m.speed !== undefined) expect(Math.abs(got!.rpm)).toBe(m.speed);
      if (m.opsPerMin !== undefined) expect(got!.rate?.opsPerMin).toBeCloseTo(m.opsPerMin, 2);
      if (m.bottleneck !== undefined) expect(got!.bottleneck).toBe(m.bottleneck);
    }
  }
  if (e.bottlenecks) expect(r.networks.map((n) => n.bottleneck)).toEqual(e.bottlenecks);
  if (e.assumptions) expect(r.assumptions.map((a) => a.kind)).toEqual(e.assumptions);
  if (e.unknownBlocks) expect(r.unknownBlocks).toEqual(e.unknownBlocks);
  if (e.materials) expect(r.materials).toEqual(e.materials);
  if (e.conflictKinds) for (const k of e.conflictKinds) expect(r.conflicts.map((c) => c.kind)).toContain(k);
}

describe('analyze: fixtures', () => {
  for (const f of fixtures) {
    it(f.name, async () => {
      const s = await load(f.name);
      expect(s.blocks).toHaveLength(f.spec.blocks.filter((b) => b.id !== 'minecraft:air').length); // fixture file is current
      const r = analyze(s);
      expect(r.createVersion).toBe('6.0.10');
      expect(r.maxRpm).toBe(256);
      expect(r.size).toEqual(f.spec.size);
      check(r, f);
    });
  }

  it('motor_press reports sources, blocks and materials', async () => {
    const r = analyze(await load('motor_press'));
    expect(r.networks[0]).toMatchObject({ id: 0, sources: [{ pos: [0, 0, 0], id: 'create:creative_motor', rpm: 64, assumed: false }] });
    expect(r.networks[0].bottleneck).toBeUndefined(); // fewer than two modelled machines
    expect(r.blocks).toEqual([
      { pos: [0, 0, 0], id: 'create:creative_motor', network: 0, rpm: 64, stress: 0, overMax: false },
      { pos: [1, 0, 0], id: 'create:shaft', network: 0, rpm: 64, stress: 0, overMax: false },
      { pos: [2, 0, 0], id: 'create:mechanical_press', network: 0, rpm: 64, stress: 512, overMax: false },
    ]);
    expect(r.materials.map((m) => m.count)).toEqual([1, 1, 1]);
    expect(r.warnings).toEqual([]);
    expect(r.conflicts).toEqual([]);
  });

  it('overrides change result', async () => {
    const r = analyze(await load('overstressed_wheel'), { waterWheelFlow: { '0,0,0': 0 } });
    expect(r.networks[0].capacity).toBe(0);
    expect(r.networks[0].assumed).toBe(false);
    expect(r.assumptions).toEqual([]);
    expect(r.inputs).toEqual([{ kind: 'water_wheel', key: '0,0,0', pos: [0, 0, 0], id: 'create:water_wheel', value: 0, origin: 'override' }]);
  });

  it('assumed wheel is an input with origin default', async () => {
    const r = analyze(await load('overstressed_wheel'));
    expect(r.inputs).toEqual([{ kind: 'water_wheel', key: '0,0,0', pos: [0, 0, 0], id: 'create:water_wheel', value: 1, origin: 'default' }]);
  });

  it('engine EnginePower from NBT is an input with origin nbt', async () => {
    const r = analyze(await load('steam_engine'));
    expect(r.inputs).toEqual([{ kind: 'steam_engine', key: '0,1,0', pos: [0, 1, 0], id: 'create:powered_shaft', value: 1, origin: 'nbt' }]);
  });

  it('steam engine block is not reported as an undriven network', async () => {
    const r = analyze(await load('steam_engine'));
    expect(r.warnings).toEqual([]);
    const engine = r.blocks.find((b) => b.id === 'create:steam_engine')!;
    expect(engine.network).toBeUndefined();
  });
});

describe('analyze: report details', () => {
  it('wheel with FlowScore in NBT is an input with origin nbt, not an assumption', () => {
    const r = analyze(sch([{ pos: [0, 0, 0], id: 'create:water_wheel', props: { facing: 'east' }, nbt: { FlowScore: 0.5 } }]));
    expect(r.assumptions).toEqual([]);
    expect(r.inputs).toEqual([{ kind: 'water_wheel', key: '0,0,0', pos: [0, 0, 0], id: 'create:water_wheel', value: 0.5, origin: 'nbt' }]);
  });

  it('hand cranks are inputs even when manualCranks is off', () => {
    const r = analyze(sch([{ pos: [0, 0, 0], id: 'create:hand_crank', props: { facing: 'up' } }]));
    expect(r.networks[0].sources).toEqual([]);
    expect(r.inputs).toEqual([{ kind: 'hand_crank', key: '0,0,0', pos: [0, 0, 0], id: 'create:hand_crank', value: 32, origin: 'default' }]);
  });

  it('windmill input: default from sails, override when given', () => {
    const bearing = { pos: [0, 0, 0] as Vec3, id: 'create:windmill_bearing', props: { facing: 'up' } };
    expect(analyze(sch([bearing])).inputs).toMatchObject([{ kind: 'windmill', value: 1, origin: 'default' }]);
    expect(analyze(sch([bearing]), { windmillRpm: { '0,0,0': 12 } }).inputs).toMatchObject([{ kind: 'windmill', value: 12, origin: 'override' }]);
  });

  it('no bottleneck on a network without a source', () => {
    const r = analyze(sch([
      { pos: [0, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
      { pos: [1, 0, 0], id: 'create:shaft', props: { axis: 'x' } },
      { pos: [2, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
    ]));
    expect(r.networks).toHaveLength(1);
    expect(r.networks[0].status).toBe('no_source');
    expect(r.networks[0].bottleneck).toBeUndefined();
    expect(r.machines.every((m) => !m.bottleneck)).toBe(true);
  });

  it('no bottleneck on a conflicting network', () => {
    const r = analyze(sch([
      { pos: [0, 0, 0], id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 64 } },
      { pos: [1, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
      { pos: [2, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
      { pos: [3, 0, 0], id: 'create:creative_motor', props: { facing: 'west' }, nbt: { ScrollValue: 64 } },
    ]));
    expect(r.networks[0].status).toBe('conflict');
    expect(r.networks[0].bottleneck).toBeUndefined();
    expect(r.machines.every((m) => !m.bottleneck)).toBe(true);
  });

  it('overstressed network: no bottleneck, machines stopped and assumed', () => {
    // small water wheel (assumed flow 1): 256 SU capacity; 5 presses at 8 RPM use 320 SU
    const blocks: { pos: Vec3; id: string; props?: Record<string, string> }[] = [{ pos: [0, 0, 0], id: 'create:water_wheel', props: { facing: 'east' } }];
    for (let i = 1; i <= 5; i++) {
      blocks.push({ pos: [2 * i - 1, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } });
      blocks.push({ pos: [2 * i, 0, 0], id: 'create:shaft', props: { axis: 'x' } });
    }
    const r = analyze(sch(blocks));
    expect(r.networks[0]).toMatchObject({ status: 'ok', overstressed: true, assumed: true });
    expect(r.networks[0].bottleneck).toBeUndefined();
    expect(r.machines).toHaveLength(5);
    for (const m of r.machines) expect(m).toMatchObject({ bottleneck: false, stopped: 'overstressed', assumed: true });
  });

  it('conflicting network: machines marked as conflict-stopped', () => {
    const r = analyze(sch([
      { pos: [0, 0, 0], id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 64 } },
      { pos: [1, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
      { pos: [2, 0, 0], id: 'create:creative_motor', props: { facing: 'west' }, nbt: { ScrollValue: 64 } },
    ]));
    expect(r.machines[0].stopped).toBe('conflict');
  });

  it('running machines are not stopped; assumed follows the network', () => {
    const r = analyze(sch([
      { pos: [0, 0, 0], id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 64 } },
      { pos: [1, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
    ]));
    expect(r.machines[0].stopped).toBeUndefined();
    expect(r.machines[0].assumed).toBe(false);
  });

  it('malformed block entries skipped by the parser become one warning', () => {
    const s = sch([{ pos: [0, 0, 0], id: 'minecraft:stone' }]);
    s.skipped = 3;
    expect(analyze(s).warnings).toContainEqual(expect.objectContaining({ code: 'malformed-block', message: expect.stringContaining('3') }));
    expect(analyze(sch([{ pos: [0, 0, 0], id: 'minecraft:stone' }])).warnings.map((w) => w.code)).not.toContain('malformed-block');
  });

  it('materials sorted by count, then id', () => {
    const r = analyze(sch([
      { pos: [0, 0, 0], id: 'minecraft:stone' }, { pos: [1, 0, 0], id: 'minecraft:dirt' },
      { pos: [2, 0, 0], id: 'minecraft:stone' }, { pos: [3, 0, 0], id: 'minecraft:andesite' },
    ]));
    expect(r.materials).toEqual([
      { id: 'minecraft:stone', count: 2 }, { id: 'minecraft:andesite', count: 1 }, { id: 'minecraft:dirt', count: 1 },
    ]);
  });

  it('unknown blocks counted; known non-kinetic create blocks are not unknown', () => {
    const r = analyze(sch([
      { pos: [0, 0, 0], id: 'createaddition:electric_motor' }, { pos: [1, 0, 0], id: 'createaddition:electric_motor' },
      { pos: [2, 0, 0], id: 'create:andesite_casing' }, { pos: [3, 0, 0], id: 'minecraft:stone' },
    ]));
    expect(r.unknownBlocks).toEqual([{ id: 'createaddition:electric_motor', count: 2 }]);
  });

  it('unsupported blocks warn once per id with the count', () => {
    const r = analyze(sch([
      { pos: [0, 0, 0], id: 'create:gantry_shaft', props: { facing: 'east' } },
      { pos: [1, 0, 0], id: 'create:gantry_shaft', props: { facing: 'east' } },
      { pos: [0, 2, 0], id: 'create:sequenced_gearshift', props: { horizontal_axis: 'x', vertical: 'false' } },
    ]));
    const w = r.warnings.filter((x) => x.code === 'unsupported-block');
    expect(w).toHaveLength(2);
    expect(w[0]).toMatchObject({ pos: [0, 0, 0] });
    expect(w[0].message).toContain('create:gantry_shaft');
    expect(w[0].message).toContain('2');
    expect(w[1]).toMatchObject({ pos: [0, 2, 0] });
    expect(r.networks).toEqual([]); // unsupported blocks do not form networks
  });

  it('chain conveyor gets one unsupported-connection warning', () => {
    const r = analyze(sch([
      { pos: [0, 0, 0], id: 'create:chain_conveyor' }, { pos: [4, 0, 0], id: 'create:chain_conveyor' },
    ]));
    const w = r.warnings.filter((x) => x.code === 'unsupported-connection');
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ pos: [0, 0, 0] });
  });

  it('graph and source warnings are passed through', () => {
    const r = analyze(sch([{ pos: [3, 0, 0], id: 'create:steam_engine', props: { facing: 'north', face: 'wall' } }]));
    expect(r.warnings.map((w) => w.code)).toContain('engine-no-shaft');
  });

  it('over-max blocks are flagged', () => {
    const r = analyze(sch([
      { pos: [0, 0, 0], id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 256 } },
      { pos: [1, 0, 0], id: 'create:large_cogwheel', props: { axis: 'x' } },
      { pos: [1, 1, 1], id: 'create:cogwheel', props: { axis: 'x' } },
    ]));
    expect(r.blocks.find((b) => b.id === 'create:cogwheel')!.overMax).toBe(true);
    expect(r.blocks.find((b) => b.id === 'create:large_cogwheel')!.overMax).toBe(false);
    expect(r.conflicts.map((c) => c.kind)).toContain('over_max_speed');
  });
});

describe('analyze: performance', () => {
  it('large build is fast', () => {
    const blocks: Schematic['blocks'] = [];
    for (let x = 0; x < 500; x++) for (let z = 0; z < 400; z++) blocks.push({ pos: [x, 0, z], id: 'minecraft:stone', props: {} });
    // 20 lines: motor + 99 shafts = 2,000 kinetic blocks
    for (let line = 0; line < 20; line++) {
      const z = line * 2;
      blocks.push({ pos: [0, 1, z], id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 64 } });
      for (let x = 1; x < 100; x++) blocks.push({ pos: [x, 1, z], id: 'create:shaft', props: { axis: 'x' } });
    }
    const s: Schematic = { size: [500, 2, 400], blocks };
    const t0 = performance.now();
    const r = analyze(s);
    const ms = performance.now() - t0;
    expect(r.networks).toHaveLength(20);
    expect(r.networks.every((n) => n.status === 'ok')).toBe(true);
    expect(r.materials[0]).toEqual({ id: 'minecraft:stone', count: 200000 });
    console.log(`analyze large build: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(2000);
  });
});
