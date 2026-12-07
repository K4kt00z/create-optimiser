import { describe, it, expect } from 'vitest';
import { analyze } from '../../../src/engine/analyze';
import { OUTSIDE, verify } from '../../../src/engine/improve/verify';
import type { Edit, VerifyOptions } from '../../../src/engine/improve/types';
import { machineRate } from '../../../src/engine/machines/rates';
import type { BlockInstance, Schematic, Vec3 } from '../../../src/engine/types';

type B = { pos: Vec3; id: string; props?: Record<string, string>; nbt?: Record<string, unknown> };
const sch = (blocks: B[], size: Vec3 = [16, 8, 8]): Schematic => ({
  size,
  blocks: blocks.map((b): BlockInstance => {
    const out: BlockInstance = { pos: b.pos, id: b.id, props: b.props ?? {} };
    if (b.nbt) out.nbt = b.nbt;
    return out;
  }),
});

const shaft = (pos: Vec3, axis: string): B => ({ pos, id: 'create:shaft', props: { axis } });
const cog = (pos: Vec3, axis: string): B => ({ pos, id: 'create:cogwheel', props: { axis } });
const large = (pos: Vec3, axis: string): B => ({ pos, id: 'create:large_cogwheel', props: { axis } });
const gearbox = (pos: Vec3, axis: string): B => ({ pos, id: 'create:gearbox', props: { axis } });
const motor = (pos: Vec3, facing: string, rpm: number): B =>
  ({ pos, id: 'create:creative_motor', props: { facing }, nbt: { ScrollValue: rpm } });
const press = (pos: Vec3, facing = 'east'): B => ({ pos, id: 'create:mechanical_press', props: { horizontal_facing: facing } });
const stone = (pos: Vec3): B => ({ pos, id: 'minecraft:stone' });
/** Single-segment belt (a pulley), its own controller; `facing` east → axis z, south → axis x. */
const belt = (pos: Vec3, facing: string): B => ({
  pos, id: 'create:belt', props: { horizontal_facing: facing, slope: 'horizontal', part: 'pulley', casing: 'false' },
  nbt: { Controller: [...pos], IsController: 1, Length: 1, Index: 0 },
});

function run(blocks: B[], edits: Edit[], opts?: VerifyOptions, size?: Vec3) {
  const s = sch(blocks, size);
  return verify(s, analyze(s), edits, undefined, opts);
}

const scroll = (pos: Vec3, value: number): Edit => ({ kind: 'set-nbt-int', pos, tag: 'ScrollValue', value });
const motorPress = (rpm: number) => [motor([0, 0, 0], 'east', rpm), shaft([1, 0, 0], 'x'), press([2, 0, 0])];

/** Water wheel (assumed: 8 rpm, 256 SU) → presses; four fit exactly, a fifth overstresses. */
function wheelLine(presses: number): B[] {
  const out: B[] = [{ pos: [0, 0, 0], id: 'create:water_wheel', props: { facing: 'east' } }];
  for (let i = 1; i <= 5; i++) out.push(i <= presses ? press([2 * i - 1, 0, 0]) : stone([2 * i - 1, 0, 0]), shaft([2 * i, 0, 0], 'x'));
  return out;
}

