import { describe, it, expect } from 'vitest';
import { trimCheck } from '../../../src/engine/improve/checks/trim';
import { analyze } from '../../../src/engine/analyze';
import { applyEdits } from '../../../src/engine/improve/edits';
import { verify } from '../../../src/engine/improve/verify';
import type { Schematic, Vec3 } from '../../../src/engine/types';

const build = (size: Vec3, o: Vec3 = [0, 0, 0], entities?: Schematic['entities']): Schematic => {
  const at = (x: number): Vec3 => [o[0] + x, o[1], o[2]];
  const s: Schematic = {
    size,
    blocks: [
      { pos: at(0), id: 'create:creative_motor', props: { facing: 'east' }, nbt: { ScrollValue: 16 } },
      { pos: at(1), id: 'create:shaft', props: { axis: 'x' } },
      { pos: at(2), id: 'create:shaft', props: { axis: 'x' } },
      { pos: at(3), id: 'create:mechanical_press', props: { horizontal_facing: 'east' } },
    ],
  };
  if (entities) s.entities = entities;
  return s;
};

describe('trimCheck', () => {
  it('2 empty layers on +x and 1 on +y give one trim candidate', () => {
    const s = build([6, 2, 1]);
    const c = trimCheck(s, analyze(s));
    expect(c).toHaveLength(1);
    expect(c[0].category).toBe('size');
    expect(c[0].edits).toEqual([{ kind: 'trim', offset: [0, 0, 0], size: [4, 1, 1] }]);
    expect(c[0].opts?.trimOffset).toEqual([0, 0, 0]);
    expect(c[0].title).toBe('Trim 3 empty layers (6×2×1 → 4×1×1)');
    expect(c[0].detail).toBe('Placement point moves by 0, 0, 0.');
  });

  it('padding on the low sides moves the placement point', () => {
    const s = build([7, 3, 2], [2, 1, 1]);
    const c = trimCheck(s, analyze(s));
    expect(c).toHaveLength(1);
    expect(c[0].edits).toEqual([{ kind: 'trim', offset: [2, 1, 1], size: [4, 1, 1] }]);
    expect(c[0].opts?.trimOffset).toEqual([2, 1, 1]);
    expect(c[0].title).toBe('Trim 6 empty layers (7×3×2 → 4×1×1)');
    expect(c[0].detail).toBe('Placement point moves by 2, 1, 1.');
  });

  it('applying the trim keeps machine rates identical and passes verify', () => {
    const s = build([7, 3, 2], [2, 1, 1]);
    const before = analyze(s);
    const c = trimCheck(s, before);
    const after = analyze(applyEdits(s, c[0].edits));
    const rates = (r: typeof before) => r.machines.map((m) => ({ id: m.id, rpm: m.rpm, rate: m.rate }));
    expect(after.machines).toHaveLength(1);
    expect(rates(after)).toEqual(rates(before));
    expect(after.machines[0].pos).toEqual([3, 0, 0]);
    expect(verify(s, before, c[0].edits, undefined, c[0].opts).ok).toBe(true);
  });

  it('an entity blockPos inside the padding keeps that layer', () => {
    const s = build([6, 2, 1], [0, 0, 0], [{ pos: [4.5, 0, 0.5], blockPos: [4, 0, 0] }]);
    const c = trimCheck(s, analyze(s));
    expect(c).toHaveLength(1);
    expect(c[0].edits).toEqual([{ kind: 'trim', offset: [0, 0, 0], size: [5, 1, 1] }]);
    expect(c[0].title).toBe('Trim 2 empty layers (6×2×1 → 5×1×1)');
    expect(() => applyEdits(s, c[0].edits)).not.toThrow();
  });

  it('no padding gives none', () => {
    const s = build([4, 1, 1]);
    expect(trimCheck(s, analyze(s))).toEqual([]);
  });
});
