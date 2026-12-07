import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  beltCapacity, funnelCapacity, brassTunnelCapacity, chuteCapacity, armCapacity, machineCapacity, ARM_EXTRA_SEARCH_FRACTION,
} from '../../../src/engine/flow/rates';
import { machineRate } from '../../../src/engine/machines/rates';
import logistics from '../../../src/data/logistics.json';

const REF = '/tmp/claude-0/s/431024054520/scratchpad/ref/create/src/main/java/com/simibubi/create';

describe('flow capacities (items/min)', () => {
  it('belt: |rpm|/480 x 1200 x 64', () => {
    expect(beltCapacity(64)).toBe(10240);
    expect(beltCapacity(-64)).toBe(10240);
    expect(beltCapacity(0)).toBe(0);
    expect(beltCapacity(64, 16)).toBe(2560);
  });
  it('funnel: 1200/timer x amount', () => {
    expect(funnelCapacity()).toBe(9600);
    expect(funnelCapacity(16)).toBe(2400);
    expect(funnelCapacity(1)).toBe(150);
    expect(funnelCapacity(undefined, 4)).toBe(19200);
  });
  // FunnelBlockEntity.getAmountToExtract (FunnelBlockEntity.java:235): an extracting funnel supports amount-on-filter, but
  // only a brass funnel has an active filter (supportsFiltering :299). Without an active filter the amount is 1, so an
  // andesite extracting funnel moves ONE item per extraction (not a full stack) -> 150 items/min at timer 8.
  it('andesite funnel extracts one item per extraction', () => {
    expect(funnelCapacity(1)).toBeCloseTo(1200 / 8, 9);
  });
  it('brass tunnel', () => {
    expect(brassTunnelCapacity()).toBe(7680);
    expect(brassTunnelCapacity(20)).toBe(3840);
  });
  it('chute: |motion| x 1200 x 64', () => {
    expect(chuteCapacity(0.2)).toBeCloseTo(15360, 6);
    expect(chuteCapacity(-0.2)).toBeCloseTo(15360, 6);
    expect(chuteCapacity(0)).toBe(0);
  });
  // ArmBlockEntity.tick/lazyTick (ArmBlockEntity.java:126-167): a move takes T = ceil(1024/min(256,|rpm|)) ticks. After a
  // deposit the arm sits in SEARCH_INPUTS and only searches once its progress reaches 1 (a full T). After a pickup the
  // output search runs from lazyTick once progress >= .5 (best case ceil(T/2)). Cycle = 2T + T + ceil(T/2).
  it('arm: two moves plus the pinned search ticks', () => {
    expect(ARM_EXTRA_SEARCH_FRACTION).toBe(1.5);
    const T = Math.ceil(1024 / 64);
    expect(T).toBe(16);
    const cycle = 2 * T + T + Math.ceil(T / 2);
    expect(cycle).toBe(56);
    expect(armCapacity(64)).toBeCloseTo((1200 / cycle) * 64, 9);
    expect(armCapacity(-64)).toBe(armCapacity(64));
    expect(armCapacity(512)).toBe(armCapacity(256));
    expect(armCapacity(0)).toBe(0);
  });
  it('machine: machineRate opsPerMin x 1, 0 when unmodelled or stopped', () => {
    expect(machineCapacity('press', 64)).toBeCloseTo(machineRate('press', 64)!.opsPerMin, 9);
    expect(machineCapacity('press', 0)).toBe(0);
    expect(machineCapacity('drill', 64)).toBe(0);
  });
});

describe('logistics.json', () => {
  const entries = logistics as { id: string; kind: string; ref: string }[];
  it('covers the required ids', () => {
    const ids = new Set(entries.map((e) => e.id));
    for (const id of ['create:belt', 'create:depot', 'create:andesite_funnel', 'create:brass_funnel', 'create:andesite_tunnel',
      'create:brass_tunnel', 'create:chute', 'create:smart_chute', 'create:mechanical_arm', 'create:basin', 'minecraft:chest',
      'minecraft:trapped_chest', 'minecraft:barrel', 'create:item_vault']) expect(ids.has(id), id).toBe(true);
    expect(entries.find((e) => e.id === 'create:packager')!.kind).toBe('not_followed');
    expect(entries.find((e) => e.id === 'create:belt')!.kind).toBe('belt');
  });
  it.skipIf(!existsSync(REF))('every ref names an existing Java file (vanilla blocks use "vanilla")', () => {
    for (const e of entries) {
      if (e.ref === 'vanilla') { expect(e.id.startsWith('minecraft:'), e.id).toBe(true); continue; }
      expect(existsSync(join(REF, e.ref)), `${e.id} -> ${e.ref}`).toBe(true);
    }
  });
});
