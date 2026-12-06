import { describe, it, expect } from 'vitest';
import { buildGraph } from '../../src/engine/kinetics/graph';
import { resolveSources } from '../../src/engine/kinetics/sources';
import type { BlockInstance, Schematic, Vec3 } from '../../src/engine/types';

type B = { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> };
const sch = (blocks: B[]): Schematic => ({
  size: [64, 8, 8],
  blocks: blocks.map((b): BlockInstance => ({ pos: b.pos, id: b.id, props: b.props ?? {}, nbt: b.nbt })),
});
const run = (blocks: B[], o?: Parameters<typeof resolveSources>[2]) => {
  const s = sch(blocks);
  return resolveSources(buildGraph(s), s, o);
};

describe('resolveSources', () => {
  it('creative motor signed by facing', () => {
    const e = run([{ pos: [0, 0, 0], id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 64 } }]).sources[0];
    expect(e.rpm).toBe(64);
    expect(e.capacityPerRpm).toBe(16384);
    expect(e.assumed).toBe(false);
    const w = run([{ pos: [0, 0, 0], id: 'create:creative_motor', props: { facing: 'west' }, nbt: { ScrollValue: 64 } }]).sources[0];
    expect(w.rpm).toBe(-64);
  });

  it('motor defaults to 16 rpm', () => {
    expect(run([{ pos: [0, 0, 0], id: 'create:creative_motor', props: { facing: 'up' } }]).sources[0].rpm).toBe(16);
  });

  it('small water wheel without FlowScore is assumed', () => {
    const s = run([{ pos: [0, 0, 0], id: 'create:water_wheel', props: { axis: 'x' } }]).sources[0];
    expect(s.rpm).toBe(8);
    expect(s.capacityPerRpm).toBe(32);
    expect(s.assumed).toBe(true);
    expect(s.assumption).toMatchObject({ kind: 'water_wheel', key: '0,0,0', value: 1 });
  });

  it('large water wheel with FlowScore -1', () => {
    const s = run([{ pos: [0, 0, 0], id: 'create:large_water_wheel', props: { axis: 'x' }, nbt: { FlowScore: -1 } }]).sources[0];
    expect(s.rpm).toBe(-4);
    expect(s.capacityPerRpm).toBe(128);
    expect(s.assumed).toBe(false);
  });

  it('water wheel override', () => {
    const s = run([{ pos: [0, 0, 0], id: 'create:water_wheel', props: { axis: 'x' } }], { waterWheelFlow: { '0,0,0': 0.5 } }).sources[0];
    expect(s.rpm).toBe(4);
    expect(s.assumed).toBe(false);
  });

  it('steam engine with EnginePower 1', () => {
    const r = run([
      { pos: [0, 0, 0], id: 'create:steam_engine', props: { facing: 'north', face: 'wall' } },
      { pos: [0, 1, 0], id: 'create:powered_shaft', props: { axis: 'x' }, nbt: { EnginePower: 1 } },
    ]);
    expect(r.sources).toHaveLength(1);
    expect(r.sources[0].rpm).toBe(64);
    expect(r.sources[0].capacityPerRpm).toBe(256);
    expect(r.sources[0].assumed).toBe(false);
    expect(r.warnings).toHaveLength(0);
  });

  it('steam engine with EnginePower 0.5', () => {
    const s = run([{ pos: [0, 1, 0], id: 'create:powered_shaft', props: { axis: 'x' }, nbt: { EnginePower: 0.5 } }]).sources[0];
    expect(s.rpm).toBe(48);
    expect(s.capacityPerRpm).toBeCloseTo(512 / 3);
  });

  it('steam engine direction -1 flips sign; default assumed', () => {
    const s = run([{ pos: [0, 1, 0], id: 'create:powered_shaft', props: { axis: 'x' }, nbt: { Direction: -1 } }]).sources[0];
    expect(s.rpm).toBe(-64);
    expect(s.assumed).toBe(true);
    expect(s.assumption?.kind).toBe('steam_engine');
  });

  it('engine without shaft warns', () => {
    const r = run([{ pos: [3, 0, 0], id: 'create:steam_engine', props: { facing: 'north', face: 'wall' } }]);
    expect(r.sources).toHaveLength(0);
    expect(r.warnings[0]).toMatchObject({ code: 'engine-no-shaft', pos: [3, 0, 0] });
  });

  it('windmill with 40 sails', () => {
    const blocks: B[] = [{ pos: [0, 0, 0], id: 'create:windmill_bearing', props: { facing: 'east' } }];
    for (let i = 0; i < 40; i++) blocks.push({ pos: [1 + (i % 8), i >> 3, 0], id: 'create:sail', props: {} });
    blocks.push({ pos: [20, 0, 0], id: 'create:sail', props: {} }); // disconnected
    const s = run(blocks).sources[0];
    expect(s.rpm).toBe(5);
    expect(s.assumed).toBe(true);
    expect(s.capacityPerRpm).toBe(512);
    expect(s.assumption?.kind).toBe('windmill');
  });

  it('windmill LastGenerated and override', () => {
    const b: B = { pos: [0, 0, 0], id: 'create:windmill_bearing', props: { facing: 'east' }, nbt: { LastGenerated: -12 } };
    expect(run([b]).sources[0].rpm).toBe(12);
    expect(run([b], { windmillRpm: { '0,0,0': 3 } }).sources[0]).toMatchObject({ rpm: 3, assumed: false });
  });

  it('hand crank excluded by default, included with manualCranks', () => {
    const b: B = { pos: [0, 0, 0], id: 'create:hand_crank', props: { facing: 'up' } };
    expect(run([b]).sources).toHaveLength(0);
    const s = run([b], { manualCranks: true }).sources[0];
    expect(s.rpm).toBe(32);
    expect(s.capacityPerRpm).toBe(8);
    expect(s.assumption?.kind).toBe('hand_crank');
  });

  it('steam engine with zero power gives rpm 0 and capacity 0', () => {
    const b: B = { pos: [0, 1, 0], id: 'create:powered_shaft', props: { axis: 'x' }, nbt: { EnginePower: 0 } };
    expect(run([b]).sources[0]).toMatchObject({ rpm: 0, capacityPerRpm: 0 });
    const o = run([{ ...b, nbt: {} }], { engineEfficiency: { '0,1,0': 0 } }).sources[0];
    expect(o).toMatchObject({ rpm: 0, capacityPerRpm: 0 });
  });

  it('valve handle uses the copper valve handle capacity', () => {
    const s = run([{ pos: [0, 0, 0], id: 'create:copper_valve_handle', props: { axis: 'x' } }], { manualCranks: true }).sources[0];
    expect(s.capacityPerRpm).toBe(8);
    expect(s.assumption?.kind).toBe('hand_crank');
  });

  it('inputs list every editable source with its origin', () => {
    const wheel: B = { pos: [0, 0, 0], id: 'create:water_wheel', props: { facing: 'east' } };
    expect(run([wheel]).inputs).toEqual([{ node: 0, kind: 'water_wheel', key: '0,0,0', value: 1, origin: 'default' }]);
    expect(run([{ ...wheel, nbt: { FlowScore: 0.5 } }]).inputs[0]).toMatchObject({ value: 0.5, origin: 'nbt' });
    expect(run([{ ...wheel, nbt: { FlowScore: 0.5 } }], { waterWheelFlow: { '0,0,0': 0 } }).inputs[0]).toMatchObject({ value: 0, origin: 'override' });

    const shaft: B = { pos: [0, 1, 0], id: 'create:powered_shaft', props: { axis: 'x' } };
    expect(run([shaft]).inputs[0]).toMatchObject({ kind: 'steam_engine', value: 1, origin: 'default' });
    expect(run([{ ...shaft, nbt: { EnginePower: 0.5 } }]).inputs[0]).toMatchObject({ value: 0.5, origin: 'nbt' });
    expect(run([shaft], { engineEfficiency: { '0,1,0': 0.25 } }).inputs[0]).toMatchObject({ value: 0.25, origin: 'override' });
    // the steam_engine block itself is not an input
    expect(run([{ pos: [0, 0, 0], id: 'create:steam_engine', props: { facing: 'north', face: 'wall' } }, shaft]).inputs).toHaveLength(1);

    const mill: B = { pos: [0, 0, 0], id: 'create:windmill_bearing', props: { facing: 'east' } };
    expect(run([mill]).inputs[0]).toMatchObject({ kind: 'windmill', value: 1, origin: 'default' });
    expect(run([{ ...mill, nbt: { LastGenerated: -12 } }]).inputs[0]).toMatchObject({ value: 12, origin: 'nbt' });
    expect(run([mill], { windmillRpm: { '0,0,0': 3 } }).inputs[0]).toMatchObject({ value: 3, origin: 'override' });

    const crank: B = { pos: [0, 0, 0], id: 'create:hand_crank', props: { facing: 'up' } };
    expect(run([crank]).inputs).toEqual([{ node: 0, kind: 'hand_crank', key: '0,0,0', value: 32, origin: 'default' }]);
    expect(run([crank], { manualCranks: true }).inputs).toHaveLength(1);
  });

  it('two windmills each count their own sails', () => {
    const blocks: B[] = [
      { pos: [0, 0, 0], id: 'create:windmill_bearing', props: { facing: 'east' } },
      { pos: [0, 0, 5], id: 'create:windmill_bearing', props: { facing: 'east' } },
    ];
    for (let i = 0; i < 40; i++) blocks.push({ pos: [1 + (i % 8), i >> 3, 0], id: 'create:sail', props: {} });
    for (let i = 0; i < 16; i++) blocks.push({ pos: [1 + (i % 8), i >> 3, 5], id: 'create:sail', props: {} });
    expect(run(blocks).sources.map((x) => x.rpm)).toEqual([5, 2]);
  });
});
