import { describe, expect, it } from 'vitest';
import { effectParts, machineName } from '../../src/ui/format';

type P = [number, number, number];
const press = (pos: P, before: number, after: number) => ({
  pos, id: 'create:mechanical_press', rpmBefore: 32, rpmAfter: 64, opsBefore: before, opsAfter: after, approximate: true,
});
const empty = { machines: [], networks: [], materials: [] };
const never = () => false;

describe('effectParts', () => {
  it('lists one machine with ≈ markers', () => {
    expect(effectParts({ ...empty, machines: [press([0, 0, 0], 9.917, 19.84)] }, never)).toEqual(['Press ≈9.9 → ≈19.8/min']);
  });

  it('groups identical machine changes and pluralises', () => {
    const e = { ...empty, machines: [press([0, 0, 0], 19.67, 38.71), press([0, 0, 1], 19.67, 38.71)] };
    expect(effectParts(e, never)).toEqual(['2 presses ≈19.7 → ≈38.7/min']);
  });

  it('keeps machines apart when assumed differs', () => {
    const e = { ...empty, machines: [press([0, 0, 0], 10, 20), press([0, 0, 1], 10, 20)] };
    expect(effectParts(e, (p) => p[2] === 1)).toEqual(['Press ≈10 → ≈20/min', 'Press ≈10 → ≈20/min (assumed)']);
  });

  it('caps at 3 groups and counts the rest by machine', () => {
    const machines = [
      press([0, 0, 0], 1, 2), press([0, 0, 1], 3, 4), press([0, 0, 2], 5, 6),
      press([0, 0, 3], 7, 8), press([0, 0, 4], 7, 8),
    ];
    const out = effectParts({ ...empty, machines }, never);
    expect(out).toHaveLength(4);
    expect(out[3]).toBe('2 more machines');
    expect(effectParts({ ...empty, machines: machines.slice(0, 4) }, never)[3]).toBe('1 more machine');
  });

  it('uses RPM when ops are not modelled', () => {
    const m = { pos: [0, 0, 0] as P, id: 'create:mechanical_drill', rpmBefore: -16, rpmAfter: -32, opsBefore: null, opsAfter: null, approximate: false };
    expect(effectParts({ ...empty, machines: [m] }, never)).toEqual(['Drill 16 → 32 RPM']);
  });

  it('shows the network with the largest stress change, omitting equal rounded values', () => {
    const networks = [
      { fillBefore: 0.1, fillAfter: 0.2, assumed: false },
      { fillBefore: 0.12, fillAfter: 0.49, assumed: true },
    ];
    expect(effectParts({ ...empty, networks }, never)).toEqual(['Network stress 12% → 49% (assumed)']);
    expect(effectParts({ ...empty, networks: [{ fillBefore: 0.0014, fillAfter: 0.0005, assumed: false }] }, never)).toEqual([]);
  });

  it('formats materials and size', () => {
    const e = {
      ...empty,
      materials: [{ id: 'create:andesite_encased_shaft', delta: 2 }, { id: 'create:brass_encased_shaft', delta: -2 }],
      size: { before: [4, 2, 1] as P, after: [3, 1, 1] as P },
    };
    expect(effectParts(e, never)).toEqual(['+2 create:andesite_encased_shaft, −2 create:brass_encased_shaft', 'Size 4×2×1 → 3×1×1']);
  });
});

describe('machineName', () => {
  it('drops namespace and mechanical_ prefix', () => {
    expect(machineName('create:mechanical_press')).toBe('Press');
    expect(machineName('create:crushing_wheel')).toBe('Crushing wheel');
  });
});