describe('verify', () => {
  it('no-op edit passes with empty effect', () => {
    const r = run(motorPress(64), [scroll([0, 0, 0], 64)]);
    expect(r.ok).toBe(true);
    expect(r.reasons).toEqual([]);
    expect(r.effect).toEqual({ machines: [], networks: [], materials: [], alsoFaster: [], alsoSlower: [] });
  });

  it('effect lists changed machines with before/after ops', () => {
    const r = run(motorPress(32), [scroll([0, 0, 0], 64)]);
    expect(r.ok).toBe(true);
    expect(r.effect.machines).toEqual([{
      pos: [2, 0, 0], id: 'create:mechanical_press', rpmBefore: 32, rpmAfter: 64,
      opsBefore: machineRate('press', 32)!.opsPerMin, opsAfter: machineRate('press', 64)!.opsPerMin, approximate: true,
    }]);
    expect(r.effect.machines[0].opsAfter).toBeCloseTo(38.71, 2);
    expect(r.effect.networks).toEqual([]); // a creative motor's capacity scales with its speed: fill is unchanged
    expect(r.after.machines[0].rpm).toBe(64);
  });

  it('effect lists material deltas', () => {
    const r = run(motorPress(32), [{ kind: 'set-block', pos: [1, 0, 0], id: 'create:andesite_encased_shaft', props: { axis: 'x' }, keepNbt: false }]);
    expect(r.ok).toBe(true);
    expect(r.effect.materials).toEqual([{ id: 'create:andesite_encased_shaft', delta: 1 }, { id: 'create:shaft', delta: -1 }]);
  });

  it('overstresses a network', () => {
    const r = run(wheelLine(4), [{ kind: 'set-block', pos: [9, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' }, keepNbt: false }], { allowSlower: true });
    expect(r.reasons).toEqual(['overstresses a network']);
    expect(r.ok).toBe(false);
    expect(r.effect.networks).toHaveLength(1);
    expect(r.effect.networks[0]).toMatchObject({ pos: [0, 0, 0], fillBefore: 1 });
    expect(r.effect.networks[0].fillAfter).toBeCloseTo(320 / 256);
    expect(r.effect.networks[0].assumed).toBe(true);
  });

  it('a network that was already overstressed is not newly overstressed', () => {
    const blocks = wheelLine(5);
    blocks.push(stone([11, 0, 0]));
    const r = run(blocks, [{ kind: 'set-block', pos: [11, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' }, keepNbt: false }]);
    expect(r.reasons).toEqual([]);
  });

  it('exceeds 256 RPM', () => {
    // motor → large cog → small cog (×2) → press
    const blocks = [motor([0, 0, 0], 'east', 32), large([1, 0, 0], 'x'), cog([1, 1, 1], 'x'), press([2, 1, 1])];
    expect(run(blocks, [scroll([0, 0, 0], 128)]).reasons).toEqual([]);
    expect(run(blocks, [scroll([0, 0, 0], 256)]).reasons).toEqual(['exceeds 256 RPM']);
  });

  it('creates a conflict', () => {
    // a second motor facing away from the line; turning it to face the line makes the two oppose each other
    const blocks = [motor([0, 0, 0], 'east', 64), shaft([1, 0, 0], 'x'), shaft([2, 0, 0], 'x'), motor([3, 0, 0], 'east', 64)];
    const r = run(blocks, [{ kind: 'set-block', pos: [3, 0, 0], id: 'create:creative_motor', props: { facing: 'west' }, keepNbt: true }]);
    expect(r.reasons).toEqual(['creates a conflict']);
  });

  it('slows a machine (unless allowSlower)', () => {
    expect(run(motorPress(64), [scroll([0, 0, 0], 32)]).reasons).toEqual(['slows a machine']);
    expect(run(motorPress(64), [scroll([0, 0, 0], 32)], { allowSlower: true }).ok).toBe(true);
  });

  it('a stop counts as slowing', () => {
    const r = run(wheelLine(4), [{ kind: 'set-block', pos: [9, 0, 0], id: 'create:mechanical_press', props: { horizontal_facing: 'east' }, keepNbt: false }]);
    expect(r.reasons).toEqual(['overstresses a network', 'slows a machine']);
  });

  it('disconnects a machine', () => {
    const r = run(motorPress(64), [{ kind: 'set-block', pos: [1, 0, 0], id: 'minecraft:stone', props: {}, keepNbt: false }]);
    expect(r.reasons).toEqual(['disconnects a machine']);
    expect(r.effect.machines).toMatchObject([{ rpmBefore: 64, rpmAfter: 0, opsAfter: null }]);
  });

  it('splitting two machines into separate networks disconnects even when allowSlower', () => {
    // two motors drive one line through two presses; removing the middle shaft splits it into two powered halves
    const line = [
      motor([0, 0, 0], 'east', 64), press([1, 0, 0]), shaft([2, 0, 0], 'x'), press([3, 0, 0]), motor([4, 0, 0], 'west', -64),
    ];
    const before = run(line, []);
    expect(before.after.networks).toHaveLength(1);
    const r = run(line, [{ kind: 'remove-block', pos: [2, 0, 0] }], { allowSlower: true });
    expect(r.after.networks).toHaveLength(2);
    expect(r.reasons).toEqual(['disconnects a machine']);
  });

  it('reverses create:belt', () => {
    // motor east → gearbox (axis y) → shaft → belt (axis x); a straight shaft in place of the gearbox flips the belt
    const blocks = [motor([0, 0, 0], 'east', 16), gearbox([1, 0, 0], 'y'), shaft([2, 0, 0], 'x'), belt([3, 0, 0], 'south')];
    const edit: Edit = { kind: 'set-block', pos: [1, 0, 0], id: 'create:shaft', props: { axis: 'x' }, keepNbt: false };
    expect(run(blocks, [edit]).reasons).toEqual(['reverses create:belt']);
    const withPress = [motor([0, 0, 0], 'east', 16), gearbox([1, 0, 0], 'y'), shaft([2, 0, 0], 'x'), press([3, 0, 0])];
    expect(run(withPress, [edit]).reasons).toEqual([]);
  });

  it('changes an unrelated block', () => {
    const blocks = [stone([0, 0, 0]), { pos: [1, 0, 0] as Vec3, id: 'minecraft:dirt' }, stone([2, 0, 0])];
    const trim: Edit = { kind: 'trim', offset: [0, 0, 0], size: [3, 1, 1] };
    // the right shift: nothing else changed
    expect(run(blocks, [trim], { trimOffset: [0, 0, 0] }, [3, 2, 1]).reasons).toEqual([]);
    // a wrong shift makes every block look changed
    expect(run(blocks, [trim], { trimOffset: [1, 0, 0] }, [3, 2, 1]).reasons).toEqual(['changes an unrelated block']);
  });

  it('trim shift is excepted and reported as size', () => {
    const blocks = [stone([0, 0, 0]), stone([1, 1, 0]), ...motorPress(32).map((b) => ({ ...b, pos: [b.pos[0] + 1, 1, 1] as Vec3 }))];
    const r = run(blocks, [{ kind: 'trim', offset: [0, 0, 0], size: [4, 2, 2] }], { trimOffset: [0, 0, 0] }, [5, 3, 3]);
    expect(r.ok).toBe(true);
    expect(r.effect.size).toEqual({ before: [5, 3, 3], after: [4, 2, 2], offset: [0, 0, 0] });

    const shifted = [stone([1, 1, 1]), stone([2, 1, 1])];
    const r2 = run(shifted, [{ kind: 'trim', offset: [1, 1, 1], size: [2, 1, 1] }], { trimOffset: [1, 1, 1] }, [3, 2, 2]);
    expect(r2.ok).toBe(true);
    expect(r2.effect.size).toEqual({ before: [3, 2, 2], after: [2, 1, 1], offset: [1, 1, 1] });
  });

  it('alsoFaster counts belts and fans', () => {
    // motor → gearbox (axis y): east → shaft → fan; north and south → belts (axis z)
    // (on z 1..3, so no belt's shaft face leaves the structure)
    const blocks = [
      motor([0, 0, 2], 'east', 16), gearbox([1, 0, 2], 'y'),
      shaft([2, 0, 2], 'x'), { pos: [3, 0, 2] as Vec3, id: 'create:encased_fan', props: { facing: 'east' } },
      belt([1, 0, 1], 'east'), belt([1, 0, 3], 'east'),
    ];
    const r = run(blocks, [scroll([0, 0, 2], 32)]);
    expect(r.ok).toBe(true);
    expect(r.effect.alsoFaster).toEqual([{ id: 'create:belt', count: 2 }, { id: 'create:encased_fan', count: 1 }]);
  });

  it('alsoFaster lists unsupported and addon blocks next to faster blocks, and shaft faces leaving the structure', () => {
    // motor → gearbox (axis y) → press (its far shaft face leaves the 3-wide structure); north: sequenced gearshift;
    // south: shaft → alternator (an addon block, no kinetics entry)
    const blocks: B[] = [
      motor([0, 0, 1], 'east', 16), gearbox([1, 0, 1], 'y'), press([2, 0, 1]),
      shaft([1, 0, 2], 'z'), { pos: [1, 0, 3], id: 'createaddition:alternator', props: { facing: 'north' } },
      { pos: [1, 0, 0], id: 'create:sequenced_gearshift', props: { horizontal_axis: 'z', vertical: 'false' } },
    ];
    const r = run(blocks, [scroll([0, 0, 1], 256)], undefined, [3, 1, 4]);
    expect(r.ok).toBe(true);
    expect(r.effect.alsoFaster).toEqual([
      { id: 'create:sequenced_gearshift', count: 1 }, { id: 'createaddition:alternator', count: 1 }, { id: OUTSIDE, count: 1 },
    ]);
  });

  it('alsoFaster counts an opaque block once when several faster blocks touch it', () => {
    const s: B[] = [
      motor([0, 0, 2], 'east', 16), gearbox([1, 0, 2], 'y'), shaft([1, 0, 1], 'z'), shaft([1, 0, 3], 'z'),
      shaft([2, 0, 2], 'x'), { pos: [2, 0, 1], id: 'createaddition:alternator', props: { facing: 'north' } },
    ];
    // the alternator at 2,0,1 touches the shaft at 1,0,1 and the shaft at 2,0,2: counted once
    const r = run(s, [scroll([0, 0, 2], 32)], undefined, [4, 1, 5]);
    expect(r.ok).toBe(true);
    expect(r.effect.alsoFaster).toEqual([{ id: 'createaddition:alternator', count: 1 }]);
  });

  it('a failing edit is a reason, not a crash', () => {
    const r = run(motorPress(32), [{ kind: 'remove-block', pos: [5, 5, 5] }]);
    expect(r.ok).toBe(false);
    expect(r.reasons).toEqual(['edit target missing at 5,5,5']);
  });

  describe('unmodelled speed-sensitive blocks', () => {
    const motorBelt = (rpm: number) => [motor([0, 0, 0], 'east', rpm), shaft([1, 0, 0], 'x'), belt([2, 0, 0], 'south')];
    const drill = (pos: Vec3): B => ({ pos, id: 'create:mechanical_drill', props: { facing: 'east' } });

    it('removing the shaft that feeds a belt disconnects it', () => {
      const r = run(motorBelt(32), [{ kind: 'remove-block', pos: [1, 0, 0] }]);
      expect(r.reasons).toEqual(['disconnects a machine']);
      expect(r.effect.alsoSlower).toEqual([{ id: 'create:belt', count: 1 }]);
    });

    it('removing a belt itself disconnects it, even with allowSlower', () => {
      const r = run(motorBelt(32), [{ kind: 'remove-block', pos: [2, 0, 0] }], { allowSlower: true });
      expect(r.reasons).toEqual(['disconnects a machine']);
    });

    it('slowing a belt slows a machine (unless allowSlower)', () => {
      const r = run(motorBelt(32), [scroll([0, 0, 0], 8)]);
      expect(r.reasons).toEqual(['slows a machine']);
      expect(r.effect.alsoSlower).toEqual([{ id: 'create:belt', count: 1 }]);
      expect(run(motorBelt(32), [scroll([0, 0, 0], 8)], { allowSlower: true }).reasons).toEqual([]);
    });

    it('slowing a drill slows a machine', () => {
      const blocks = [motor([0, 0, 0], 'east', 64), shaft([1, 0, 0], 'x'), drill([2, 0, 0])];
      expect(run(blocks, [scroll([0, 0, 0], 8)]).reasons).toEqual(['slows a machine']);
    });
  });

  it('a machine stopping completely disconnects it even with allowSlower', () => {
    const r = run(motorPress(64), [{ kind: 'set-block', pos: [1, 0, 0], id: 'minecraft:stone', props: {}, keepNbt: false }], { allowSlower: true });
    expect(r.reasons).toEqual(['disconnects a machine']);
  });

  it('a merged network reports fillBefore over all its before networks', () => {
    // wheel + 2 presses (128 of 256 SU) and 3 presses + wheel (192 of 256), joined by a shaft where stone was.
    // Σused/Σcapacity before = 320/512 = after's fill, so no entry (the first network alone would say 0.5 → 0.625).
    const wheel = (x: number, facing: string): B => ({ pos: [x, 0, 0], id: 'create:water_wheel', props: { facing } });
    const s = sch([
      wheel(0, 'east'), press([1, 0, 0]), shaft([2, 0, 0], 'x'), press([3, 0, 0]), stone([4, 0, 0]),
      press([5, 0, 0]), shaft([6, 0, 0], 'x'), press([7, 0, 0]), shaft([8, 0, 0], 'x'), press([9, 0, 0]), wheel(10, 'west'),
    ]);
    const before = analyze(s);
    expect(before.networks.map((n) => [n.used, n.capacity])).toEqual([[128, 256], [192, 256]]);
    const r = verify(s, before, [{ kind: 'set-block', pos: [4, 0, 0], id: 'create:shaft', props: { axis: 'x' }, keepNbt: false }], undefined);
    expect(r.after.networks.map((n) => [n.used, n.capacity])).toEqual([[320, 512]]);
    expect(r.effect.networks).toEqual([]);
    expect(r.reasons).toEqual(['disconnects a machine']); // machines of two networks now share one
  });
});
