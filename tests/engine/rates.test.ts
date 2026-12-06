import { describe, it, expect } from 'vitest';
import { machineRate, machineOf } from '../../src/engine/machines/rates';
import { blockDef } from '../../src/engine/data';

describe('machineRate', () => {
  it('press', () => {
    const a = machineRate('press', 64)!;
    expect(a.ticksPerOp).toBe(31);
    expect(a.opsPerMin).toBeCloseTo(38.71, 2);
    expect(a.approximate).toBe(true);
    expect(a.basis).toBe('per press cycle');
    expect(machineRate('press', 256)!.ticksPerOp).toBe(9);
  });
  it('mixer', () => {
    const a = machineRate('mixer', 64)!;
    expect(a.ticksPerOp).toBe(86);
    expect(a.basis).toBe('per mix, 100-tick recipe');
    expect(machineRate('mixer', 256)!.ticksPerOp).toBe(40 + 16);
    expect(machineRate('mixer', 64, 200)!.basis).toBe('per mix, 200-tick recipe');
  });
  it('millstone', () => {
    const a = machineRate('millstone', 64)!;
    expect(a.ticksPerOp).toBe(25);
    expect(a.approximate).toBe(false);
  });
  it('saw', () => {
    const a = machineRate('saw', 64)!;
    expect(a.ticksPerOp).toBe(19);
    expect(a.approximate).toBe(false);
  });
  it('crushing wheel', () => {
    expect(machineRate('crushing_wheel', 64)!.ticksPerOp).toBe(5);
    expect(machineRate('crushing_wheel', 256)!.ticksPerOp).toBe(5);
    expect(machineRate('crushing_wheel', 64)!.basis).toMatch(/^per single item; stack of 64: \d+ ticks$/);
    expect(machineRate('crushing_wheel', 64)!.approximate).toBe(true);
  });
  it('null cases', () => {
    for (const m of ['press', 'mixer', 'millstone', 'crushing_wheel', 'saw']) expect(machineRate(m, 0)).toBeNull();
    expect(machineRate('drill', 64)).toBeNull();
    expect(machineRate('nope', 64)).toBeNull();
  });
  it('treats negative rpm by magnitude', () => {
    expect(machineRate('press', -64)!.ticksPerOp).toBe(31);
  });
});

describe('machineOf', () => {
  it('maps block ids', () => {
    expect(machineOf('create:mechanical_press')).toBe('press');
    expect(machineOf('create:encased_fan')).toBe('fan');
    expect(machineOf('create:shaft')).toBeUndefined();
    expect(blockDef('create:millstone')!.machine).toBe('millstone');
  });
});
